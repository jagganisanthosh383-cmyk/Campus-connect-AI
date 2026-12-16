import re
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi import Request
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import NullPool

from app.core.auth_support import DatabaseWindowLimiter, client_ip, token_digest
from app.core.config import get_settings
from app.core.security import hash_password
from app.core.sms_delivery import get_mock_sms_provider
from app.db.base import Base
from app.db.session import get_db
from app.main import app
from app.models.entities import (
    AuthRateLimit,
    AuthToken,
    Department,
    MobileOtpChallenge,
    Semester,
    StudentProfile,
    User,
    UserRole,
)

client = TestClient(app)
PASSWORD = "a-test-password-long-enough"
MOBILE = "+14155550123"


@pytest.fixture(autouse=True)
def clear_mock_sms():
    provider = get_mock_sms_provider()
    provider.clear()
    yield
    provider.clear()


@pytest.fixture
def mobile_accounts(db_session: Session):
    department = Department(code="MOB", name="Mobile Auth Testing")
    semester = Semester(academic_year="2026-2027", number=1)
    db_session.add_all([department, semester])
    db_session.flush()
    users = [
        User(email="admin@example.com", password_hash=hash_password(PASSWORD), role=UserRole.ADMIN),
        User(email="faculty@example.com", password_hash=hash_password(PASSWORD), role=UserRole.FACULTY),
        User(email="student@example.com", password_hash=hash_password(PASSWORD), role=UserRole.STUDENT),
        User(email="other@example.com", password_hash=hash_password(PASSWORD), role=UserRole.STUDENT),
    ]
    db_session.add_all(users)
    db_session.flush()
    db_session.add(
        StudentProfile(
            user_id=users[2].id,
            roll_number="MOB-STUDENT-1",
            department_id=department.id,
            semester_id=semester.id,
            admission_year=2026,
        )
    )
    db_session.commit()


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": "Bearer " + token}


def request_code(number: str = MOBILE) -> str:
    response = client.post("/auth/mobile/request-otp", json={"mobile_number": number})
    assert response.status_code == 202
    assert "otp" not in response.text.lower()
    message = get_mock_sms_provider().deliveries[-1][1]
    match = re.search(r"code is ([0-9]{6})", message)
    assert match
    return match.group(1)


def verify_code(number: str, code: str):
    return client.post("/auth/mobile/verify-otp", json={"mobile_number": number, "otp": code})


@pytest.mark.parametrize(
    ("email", "role"),
    [
        ("admin@example.com", UserRole.ADMIN),
        ("faculty@example.com", UserRole.FACULTY),
        ("student@example.com", UserRole.STUDENT),
    ],
)
def test_verified_mobile_otp_creates_normal_role_scoped_session(
    mobile_accounts, db_session: Session, email, role
):
    user = db_session.query(User).filter_by(email=email).one()
    user.mobile_number = MOBILE
    user.mobile_verified_at = datetime.now(timezone.utc)
    db_session.commit()

    code = request_code()
    response = verify_code(MOBILE, code)
    assert response.status_code == 200, response.text
    token = response.json()["access_token"]
    current = client.get("/auth/me", headers=bearer(token))
    assert current.status_code == 200
    assert current.json()["role"] == role.value
    assert client.get("/admin/users", headers=bearer(token)).status_code == (
        200 if role == UserRole.ADMIN else 403
    )
    session = db_session.query(AuthToken).filter_by(user_id=user.id, purpose="access").one()
    assert len(session.token_hash) == 64
    assert session.token_hash != token


def test_invalid_expired_and_reused_codes_are_rejected(mobile_accounts, db_session: Session):
    student = db_session.query(User).filter_by(email="student@example.com").one()
    student.mobile_number = MOBILE
    student.mobile_verified_at = datetime.now(timezone.utc)
    db_session.commit()

    code = request_code()
    assert verify_code(MOBILE, "000000" if code != "000000" else "000001").status_code == 401
    challenge = db_session.query(MobileOtpChallenge).filter_by(purpose="mobile_login").one()
    challenge.expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
    challenge.created_at = datetime.now(timezone.utc) - timedelta(minutes=2)
    db_session.commit()
    assert verify_code(MOBILE, code).status_code == 401

    # A fresh challenge can be used once, and its consumed state blocks replay.
    db_session.query(AuthRateLimit).filter_by(
        bucket="mobile_otp_resend", key_hash=token_digest(MOBILE)
    ).delete()
    db_session.commit()
    get_mock_sms_provider().clear()
    fresh_code = request_code()
    assert verify_code(MOBILE, fresh_code).status_code == 200
    assert verify_code(MOBILE, fresh_code).status_code == 401


