"""Small process-local auth protection helpers and SMTP reset delivery."""

from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
import hashlib
import ipaddress
import smtplib
import ssl
import threading
import time

from fastapi import HTTPException, Request, status
from sqlalchemy import case, delete, select
from sqlalchemy.dialects.mysql import insert as mysql_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.models.entities import AuthRateLimit


class WindowLimiter:
    """Sliding window limits; edge rate limiting is still required across workers."""

    def __init__(self) -> None:
        self._events: dict[tuple[str, str], deque[float]] = defaultdict(deque)
        self._windows: dict[tuple[str, str], int] = {}
        self._lock = threading.Lock()
        self._checks = 0

    @staticmethod
    def _keys(keys: tuple[tuple[str, str], ...]) -> tuple[tuple[str, str], ...]:
        return tuple(dict.fromkeys(keys))

    def _prune_locked(
        self, key: tuple[str, str], now: float, window_seconds: int
    ) -> deque[float] | None:
        events = self._events.get(key)
        if events is None:
            return None
        cutoff = now - window_seconds
        while events and events[0] <= cutoff:
            events.popleft()
        if not events:
            self._events.pop(key, None)
            self._windows.pop(key, None)
            return None
        return events

    def _maintenance_locked(self, now: float, default_window_seconds: int) -> None:
        self._checks += 1
        if self._checks % 64:
            return
        for event_key, values in list(self._events.items()):
            cutoff = now - self._windows.get(event_key, default_window_seconds)
            while values and values[0] <= cutoff:
                values.popleft()
            if not values:
                self._events.pop(event_key, None)
                self._windows.pop(event_key, None)

    @staticmethod
    def _raise_limited(events: deque[float], now: float, window_seconds: int) -> None:
        retry_after = max(1, int(window_seconds - (now - events[0])))
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many requests. Please try again shortly.",
            headers={"Retry-After": str(retry_after)},
        )

    @staticmethod
    def client_key(request: Request) -> str:
        return request.client.host if request.client else "unknown"

    def check(self, bucket: str, key: str, limit: int, window_seconds: int) -> None:
        self.check_many(((bucket, key),), limit, window_seconds)

    def check_many(
        self, keys: tuple[tuple[str, str], ...], limit: int, window_seconds: int
    ) -> None:
        now = time.monotonic()
        unique_keys = self._keys(keys)
        with self._lock:
            self._maintenance_locked(now, window_seconds)
            for key in unique_keys:
                events = self._prune_locked(key, now, window_seconds)
                if events is not None and len(events) >= limit:
                    self._raise_limited(events, now, window_seconds)

    def record(self, bucket: str, key: str, window_seconds: int) -> None:
        self.record_many(((bucket, key),), window_seconds)

    def record_many(
        self,
        keys: tuple[tuple[str, str], ...],
        window_seconds: int,
        *,
        limit: int | None = None,
    ) -> None:
        now = time.monotonic()
        unique_keys = self._keys(keys)
        with self._lock:
            self._maintenance_locked(now, window_seconds)
            queues = [self._prune_locked(key, now, window_seconds) for key in unique_keys]
            if limit is not None:
                for events in queues:
                    if events is not None and len(events) >= limit:
                        self._raise_limited(events, now, window_seconds)
            for key, events in zip(unique_keys, queues):
                if events is None:
                    events = self._events[key]
                events.append(now)
                self._windows[key] = window_seconds

    def consume(
        self, bucket: str, key: str, limit: int, window_seconds: int
    ) -> None:
        self.record_many(
            ((bucket, key),),
            window_seconds,
            limit=limit,
        )

    def clear(self, bucket: str, key: str) -> None:
        self.clear_many(((bucket, key),))

    def clear_many(self, keys: tuple[tuple[str, str], ...]) -> None:
        with self._lock:
            for key in self._keys(keys):
                self._events.pop(key, None)
                self._windows.pop(key, None)

    def reset(self) -> None:
        with self._lock:
            self._events.clear()
            self._windows.clear()
            self._checks = 0


auth_limiter = WindowLimiter()


def client_ip(request: Request, settings: Settings | None = None) -> str:
    """Use forwarded client addresses only when the immediate peer is trusted."""
    settings = settings or get_settings()
    peer = request.client.host if request.client else "unknown"
    try:
        peer_address = ipaddress.ip_address(peer)
    except ValueError:
        return peer
    trusted = [ipaddress.ip_network(value) for value in settings.trusted_proxy_cidrs]
    if not any(peer_address in network for network in trusted):
        return str(peer_address)
    forwarded = request.headers.get("x-forwarded-for", "")
    try:
        chain = [ipaddress.ip_address(part.strip()) for part in forwarded.split(",") if part.strip()]
    except ValueError:
        return str(peer_address)
    if not chain:
        return str(peer_address)
    chain.append(peer_address)
    while len(chain) > 1 and any(chain[-1] in network for network in trusted):
        chain.pop()
    return str(chain[-1])


