from datetime import date, datetime, time, timedelta, timezone
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from app.core.config import get_settings
from app.core.auth_support import token_digest
from app.core.security import create_access_token, verify_password
from app.main import app
from app.models.entities import (
    AttendanceSession,
    AuditLog,
    AuthToken,
    ClassTimetableEntry,
    Department,
    FacultyAssignment,
    FacultyProfile,
    Semester,
    Subject,
    User,
    UserRole,
)

client = TestClient(app)
EMPTY_ID = "00000000-0000-0000-0000-000000000000"
INITIAL_PASSWORD = "Faculty-initial-password-2026!"


def _headers(db, user: User) -> dict[str, str]:
    token_id = uuid4()
    token, expires_in = create_access_token(user.id, get_settings(), token_id=token_id)
    db.add(AuthToken(user_id=user.id, token_hash=token_digest(str(token_id)), purpose="access", expires_at=datetime.now(timezone.utc) + timedelta(seconds=expires_in)))
    db.commit()
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def faculty_context(db_session):
    department = Department(code="CSE", name="Computer Science")
    second_department = Department(code="ECE", name="Electrical Engineering")
    semester = Semester(academic_year="2026-2027", number=1)
    db_session.add_all([department, second_department, semester])
    db_session.flush()

    admin = User(
        email="faculty-admin@example.com",
        password_hash="not-used-in-this-test",
        role=UserRole.ADMIN,
        is_active=True,
    )
    non_admin = User(
        email="faculty-student@example.com",
        password_hash="not-used-in-this-test",
        role=UserRole.STUDENT,
        is_active=True,
    )
    legacy_faculty = User(
        email="legacy-faculty@example.com",
        password_hash="not-used-in-this-test",
        role=UserRole.FACULTY,
        is_active=True,
    )
    db_session.add_all([admin, non_admin, legacy_faculty])
    db_session.flush()

    legacy_profile = FacultyProfile(
        user_id=legacy_faculty.id,
        employee_number="FAC-EXISTING",
        department_id=department.id,
    )
    first_subject = Subject(
        code="CS101",
        name="Programming",
        department_id=department.id,
        semester_id=semester.id,
        credits=3,
    )
    second_subject = Subject(
        code="CS102",
        name="Data Structures",
        department_id=department.id,
        semester_id=semester.id,
        credits=3,
    )
    other_subject = Subject(
        code="EC101",
        name="Circuits",
        department_id=second_department.id,
        semester_id=semester.id,
        credits=3,
    )
    db_session.add_all([legacy_profile, first_subject, second_subject, other_subject])
    db_session.commit()
    return {
        "admin_headers": _headers(db_session, admin),
        "student_headers": _headers(db_session, non_admin),
        "faculty_headers": _headers(db_session, legacy_faculty),
        "legacy_user_id": str(legacy_faculty.id),
        "department_id": str(department.id),
        "second_department_id": str(second_department.id),
        "semester_id": str(semester.id),
        "first_subject_id": str(first_subject.id),
        "second_subject_id": str(second_subject.id),
        "other_subject_id": str(other_subject.id),
    }


def _payload(faculty_context, **overrides):
    payload = {
        "name": "Morgan Faculty",
        "email": "morgan.faculty@example.com",
        "password": INITIAL_PASSWORD,
        "employee_number": "FAC-NEW-001",
        "phone_number": "+1 (555) 123-4567",
        "department_id": faculty_context["department_id"],
        "subject_ids": [
            faculty_context["first_subject_id"],
            faculty_context["second_subject_id"],
        ],
    }
    payload.update(overrides)
    return payload


def _create_faculty(faculty_context, **overrides):
    return client.post(
        "/admin/faculty",
        headers=faculty_context["admin_headers"],
        json=_payload(faculty_context, **overrides),
    )


def test_admin_creates_faculty_with_secure_login_and_multiple_subjects(faculty_context, db_session):
    response = _create_faculty(faculty_context)

    assert response.status_code == 201
    created = response.json()
    assert created["name"] == "Morgan Faculty"
    assert created["email"] == "morgan.faculty@example.com"
    assert created["employee_number"] == "FAC-NEW-001"
    assert created["phone_number"] == "+1 (555) 123-4567"
    assert created["department_id"] == faculty_context["department_id"]
    assert set(created["subject_ids"]) == {
        faculty_context["first_subject_id"],
        faculty_context["second_subject_id"],
    }
    assert created["is_active"] is True
    assert created["must_change_password"] is True
    assert "password" not in created
    assert "password_hash" not in created

    user = db_session.query(User).filter_by(email="morgan.faculty@example.com").one()
    profile = db_session.query(FacultyProfile).filter_by(user_id=user.id).one()
    assert user.role == UserRole.FACULTY
    assert user.is_active is True
    assert verify_password(INITIAL_PASSWORD, user.password_hash)
    assert profile.name == "Morgan Faculty"
    assert profile.phone_number == "+1 (555) 123-4567"
    assert db_session.query(FacultyAssignment).filter_by(faculty_id=profile.id).count() == 2
    assert db_session.query(AuditLog).filter_by(action="faculty.created").count() == 1

    login = client.post(
        "/auth/login",
        json={"email": "morgan.faculty@example.com", "password": INITIAL_PASSWORD},
    )
    assert login.status_code == 200
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    assert client.get("/faculty/profile", headers=headers).status_code == 403
    changed = client.post("/auth/change-password", headers=headers, json={
        "current_password": INITIAL_PASSWORD,
        "new_password": "Changed-faculty-password-2027!",
    })
    assert changed.status_code == 200
    headers = {"Authorization": f"Bearer {changed.json()['access_token']}"}
    own_profile = client.get("/faculty/profile", headers=headers)
    assert own_profile.status_code == 200
    assert own_profile.json()["name"] == "Morgan Faculty"
    assert own_profile.json()["employee_number"] == "FAC-NEW-001"
    assert "password_hash" not in own_profile.json()
    assert [item["code"] for item in client.get("/faculty/subjects", headers=headers).json()] == [
        "CS101",
        "CS102",
    ]