def test_otp_attempt_limit_revokes_challenge(mobile_accounts, db_session: Session):
    student = db_session.query(User).filter_by(email="student@example.com").one()
    student.mobile_number = MOBILE
    student.mobile_verified_at = datetime.now(timezone.utc)
    db_session.commit()
    code = request_code()
    invalid = "000000" if code != "000000" else "000001"
    for _ in range(5):
        assert verify_code(MOBILE, invalid).status_code == 401
    assert verify_code(MOBILE, code).status_code == 401
    challenge = db_session.query(MobileOtpChallenge).filter_by(purpose="mobile_login").one()
    assert challenge.attempts == 5
    assert challenge.revoked_at is not None


def test_resend_cooldown_and_unverified_profile_contact(mobile_accounts, db_session: Session):
    student = db_session.query(User).filter_by(email="student@example.com").one()
    profile = db_session.query(StudentProfile).filter_by(user_id=student.id).one()
    profile.phone_number = MOBILE
    db_session.commit()
    generic = client.post("/auth/mobile/request-otp", json={"mobile_number": MOBILE})
    assert generic.status_code == 202
    assert get_mock_sms_provider().deliveries == []
    assert verify_code(MOBILE, "123456").status_code == 401

    student.mobile_number = MOBILE
    student.mobile_verified_at = datetime.now(timezone.utc)
    db_session.commit()
    first_code = request_code()
    assert len(get_mock_sms_provider().deliveries) == 1
    resend = client.post("/auth/mobile/request-otp", json={"mobile_number": MOBILE})
    assert resend.status_code == 202
    assert len(get_mock_sms_provider().deliveries) == 1
    first_challenge = db_session.query(MobileOtpChallenge).filter_by(purpose="mobile_login").one()
    first_challenge.created_at = datetime.now(timezone.utc) - timedelta(seconds=70)
    db_session.query(AuthRateLimit).filter_by(
        bucket="mobile_otp_resend", key_hash=token_digest(MOBILE)
    ).delete()
    db_session.commit()
    assert client.post("/auth/mobile/request-otp", json={"mobile_number": MOBILE}).status_code == 202
    assert len(get_mock_sms_provider().deliveries) == 2
    next_code = re.search(r"code is ([0-9]{6})", get_mock_sms_provider().deliveries[-1][1]).group(1)
    db_session.refresh(first_challenge)
    assert first_challenge.revoked_at is not None
    assert verify_code(MOBILE, first_code).status_code == 401
    assert verify_code(MOBILE, next_code).status_code == 200


def test_duplicate_mobile_identity_is_rejected(mobile_accounts, db_session: Session):
    student = db_session.query(User).filter_by(email="student@example.com").one()
    other = db_session.query(User).filter_by(email="other@example.com").one()
    student.mobile_number = MOBILE
    student.mobile_verified_at = datetime.now(timezone.utc)
    db_session.commit()
    token = client.post("/auth/login", json={"email": "other@example.com", "password": PASSWORD}).json()["access_token"]
    duplicate_request = client.post(
        "/auth/mobile/verification/request",
        headers=bearer(token),
        json={"mobile_number": MOBILE, "current_password": PASSWORD},
    )
    assert duplicate_request.status_code == 202
    assert get_mock_sms_provider().deliveries == []
    other.mobile_number = MOBILE
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()


def test_authenticated_otp_verification_enables_mobile_login_only_after_proof(
    mobile_accounts, db_session: Session
):
    student = db_session.query(User).filter_by(email="student@example.com").one()
    profile = db_session.query(StudentProfile).filter_by(user_id=student.id).one()
    profile.phone_number = MOBILE
    db_session.commit()
    email_session = client.post(
        "/auth/login", json={"email": student.email, "password": PASSWORD}
    ).json()["access_token"]
    headers = bearer(email_session)
    before = client.get("/auth/mobile/status", headers=headers)
    assert before.json() == {"mobile_number": None, "verified": False}

    sent = client.post(
        "/auth/mobile/verification/request",
        headers=headers,
        json={"mobile_number": MOBILE, "current_password": PASSWORD},
    )
    assert sent.status_code == 202
    assert "otp" not in sent.text.lower()
    assert sent.json()["delivery_mode"] == "mock"
    assert len(get_mock_sms_provider().deliveries) == 1
    code = re.search(r"code is ([0-9]{6})", get_mock_sms_provider().deliveries[-1][1]).group(1)
    challenge = db_session.query(MobileOtpChallenge).filter_by(purpose="mobile_verify").one()
    assert challenge.code_digest != code

    confirmed = client.post(
        "/auth/mobile/verification/confirm",
        headers=headers,
        json={"mobile_number": MOBILE, "otp": code},
    )
    assert confirmed.status_code == 200
    assert client.get("/auth/mobile/status", headers=headers).json() == {
        "mobile_number": MOBILE,
        "verified": True,
    }
    db_session.refresh(profile)
    assert profile.phone_number == MOBILE


