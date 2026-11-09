import pytest
from fastapi.testclient import TestClient

from app.core.config import get_settings
from app.core.auth_support import token_digest
from app.core.security import create_access_token, verify_password
from app.main import app
from app.models.entities import AuthToken, Department, Semester, StudentProfile, User, UserRole
from datetime import datetime, timedelta, timezone
from uuid import uuid4

client = TestClient(app)
EMPTY_ID = "00000000-0000-0000-0000-000000000000"
INITIAL_PASSWORD = "Secure-student-password-2026!"


def _headers(db, user: User) -> dict[str, str]:
    token_id = uuid4()
    token, expires_in = create_access_token(user.id, get_settings(), token_id=token_id)
    db.add(AuthToken(user_id=user.id, token_hash=token_digest(str(token_id)), purpose="access", expires_at=datetime.now(timezone.utc) + timedelta(seconds=expires_in)))
    db.commit()
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def student_context(db_session):
    admin = User(
        email="student-admin@example.com",
        password_hash="not-used-in-this-test",
        role=UserRole.ADMIN,
        is_active=True,
    )
    non_admin = User(
        email="student-faculty@example.com",
        password_hash="not-used-in-this-test",
        role=UserRole.FACULTY,
        is_active=True,
    )
    department = Department(code="CSE", name="Computer Science")
    semester = Semester(academic_year="2026-2027", number=1)
    db_session.add_all([admin, non_admin, department, semester])
    db_session.commit()
    return {
        "admin_headers": _headers(db_session, admin),
        "non_admin_headers": _headers(db_session, non_admin),
        "department_id": str(department.id),
        "semester_id": str(semester.id),
    }


def _student_payload(student_context, **overrides):
    payload = {
        "name": "Avery Student",
        "email": "avery.student@example.com",
        "password": INITIAL_PASSWORD,
        "hall_ticket_number": "HT-2026-001",
        "phone_number": "+1 (555) 123-4567",
        "department_id": student_context["department_id"],
        "semester_id": student_context["semester_id"],
        "admission_year": 2026,
    }
    payload.update(overrides)
    return payload


def test_admin_creates_student_with_secure_login_and_profile(student_context, db_session):
    response = client.post(
        "/admin/students",
        headers=student_context["admin_headers"],
        json=_student_payload(student_context),
    )

    assert response.status_code == 201
    created = response.json()
    assert created["name"] == "Avery Student"
    assert created["email"] == "avery.student@example.com"
    assert created["hall_ticket_number"] == "HT-2026-001"
    assert created["phone_number"] == "+1 (555) 123-4567"
    assert created["department_id"] == student_context["department_id"]
    assert created["semester_id"] == student_context["semester_id"]
    assert created["is_active"] is True
    assert created["must_change_password"] is True
    assert "password" not in created
    assert "password_hash" not in created

    user = db_session.query(User).filter_by(email="avery.student@example.com").one()
    profile = db_session.query(StudentProfile).filter_by(user_id=user.id).one()
    assert user.role == UserRole.STUDENT
    assert user.is_active is True
    assert verify_password(INITIAL_PASSWORD, user.password_hash)
    assert profile.name == "Avery Student"
    assert profile.roll_number == "HT-2026-001"
    assert profile.phone_number == "+1 (555) 123-4567"

    login = client.post(
        "/auth/login",
        json={"email": "avery.student@example.com", "password": INITIAL_PASSWORD},
    )
    assert login.status_code == 200
    login_headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    me = client.get("/auth/me", headers=login_headers)
    assert me.status_code == 200 and me.json()["must_change_password"] is True
    assert client.get("/students/me", headers=login_headers).status_code == 403
    changed = client.post("/auth/change-password", headers=login_headers, json={
        "current_password": INITIAL_PASSWORD,
        "new_password": "Changed-student-password-2027!",
    })
    assert changed.status_code == 200
    profile_response = client.get(
        "/students/me",
        headers={"Authorization": f"Bearer {changed.json()['access_token']}"},
    )
    assert profile_response.status_code == 200
    assert profile_response.json()["roll_number"] == "HT-2026-001"
    assert profile_response.json()["name"] == "Avery Student"
    assert profile_response.json()["email"] == "avery.student@example.com"
    assert profile_response.json()["department_name"] == "Computer Science"
    assert profile_response.json()["department_code"] == "CSE"
    assert profile_response.json()["semester_number"] == 1


def test_admin_can_search_and_paginate_student_records(student_context):
    for index, (name, email, hall_ticket) in enumerate(
        [
            ("Alpha Student", "alpha@example.com", "HT-001"),
            ("Beta Student", "beta@example.com", "HT-002"),
            ("Gamma Student", "gamma@example.com", "HT-003"),
        ]
    ):
        response = client.post(
            "/admin/students",
            headers=student_context["admin_headers"],
            json=_student_payload(
                student_context,
                name=name,
                email=email,
                hall_ticket_number=hall_ticket,
                phone_number=f"+1 555 123 45{index:02d}",
            ),
        )
        assert response.status_code == 201

    first_page = client.get(
        "/admin/students?page=1&page_size=2",
        headers=student_context["admin_headers"],
    )
    assert first_page.status_code == 200
    assert first_page.json()["total"] == 3
    assert first_page.json()["page"] == 1
    assert first_page.json()["page_size"] == 2
    assert len(first_page.json()["items"]) == 2

    second_page = client.get(
        "/admin/students?page=2&page_size=2",
        headers=student_context["admin_headers"],
    )
    assert second_page.status_code == 200
    assert [item["name"] for item in second_page.json()["items"]] == ["Gamma Student"]

    search = client.get(
        "/admin/students?search=beta%40example.com",
        headers=student_context["admin_headers"],
    )
    assert search.status_code == 200
    assert search.json()["total"] == 1
    assert search.json()["items"][0]["hall_ticket_number"] == "HT-002"


