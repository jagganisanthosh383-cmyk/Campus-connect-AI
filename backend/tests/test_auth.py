from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.core.security import hash_password, verify_password
from app.main import app
from app.models.entities import (
    AuditLog,
    AttendanceRecord,
    AttendanceSession,
    AttendanceStatus,
    Assessment,
    ClassTimetableEntry,
    Department,
    Enrollment,
    FacultyAssignment,
    FacultyProfile,
    Mark,
    Semester,
    StudentProfile,
    Subject,
    User,
    UserRole,
)
client = TestClient(app)
PASSWORD = "a-test-password-long-enough"


def test_password_hash_is_salted_and_never_stored_as_plaintext():
    password_hash = hash_password(PASSWORD)

    assert password_hash.startswith("pbkdf2_sha256$600000$")
    assert password_hash != PASSWORD
    assert verify_password(PASSWORD, password_hash)
    assert not verify_password("wrong-password", password_hash)


def test_analytics_uses_real_enrollment_records_and_enforces_scope(college_accounts, db_session):
    account = college_accounts
    student_profile_id = account["student_profile_id"]
    subject_id = account["assigned_subject_id"]
    enrollment = db_session.query(Enrollment).filter_by(student_id=student_profile_id, subject_id=subject_id).one()
    enrollment.enrolled_at = datetime.now(timezone.utc) - timedelta(days=100)
    db_session.add(
        Enrollment(
            student_id=student_profile_id,
            subject_id=subject_id,
            active_key=None,
            enrolled_at=datetime.now(timezone.utc) - timedelta(days=250),
            ended_at=datetime.now(timezone.utc) - timedelta(days=120),
        )
    )

    statuses = [AttendanceStatus.PRESENT, AttendanceStatus.ABSENT, AttendanceStatus.PRESENT, AttendanceStatus.EXCUSED, None]
    for offset, status in enumerate(statuses, start=5):
        session = AttendanceSession(
            subject_id=subject_id,
            recorded_by_id=db_session.query(FacultyProfile).filter_by(user_id=account["faculty_id"]).one().id,
            held_on=date.today() - timedelta(days=offset),
        )
        db_session.add(session)
        db_session.flush()
        if status is not None:
            db_session.add(AttendanceRecord(session_id=session.id, student_id=student_profile_id, status=status))

    scores = [80, 60, 40, 20]
    for offset, score in zip((80, 60, 40, 20), scores, strict=True):
        assessment = Assessment(
            subject_id=subject_id,
            title=f"Analytics assessment {offset}",
            assessment_type="quiz",
            assessment_date=date.today() - timedelta(days=offset),
            max_marks=Decimal("100.00"),
            is_published=True,
        )
        db_session.add(assessment)
        db_session.flush()
        db_session.add(Mark(assessment_id=assessment.id, student_id=student_profile_id, score=Decimal(score)))
    db_session.add(
        Assessment(
            subject_id=subject_id,
            title="Pending published assessment",
            assessment_type="quiz",
            assessment_date=date.today() - timedelta(days=10),
            max_marks=Decimal("100.00"),
            is_published=True,
        )
    )
    db_session.add(
        Assessment(
            subject_id=subject_id,
            title="Unpublished assessment is private",
            assessment_type="quiz",
            assessment_date=date.today() - timedelta(days=5),
            max_marks=Decimal("100.00"),
            is_published=False,
        )
    )
    historical_assessment = Assessment(
        subject_id=subject_id,
        title="Completed enrollment assessment",
        assessment_type="quiz",
        assessment_date=date.today() - timedelta(days=200),
        max_marks=Decimal("100.00"),
        is_published=True,
    )
    db_session.add(historical_assessment)
    db_session.flush()
    db_session.add(
        Mark(
            assessment_id=historical_assessment.id,
            student_id=student_profile_id,
            score=Decimal("95.00"),
        )
    )
    db_session.commit()

    student_headers = bearer(access_token("student@example.com"))
    student_response = client.get("/students/analytics", headers=student_headers)
    assert student_response.status_code == 200, student_response.text
    own_analytics = student_response.json()["analytics"]
    assert own_analytics["attendance"]["percentage"] == 66.67
    assert own_analytics["attendance"]["missing_record_count"] == 1
    assert own_analytics["attendance"]["data_status"] == "incomplete"
    assert own_analytics["assessment"]["graded_assessment_count"] == 5
    assert own_analytics["assessment"]["average_percentage"] == 59
    assert own_analytics["assessment"]["pending_assessment_count"] == 1
    assert own_analytics["risk"]["category"] == "high"
    assert own_analytics["trend"]["direction"] == "declining"

    faculty_headers = bearer(access_token("faculty@example.com"))
    faculty_response = client.get(
        "/faculty/analytics", headers=faculty_headers, params={"subject_id": str(subject_id)}
    )
    assert faculty_response.status_code == 200, faculty_response.text
    assert faculty_response.json()["enrolled_student_count"] == 1
    assert [item["roll_number"] for item in faculty_response.json()["students"]] == ["STU-1"]
    unauthorized_subject = client.get(
        "/faculty/analytics",
        headers=faculty_headers,
        params={"subject_id": str(account["unassigned_subject_id"])},
    )
    assert unauthorized_subject.status_code == 404
    assert client.get("/faculty/analytics", headers=student_headers).status_code == 403

    admin_headers = bearer(access_token("admin@example.com"))
    admin_response = client.get(
        "/admin/analytics",
        headers=admin_headers,
        params={
            "department_id": str(account["department_id"]),
            "semester_id": str(account["semester_id"]),
            "academic_year": "2026-2027",
        },
    )
    assert admin_response.status_code == 200, admin_response.text
    report = admin_response.json()
    assert report["active_student_count"] == 2
    assert report["risk_counts"]["high"] == 1
    assert report["risk_counts"]["insufficient"] == 1
    assert report["attention_student_count"] == 1
    assert [item["roll_number"] for item in report["students_requiring_attention"]] == ["STU-1"]
    later_page = client.get(
        "/admin/analytics",
        headers=admin_headers,
        params={"attention_offset": 1, "attention_limit": 1},
    )
    assert later_page.status_code == 200
    assert later_page.json()["attention_student_count"] == 1
    assert later_page.json()["students_requiring_attention_offset"] == 1
    assert later_page.json()["students_requiring_attention"] == []
    assert client.get("/admin/analytics", headers=student_headers).status_code == 403


def test_student_analytics_is_only_the_authenticated_students_record(college_accounts):
    headers = bearer(access_token("student@example.com"))
    response = client.get("/students/analytics", headers=headers)

    assert response.status_code == 200
    assert "student_user_id" not in response.json()
    assert response.json()["analytics"]["risk"]["data_status"] == "insufficient"

    faculty_headers = bearer(access_token("faculty@example.com"))
    admin_headers = bearer(access_token("admin@example.com"))
    assert client.get("/students/analytics", headers=faculty_headers).status_code == 403
    assert client.get("/students/analytics", headers=admin_headers).status_code == 403


def test_admin_analytics_filters_department_semester_and_year(college_accounts):
    headers = bearer(access_token("admin@example.com"))
    account = college_accounts
    response = client.get(
        "/admin/analytics",
        headers=headers,
        params={
            "department_id": str(account["department_id"]),
            "semester_id": str(account["semester_id"]),
            "academic_year": "2099-2100",
        },
    )

    assert response.status_code == 200
    assert response.json()["active_student_count"] == 0
    assert response.json()["risk_counts"] == {"low": 0, "medium": 0, "high": 0, "insufficient": 0}


@pytest.fixture
def college_accounts(db_session: Session):
    db = db_session
    department = Department(code="CSE", name="Computer Science")
    semester = Semester(academic_year="2026-2027", number=1)
    db.add_all([department, semester])
    db.flush()

    admin = User(
        email="admin@example.com",
        password_hash=hash_password(PASSWORD),
        role=UserRole.ADMIN,
    )
    faculty = User(
        email="faculty@example.com",
        password_hash=hash_password(PASSWORD),
        role=UserRole.FACULTY,
    )
    student = User(
        email="student@example.com",
        password_hash=hash_password(PASSWORD),
        role=UserRole.STUDENT,
    )
    other_student = User(
        email="other@example.com",
        password_hash=hash_password(PASSWORD),
        role=UserRole.STUDENT,
    )
    db.add_all([admin, faculty, student, other_student])
    db.flush()

    faculty_profile = FacultyProfile(
        user_id=faculty.id,
        employee_number="FAC-1",
        department_id=department.id,
    )
    student_profile = StudentProfile(
        user_id=student.id,
        roll_number="STU-1",
        department_id=department.id,
        semester_id=semester.id,
        admission_year=2026,
    )
    other_profile = StudentProfile(
        user_id=other_student.id,
        roll_number="STU-2",
        department_id=department.id,
        semester_id=semester.id,
        admission_year=2026,
    )
    assigned_subject = Subject(
        code="CS101",
        name="Programming",
        department_id=department.id,
        semester_id=semester.id,
    )
    unassigned_subject = Subject(
        code="CS102",
        name="Data Structures",
        department_id=department.id,
        semester_id=semester.id,
    )
    db.add_all([faculty_profile, student_profile, other_profile, assigned_subject, unassigned_subject])
    db.flush()
    db.add(FacultyAssignment(faculty_id=faculty_profile.id, subject_id=assigned_subject.id))
    db.add(
        Enrollment(
            student_id=student_profile.id,
            subject_id=assigned_subject.id,
            active_key=f"{student_profile.id}:{assigned_subject.id}",
        )
    )
    db.add(
        Enrollment(
            student_id=other_profile.id,
            subject_id=unassigned_subject.id,
            active_key=f"{other_profile.id}:{unassigned_subject.id}",
        )
    )
    db.commit()

    return {
        "admin_id": admin.id,
        "student_id": student.id,
        "student_profile_id": student_profile.id,
        "other_student_id": other_student.id,
        "other_student_profile_id": other_profile.id,
        "faculty_id": faculty.id,
        "assigned_subject_id": assigned_subject.id,
        "unassigned_subject_id": unassigned_subject.id,
        "department_id": department.id,
        "semester_id": semester.id,
    }