def test_admin_can_search_and_paginate_faculty(faculty_context):
    for number in range(1, 4):
        created = _create_faculty(
            faculty_context,
            name=f"Faculty {number}",
            email=f"faculty{number}@example.com",
            employee_number=f"FAC-{number:03d}",
            phone_number=f"+1 555 000 00{number:02d}",
            subject_ids=[],
        )
        assert created.status_code == 201

    headers = faculty_context["admin_headers"]
    first_page = client.get("/admin/faculty?page=1&page_size=2", headers=headers)
    assert first_page.status_code == 200
    assert first_page.json()["total"] == 4
    assert first_page.json()["page"] == 1
    assert first_page.json()["page_size"] == 2
    assert [item["employee_number"] for item in first_page.json()["items"]] == [
        "FAC-001",
        "FAC-002",
    ]

    second_page = client.get("/admin/faculty?page=2&page_size=2", headers=headers)
    assert [item["employee_number"] for item in second_page.json()["items"]] == [
        "FAC-003",
        "FAC-EXISTING",
    ]
    search = client.get("/admin/faculty?search=faculty2%40example.com", headers=headers)
    assert search.status_code == 200
    assert search.json()["total"] == 1
    assert search.json()["items"][0]["name"] == "Faculty 2"


def test_admin_edits_faculty_and_deactivates_then_reactivates(faculty_context):
    created = _create_faculty(faculty_context).json()
    path = f"/admin/faculty/{created['user_id']}"
    updated = client.patch(
        path,
        headers=faculty_context["admin_headers"],
        json={
            "name": "Morgan Updated",
            "email": "morgan.updated@example.com",
            "employee_number": "FAC-UPDATED",
            "phone_number": None,
            "subject_ids": [faculty_context["second_subject_id"]],
        },
    )
    assert updated.status_code == 200
    assert updated.json()["name"] == "Morgan Updated"
    assert updated.json()["email"] == "morgan.updated@example.com"
    assert updated.json()["employee_number"] == "FAC-UPDATED"
    assert updated.json()["phone_number"] is None
    assert updated.json()["subject_ids"] == [faculty_context["second_subject_id"]]
    prior_session = client.post("/auth/login", json={
        "email": "morgan.updated@example.com", "password": INITIAL_PASSWORD,
    }).json()["access_token"]

    deactivated = client.patch(
        path,
        headers=faculty_context["admin_headers"],
        json={"is_active": False},
    )
    assert deactivated.status_code == 200
    assert deactivated.json()["is_active"] is False
    assert client.post(
        "/auth/login",
        json={"email": "morgan.updated@example.com", "password": INITIAL_PASSWORD},
    ).status_code == 401

    activated = client.patch(
        path,
        headers=faculty_context["admin_headers"],
        json={"is_active": True},
    )
    assert activated.status_code == 200
    assert activated.json()["is_active"] is True
    assert client.get("/auth/me", headers={"Authorization": f"Bearer {prior_session}"}).status_code == 401
    assert client.post(
        "/auth/login",
        json={"email": "morgan.updated@example.com", "password": INITIAL_PASSWORD},
    ).status_code == 200


@pytest.mark.parametrize(
    ("duplicate_field", "duplicate_value"),
    [
        ("email", "legacy-faculty@example.com"),
        ("employee_number", "FAC-EXISTING"),
    ],
)
def test_faculty_creation_rejects_duplicate_email_and_employee_id(
    faculty_context, duplicate_field, duplicate_value
):
    response = _create_faculty(faculty_context, **{duplicate_field: duplicate_value})
    assert response.status_code == 409
    assert "already in use" in response.json()["detail"]