class DatabaseWindowLimiter:
    """Atomic fixed-window limiter shared by all workers using the application DB."""

    @staticmethod
    def consume(
        db: Session,
        bucket: str,
        key: str,
        limit: int,
        window_seconds: int,
        *,
        now: datetime | None = None,
    ) -> datetime:
        now = now or utc_now()
        key_hash = token_digest(key)
        cutoff = now.timestamp() - window_seconds
        table = AuthRateLimit.__table__
        dialect = db.get_bind().dialect.name
        insert = mysql_insert if dialect == "mysql" else sqlite_insert if dialect == "sqlite" else None
        if insert is None:
            raise RuntimeError(f"Shared authentication rate limiting is unsupported for {dialect}")
        stmt = insert(table).values(
            bucket=bucket,
            key_hash=key_hash,
            window_started=now,
            count=1,
        )
        expired = table.c.window_started < datetime.fromtimestamp(cutoff, timezone.utc)
        if dialect == "mysql":
            statement = stmt.on_duplicate_key_update(
                count=case((expired, 1), else_=table.c.count + 1),
                window_started=case((expired, now), else_=table.c.window_started),
            )
        else:
            statement = stmt.on_conflict_do_update(
                index_elements=[table.c.bucket, table.c.key_hash],
                set_={
                    "window_started": case((expired, now), else_=table.c.window_started),
                    "count": case((expired, 1), else_=table.c.count + 1),
                },
            )
        db.execute(statement)
        row = db.execute(
            select(table.c.window_started, table.c.count).where(
                table.c.bucket == bucket, table.c.key_hash == key_hash
            )
        ).one()
        if now.minute % 10 == 0 and now.second < 5:
            db.execute(
                delete(table).where(
                    table.c.window_started < now - timedelta(days=2)
                )
            )
        db.commit()
        if row.count > limit:
            window_started = row.window_started
            if window_started.tzinfo is None:
                window_started = window_started.replace(tzinfo=timezone.utc)
            retry_after = max(1, int(window_seconds - (now - window_started).total_seconds()))
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Too many requests. Please try again shortly.",
                headers={"Retry-After": str(retry_after)},
            )
        window_started = row.window_started
        return window_started.replace(tzinfo=timezone.utc) if window_started.tzinfo is None else window_started

    @staticmethod
    def clear_reservation(
        db: Session, bucket: str, key: str, window_started: datetime
    ) -> None:
        db.execute(
            delete(AuthRateLimit).where(
                AuthRateLimit.bucket == bucket,
                AuthRateLimit.key_hash == token_digest(key),
                AuthRateLimit.window_started == window_started,
            )
        )

    @staticmethod
    def clear(db: Session, bucket: str, key: str) -> None:
        db.execute(
            delete(AuthRateLimit).where(
                AuthRateLimit.bucket == bucket,
                AuthRateLimit.key_hash == token_digest(key),
            )
        )


shared_auth_limiter = DatabaseWindowLimiter()


def token_digest(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def send_password_reset_email(email: str, raw_token: str, settings: Settings | None = None) -> None:
    settings = settings or get_settings()
    if not settings.smtp_host or not settings.smtp_from_email:
        raise RuntimeError("Campus SMTP is not configured")
    message = EmailMessage()
    message["Subject"] = "CampusConnect password reset"
    message["From"] = settings.smtp_from_email
    message["To"] = email
    reset_link = f"{settings.frontend_reset_url}#token={raw_token}"
    message.set_content(
        "A password reset was requested for your CampusConnect account. "
        f"Use this single-use link within 30 minutes: {reset_link}\n"
        "If you did not request this, you can ignore this message."
    )
    if settings.smtp_starttls:
        with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=settings.smtp_timeout_seconds) as server:
            server.ehlo()
            server.starttls(context=ssl.create_default_context())
            if settings.smtp_username:
                server.login(settings.smtp_username, settings.smtp_password.get_secret_value())
            server.send_message(message)
    else:
        context = ssl.create_default_context()
        with smtplib.SMTP_SSL(
            settings.smtp_host,
            settings.smtp_port,
            timeout=settings.smtp_timeout_seconds,
            context=context,
        ) as server:
            if settings.smtp_username:
                server.login(settings.smtp_username, settings.smtp_password.get_secret_value())
            server.send_message(message)