def access_token(email: str) -> str:
    response = client.post("/auth/login", json={"email": email, "password": PASSWORD})
    assert response.status_code == 200
    return response.json()["access_token"]


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def create_attendance_session(subject_id, faculty_token, *, held_on=None, timetable_entry_id=None):
    held_on = held_on or date.today()
    if timetable_entry_id is None:
        faculty_user = client.get("/auth/me", headers=bearer(faculty_token)).json()
        admin_headers = bearer(access_token("admin@example.com"))
        entries = client.get(
            "/admin/timetable",
            headers=admin_headers,
            params={"subject_id": str(subject_id)},
        ).json()
        start_hour = 7 + len(entries)
        timetable_entry = create_timetable_entry(
            subject_id,
            faculty_user["id"],
            admin_headers,
            weekday=held_on.strftime("%A").lower(),
            starts_at=f"{start_hour:02d}:00",
            ends_at=f"{start_hour + 1:02d}:00",
        )
        assert timetable_entry.status_code == 201, timetable_entry.text
        timetable_entry_id = timetable_entry.json()["id"]
    response = client.post(
        f"/faculty/subjects/{subject_id}/sessions",
        headers=bearer(faculty_token),
        json={"held_on": held_on.isoformat(), "timetable_entry_id": str(timetable_entry_id)},
    )
    assert response.status_code in {200, 201}, response.text
    return response.json()


def record_attendance(session_id, student_user_id, status, faculty_token):
    return client.post(
        f"/faculty/sessions/{session_id}/attendance",
        headers=bearer(faculty_token),
        json={"student_user_id": str(student_user_id), "status": status},
    )


def create_assessment(subject_id, faculty_token, *, assessment_date=None, max_marks="100.00"):
    response = client.post(
        "/faculty/assessments",
        headers=bearer(faculty_token),
        json={
            "subject_id": str(subject_id),
            "title": "Midterm examination",
            "assessment_type": "midterm",
            "assessment_date": (assessment_date or date.today()).isoformat(),
            "max_marks": max_marks,
        },
    )
    assert response.status_code == 201
    return response.json()


def create_timetable_entry(subject_id, faculty_user_id, admin_headers, *, weekday="monday", starts_at="09:00", ends_at="10:00"):
    response = client.post(
        "/admin/timetable",
        headers=admin_headers,
        json={
            "subject_id": str(subject_id),
            "faculty_user_id": str(faculty_user_id),
            "weekday": weekday,
            "starts_at": starts_at,
            "ends_at": ends_at,
        },
    )
    return response