def test_faculty_update_rejects_duplicate_email_and_employee_id(faculty_context):
    first = _create_faculty(faculty_context).json()
    second = _create_faculty(
        faculty_context,
        email="another.faculty@example.com",
        employee_number="FAC-NEW-002",
        subject_ids=[],
    ).json()
    path = f"/admin/faculty/{second['user_id']}"
    duplicate_email = client.patch(
        path,
        headers=faculty_context["admin_headers"],
        json={"email": first["email"]},
    )
    duplicate_employee = client.patch(
        path,
        headers=faculty_context["admin_headers"],
        json={"employee_number": first["employee_number"]},
    )
    assert duplicate_email.status_code == 409
    assert duplicate_employee.status_code == 409


def test_faculty_validation_rejects_invalid_references_and_payloads(faculty_context):
    headers = faculty_context["admin_headers"]
    assert _create_faculty(faculty_context, department_id=EMPTY_ID).status_code == 422
    assert _create_faculty(faculty_context, subject_ids=[EMPTY_ID]).status_code == 422
    assert _create_faculty(
        faculty_context,
        subject_ids=[faculty_context["first_subject_id"]] * 2,
    ).status_code == 422
    assert _create_faculty(faculty_context, name=" ").status_code == 422
    assert client.patch(
        f"/admin/faculty/{faculty_context['legacy_user_id']}",
        headers=headers,
        json={},
    ).status_code == 422
    assert client.patch(
        f"/admin/faculty/{faculty_context['legacy_user_id']}",
        headers=headers,
        json={"name": None},
    ).status_code == 422
    assert client.get("/admin/faculty?page=0", headers=headers).status_code == 422
    assert client.get("/admin/faculty?page_size=101", headers=headers).status_code == 422


def test_assignment_removal_is_rejected_when_timetable_depends_on_it(
    faculty_context, db_session
):
    created = _create_faculty(
        faculty_context,
        subject_ids=[faculty_context["first_subject_id"]],
    ).json()
    profile = db_session.query(FacultyProfile).filter_by(user_id=UUID(created["user_id"])).one()
    subject_id = UUID(faculty_context["first_subject_id"])
    entry = ClassTimetableEntry(
        subject_id=subject_id,
        faculty_profile_id=profile.id,
        weekday="monday",
        starts_at=time(9, 0),
        ends_at=time(10, 0),
    )
    session = AttendanceSession(
        subject_id=subject_id,
        recorded_by_id=profile.id,
        held_on=date(2026, 9, 1),
    )
    db_session.add_all([entry, session])
    db_session.commit()
    timetable_id = entry.id
    session_id = session.id

    response = client.patch(
        f"/admin/faculty/{created['user_id']}",
        headers=faculty_context["admin_headers"],
        json={"subject_ids": []},
    )
    assert response.status_code == 409
    assert "timetable entries depend on it" in response.json()["detail"]
    db_session.expire_all()
    assert db_session.get(ClassTimetableEntry, timetable_id) is not None
    assert db_session.get(AttendanceSession, session_id) is not None
    assert db_session.query(FacultyAssignment).filter_by(
        faculty_id=profile.id, subject_id=subject_id
    ).count() == 1


@pytest.mark.parametrize(
    ("method", "path", "payload"),
    [
        ("get", "/admin/faculty", None),
        (
            "post",
            "/admin/faculty",
            {
                "name": "Blocked Faculty",
                "email": "blocked@example.com",
                "password": INITIAL_PASSWORD,
                "employee_number": "FAC-BLOCKED",
                "department_id": EMPTY_ID,
            },
        ),
        ("patch", f"/admin/faculty/{EMPTY_ID}", {"is_active": False}),
    ],
)
def test_faculty_management_and_dashboard_enforce_roles(
    faculty_context, method, path, payload
):
    options = {"json": payload} if payload is not None else {}
    assert client.request(method, path, **options).status_code == 401
    assert client.request(
        method,
        path,
        headers=faculty_context["student_headers"],
        **options,
    ).status_code == 403
    assert client.request(
        method,
        path,
        headers=faculty_context["faculty_headers"],
        **options,
    ).status_code == 403


def test_faculty_profile_is_available_only_to_authenticated_faculty(faculty_context):
    assert client.get("/faculty/profile").status_code == 401
    assert client.get(
        "/faculty/profile", headers=faculty_context["student_headers"]
    ).status_code == 403
    assert client.get(
        "/faculty/profile", headers=faculty_context["admin_headers"]
    ).status_code == 403
    assert client.get(
        "/faculty/profile", headers=faculty_context["faculty_headers"]
    ).status_code == 200


def test_existing_faculty_profile_remains_available_without_new_optional_values(faculty_context):
    listed = client.get("/admin/faculty", headers=faculty_context["admin_headers"])
    assert listed.status_code == 200
    legacy = next(
        item for item in listed.json()["items"]
        if item["user_id"] == faculty_context["legacy_user_id"]
    )
    assert legacy["name"] is None
    assert legacy["phone_number"] is None
    assert legacy["employee_number"] == "FAC-EXISTING"

    own_profile = client.get(
        "/faculty/profile", headers=faculty_context["faculty_headers"]
    )
    assert own_profile.status_code == 200
    assert own_profile.json()["employee_number"] == "FAC-EXISTING"
    assert own_profile.json()["name"] is None
