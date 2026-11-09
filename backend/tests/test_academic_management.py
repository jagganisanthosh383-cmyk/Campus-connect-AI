from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from app.core.config import get_settings
from app.core.auth_support import token_digest
from app.core.security import create_access_token
from app.main import app
from app.models.entities import AuthToken, Enrollment, StudentProfile, User, UserRole

client = TestClient(app)
EMPTY_ID = "00000000-0000-0000-0000-000000000000"


def _headers_for(db_session, role: UserRole, email: str) -> dict[str, str]:
    user = User(email=email, password_hash="test-only", role=role, is_active=True)
    db_session.add(user)
    db_session.commit()
    token_id = uuid4()
    token, expires_in = create_access_token(user.id, get_settings(), token_id=token_id)
    db_session.add(AuthToken(
        user_id=user.id,
        token_hash=token_digest(str(token_id)),
        purpose="access",
        expires_at=datetime.now(timezone.utc) + timedelta(seconds=expires_in),
    ))
    db_session.commit()
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def admin_headers(db_session):
    return _headers_for(db_session, UserRole.ADMIN, "academic-admin@example.com")


@pytest.fixture
def student_headers(db_session):
    return _headers_for(db_session, UserRole.STUDENT, "academic-student@example.com")


def _create_department(headers, code="CS", name="Computer Science"):
    return client.post("/admin/departments", headers=headers, json={"code": code, "name": name})


def _create_semester(headers, number=1):
    return client.post(
        "/admin/semesters",
        headers=headers,
        json={"academic_year": "2026-2027", "number": number},
    )


def _create_subject(headers, department_id, semester_id):
    return client.post(
        "/admin/subjects",
        headers=headers,
        json={
            "code": "CS101",
            "name": "Introduction to Computing",
            "department_id": department_id,
            "semester_id": semester_id,
            "credits": 3,
        },
    )


def test_admin_can_create_list_update_and_delete_academic_records(admin_headers):
    department_response = _create_department(admin_headers)
    assert department_response.status_code == 201
    department = department_response.json()
    assert department["code"] == "CS"
    assert department["name"] == "Computer Science"
    assert department["id"] in [
        item["id"] for item in client.get("/admin/departments", headers=admin_headers).json()
    ]

    updated_department = client.patch(
        f"/admin/departments/{department['id']}",
        headers=admin_headers,
        json={"name": "Computing"},
    )
    assert updated_department.status_code == 200
    assert updated_department.json()["name"] == "Computing"

    semester_response = _create_semester(admin_headers)
    assert semester_response.status_code == 201
    semester = semester_response.json()
    assert semester["academic_year"] == "2026-2027"
    assert semester["id"] in [
        item["id"] for item in client.get("/admin/semesters", headers=admin_headers).json()
    ]
    updated_semester = client.patch(
        f"/admin/semesters/{semester['id']}",
        headers=admin_headers,
        json={"starts_on": "2026-08-01", "ends_on": "2026-12-20"},
    )
    assert updated_semester.status_code == 200
    assert updated_semester.json()["starts_on"] == "2026-08-01"

    subject_response = _create_subject(admin_headers, department["id"], semester["id"])
    assert subject_response.status_code == 201
    subject = subject_response.json()
    assert subject["department_id"] == department["id"]
    assert subject["semester_id"] == semester["id"]
    assert subject["id"] in [
        item["id"] for item in client.get("/admin/subjects", headers=admin_headers).json()
    ]
    updated_subject = client.patch(
        f"/admin/subjects/{subject['id']}",
        headers=admin_headers,
        json={"name": "Computing Fundamentals"},
    )
    assert updated_subject.status_code == 200
    assert updated_subject.json()["name"] == "Computing Fundamentals"

    assert client.delete(f"/admin/subjects/{subject['id']}", headers=admin_headers).status_code == 204
    assert client.delete(f"/admin/semesters/{semester['id']}", headers=admin_headers).status_code == 204
    assert client.delete(f"/admin/departments/{department['id']}", headers=admin_headers).status_code == 204