def test_admin_manages_audited_timetable_and_cancellation(college_accounts, db_session):
    admin_headers = bearer(access_token("admin@example.com"))
    created = create_timetable_entry(
        college_accounts["assigned_subject_id"], college_accounts["faculty_id"], admin_headers
    )
    assert created.status_code == 201, created.text
    entry = created.json()
    assert entry["weekday"] == "monday"
    assert entry["subject_code"] == "CS101"

    updated = client.patch(
        f"/admin/timetable/{entry['id']}",
        headers=admin_headers,
        json={"starts_at": "10:00", "ends_at": "11:00"},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["starts_at"] == "10:00:00"

    cancelled = client.delete(f"/admin/timetable/{entry['id']}", headers=admin_headers)
    assert cancelled.status_code == 200
    assert cancelled.json()["cancelled_at"] is not None
    assert client.get("/admin/timetable", headers=admin_headers).json() == []
    retained = client.get(
        "/admin/timetable", headers=admin_headers, params={"include_cancelled": True}
    )
    assert retained.status_code == 200 and len(retained.json()) == 1
    assert {row.action for row in db_session.query(AuditLog).all()} >= {
        "timetable.entry_created", "timetable.entry_updated", "timetable.entry_cancelled"
    }


@pytest.mark.parametrize("starts_at,ends_at", [("10:00", "10:00"), ("11:00", "10:00")])
def test_timetable_rejects_invalid_time_ranges(college_accounts, starts_at, ends_at):
    response = create_timetable_entry(
        college_accounts["assigned_subject_id"],
        college_accounts["faculty_id"],
        bearer(access_token("admin@example.com")),
        starts_at=starts_at,
        ends_at=ends_at,
    )
    assert response.status_code == 422


def test_timetable_rejects_missing_required_fields(college_accounts):
    response = client.post(
        "/admin/timetable",
        headers=bearer(access_token("admin@example.com")),
        json={},
    )
    assert response.status_code == 422


def test_admin_timetable_filters_cover_department_semester_faculty_subject_and_day(
    college_accounts, db_session
):
    admin_headers = bearer(access_token("admin@example.com"))
    faculty_profile = db_session.query(FacultyProfile).filter_by(
        user_id=college_accounts["faculty_id"]
    ).one()
    db_session.add(FacultyAssignment(
        faculty_id=faculty_profile.id,
        subject_id=college_accounts["unassigned_subject_id"],
    ))
    db_session.commit()
    monday = create_timetable_entry(
        college_accounts["assigned_subject_id"], college_accounts["faculty_id"], admin_headers,
        weekday="monday",
    )
    friday = create_timetable_entry(
        college_accounts["unassigned_subject_id"], college_accounts["faculty_id"], admin_headers,
        weekday="friday",
    )
    assert monday.status_code == 201 and friday.status_code == 201

    common = {"department_id": str(college_accounts["department_id"]),
              "semester_id": str(college_accounts["semester_id"]),
              "faculty_user_id": str(college_accounts["faculty_id"])}
    all_group = client.get("/admin/timetable", headers=admin_headers, params=common)
    by_subject = client.get("/admin/timetable", headers=admin_headers, params={
        **common, "subject_id": str(college_accounts["assigned_subject_id"]),
    })
    by_day = client.get("/admin/timetable", headers=admin_headers, params={**common, "weekday": "friday"})

    assert {row["id"] for row in all_group.json()} == {monday.json()["id"], friday.json()["id"]}
    assert [row["id"] for row in by_subject.json()] == [monday.json()["id"]]
    assert [row["id"] for row in by_day.json()] == [friday.json()["id"]]


def test_timetable_blocks_faculty_overlap_and_allows_adjacent_classes(college_accounts, db_session):
    admin_headers = bearer(access_token("admin@example.com"))
    first = create_timetable_entry(
        college_accounts["assigned_subject_id"], college_accounts["faculty_id"], admin_headers
    )
    assert first.status_code == 201
    adjacent = create_timetable_entry(
        college_accounts["assigned_subject_id"], college_accounts["faculty_id"],
        admin_headers, starts_at="10:00", ends_at="11:00",
    )
    assert adjacent.status_code == 201, adjacent.text

    department = Department(code="ECE", name="Electronics")
    semester = Semester(academic_year="2026-2027", number=2)
    db_session.add_all([department, semester])
    db_session.flush()
    subject = Subject(code="EC201", name="Circuits", department_id=department.id, semester_id=semester.id)
    db_session.add(subject)
    db_session.flush()
    faculty_profile = db_session.query(FacultyProfile).filter_by(user_id=college_accounts["faculty_id"]).one()
    db_session.add(FacultyAssignment(faculty_id=faculty_profile.id, subject_id=subject.id))
    db_session.commit()
    conflict = create_timetable_entry(
        subject.id, college_accounts["faculty_id"], admin_headers,
        starts_at="09:30", ends_at="10:30",
    )
    assert conflict.status_code == 409
    assert "Faculty" in conflict.json()["detail"]


def test_timetable_update_rejects_faculty_overlap(college_accounts):
    admin_headers = bearer(access_token("admin@example.com"))
    first = create_timetable_entry(
        college_accounts["assigned_subject_id"], college_accounts["faculty_id"], admin_headers,
    )
    second = create_timetable_entry(
        college_accounts["assigned_subject_id"], college_accounts["faculty_id"], admin_headers,
        starts_at="10:00", ends_at="11:00",
    )
    assert first.status_code == 201 and second.status_code == 201
    conflict = client.patch(
        f"/admin/timetable/{second.json()['id']}",
        headers=admin_headers,
        json={"starts_at": "09:30", "ends_at": "10:30"},
    )
    assert conflict.status_code == 409
    assert "Faculty" in conflict.json()["detail"]


def test_timetable_blocks_student_group_overlap_between_faculty(college_accounts, db_session):
    admin_headers = bearer(access_token("admin@example.com"))
    first = create_timetable_entry(
        college_accounts["assigned_subject_id"], college_accounts["faculty_id"], admin_headers
    )
    assert first.status_code == 201
    faculty = User(email="second-faculty@example.com", password_hash=hash_password(PASSWORD), role=UserRole.FACULTY)
    db_session.add(faculty)
    db_session.flush()
    profile = FacultyProfile(
        user_id=faculty.id, employee_number="FAC-2", department_id=college_accounts["department_id"]
    )
    db_session.add(profile)
    db_session.flush()
    db_session.add(FacultyAssignment(faculty_id=profile.id, subject_id=college_accounts["unassigned_subject_id"]))
    db_session.commit()
    conflict = create_timetable_entry(
        college_accounts["unassigned_subject_id"], faculty.id, admin_headers,
        starts_at="09:30", ends_at="10:30",
    )
    assert conflict.status_code == 409
    assert "Student group" in conflict.json()["detail"]


def test_timetable_authorization_and_role_scoped_views(college_accounts, db_session):
    admin_headers = bearer(access_token("admin@example.com"))
    entry = create_timetable_entry(
        college_accounts["assigned_subject_id"], college_accounts["faculty_id"], admin_headers
    )
    assert entry.status_code == 201
    assert client.get("/admin/timetable", headers=bearer(access_token("student@example.com"))).status_code == 403
    assert client.post("/admin/timetable", headers=bearer(access_token("faculty@example.com")), json={}).status_code == 403
    assert client.patch(
        f"/admin/timetable/{entry.json()['id']}",
        headers=bearer(access_token("student@example.com")),
        json={"weekday": "tuesday"},
    ).status_code == 403
    assert client.delete(
        f"/admin/timetable/{entry.json()['id']}",
        headers=bearer(access_token("faculty@example.com")),
    ).status_code == 403

    faculty_view = client.get("/faculty/timetable", headers=bearer(access_token("faculty@example.com")))
    assert faculty_view.status_code == 200
    assert [item["id"] for item in faculty_view.json()] == [entry.json()["id"]]

    other_faculty = User(email="other-faculty@example.com", password_hash=hash_password(PASSWORD), role=UserRole.FACULTY)
    db_session.add(other_faculty)
    db_session.flush()
    db_session.add(FacultyProfile(
        user_id=other_faculty.id, employee_number="FAC-3", department_id=college_accounts["department_id"]
    ))
    db_session.commit()
    other_view = client.get("/faculty/timetable", headers=bearer(access_token("other-faculty@example.com")))
    assert other_view.status_code == 200 and other_view.json() == []

    assigned_faculty_profile = db_session.query(FacultyProfile).filter_by(
        user_id=college_accounts["faculty_id"]
    ).one()
    db_session.add(FacultyAssignment(
        faculty_id=assigned_faculty_profile.id,
        subject_id=college_accounts["unassigned_subject_id"],
    ))
    db_session.commit()
    unenrolled_entry = create_timetable_entry(
        college_accounts["unassigned_subject_id"], college_accounts["faculty_id"], admin_headers,
        weekday="tuesday", starts_at="11:00", ends_at="12:00",
    )
    assert unenrolled_entry.status_code == 201

    other_department = Department(code="ECE", name="Electronics")
    other_semester = Semester(academic_year="2026-2027", number=2)
    db_session.add_all([other_department, other_semester])
    db_session.flush()
    other_subject = Subject(
        code="EC201", name="Circuits", department_id=other_department.id, semester_id=other_semester.id
    )
    db_session.add(other_subject)
    db_session.flush()
    faculty_profile = db_session.query(FacultyProfile).filter_by(user_id=college_accounts["faculty_id"]).one()
    db_session.add(FacultyAssignment(faculty_id=faculty_profile.id, subject_id=other_subject.id))
    db_session.commit()
    other_group_entry = create_timetable_entry(
        other_subject.id, college_accounts["faculty_id"], admin_headers,
        weekday="tuesday", starts_at="09:00", ends_at="10:00",
    )
    assert other_group_entry.status_code == 201

    student_view = client.get("/students/timetable", headers=bearer(access_token("student@example.com")))
    assert student_view.status_code == 200
    assert [item["id"] for item in student_view.json()] == [entry.json()["id"]]
    assert all(item["id"] != other_group_entry.json()["id"] for item in student_view.json())
    assert all(item["id"] != unenrolled_entry.json()["id"] for item in student_view.json())
    assert client.get("/students/timetable", headers=bearer(access_token("faculty@example.com"))).status_code == 403


def test_timetable_requires_assigned_active_faculty_and_existing_subject(college_accounts, db_session):
    admin_headers = bearer(access_token("admin@example.com"))
    invalid_faculty = create_timetable_entry(
        college_accounts["unassigned_subject_id"], college_accounts["faculty_id"], admin_headers
    )
    assert invalid_faculty.status_code == 422
    missing_subject = create_timetable_entry(UUID(int=0), college_accounts["faculty_id"], admin_headers)
    assert missing_subject.status_code == 404
    missing_faculty = create_timetable_entry(
        college_accounts["assigned_subject_id"], UUID(int=0), admin_headers
    )
    assert missing_faculty.status_code == 404


def test_successful_login_returns_short_lived_bearer_token(college_accounts):
    response = client.post(
        "/auth/login",
        json={"email": "STUDENT@example.com", "password": PASSWORD},
    )

    assert response.status_code == 200
    assert response.json()["token_type"] == "bearer"
    assert response.json()["expires_in"] == 30 * 60
    assert response.json()["access_token"]
    me = client.get("/auth/me", headers=bearer(response.json()["access_token"]))
    assert me.status_code == 200
    assert me.json()["role"] == "student"


def test_incorrect_password_is_rejected(college_accounts):
    response = client.post(
        "/auth/login",
        json={"email": "student@example.com", "password": "incorrect-password"},
    )

    assert response.status_code == 401
    assert response.json()["detail"] == "Invalid email or password"


@pytest.mark.parametrize("payload", [{}, {"email": "student@example.com"}, {"password": PASSWORD}])
def test_missing_login_credentials_are_rejected(college_accounts, payload):
    response = client.post("/auth/login", json=payload)

    assert response.status_code == 422


def test_student_can_only_read_own_profile_and_cannot_use_staff_endpoints(college_accounts):
    token = access_token("student@example.com")

    profile = client.get("/students/me", headers=bearer(token))
    assert profile.status_code == 200
    assert profile.json()["id"] == str(college_accounts["student_profile_id"])

    assert client.get("/admin/users", headers=bearer(token)).status_code == 403
    assert client.get("/faculty/subjects", headers=bearer(token)).status_code == 403


def test_faculty_can_only_read_students_in_assigned_subjects(college_accounts):
    token = access_token("faculty@example.com")
    headers = bearer(token)

    subjects = client.get("/faculty/subjects", headers=headers)
    assert subjects.status_code == 200
    assert [item["code"] for item in subjects.json()] == ["CS101"]

    students = client.get(
        f"/faculty/subjects/{college_accounts['assigned_subject_id']}/students",
        headers=headers,
    )
    assert students.status_code == 200
    assert [item["roll_number"] for item in students.json()] == ["STU-1"]

    unauthorized_subject = client.get(
        f"/faculty/subjects/{college_accounts['unassigned_subject_id']}/students",
        headers=headers,
    )
    assert unauthorized_subject.status_code == 404


def test_assessment_roster_is_scoped_to_enrollment_on_assessment_date(college_accounts):
    headers = bearer(access_token("faculty@example.com"))
    endpoint = f"/faculty/subjects/{college_accounts['assigned_subject_id']}/students"

    eligible_students = client.get(
        endpoint,
        headers=headers,
        params={"assessment_date": date.today().isoformat()},
    )
    assert eligible_students.status_code == 200
    assert [student["user_id"] for student in eligible_students.json()] == [
        str(college_accounts["student_id"])
    ]

    before_enrollment = client.get(
        endpoint,
        headers=headers,
        params={"assessment_date": "2000-01-01"},
    )
    assert before_enrollment.status_code == 200
    assert before_enrollment.json() == []


def test_admin_can_read_user_list_and_student_registration_cannot_choose_role(college_accounts):
    admin_token = access_token("admin@example.com")
    response = client.get("/admin/users", headers=bearer(admin_token))
    assert response.status_code == 200
    assert len(response.json()) == 4

    forbidden_registration = client.post(
        "/auth/register",
        json={
            "email": "attacker@example.com",
            "password": PASSWORD,
            "roll_number": "STU-3",
            "department_id": str(college_accounts["department_id"]),
            "semester_id": str(college_accounts["semester_id"]),
            "admission_year": 2026,
            "role": "admin",
        },
    )
    assert forbidden_registration.status_code == 422


def test_student_registration_is_pending_until_administrator_activation(college_accounts):
    registration = client.post(
        "/auth/register",
        json={
            "email": "newstudent@example.com",
            "password": "Registration-password-2026!",
            "roll_number": "STU-3",
            "department_id": str(college_accounts["department_id"]),
            "semester_id": str(college_accounts["semester_id"]),
            "admission_year": 2026,
        },
    )

    assert registration.status_code == 202
    registered = registration.json()
    assert registered["role"] == "student"
    assert registered["is_active"] is False
    assert "password_hash" not in registered
    assert client.post(
        "/auth/login",
        json={"email": "newstudent@example.com", "password": "Registration-password-2026!"},
    ).status_code == 401

    admin_token = access_token("admin@example.com")
    activation = client.post(
        f"/admin/users/{registered['id']}/activate",
        headers=bearer(admin_token),
    )
    assert activation.status_code == 200
    assert activation.json()["is_active"] is True
    assert client.post(
        "/auth/login",
        json={"email": "newstudent@example.com", "password": "Registration-password-2026!"},
    ).status_code == 200


def test_admin_can_provision_faculty_but_not_another_admin(college_accounts):
    headers = bearer(access_token("admin@example.com"))
    faculty = client.post(
        "/admin/users",
        headers=headers,
        json={
            "role": "faculty",
            "email": "newfaculty@example.com",
            "password": "Faculty-temporary-password-2026!",
            "employee_number": "FAC-2",
            "department_id": str(college_accounts["department_id"]),
        },
    )
    assert faculty.status_code == 201
    assert faculty.json()["role"] == "faculty"

    forbidden_admin = client.post(
        "/admin/users",
        headers=headers,
        json={
            "role": "admin",
            "email": "extra-admin@example.com",
            "password": "another-long-admin-password",
            "employee_number": "FAC-3",
            "department_id": str(college_accounts["department_id"]),
        },
    )
    assert forbidden_admin.status_code == 422


def test_admin_can_provision_active_student_with_profile(college_accounts):
    headers = bearer(access_token("admin@example.com"))
    response = client.post(
        "/admin/users",
        headers=headers,
        json={
            "role": "student",
            "email": "managed-student@example.com",
            "password": "Managed-temporary-password-2026!",
            "roll_number": "STU-MANAGED",
            "department_id": str(college_accounts["department_id"]),
            "semester_id": str(college_accounts["semester_id"]),
            "admission_year": 2026,
        },
    )

    assert response.status_code == 201
    created = response.json()
    assert created["email"] == "managed-student@example.com"
    assert created["role"] == "student"
    assert created["must_change_password"] is True
    assert "password_hash" not in created
    login = client.post(
        "/auth/login",
        json={"email": created["email"], "password": "Managed-temporary-password-2026!"},
    )
    assert login.status_code == 200
    temporary_headers = bearer(login.json()["access_token"])
    assert client.get("/students/me", headers=temporary_headers).status_code == 403
    changed = client.post("/auth/change-password", headers=temporary_headers, json={
        "current_password": "Managed-temporary-password-2026!",
        "new_password": "Changed-managed-password-2027!",
    })
    assert changed.status_code == 200
    profile = client.get("/students/me", headers=bearer(changed.json()["access_token"]))
    assert profile.status_code == 200
    assert profile.json()["roll_number"] == "STU-MANAGED"


@pytest.mark.parametrize(
    ("email", "roll_number"),
    [
        ("student@example.com", "STU-DUPLICATE-EMAIL"),
        ("duplicate-roll@example.com", "STU-1"),
    ],
)
def test_managed_student_rejects_duplicate_email_or_roll_number(college_accounts, email, roll_number):
    response = client.post(
        "/admin/users",
        headers=bearer(access_token("admin@example.com")),
        json={
            "role": "student",
            "email": email,
            "password": "Managed-temporary-password-2026!",
            "roll_number": roll_number,
            "department_id": str(college_accounts["department_id"]),
            "semester_id": str(college_accounts["semester_id"]),
            "admission_year": 2026,
        },
    )

    assert response.status_code == 409


def test_managed_faculty_rejects_duplicate_employee_number(college_accounts):
    response = client.post(
        "/admin/users",
        headers=bearer(access_token("admin@example.com")),
        json={
            "role": "faculty",
            "email": "duplicate-employee@example.com",
            "password": "Faculty-temporary-password-2026!",
            "employee_number": "FAC-1",
            "department_id": str(college_accounts["department_id"]),
        },
    )

    assert response.status_code == 409


def test_only_active_admin_can_create_managed_accounts(college_accounts, db_session):
    admin_token = access_token("admin@example.com")
    admin = db_session.get(User, college_accounts["admin_id"])
    admin.is_active = False
    db_session.commit()

    response = client.post(
        "/admin/users",
        headers=bearer(admin_token),
        json={
            "role": "faculty",
            "email": "inactive-admin-attempt@example.com",
            "password": "Faculty-temporary-password-2026!",
            "employee_number": "FAC-INACTIVE",
            "department_id": str(college_accounts["department_id"]),
        },
    )

    assert response.status_code == 401


def test_student_cannot_create_managed_accounts(college_accounts):
    response = client.post(
        "/admin/users",
        headers=bearer(access_token("student@example.com")),
        json={
            "role": "faculty",
            "email": "student-attempt@example.com",
            "password": "Faculty-temporary-password-2026!",
            "employee_number": "FAC-STUDENT-ATTEMPT",
            "department_id": str(college_accounts["department_id"]),
        },
    )

    assert response.status_code == 403


def test_admin_can_create_list_and_update_subjects(college_accounts):
    headers = bearer(access_token("admin@example.com"))
    created = client.post(
        "/admin/subjects",
        headers=headers,
        json={
            "code": " cs210 ",
            "name": "Algorithms",
            "department_id": str(college_accounts["department_id"]),
            "semester_id": str(college_accounts["semester_id"]),
            "credits": 4,
        },
    )

    assert created.status_code == 201
    subject = created.json()
    assert subject["code"] == "CS210"
    assert subject["credits"] == 4
    listed = client.get("/admin/subjects", headers=headers)
    assert listed.status_code == 200
    assert subject["id"] in [item["id"] for item in listed.json()]

    updated = client.patch(
        f"/admin/subjects/{subject['id']}",
        headers=headers,
        json={"name": "Algorithms and Complexity", "credits": 3},
    )
    assert updated.status_code == 200
    assert updated.json()["name"] == "Algorithms and Complexity"
    assert updated.json()["credits"] == 3


def test_subject_identifiers_are_validated_and_unique_per_semester(college_accounts):
    headers = bearer(access_token("admin@example.com"))
    body = {
        "code": "cs101",
        "name": "Duplicate code",
        "department_id": str(college_accounts["department_id"]),
        "semester_id": str(college_accounts["semester_id"]),
        "credits": 3,
    }
    duplicate = client.post("/admin/subjects", headers=headers, json=body)
    assert duplicate.status_code == 409

    body["code"] = "invalid code!"
    invalid = client.post("/admin/subjects", headers=headers, json=body)
    assert invalid.status_code == 422


def test_admin_can_assign_active_faculty_and_faculty_sees_only_assigned_subjects(college_accounts):
    headers = bearer(access_token("admin@example.com"))
    subject = client.post(
        "/admin/subjects",
        headers=headers,
        json={
            "code": "CS220",
            "name": "Databases",
            "department_id": str(college_accounts["department_id"]),
            "semester_id": str(college_accounts["semester_id"]),
            "credits": 3,
        },
    ).json()
    assignment = client.post(
        f"/admin/subjects/{subject['id']}/faculty",
        headers=headers,
        json={"faculty_user_id": str(college_accounts["faculty_id"])},
    )
    assert assignment.status_code == 201
    assert assignment.json()["subject_id"] == subject["id"]
    assert assignment.json()["faculty_user_id"] == str(college_accounts["faculty_id"])

    faculty_subjects = client.get(
        "/faculty/subjects",
        headers=bearer(access_token("faculty@example.com")),
    )
    assert faculty_subjects.status_code == 200
    assert [item["code"] for item in faculty_subjects.json()] == ["CS101", "CS220"]


@pytest.mark.parametrize(
    ("faculty_user_id", "status_code"),
    [
        ("00000000-0000-0000-0000-000000000000", 404),
        ("student", 422),
        ("inactive-faculty", 422),
    ],
)
def test_assignment_rejects_missing_non_faculty_and_inactive_accounts(
    college_accounts, db_session, faculty_user_id, status_code
):
    subject_id = str(college_accounts["assigned_subject_id"])
    if faculty_user_id == "student":
        faculty_user_id = str(college_accounts["student_id"])
    elif faculty_user_id == "inactive-faculty":
        faculty_user = db_session.get(User, college_accounts["faculty_id"])
        faculty_user.is_active = False
        db_session.commit()
        faculty_user_id = str(college_accounts["faculty_id"])

    response = client.post(
        f"/admin/subjects/{subject_id}/faculty",
        headers=bearer(access_token("admin@example.com")),
        json={"faculty_user_id": faculty_user_id},
    )
    assert response.status_code == status_code


def test_duplicate_assignment_and_non_admin_subject_operations_are_rejected(college_accounts):
    duplicate = client.post(
        f"/admin/subjects/{college_accounts['assigned_subject_id']}/faculty",
        headers=bearer(access_token("admin@example.com")),
        json={"faculty_user_id": str(college_accounts["faculty_id"])},
    )
    assert duplicate.status_code == 409

    student_headers = bearer(access_token("student@example.com"))
    assert client.get("/admin/subjects", headers=student_headers).status_code == 403
    assert client.post(
        f"/admin/subjects/{college_accounts['assigned_subject_id']}/faculty",
        headers=student_headers,
        json={"faculty_user_id": str(college_accounts["faculty_id"])},
    ).status_code == 403
    assert client.post("/admin/subjects", json={}).status_code == 401


def test_admin_can_enroll_active_student_and_student_sees_only_own_subjects(college_accounts):
    admin_headers = bearer(access_token("admin@example.com"))
    created = client.post(
        "/admin/enrollments",
        headers=admin_headers,
        json={
            "student_user_id": str(college_accounts["student_id"]),
            "subject_id": str(college_accounts["unassigned_subject_id"]),
        },
    )
    assert created.status_code == 201
    enrollment = created.json()
    assert enrollment["student_user_id"] == str(college_accounts["student_id"])
    assert enrollment["subject_id"] == str(college_accounts["unassigned_subject_id"])

    listed = client.get(
        f"/admin/enrollments?student_user_id={college_accounts['student_id']}",
        headers=admin_headers,
    )
    assert listed.status_code == 200
    assert len(listed.json()) == 2

    own_subjects = client.get(
        "/students/subjects",
        headers=bearer(access_token("student@example.com")),
    )
    other_subjects = client.get(
        "/students/subjects",
        headers=bearer(access_token("other@example.com")),
    )
    assert [subject["code"] for subject in own_subjects.json()] == ["CS101", "CS102"]
    assert [subject["code"] for subject in other_subjects.json()] == ["CS102"]


def test_duplicate_enrollment_is_rejected(college_accounts):
    response = client.post(
        "/admin/enrollments",
        headers=bearer(access_token("admin@example.com")),
        json={
            "student_user_id": str(college_accounts["student_id"]),
            "subject_id": str(college_accounts["assigned_subject_id"]),
        },
    )

    assert response.status_code == 409


@pytest.mark.parametrize(
    ("student_kind", "subject_exists", "expected_status"),
    [
        ("missing", True, 404),
        ("faculty", True, 422),
        ("inactive", True, 422),
        ("student", False, 404),
    ],
)
def test_enrollment_rejects_invalid_student_and_subject_references(
    college_accounts, db_session, student_kind, subject_exists, expected_status
):
    if student_kind == "missing":
        student_user_id = "00000000-0000-0000-0000-000000000000"
    elif student_kind == "faculty":
        student_user_id = str(college_accounts["faculty_id"])
    else:
        student_user_id = str(college_accounts["student_id"])
        if student_kind == "inactive":
            student = db_session.get(User, college_accounts["student_id"])
            student.is_active = False
            db_session.commit()
    subject_id = (
        str(college_accounts["assigned_subject_id"])
        if subject_exists
        else "00000000-0000-0000-0000-000000000000"
    )

    response = client.post(
        "/admin/enrollments",
        headers=bearer(access_token("admin@example.com")),
        json={"student_user_id": student_user_id, "subject_id": subject_id},
    )

    assert response.status_code == expected_status


def test_student_and_faculty_cannot_manage_enrollments(college_accounts, db_session):
    endpoint = "/admin/enrollments"
    enrollment_id = db_session.query(Enrollment).first().id
    for email in ("student@example.com", "faculty@example.com"):
        headers = bearer(access_token(email))
        assert client.get(endpoint, headers=headers).status_code == 403
        assert client.post(endpoint, headers=headers, json={}).status_code == 403
        assert client.delete(f"{endpoint}/{enrollment_id}", headers=headers).status_code == 403
    assert client.get(endpoint).status_code == 401
    assert client.delete(f"{endpoint}/{enrollment_id}").status_code == 401


def test_ending_enrollment_preserves_attendance_records(college_accounts, db_session):
    enrollment = db_session.query(Enrollment).filter_by(
        student_id=college_accounts["student_profile_id"],
        subject_id=college_accounts["assigned_subject_id"],
    ).one()
    faculty_profile = db_session.query(FacultyProfile).filter_by(
        user_id=college_accounts["faculty_id"]
    ).one()
    attendance_session = AttendanceSession(
        subject_id=enrollment.subject_id,
        recorded_by_id=faculty_profile.id,
        held_on=date.today(),
    )
    db_session.add(attendance_session)
    db_session.flush()
    attendance = AttendanceRecord(
        session_id=attendance_session.id,
        student_id=enrollment.student_id,
        status=AttendanceStatus.PRESENT,
    )
    assessment = Assessment(
        subject_id=enrollment.subject_id,
        title="Preserved Quiz",
        assessment_type="quiz",
        assessment_date=date.today(),
        max_marks=Decimal("20.00"),
        is_published=True,
    )
    db_session.add_all([attendance, assessment])
    db_session.flush()
    mark = Mark(assessment_id=assessment.id, student_id=enrollment.student_id, score=Decimal("18.00"))
    db_session.add(mark)
    db_session.commit()
    enrollment_id, attendance_id, mark_id = enrollment.id, attendance.id, mark.id

    response = client.delete(
        f"/admin/enrollments/{enrollment_id}",
        headers=bearer(access_token("admin@example.com")),
    )
    assert response.status_code == 200
    assert response.json() == {"status": "ended"}
    db_session.expire_all()
    assert db_session.get(Enrollment, enrollment_id).ended_at is not None
    assert db_session.get(AttendanceRecord, attendance_id) is not None
    assert db_session.get(Mark, mark_id) is not None
    history = client.get(
        "/students/attendance",
        headers=bearer(access_token("student@example.com")),
    )
    assert [item["id"] for item in history.json()] == [str(attendance_id)]
    reenrollment = client.post(
        "/admin/enrollments",
        headers=bearer(access_token("admin@example.com")),
        json={
            "student_user_id": str(college_accounts["student_id"]),
            "subject_id": str(college_accounts["assigned_subject_id"]),
        },
    )
    assert reenrollment.status_code == 201


def test_inactive_admin_cannot_manage_enrollments(college_accounts, db_session):
    admin_token = access_token("admin@example.com")
    admin = db_session.get(User, college_accounts["admin_id"])
    admin.is_active = False
    db_session.commit()

    response = client.get("/admin/enrollments", headers=bearer(admin_token))
    assert response.status_code == 401


def test_faculty_records_present_and_absent_and_duplicate_records_are_rejected(
    college_accounts,
):
    admin_headers = bearer(access_token("admin@example.com"))
    enrollment = client.post(
        "/admin/enrollments",
        headers=admin_headers,
        json={
            "student_user_id": str(college_accounts["other_student_id"]),
            "subject_id": str(college_accounts["assigned_subject_id"]),
        },
    )
    assert enrollment.status_code == 201
    faculty_token = access_token("faculty@example.com")
    roster = client.get(
        f"/faculty/subjects/{college_accounts['assigned_subject_id']}/students",
        headers=bearer(faculty_token),
    )
    assert roster.status_code == 200
    assert any(
        student["user_id"] == str(college_accounts["student_id"])
        and student["name"] is None
        and student["roll_number"] == "STU-1"
        for student in roster.json()
    )
    session = create_attendance_session(college_accounts["assigned_subject_id"], faculty_token)

    present = record_attendance(
        session["id"], college_accounts["student_id"], "present", faculty_token
    )
    absent = record_attendance(
        session["id"], college_accounts["other_student_id"], "absent", faculty_token
    )
    assert present.status_code == 201
    assert present.json()["status"] == "present"
    assert absent.status_code == 201
    assert absent.json()["status"] == "absent"
    duplicate = record_attendance(
        session["id"], college_accounts["student_id"], "absent", faculty_token
    )
    assert duplicate.status_code == 409

    records = client.get(
        f"/faculty/subjects/{college_accounts['assigned_subject_id']}/attendance",
        headers=bearer(faculty_token),
    )
    assert records.status_code == 200
    assert {record["status"] for record in records.json()} == {"present", "absent"}
    assert all(record["faculty_user_id"] == str(college_accounts["faculty_id"]) for record in records.json())
    assert all(record["timetable_entry_id"] == session["timetable_entry_id"] for record in records.json())


def test_attendance_session_is_idempotent_per_timetable_entry_and_date(college_accounts, db_session):
    faculty_token = access_token("faculty@example.com")
    first = create_attendance_session(college_accounts["assigned_subject_id"], faculty_token)
    duplicate = client.post(
        f"/faculty/subjects/{college_accounts['assigned_subject_id']}/sessions",
        headers=bearer(faculty_token),
        json={"held_on": first["held_on"], "timetable_entry_id": first["timetable_entry_id"]},
    )
    assert duplicate.status_code == 200
    assert duplicate.json()["id"] == first["id"]

    second_period = create_attendance_session(
        college_accounts["assigned_subject_id"], faculty_token, held_on=date.fromisoformat(first["held_on"])
    )
    assert second_period["id"] != first["id"]
    assert second_period["timetable_entry_id"] != first["timetable_entry_id"]
    assert db_session.query(AttendanceSession).count() == 2


@pytest.mark.parametrize(
    ("student_kind", "expected_status"),
    [("missing", 404), ("faculty", 422), ("not-enrolled", 422), ("inactive", 422)],
)
def test_attendance_rejects_invalid_or_inactive_students(
    college_accounts, db_session, student_kind, expected_status
):
    faculty_token = access_token("faculty@example.com")
    session = create_attendance_session(college_accounts["assigned_subject_id"], faculty_token)
    if student_kind == "missing":
        student_user_id = "00000000-0000-0000-0000-000000000000"
    elif student_kind == "faculty":
        student_user_id = str(college_accounts["faculty_id"])
    elif student_kind == "not-enrolled":
        student_user_id = str(college_accounts["other_student_id"])
    else:
        student_user_id = str(college_accounts["student_id"])
        student = db_session.get(User, college_accounts["student_id"])
        student.is_active = False
        db_session.commit()

    response = record_attendance(session["id"], student_user_id, "present", faculty_token)
    assert response.status_code == expected_status


def test_invalid_sessions_and_unassigned_faculty_are_rejected(college_accounts, db_session):
    faculty_token = access_token("faculty@example.com")
    session = create_attendance_session(college_accounts["assigned_subject_id"], faculty_token)
    missing_session = record_attendance(
        "00000000-0000-0000-0000-000000000000",
        college_accounts["student_id"],
        "present",
        faculty_token,
    )
    assert missing_session.status_code == 404

    unassigned_session = client.post(
        f"/faculty/subjects/{college_accounts['unassigned_subject_id']}/sessions",
        headers=bearer(faculty_token),
        json={"held_on": date.today().isoformat(), "timetable_entry_id": session["timetable_entry_id"]},
    )
    assert unassigned_session.status_code == 404
    missing_subject = client.post(
        "/faculty/subjects/00000000-0000-0000-0000-000000000000/sessions",
        headers=bearer(faculty_token),
        json={"held_on": date.today().isoformat(), "timetable_entry_id": session["timetable_entry_id"]},
    )
    assert missing_subject.status_code == 404

    department_id = college_accounts["department_id"]
    extra_faculty = User(
        email="unassigned-faculty@example.com",
        password_hash=hash_password(PASSWORD),
        role=UserRole.FACULTY,
    )
    db_session.add(extra_faculty)
    db_session.flush()
    db_session.add(
        FacultyProfile(
            user_id=extra_faculty.id,
            employee_number="FAC-UNASSIGNED",
            department_id=department_id,
        )
    )
    db_session.commit()
    unassigned_token = access_token("unassigned-faculty@example.com")
    forbidden_record = record_attendance(
        session["id"], college_accounts["student_id"], "present", unassigned_token
    )
    assert forbidden_record.status_code == 404


def test_attendance_session_requires_active_assigned_timetable_date(college_accounts, db_session):
    faculty_token = access_token("faculty@example.com")
    session = create_attendance_session(college_accounts["assigned_subject_id"], faculty_token)
    endpoint = f"/faculty/subjects/{college_accounts['assigned_subject_id']}/sessions"
    headers = bearer(faculty_token)

    missing_timetable = client.post(
        endpoint,
        headers=headers,
        json={"held_on": session["held_on"]},
    )
    assert missing_timetable.status_code == 422

    mismatched_day = client.post(
        endpoint,
        headers=headers,
        json={
            "held_on": (date.fromisoformat(session["held_on"]) + timedelta(days=1)).isoformat(),
            "timetable_entry_id": session["timetable_entry_id"],
        },
    )
    assert mismatched_day.status_code == 422

    timetable_entry = db_session.get(ClassTimetableEntry, UUID(session["timetable_entry_id"]))
    timetable_entry.cancelled_at = datetime.now(timezone.utc)
    db_session.commit()
    cancelled_entry = client.post(
        endpoint,
        headers=headers,
        json={"held_on": session["held_on"], "timetable_entry_id": session["timetable_entry_id"]},
    )
    assert cancelled_entry.status_code == 409


def test_inactive_faculty_cannot_record_attendance(college_accounts, db_session):
    faculty_token = access_token("faculty@example.com")
    session = create_attendance_session(college_accounts["assigned_subject_id"], faculty_token)
    faculty_user = db_session.get(User, college_accounts["faculty_id"])
    faculty_user.is_active = False
    db_session.commit()

    response = record_attendance(
        session["id"], college_accounts["student_id"], "present", faculty_token
    )
    assert response.status_code == 401


def test_attendance_correction_is_authorized_and_audited(college_accounts, db_session):
    faculty_token = access_token("faculty@example.com")
    session = create_attendance_session(college_accounts["assigned_subject_id"], faculty_token)
    original = record_attendance(
        session["id"], college_accounts["student_id"], "present", faculty_token
    )
    correction = client.patch(
        f"/faculty/attendance/{original.json()['id']}",
        headers=bearer(faculty_token),
        json={"status": "absent", "reason": "Manual review confirmed absence"},
    )
    assert correction.status_code == 200
    assert correction.json()["status"] == "absent"

    audit = db_session.query(AuditLog).filter_by(
        action="attendance.corrected", entity_id=UUID(original.json()["id"])
    ).one()
    assert audit.changes == {
        "previous_status": "present",
        "new_status": "absent",
        "reason": "Manual review confirmed absence",
    }
    assert db_session.query(AuditLog).filter_by(
        action="attendance.recorded", entity_id=UUID(original.json()["id"])
    ).count() == 1


def test_student_and_admin_permissions_for_attendance(college_accounts, db_session):
    faculty_token = access_token("faculty@example.com")
    session = create_attendance_session(college_accounts["assigned_subject_id"], faculty_token)
    record = record_attendance(
        session["id"], college_accounts["student_id"], "present", faculty_token
    )
    student_headers = bearer(access_token("student@example.com"))
    own_records = client.get("/students/attendance", headers=student_headers)
    assert own_records.status_code == 200
    assert [item["id"] for item in own_records.json()] == [record.json()["id"]]
    other_records = client.get(
        "/students/attendance",
        headers=bearer(access_token("other@example.com")),
    )
    assert other_records.json() == []
    assert client.patch(
        f"/faculty/attendance/{record.json()['id']}",
        headers=student_headers,
        json={"status": "absent", "reason": "Student requested a correction"},
    ).status_code == 403

    admin_headers = bearer(access_token("admin@example.com"))
    admin_records = client.get(
        "/admin/attendance",
        headers=admin_headers,
        params={
            "student_user_id": str(college_accounts["student_id"]),
            "subject_id": str(college_accounts["assigned_subject_id"]),
            "faculty_user_id": str(college_accounts["faculty_id"]),
            "department_id": str(college_accounts["department_id"]),
            "semester_id": str(college_accounts["semester_id"]),
        },
    )
    assert admin_records.status_code == 200
    assert len(admin_records.json()) == 1
    assert client.post(
        f"/faculty/subjects/{college_accounts['assigned_subject_id']}/sessions",
        headers=admin_headers,
        json={"held_on": date.today().isoformat(), "timetable_entry_id": session["timetable_entry_id"]},
    ).status_code == 403
    assert client.patch(
        f"/faculty/attendance/{record.json()['id']}",
        headers=admin_headers,
        json={"status": "absent", "reason": "Administrator correction attempt"},
    ).status_code == 403
    assert client.get("/admin/attendance").status_code == 401
    admin = db_session.get(User, college_accounts["admin_id"])
    admin.is_active = False
    db_session.commit()
    assert client.get("/admin/attendance", headers=admin_headers).status_code == 401


def test_attendance_summaries_count_missing_as_absent_and_ignore_excused_and_cancelled(
    college_accounts, db_session
):
    faculty_token = access_token("faculty@example.com")
    session_present = create_attendance_session(
        college_accounts["assigned_subject_id"], faculty_token
    )
    session_missing = create_attendance_session(
        college_accounts["assigned_subject_id"], faculty_token
    )
    session_excused = create_attendance_session(
        college_accounts["assigned_subject_id"], faculty_token
    )
    session_cancelled = create_attendance_session(
        college_accounts["assigned_subject_id"], faculty_token
    )
    assert record_attendance(
        session_present["id"], college_accounts["student_id"], "present", faculty_token
    ).status_code == 201
    assert record_attendance(
        session_excused["id"], college_accounts["student_id"], "excused", faculty_token
    ).status_code == 201
    assert record_attendance(
        session_cancelled["id"], college_accounts["student_id"], "present", faculty_token
    ).status_code == 201
    cancelled = client.patch(
        f"/faculty/sessions/{session_cancelled['id']}/cancel",
        headers=bearer(faculty_token),
        json={"reason": "Class cancelled due to campus closure"},
    )
    assert cancelled.status_code == 200

    student_token = access_token("student@example.com")
    summary_response = client.get(
        "/students/attendance/summary",
        headers=bearer(student_token),
    )
    assert summary_response.status_code == 200
    summary = summary_response.json()
    subject = next(
        item for item in summary["subjects"]
        if item["subject_id"] == str(college_accounts["assigned_subject_id"])
    )
    assert subject["session_count"] == 3
    assert subject["present_count"] == 1
    assert subject["absent_count"] == 1
    assert subject["excused_count"] == 1
    assert subject["percentage"] == 50.0
    assert summary["percentage"] == 50.0

    records = client.get("/students/attendance", headers=bearer(student_token)).json()
    cancelled_record = next(
        item for item in records if item["session_id"] == session_cancelled["id"]
    )
    assert cancelled_record["session_cancelled"] is True
    cancel_audit = db_session.query(AuditLog).filter_by(
        action="attendance.session_cancelled", entity_id=UUID(session_cancelled["id"])
    ).one()
    assert cancel_audit.changes["reason"] == "Class cancelled due to campus closure"

    admin_summary = client.get(
        f"/admin/attendance/summary?student_user_id={college_accounts['student_id']}",
        headers=bearer(access_token("admin@example.com")),
    )
    assert admin_summary.status_code == 200
    assert admin_summary.json()["percentage"] == 50.0


def test_faculty_can_create_assessment_and_record_valid_marks(college_accounts, db_session):
    faculty_token = access_token("faculty@example.com")
    assessment = create_assessment(college_accounts["assigned_subject_id"], faculty_token)
    assert assessment["assessment_type"] == "midterm"
    assert assessment["is_published"] is False

    response = client.post(
        f"/faculty/assessments/{assessment['id']}/marks",
        headers=bearer(faculty_token),
        json={"student_user_id": str(college_accounts["student_id"]), "score": "87.50"},
    )
    assert response.status_code == 201
    assert response.json()["score"] == "87.50"
    assert response.json()["percentage"] == 87.5
    assert response.json()["is_published"] is False
    audit = db_session.query(AuditLog).filter_by(
        action="mark.recorded", entity_id=UUID(response.json()["id"])
    ).one()
    assert audit.changes["score"] == "87.50"


def test_assessments_reject_duplicate_title_and_date(college_accounts):
    faculty_token = access_token("faculty@example.com")
    assessment_date = date.today()
    create_assessment(
        college_accounts["assigned_subject_id"],
        faculty_token,
        assessment_date=assessment_date,
    )
    duplicate = client.post(
        "/faculty/assessments",
        headers=bearer(faculty_token),
        json={
            "subject_id": str(college_accounts["assigned_subject_id"]),
            "title": "Midterm examination",
            "assessment_type": "quiz",
            "assessment_date": assessment_date.isoformat(),
            "max_marks": 20,
        },
    )
    assert duplicate.status_code == 409


def test_marks_reject_invalid_scores_students_and_duplicates(college_accounts, db_session):
    faculty_token = access_token("faculty@example.com")
    assessment = create_assessment(college_accounts["assigned_subject_id"], faculty_token)
    endpoint = f"/faculty/assessments/{assessment['id']}/marks"
    headers = bearer(faculty_token)
    student_id = str(college_accounts["student_id"])

    assert client.post(
        endpoint,
        headers=headers,
        json={"student_user_id": student_id, "score": -1},
    ).status_code == 422
    assert client.post(
        endpoint,
        headers=headers,
        json={"student_user_id": student_id, "score": "100.01"},
    ).status_code == 422
    assert client.post(
        endpoint,
        headers=headers,
        json={"student_user_id": str(college_accounts["other_student_id"]), "score": 90},
    ).status_code == 422
    assert client.post(
        endpoint,
        headers=headers,
        json={"student_user_id": "00000000-0000-0000-0000-000000000000", "score": 90},
    ).status_code == 404
    assert client.post(
        endpoint,
        headers=headers,
        json={"student_user_id": str(college_accounts["faculty_id"]), "score": 90},
    ).status_code == 422
    assert client.post(
        endpoint,
        headers=headers,
        json={"student_user_id": student_id, "score": 90.123},
    ).status_code == 422

    first = client.post(endpoint, headers=headers, json={"student_user_id": student_id, "score": 0})
    assert first.status_code == 201
    duplicate = client.post(
        endpoint,
        headers=headers,
        json={"student_user_id": student_id, "score": 50},
    )
    assert duplicate.status_code == 409

    student = db_session.get(User, college_accounts["student_id"])
    student.is_active = False
    db_session.commit()
    inactive_assessment = create_assessment(
        college_accounts["assigned_subject_id"],
        faculty_token,
        assessment_date=date.today() + timedelta(days=1),
    )
    inactive = client.post(
        f"/faculty/assessments/{inactive_assessment['id']}/marks",
        headers=headers,
        json={"student_user_id": student_id, "score": 50},
    )
    assert inactive.status_code == 422


def test_draft_results_are_hidden_and_published_missing_marks_are_pending(
    college_accounts, db_session
):
    admin_headers = bearer(access_token("admin@example.com"))
    assert client.post(
        "/admin/enrollments",
        headers=admin_headers,
        json={
            "student_user_id": str(college_accounts["other_student_id"]),
            "subject_id": str(college_accounts["assigned_subject_id"]),
        },
    ).status_code == 201
    faculty_token = access_token("faculty@example.com")
    assessment = create_assessment(college_accounts["assigned_subject_id"], faculty_token)
    assert client.post(
        f"/faculty/assessments/{assessment['id']}/marks",
        headers=bearer(faculty_token),
        json={"student_user_id": str(college_accounts["student_id"]), "score": 80},
    ).status_code == 201

    student_headers = bearer(access_token("student@example.com"))
    other_headers = bearer(access_token("other@example.com"))
    assert client.get("/students/results", headers=student_headers).json() == []
    assert client.get("/students/results", headers=other_headers).json() == []

    published = client.post(
        f"/faculty/assessments/{assessment['id']}/publish",
        headers=bearer(faculty_token),
    )
    assert published.status_code == 200
    assert published.json()["is_published"] is True
    assert client.post(
        f"/faculty/assessments/{assessment['id']}/publish",
        headers=bearer(faculty_token),
    ).status_code == 409

    own_results = client.get("/students/results", headers=student_headers).json()
    other_results = client.get("/students/results", headers=other_headers).json()
    assert len(own_results) == 1
    assert own_results[0]["score"] == "80.00"
    assert own_results[0]["result_status"] == "graded"
    assert len(other_results) == 1
    assert other_results[0]["score"] is None
    assert other_results[0]["result_status"] == "pending"
    publication_audit = db_session.query(AuditLog).filter_by(
        action="assessment.published", entity_id=UUID(assessment["id"])
    ).one()
    assert publication_audit.actor_user_id == college_accounts["faculty_id"]


def test_assessment_publication_rejects_invalid_saved_marks(college_accounts, db_session):
    faculty_token = access_token("faculty@example.com")
    assessment = create_assessment(college_accounts["assigned_subject_id"], faculty_token)
    invalid_mark = Mark(
        assessment_id=UUID(assessment["id"]),
        student_id=college_accounts["student_profile_id"],
        score=Decimal("100.01"),
    )
    db_session.add(invalid_mark)
    db_session.commit()

    endpoint = f"/faculty/assessments/{assessment['id']}/publish"
    rejected = client.post(endpoint, headers=bearer(faculty_token))
    assert rejected.status_code == 409
    assert client.get(
        f"/students/results", headers=bearer(access_token("student@example.com"))
    ).json() == []

    invalid_mark.score = Decimal("99.00")
    db_session.commit()
    published = client.post(endpoint, headers=bearer(faculty_token))
    assert published.status_code == 200
    assert published.json()["is_published"] is True


def test_mark_corrections_require_reason_and_are_audited(college_accounts, db_session):
    faculty_token = access_token("faculty@example.com")
    assessment = create_assessment(college_accounts["assigned_subject_id"], faculty_token)
    original = client.post(
        f"/faculty/assessments/{assessment['id']}/marks",
        headers=bearer(faculty_token),
        json={"student_user_id": str(college_accounts["student_id"]), "score": 70},
    )
    assert original.status_code == 201
    assert client.post(
        f"/faculty/assessments/{assessment['id']}/publish",
        headers=bearer(faculty_token),
    ).status_code == 200
    update_endpoint = f"/faculty/marks/{original.json()['id']}"
    assert client.patch(
        update_endpoint,
        headers=bearer(faculty_token),
        json={"score": 95, "reason": "short"},
    ).status_code == 422
    assert client.patch(
        update_endpoint,
        headers=bearer(faculty_token),
        json={"score": 100.01, "reason": "Attempt above maximum marks"},
    ).status_code == 422
    updated = client.patch(
        update_endpoint,
        headers=bearer(faculty_token),
        json={"score": 95, "reason": "Verified grading entry against the exam script"},
    )
    assert updated.status_code == 200
    assert updated.json()["score"] == "95.00"
    audit = db_session.query(AuditLog).filter_by(
        action="mark.updated", entity_id=UUID(original.json()["id"])
    ).one()
    assert audit.changes["previous_score"] == "70.00"
    assert audit.changes["new_score"] == "95"
    assert audit.changes["assessment_published"] is True


def test_admin_can_filter_assessments_and_marks_but_cannot_write_them(college_accounts):
    faculty_token = access_token("faculty@example.com")
    assessment = create_assessment(college_accounts["assigned_subject_id"], faculty_token)
    mark = client.post(
        f"/faculty/assessments/{assessment['id']}/marks",
        headers=bearer(faculty_token),
        json={"student_user_id": str(college_accounts["student_id"]), "score": 72},
    )
    admin_headers = bearer(access_token("admin@example.com"))
    assessments = client.get(
        "/admin/assessments",
        headers=admin_headers,
        params={
            "subject_id": str(college_accounts["assigned_subject_id"]),
            "is_published": "false",
        },
    )
    assert assessments.status_code == 200
    assert assessment["id"] in [item["id"] for item in assessments.json()]
    marks = client.get(
        "/admin/marks",
        headers=admin_headers,
        params={
            "student_user_id": str(college_accounts["student_id"]),
            "assessment_id": assessment["id"],
        },
    )
    assert marks.status_code == 200
    assert len(marks.json()) == 1
    assert marks.json()[0]["id"] == mark.json()["id"]
    student_headers = bearer(access_token("student@example.com"))
    assert client.post(
        f"/faculty/assessments/{assessment['id']}/marks",
        headers=student_headers,
        json={"student_user_id": str(college_accounts["student_id"]), "score": 50},
    ).status_code == 403
    assert client.patch(
        f"/faculty/marks/{mark.json()['id']}",
        headers=student_headers,
        json={"score": 50, "reason": "Student requested a grade change"},
    ).status_code == 403
    assert client.post(
        f"/faculty/assessments/{assessment['id']}/publish", headers=admin_headers
    ).status_code == 403


def test_admin_assessment_reports_filter_by_faculty_department_and_semester(
    college_accounts,
):
    faculty_token = access_token("faculty@example.com")
    assessment = create_assessment(college_accounts["assigned_subject_id"], faculty_token)
    mark = client.post(
        f"/faculty/assessments/{assessment['id']}/marks",
        headers=bearer(faculty_token),
        json={"student_user_id": str(college_accounts["student_id"]), "score": 91},
    )
    assert mark.status_code == 201

    admin_headers = bearer(access_token("admin@example.com"))
    filters = {
        "faculty_user_id": str(college_accounts["faculty_id"]),
        "department_id": str(college_accounts["department_id"]),
        "semester_id": str(college_accounts["semester_id"]),
        "subject_id": str(college_accounts["assigned_subject_id"]),
    }
    assessments = client.get("/admin/assessments", headers=admin_headers, params=filters)
    assert assessments.status_code == 200
    assert [item["id"] for item in assessments.json()] == [assessment["id"]]

    marks = client.get("/admin/marks", headers=admin_headers, params=filters)
    assert marks.status_code == 200
    assert [item["id"] for item in marks.json()] == [mark.json()["id"]]

    for field in ("faculty_user_id", "department_id", "semester_id"):
        unmatched = {**filters, field: "00000000-0000-0000-0000-000000000000"}
        assert client.get("/admin/assessments", headers=admin_headers, params=unmatched).json() == []
        assert client.get("/admin/marks", headers=admin_headers, params=unmatched).json() == []


def test_assessments_require_assigned_active_faculty_and_valid_fields(college_accounts, db_session):
    faculty_token = access_token("faculty@example.com")
    invalid = client.post(
        "/faculty/assessments",
        headers=bearer(faculty_token),
        json={
            "subject_id": str(college_accounts["assigned_subject_id"]),
            "title": "Invalid assessment",
            "assessment_type": "pop-quiz",
            "assessment_date": date.today().isoformat(),
            "max_marks": 0,
        },
    )
    assert invalid.status_code == 422
    unassigned = client.post(
        "/faculty/assessments",
        headers=bearer(faculty_token),
        json={
            "subject_id": str(college_accounts["unassigned_subject_id"]),
            "title": "Unauthorized assessment",
            "assessment_type": "quiz",
            "assessment_date": date.today().isoformat(),
            "max_marks": 10,
        },
    )
    assert unassigned.status_code == 404

    assessment = create_assessment(college_accounts["assigned_subject_id"], faculty_token)
    unassigned_faculty = User(
        email="unassigned-marks-faculty@example.com",
        password_hash=hash_password(PASSWORD),
        role=UserRole.FACULTY,
    )
    db_session.add(unassigned_faculty)
    db_session.flush()
    db_session.add(
        FacultyProfile(
            user_id=unassigned_faculty.id,
            employee_number="FAC-MARKS-UNASSIGNED",
            department_id=college_accounts["department_id"],
        )
    )
    db_session.commit()
    unassigned_token = access_token("unassigned-marks-faculty@example.com")
    forbidden_mark = client.post(
        f"/faculty/assessments/{assessment['id']}/marks",
        headers=bearer(unassigned_token),
        json={"student_user_id": str(college_accounts["student_id"]), "score": 80},
    )
    assert forbidden_mark.status_code == 404

    faculty = db_session.get(User, college_accounts["faculty_id"])
    faculty.is_active = False
    db_session.commit()
    inactive = client.post(
        "/faculty/assessments",
        headers=bearer(faculty_token),
        json={
            "subject_id": str(college_accounts["assigned_subject_id"]),
            "title": "Inactive faculty assessment",
            "assessment_type": "quiz",
            "assessment_date": date.today().isoformat(),
            "max_marks": 10,
        },
    )
    assert inactive.status_code == 401


def test_published_marks_remain_visible_after_enrollment_ends(college_accounts):
    faculty_token = access_token("faculty@example.com")
    assessment = create_assessment(college_accounts["assigned_subject_id"], faculty_token)
    mark = client.post(
        f"/faculty/assessments/{assessment['id']}/marks",
        headers=bearer(faculty_token),
        json={"student_user_id": str(college_accounts["student_id"]), "score": 88},
    )
    assert mark.status_code == 201
    assert client.post(
        f"/faculty/assessments/{assessment['id']}/publish",
        headers=bearer(faculty_token),
    ).status_code == 200
    admin_headers = bearer(access_token("admin@example.com"))
    enrollment_list = client.get(
        "/admin/enrollments",
        headers=admin_headers,
        params={"student_user_id": str(college_accounts["student_id"])},
    )
    enrollment = next(
        item
        for item in enrollment_list.json()
        if item["subject_id"] == str(college_accounts["assigned_subject_id"])
        and item["ended_at"] is None
    )
    ended = client.delete(
        f"/admin/enrollments/{enrollment['id']}",
        headers=admin_headers,
    )
    assert ended.status_code == 200

    results = client.get(
        "/students/results",
        headers=bearer(access_token("student@example.com")),
    )
    assert results.status_code == 200
    assert any(item["assessment_id"] == assessment["id"] for item in results.json())


def test_protected_endpoints_reject_missing_or_invalid_tokens():
    assert client.get("/auth/me").status_code == 401
    assert client.get("/auth/me", headers=bearer("not-a-token")).status_code == 401