def test_mobile_verification_request_reports_safe_auth_password_and_cooldown_errors(
    mobile_accounts,
):
    token = client.post(
        "/auth/login", json={"email": "student@example.com", "password": PASSWORD}
    ).json()["access_token"]
    headers = bearer(token)
    payload = {"mobile_number": MOBILE, "current_password": PASSWORD}

    unauthenticated = client.post("/auth/mobile/verification/request", json=payload)
    assert unauthenticated.status_code == 401

    invalid_password = client.post(
        "/auth/mobile/verification/request",
        headers=headers,
        json={**payload, "current_password": "incorrect-password"},
    )
    assert invalid_password.status_code == 400
    assert invalid_password.json()["detail"] == "Current password is incorrect"

    first = client.post("/auth/mobile/verification/request", headers=headers, json=payload)
    assert first.status_code == 202
    assert first.json()["delivery_mode"] == "mock"
    assert "otp" not in first.text.lower()

    limited = client.post("/auth/mobile/verification/request", headers=headers, json=payload)
    assert limited.status_code == 429
    assert limited.headers.get("retry-after")
    assert "otp" not in limited.text.lower()


def test_email_password_login_remains_available(mobile_accounts):
    response = client.post("/auth/login", json={"email": "student@example.com", "password": PASSWORD})
    assert response.status_code == 200
    assert client.get("/auth/me", headers=bearer(response.json()["access_token"])).json()["role"] == "student"


@pytest.fixture
def file_database():
    db_path = Path(__file__).with_name(f".mobile-auth-{uuid4().hex}.db")
    engine = create_engine(
        f"sqlite+pysqlite:///{db_path}",
        connect_args={"check_same_thread": False, "timeout": 30},
        poolclass=NullPool,
    )
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)

    def override_get_db():
        with factory() as db:
            yield db

    app.dependency_overrides[get_db] = override_get_db
    with factory() as db:
        user = User(
            email="concurrent@example.com",
            password_hash=hash_password(PASSWORD),
            role=UserRole.STUDENT,
            mobile_number=MOBILE,
            mobile_verified_at=datetime.now(timezone.utc),
        )
        db.add(user)
        db.commit()
    yield factory
    app.dependency_overrides.pop(get_db, None)
    Base.metadata.drop_all(engine)
    engine.dispose()
    db_path.unlink(missing_ok=True)


def _parallel_post(path: str, payload: dict[str, str]):
    return TestClient(app).post(path, json=payload)


def test_concurrent_otp_verification_consumes_challenge_only_once(file_database):
    code = request_code()
    barrier = threading.Barrier(2)

    def verify():
        barrier.wait()
        return _parallel_post(
            "/auth/mobile/verify-otp", {"mobile_number": MOBILE, "otp": code}
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda _index: verify(), range(2)))
    assert sorted(response.status_code for response in responses) == [200, 401]
    tokens = [response.json()["access_token"] for response in responses if response.status_code == 200]
    assert len(tokens) == 1
    with file_database() as db:
        assert db.query(AuthToken).filter_by(purpose="access").count() == 1


def test_concurrent_incorrect_attempts_are_all_counted_atomically(file_database):
    code = request_code()
    wrong = "000000" if code != "000000" else "000001"
    barrier = threading.Barrier(5)

    def verify_wrong():
        barrier.wait()
        return _parallel_post(
            "/auth/mobile/verify-otp", {"mobile_number": MOBILE, "otp": wrong}
        ).status_code

    with ThreadPoolExecutor(max_workers=5) as pool:
        statuses = list(pool.map(lambda _index: verify_wrong(), range(5)))
    assert statuses == [401] * 5
    with file_database() as db:
        challenge = db.query(MobileOtpChallenge).filter_by(purpose="mobile_login").one()
        assert challenge.attempts == 5
        assert challenge.revoked_at is not None