def test_academic_management_validates_fields_and_unique_constraints(admin_headers):
    department = _create_department(admin_headers).json()
    duplicate_department = _create_department(admin_headers, code="cs", name="Another Department")
    assert duplicate_department.status_code == 409
    invalid_department = _create_department(admin_headers, code="bad code", name="Invalid")
    assert invalid_department.status_code == 422
    assert client.patch(
        f"/admin/departments/{department['id']}", headers=admin_headers, json={}
    ).status_code == 422

    semester = _create_semester(admin_headers).json()
    assert _create_semester(admin_headers).status_code == 409
    invalid_year = client.post(
        "/admin/semesters",
        headers=admin_headers,
        json={"academic_year": "2026-2028", "number": 2},
    )
    assert invalid_year.status_code == 422
    invalid_dates = client.post(
        "/admin/semesters",
        headers=admin_headers,
        json={"academic_year": "2027-2028", "number": 1, "starts_on": "2027-12-01", "ends_on": "2027-01-01"},
    )
    assert invalid_dates.status_code == 422
    assert client.patch(
        f"/admin/semesters/{semester['id']}", headers=admin_headers, json={"number": None}
    ).status_code == 422

    invalid_subject = _create_subject(admin_headers, EMPTY_ID, semester["id"])
    assert invalid_subject.status_code == 422
    valid_subject = _create_subject(admin_headers, department["id"], semester["id"]).json()
    assert client.patch(
        f"/admin/subjects/{valid_subject['id']}", headers=admin_headers, json={}
    ).status_code == 422


def test_deletes_reject_records_with_dependent_academic_data(admin_headers, db_session):
    department = _create_department(admin_headers).json()
    semester = _create_semester(admin_headers).json()
    subject = _create_subject(admin_headers, department["id"], semester["id"]).json()

    student = User(
        email="dependent-student@example.com",
        password_hash="test-only",
        role=UserRole.STUDENT,
        is_active=True,
    )
    db_session.add(student)
    db_session.flush()
    profile = StudentProfile(
        user_id=student.id,
        roll_number="DEPENDENT-1",
        department_id=UUID(department["id"]),
        semester_id=UUID(semester["id"]),
        admission_year=2026,
    )
    db_session.add(profile)
    db_session.flush()
    enrollment = Enrollment(
        student_id=profile.id,
        subject_id=UUID(subject["id"]),
        active_key="dependent-student-subject",
    )
    db_session.add(enrollment)
    db_session.commit()

    blocked_department = client.delete(
        f"/admin/departments/{department['id']}", headers=admin_headers
    )
    assert blocked_department.status_code == 409
    assert "cannot be deleted" in blocked_department.json()["detail"]

    blocked_semester = client.delete(f"/admin/semesters/{semester['id']}", headers=admin_headers)
    assert blocked_semester.status_code == 409
    assert "cannot be deleted" in blocked_semester.json()["detail"]

    blocked_subject = client.delete(f"/admin/subjects/{subject['id']}", headers=admin_headers)
    assert blocked_subject.status_code == 409
    assert "cannot be deleted" in blocked_subject.json()["detail"]
    assert db_session.get(Enrollment, enrollment.id) is not None


@pytest.mark.parametrize(
    ("method", "path", "payload"),
    [
        ("get", "/admin/departments", None),
        ("post", "/admin/departments", {"code": "CS", "name": "Computer Science"}),
        ("patch", f"/admin/departments/{EMPTY_ID}", {"name": "Computing"}),
        ("delete", f"/admin/departments/{EMPTY_ID}", None),
        ("get", "/admin/semesters", None),
        ("post", "/admin/semesters", {"academic_year": "2026-2027", "number": 1}),
        ("patch", f"/admin/semesters/{EMPTY_ID}", {"number": 2}),
        ("delete", f"/admin/semesters/{EMPTY_ID}", None),
        ("get", "/admin/subjects", None),
        (
            "post",
            "/admin/subjects",
            {
                "code": "CS101",
                "name": "Computing",
                "department_id": EMPTY_ID,
                "semester_id": EMPTY_ID,
                "credits": 3,
            },
        ),
        ("patch", f"/admin/subjects/{EMPTY_ID}", {"name": "Computing"}),
        ("delete", f"/admin/subjects/{EMPTY_ID}", None),
    ],
)
def test_all_academic_management_endpoints_require_an_admin(
    method, path, payload, student_headers
):
    request_options = {"json": payload} if payload is not None else {}
    assert client.request(method, path, **request_options).status_code == 401
    assert client.request(
        method, path, headers=student_headers, **request_options
    ).status_code == 403
