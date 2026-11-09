from datetime import timedelta

from fastapi.testclient import TestClient

from app.core.auth_support import auth_limiter
from app.core.config import get_settings
from app.core.security import hash_password, validate_new_password, verify_password
from app.main import app
from app.models.entities import AuditLog, AuthToken, Department, Semester, User, UserRole

client = TestClient(app)
PASSWORD = "Legacy-account-password"
STRONG_PASSWORD = "Updated-account-password-2027!"


def add_user(db, email="security-admin@example.edu", role=UserRole.ADMIN, *, must_change=False):
    user = User(
        email=email,
        password_hash=hash_password(PASSWORD),
        role=role,
        is_active=True,
        must_change_password=must_change,
    )
    db.add(user)
    db.commit()
    return user


def login(email="security-admin@example.edu", password=PASSWORD):
    return client.post("/auth/login", json={"email": email, "password": password})


def auth_headers(token):
    return {"Authorization": f"Bearer {token}"}


def test_new_password_policy_rejects_weak_or_common_values():
    assert validate_new_password("Correct-horse-battery-2026!") == "Correct-horse-battery-2026!"
    for value in ("lowercase-password", "Abcdefghijkl", "password123456", "Aa1!Aa1!Aa1!"):
        try:
            validate_new_password(value)
        except ValueError:
            pass
        else:
            raise AssertionError(f"weak password accepted: {value!r}")


def test_login_rejects_inactive_and_unknown_accounts_with_the_same_message(db_session):
    inactive = add_user(db_session, "inactive@example.edu")
    inactive.is_active = False
    db_session.commit()
    inactive_response = login("inactive@example.edu")
    unknown_response = login("unknown@example.edu")
    assert inactive_response.status_code == unknown_response.status_code == 401
    assert inactive_response.json() == unknown_response.json()


def test_session_logout_and_auth_version_revoke_old_tokens(db_session):
    user = add_user(db_session)
    issued = login()
    assert issued.status_code == 200
    headers = auth_headers(issued.json()["access_token"])
    assert client.get("/auth/me", headers=headers).status_code == 200
    assert client.post("/auth/logout", headers=headers).status_code == 204
    assert client.get("/auth/me", headers=headers).status_code == 401

    second = login()
    previous_headers = auth_headers(second.json()["access_token"])
    user.must_change_password = True
    db_session.commit()
    changed = client.post("/auth/change-password", headers=previous_headers, json={
        "current_password": PASSWORD,
        "new_password": STRONG_PASSWORD,
    })
    assert changed.status_code == 200
    assert client.get("/auth/me", headers=previous_headers).status_code == 401
    assert client.get("/admin/users", headers=auth_headers(changed.json()["access_token"])).status_code == 200
    db_session.refresh(user)
    assert user.must_change_password is False
    assert user.auth_version == 1
    assert verify_password(STRONG_PASSWORD, user.password_hash)
    assert db_session.query(AuditLog).filter_by(action="auth.password_changed").count() == 1


def test_expired_database_session_and_tampered_bearer_are_rejected(db_session):
    from app.core.auth_support import token_digest, utc_now
    from app.core.security import decode_access_claims

    add_user(db_session)
    token = login().json()["access_token"]
    claims = decode_access_claims(token, get_settings())
    session = db_session.query(AuthToken).filter_by(
        token_hash=token_digest(claims["jti"]), purpose="access",
    ).one()
    session.expires_at = utc_now() - timedelta(seconds=1)
    db_session.commit()
    assert client.get("/auth/me", headers=auth_headers(token)).status_code == 401
    assert client.get("/auth/me", headers=auth_headers(token[:-1] + ("a" if token[-1] != "a" else "b"))).status_code == 401


def test_wrong_current_password_does_not_change_password(db_session):
    add_user(db_session)
    issued = login()
    response = client.post("/auth/change-password", headers=auth_headers(issued.json()["access_token"]), json={
        "current_password": "wrong-current-password",
        "new_password": STRONG_PASSWORD,
    })
    assert response.status_code == 400
    assert login().status_code == 200