def test_admin_edits_student_profile_and_deactivates_then_reactivates_account(student_context):
    created = client.post(
        "/admin/students",
        headers=student_context["admin_headers"],
        json=_student_payload(student_context),
    ).json()
    user_id = created["user_id"]
    prior_session = client.post("/auth/login", json={
        "email": "avery.student@example.com", "password": INITIAL_PASSWORD,
    }).json()["access_token"]

    updated = client.patch(
        f"/admin/students/{user_id}",
        headers=student_context["admin_headers"],
        json={
            "name": "Avery Updated",
            "email": "avery.updated@example.com",
            "hall_ticket_number": "HT-2026-010",
            "phone_number": None,
            "admission_year": 2025,
            "is_active": False,
        },
    )
    assert updated.status_code == 200
    assert updated.json()["name"] == "Avery Updated"
    assert updated.json()["email"] == "avery.updated@example.com"
    assert updated.json()["hall_ticket_number"] == "HT-2026-010"
    assert updated.json()["phone_number"] is None
    assert updated.json()["admission_year"] == 2025
    assert updated.json()["is_active"] is False
    assert client.post(
        "/auth/login",
        json={"email": "avery.updated@example.com", "password": INITIAL_PASSWORD},
    ).status_code == 401

    activated = client.patch(
        f"/admin/students/{user_id}",
        headers=student_context["admin_headers"],
        json={"is_active": True},
    )
    assert activated.status_code == 200
    assert activated.json()["is_active"] is True
    assert client.get("/auth/me", headers={"Authorization": f"Bearer {prior_session}"}).status_code == 401
    assert client.post(
        "/auth/login",
        json={"email": "avery.updated@example.com", "password": INITIAL_PASSWORD},
    ).status_code == 200


def test_duplicate_email_and_hall_ticket_numbers_are_rejected(student_context):
    first = client.post(
        "/admin/students",
        headers=student_context["admin_headers"],
        json=_student_payload(student_context),
    )
    assert first.status_code == 201

    duplicate_email = client.post(
        "/admin/students",
        headers=student_context["admin_headers"],
        json=_student_payload(student_context, hall_ticket_number="HT-UNIQUE-2"),
    )
    assert duplicate_email.status_code == 409

    duplicate_hall_ticket = client.post(
        "/admin/students",
        headers=student_context["admin_headers"],
        json=_student_payload(student_context, email="different@example.com"),
    )
    assert duplicate_hall_ticket.status_code == 409


def test_student_update_rejects_duplicate_identifiers_and_invalid_references(student_context):
    first = client.post(
        "/admin/students",
        headers=student_context["admin_headers"],
        json=_student_payload(student_context),
    ).json()
    second = client.post(
        "/admin/students",
        headers=student_context["admin_headers"],
        json=_student_payload(
            student_context,
            email="second@example.com",
            hall_ticket_number="HT-SECOND",
        ),
    ).json()

    duplicate_email = client.patch(
        f"/admin/students/{second['user_id']}",
        headers=student_context["admin_headers"],
        json={"email": first["email"]},
    )
    assert duplicate_email.status_code == 409
    duplicate_hall_ticket = client.patch(
        f"/admin/students/{second['user_id']}",
        headers=student_context["admin_headers"],
        json={"hall_ticket_number": first["hall_ticket_number"]},
    )
    assert duplicate_hall_ticket.status_code == 409
    invalid_department = client.patch(
        f"/admin/students/{second['user_id']}",
        headers=student_context["admin_headers"],
        json={"department_id": EMPTY_ID},
    )
    assert invalid_department.status_code == 422
    invalid_update = client.patch(
        f"/admin/students/{second['user_id']}",
        headers=student_context["admin_headers"],
        json={"name": None},
    )
    assert invalid_update.status_code == 422


@pytest.mark.parametrize(
    ("method", "path", "payload"),
    [
        ("get", "/admin/students", None),
        (
            "post",
            "/admin/students",
            {
                "name": "Student",
                "email": "student@example.com",
                "password": INITIAL_PASSWORD,
                "hall_ticket_number": "HT-000",
                "department_id": EMPTY_ID,
                "semester_id": EMPTY_ID,
                "admission_year": 2026,
            },
        ),
        ("patch", f"/admin/students/{EMPTY_ID}", {"is_active": False}),
    ],
)
def test_student_management_requires_admin(method, path, payload, student_context):
    options = {"json": payload} if payload is not None else {}
    assert client.request(method, path, **options).status_code == 401
    assert client.request(
        method,
        path,
        headers=student_context["non_admin_headers"],
        **options,
    ).status_code == 403


def test_student_list_rejects_invalid_pagination_and_unknown_accounts(student_context):
    headers = student_context["admin_headers"]
    assert client.get("/admin/students?page=0", headers=headers).status_code == 422
    assert client.get("/admin/students?page_size=101", headers=headers).status_code == 422
    assert client.patch(
        f"/admin/students/{EMPTY_ID}", headers=headers, json={"is_active": False}
    ).status_code == 404