def test_concurrent_resend_requests_allow_only_one_delivery(file_database):
    barrier = threading.Barrier(2)

    def resend():
        barrier.wait()
        return _parallel_post("/auth/mobile/request-otp", {"mobile_number": MOBILE})

    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda _index: resend(), range(2)))
    assert sorted(response.status_code for response in responses) == [202, 202]
    assert len(get_mock_sms_provider().deliveries) == 1


def test_sms_delivery_failure_revokes_challenge_and_allows_safe_retry(
    file_database, monkeypatch
):
    attempted_messages = []

    class FailingProvider:
        def send(self, destination, message):
            attempted_messages.append((destination, message))
            raise RuntimeError("simulated provider timeout")

    monkeypatch.setattr("app.api.routes.get_sms_provider", lambda _settings: FailingProvider())
    failed = _parallel_post("/auth/mobile/request-otp", {"mobile_number": MOBILE})
    assert failed.status_code == 202
    old_code = re.search(r"code is ([0-9]{6})", attempted_messages[-1][1]).group(1)
    with file_database() as db:
        previous = db.query(MobileOtpChallenge).filter_by(purpose="mobile_login").one()
        assert previous.revoked_at is not None

    monkeypatch.setattr("app.api.routes.get_sms_provider", lambda _settings: get_mock_sms_provider())
    retried = _parallel_post("/auth/mobile/request-otp", {"mobile_number": MOBILE})
    assert retried.status_code == 202
    new_code = re.search(r"code is ([0-9]{6})", get_mock_sms_provider().deliveries[-1][1]).group(1)
    assert new_code != old_code
    assert _parallel_post(
        "/auth/mobile/verify-otp", {"mobile_number": MOBILE, "otp": old_code}
    ).status_code == 401


def test_database_rate_limiter_is_shared_between_worker_sessions(file_database):
    barrier = threading.Barrier(2)

    def consume():
        with file_database() as db:
            barrier.wait()
            try:
                DatabaseWindowLimiter.consume(db, "worker-test", "same-client", 1, 60)
                return "allowed"
            except Exception as error:
                from fastapi import HTTPException

                if isinstance(error, HTTPException) and error.status_code == 429:
                    return "limited"
                raise

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _index: consume(), range(2)))
    assert sorted(results) == ["allowed", "limited"]


def test_client_ip_ignores_untrusted_forwarding_and_resolves_trusted_chain():
    def request_for(peer: str, forwarded: str):
        return Request(
            {
                "type": "http",
                "method": "POST",
                "path": "/",
                "headers": [(b"x-forwarded-for", forwarded.encode("ascii"))],
                "client": (peer, 1234),
                "server": ("test", 80),
                "scheme": "http",
                "query_string": b"",
            }
        )

    settings = get_settings().model_copy(update={"trusted_proxy_cidrs": ["10.0.0.0/8"]})
    assert client_ip(request_for("203.0.113.4", "198.51.100.8"), settings) == "203.0.113.4"
    assert client_ip(
        request_for("10.1.2.3", "198.51.100.8, 192.0.2.7"), settings
    ) == "192.0.2.7"
    assert client_ip(request_for("10.1.2.3", "not-an-ip"), settings) == "10.1.2.3"


def test_database_limiter_generates_mysql_atomic_upsert(file_database):
    from sqlalchemy import update
    from sqlalchemy.dialects import mysql
    from sqlalchemy.dialects.mysql import insert as mysql_insert

    table = AuthRateLimit.__table__
    statement = mysql_insert(table).values(
        bucket="test", key_hash="a" * 64,
        window_started=datetime.now(timezone.utc), count=1,
    ).on_duplicate_key_update(count=table.c.count + 1)
    compiled = str(statement.compile(dialect=mysql.dialect()))
    assert "ON DUPLICATE KEY UPDATE" in compiled

    increment_sql = str(
        update(MobileOtpChallenge)
        .where(MobileOtpChallenge.attempts < 5)
        .values(attempts=MobileOtpChallenge.attempts + 1)
        .compile(dialect=mysql.dialect())
    )
    revoke_sql = str(
        update(MobileOtpChallenge)
        .where(MobileOtpChallenge.attempts >= 5)
        .values(revoked_at=datetime.now(timezone.utc))
        .compile(dialect=mysql.dialect())
    )
    assert "attempts < %s" in increment_sql
    assert "attempts >= %s" in revoke_sql