def test_reset_tokens_are_hashed_single_use_and_revoke_sessions(db_session, monkeypatch):
    from app.api import routes

    user = add_user(db_session, "reset@example.edu")
    existing_session = login(user.email)
    headers = auth_headers(existing_session.json()["access_token"])
    captured = {}
    settings = get_settings().model_copy(update={
        "smtp_host": "smtp.campus.example",
        "smtp_from_email": "no-reply@campus.example",
        "frontend_reset_url": "https://portal.campus.example/reset-password/confirm",
    })
    monkeypatch.setattr(routes, "get_settings", lambda: settings)
    monkeypatch.setattr(routes, "send_password_reset_email", lambda email, token, _settings: captured.update(email=email, token=token))

    unknown = client.post("/auth/password-reset/request", json={"email": "missing@example.edu"})
    requested = client.post("/auth/password-reset/request", json={"email": user.email})
    assert unknown.status_code == requested.status_code == 202
    assert unknown.json() == requested.json()
    reset_row = db_session.query(AuthToken).filter_by(user_id=user.id, purpose="password_reset").one()
    assert reset_row.token_hash != captured["token"]
    assert captured["email"] == user.email

    confirmed = client.post("/auth/password-reset/confirm", json={
        "token": captured["token"],
        "new_password": STRONG_PASSWORD,
    })
    assert confirmed.status_code == 200
    assert client.get("/auth/me", headers=headers).status_code == 401
    assert login(user.email, STRONG_PASSWORD).status_code == 200
    replay = client.post("/auth/password-reset/confirm", json={
        "token": captured["token"],
        "new_password": "Another-account-password-2027!",
    })
    assert replay.status_code == 400
    assert db_session.query(AuditLog).filter_by(action="auth.password_reset_completed").count() == 1


def test_reset_link_expiry_and_mail_failure_do_not_expose_account_state(db_session, monkeypatch):
    from app.api import routes

    user = add_user(db_session, "mail-error@example.edu")
    from app.core.auth_support import token_digest, utc_now

    expired_token = "x" * 40
    db_session.add(AuthToken(
        user_id=user.id,
        token_hash=token_digest(expired_token),
        purpose="password_reset",
        expires_at=utc_now() - timedelta(minutes=1),
    ))
    db_session.commit()
    assert client.post("/auth/password-reset/confirm", json={
        "token": expired_token,
        "new_password": STRONG_PASSWORD,
    }).status_code == 400

    settings = get_settings().model_copy(update={
        "smtp_host": "smtp.campus.example",
        "smtp_from_email": "no-reply@campus.example",
    })
    monkeypatch.setattr(routes, "get_settings", lambda: settings)
    monkeypatch.setattr(routes, "send_password_reset_email", lambda *_args: (_ for _ in ()).throw(OSError("smtp unavailable")))
    response = client.post("/auth/password-reset/request", json={"email": user.email})
    assert response.status_code == 202
    latest = db_session.query(AuthToken).filter_by(user_id=user.id, purpose="password_reset").order_by(AuthToken.created_at.desc()).first()
    assert latest.revoked_at is not None
    assert "mail-error@example.edu" not in response.text


def test_per_ip_login_limiter_returns_retry_after(db_session, monkeypatch):
    from app.api import routes

    add_user(db_session)
    settings = get_settings().model_copy(update={"auth_login_failures_per_window": 3, "auth_login_window_seconds": 60})
    monkeypatch.setattr(routes, "get_settings", lambda: settings)
    assert [login(password="invalid-password").status_code for _ in range(3)] == [401, 401, 401]
    blocked = login(password="invalid-password")
    assert blocked.status_code == 429
    assert blocked.headers["retry-after"]


