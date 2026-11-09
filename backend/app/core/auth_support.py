"""Small process-local auth protection helpers and SMTP reset delivery."""

from collections import defaultdict, deque
from datetime import datetime, timezone
from email.message import EmailMessage
import hashlib
import smtplib
import ssl
import threading
import time

from fastapi import HTTPException, Request, status

from app.core.config import Settings, get_settings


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