def test_login_limiter_also_limits_failures_per_account_across_ips(db_session, monkeypatch):
    from app.api import routes

    user = add_user(db_session)
    settings = get_settings().model_copy(update={
        "auth_login_failures_per_window": 3,
        "auth_login_window_seconds": 60,
    })
    monkeypatch.setattr(routes, "get_settings", lambda: settings)
    monkeypatch.setattr(
        auth_limiter,
        "client_key",
        lambda request: request.headers["x-test-client"],
    )

    for index in range(3):
        response = client.post(
            "/auth/login",
            json={"email": user.email, "password": "incorrect-password"},
            headers={"x-test-client": f"client-{index}"},
        )
        assert response.status_code == 401

    blocked = client.post(
        "/auth/login",
        json={"email": user.email, "password": "incorrect-password"},
        headers={"x-test-client": "another-client"},
    )
    assert blocked.status_code == 429
    assert blocked.headers["retry-after"]


def test_public_registration_is_rate_limited(db_session, monkeypatch):
    from app.api import routes

    department = Department(code="SEC", name="Security Department")
    semester = Semester(academic_year="2026-2027", number=1)
    db_session.add_all([department, semester])
    db_session.commit()
    settings = get_settings().model_copy(update={
        "auth_registration_requests_per_window": 2,
        "auth_registration_window_seconds": 300,
    })
    monkeypatch.setattr(routes, "get_settings", lambda: settings)

    for index in range(2):
        response = client.post("/auth/register", json={
            "email": f"new-student-{index}@example.edu",
            "password": STRONG_PASSWORD,
            "roll_number": f"SEC-{index}",
            "department_id": str(department.id),
            "semester_id": str(semester.id),
            "admission_year": 2026,
        })
        assert response.status_code == 202

    limited = client.post("/auth/register", json={
        "email": "new-student-3@example.edu",
        "password": STRONG_PASSWORD,
        "roll_number": "SEC-3",
        "department_id": str(department.id),
        "semester_id": str(semester.id),
        "admission_year": 2026,
    })
    assert limited.status_code == 429
    assert limited.headers["retry-after"]
    assert db_session.query(User).filter(User.email.like("new-student-%@example.edu")).count() == 2


def test_reset_request_rate_limit_is_independent_of_account_existence(monkeypatch):
    from app.api import routes

    settings = get_settings().model_copy(update={
        "auth_password_reset_requests_per_window": 2,
        "auth_password_reset_window_seconds": 300,
    })
    monkeypatch.setattr(routes, "get_settings", lambda: settings)
    assert client.post("/auth/password-reset/request", json={"email": "missing1@example.edu"}).status_code == 202
    assert client.post("/auth/password-reset/request", json={"email": "missing2@example.edu"}).status_code == 202
    limited = client.post("/auth/password-reset/request", json={"email": "missing3@example.edu"})
    assert limited.status_code == 429
    assert limited.headers["retry-after"]


def test_admin_audit_view_is_role_restricted_and_redacts_secret_fields(db_session):
    admin = add_user(db_session)
    student = add_user(db_session, "student@example.edu", UserRole.STUDENT)
    db_session.add(AuditLog(
        actor_user_id=admin.id,
        action="auth.test",
        entity_type="user",
        entity_id=student.id,
        changes={"password_hash": "must-not-leak", "result": "success"},
    ))
    db_session.commit()
    admin_token = login().json()["access_token"]
    student_token = login(student.email).json()["access_token"]
    response = client.get("/admin/audit-logs?action=auth.test", headers=auth_headers(admin_token))
    assert response.status_code == 200
    assert response.json()["total"] == 1
    assert response.json()["items"][0]["changes"] == {"result": "success"}
    assert client.get("/admin/audit-logs", headers=auth_headers(student_token)).status_code == 403


def test_security_headers_and_request_size_limit_are_applied():
    health = client.get("/health")
    assert health.headers["x-content-type-options"] == "nosniff"
    assert health.headers["x-frame-options"] == "DENY"
    assert health.headers["referrer-policy"] == "no-referrer"
    large = client.post("/auth/password-reset/request", content=b"x" * (1_048_577))
    assert large.status_code == 413
