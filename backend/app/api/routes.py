from collections import defaultdict
from datetime import date, datetime, timedelta, time, timezone
import hmac
import secrets
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.security import HTTPAuthorizationCredentials
from sqlalchemy import and_, case, func, or_, select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.dependencies import bearer_scheme, get_current_user, require_roles
from app.api.schemas import (
    AdminAnalyticsResponse,
    AuditLogPageResponse,
    AuditLogResponse,
    AnalyticsGroupSummary,
    AnalyticsRiskCounts,
    AnalyticsStudentView,
    AnalyticsSubjectSummary,
    AssessmentCreate,
    AssessmentResponse,
    AdminFacultyCreate,
    AdminFacultyPageResponse,
    AdminFacultyResponse,
    AdminFacultyUpdate,
    AdminStudentManagementCreate,
    AdminStudentPageResponse,
    AdminStudentResponse,
    AdminStudentUpdate,
    AttendanceCorrection,
    AttendanceRecordCreate,
    AttendanceRecordResponse,
    AttendanceSessionCancel,
    AttendanceSessionCreate,
    AttendanceSessionResponse,
    AttendanceSummaryResponse,
    AttendanceSubjectSummary,
    ClassTimetableCreate,
    ClassTimetableResponse,
    ClassTimetableUpdate,
    CreatedAccountResponse,
    DepartmentCreate,
    DepartmentResponse,
    DepartmentUpdate,
    EnrolledStudentResponse,
    EnrollmentCreate,
    EnrollmentResponse,
    FacultyAssignmentCreate,
    FacultyAssignmentResponse,
    FacultyAnalyticsResponse,
    FacultyOwnProfileResponse,
    FacultySubjectResponse,
    LoginRequest,
    MobileOtpRequest,
    MobileOtpVerify,
    MobileStatusResponse,
    MobileVerificationConfirm,
    MobileVerificationRequest,
    ManagedAccountCreate,
    MarkCreate,
    MarkResponse,
    MarkUpdate,
    PasswordChangeRequest,
    PasswordResetConfirm,
    PasswordResetRequest,
    StudentProfileResponse,
    StudentAnalyticsResponse,
    StudentEnrolledSubjectResponse,
    StudentResultResponse,
    StudentRegistration,
    SemesterCreate,
    SemesterResponse,
    SemesterUpdate,
    SubjectCreate,
    SubjectResponse,
    SubjectUpdate,
    TokenResponse,
    UserResponse,
    Weekday,
)
from app.analytics import (
    AssessmentObservation,
    SubjectFacts,
    analytics_rules_from_settings,
    calculate_student_analytics,
    public_rules,
    risk_category_counts,
)
from app.core.config import get_settings
from app.core.auth_support import (
    auth_limiter,
    client_ip,
    send_password_reset_email,
    shared_auth_limiter,
    token_digest,
    utc_now,
)
from app.core.sms_delivery import get_sms_provider
from app.core.security import (
    DUMMY_PASSWORD_HASH,
    create_access_token,
    hash_password,
    verify_password,
)
from app.db.session import get_db
from app.models.entities import (
    AuditLog,
    AttendanceRecord,
    AttendanceSession,
    AttendanceStatus,
    Assessment,
    AuthToken,
    ClassTimetableEntry,
    Department,
    Enrollment,
    ExamTimetable,
    FacultyAssignment,
    FacultyProfile,
    Mark,
    MobileOtpChallenge,
    Semester,
    StudentProfile,
    StudyPlan,
    Subject,
    User,
    UserRole,
)

router = APIRouter()


def _issue_session(db: Session, user: User) -> TokenResponse:
    settings = get_settings()
    session_id = UUID(bytes=secrets.token_bytes(16), version=4)
    token, expires_in = create_access_token(
        user.id,
        settings,
        token_id=session_id,
        auth_version=user.auth_version,
    )
    db.add(
        AuthToken(
            user_id=user.id,
            token_hash=token_digest(str(session_id)),
            purpose="access",
            expires_at=utc_now() + timedelta(seconds=expires_in),
        )
    )
    return TokenResponse(access_token=token, expires_in=expires_in)


def _revoke_auth_tokens(db: Session, user_id: UUID) -> None:
    now = utc_now()
    db.query(AuthToken).filter(
        AuthToken.user_id == user_id,
        AuthToken.revoked_at.is_(None),
    ).update({AuthToken.revoked_at: now}, synchronize_session=False)


def _set_account_active(db: Session, user: User, active: bool) -> None:
    if user.is_active != active:
        user.is_active = active
        user.auth_version += 1
        if not active:
            _revoke_auth_tokens(db, user.id)


def _audit_auth(db: Session, user_id: UUID | None, action: str, changes: dict | None = None) -> None:
    db.add(
        AuditLog(
            actor_user_id=user_id,
            action=action,
            entity_type="user",
            entity_id=user_id,
            changes=changes,
        )
    )


@router.get("/health", tags=["health"])
def health_check(db: Session = Depends(get_db)) -> dict[str, str]:
    """Report application health only when the configured database responds."""
    try:
        db.execute(text("SELECT 1"))
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Database unavailable") from exc
    return {"status": "ok", "database": "ok"}


def _normalize_email(email: str) -> str:
    return email.strip().lower()


def _invalid_login() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Invalid email or password",
        headers={"WWW-Authenticate": "Bearer"},
    )


def _mobile_otp_digest(challenge_id: UUID, user_id: UUID, mobile_number: str, otp: str) -> str:
    key = get_settings().auth_secret_key.get_secret_value().encode("utf-8")
    material = f"mobile-otp:{challenge_id}:{user_id}:{mobile_number}:{otp}".encode("utf-8")
    return hmac.new(key, material, "sha256").hexdigest()


def _invalid_mobile_otp() -> HTTPException:
    return HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired code")


def _new_mobile_challenge(
    db: Session, user: User, mobile_number: str, purpose: str
) -> tuple[MobileOtpChallenge, str]:
    created_at = utc_now()
    db.query(MobileOtpChallenge).filter(
        MobileOtpChallenge.user_id == user.id,
        MobileOtpChallenge.purpose == purpose,
        MobileOtpChallenge.consumed_at.is_(None),
        MobileOtpChallenge.revoked_at.is_(None),
    ).update({MobileOtpChallenge.revoked_at: created_at}, synchronize_session=False)
    challenge = MobileOtpChallenge(
        id=UUID(bytes=secrets.token_bytes(16), version=4),
        user_id=user.id,
        mobile_number=mobile_number,
        purpose=purpose,
        code_digest="",
        expires_at=created_at + timedelta(minutes=5),
    )
    otp = f"{secrets.randbelow(1_000_000):06d}"
    challenge.code_digest = _mobile_otp_digest(challenge.id, user.id, mobile_number, otp)
    db.add(challenge)
    return challenge, otp


def _ensure_academic_references(
    db: Session, department_id: UUID, semester_id: UUID
) -> None:
    if db.get(Department, department_id) is None:
        raise HTTPException(status_code=422, detail="Unknown department")
    if db.get(Semester, semester_id) is None:
        raise HTTPException(status_code=422, detail="Unknown semester")


def _ensure_no_dependents(
    db: Session,
    record_id: UUID,
    dependent_references: tuple[tuple[type, str], ...],
    detail: str,
) -> None:
    for dependent_model, field_name in dependent_references:
        foreign_key = getattr(dependent_model, field_name)
        if db.scalar(
            select(dependent_model.id).where(foreign_key == record_id).limit(1)
        ) is not None:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=detail)


def _admin_student_response(
    profile: StudentProfile,
    user: User,
    department: Department,
    semester: Semester,
) -> AdminStudentResponse:
    return AdminStudentResponse(
        user_id=user.id,
        name=profile.name,
        email=user.email,
        hall_ticket_number=profile.roll_number,
        phone_number=profile.phone_number,
        department_id=department.id,
        department_code=department.code,
        department_name=department.name,
        semester_id=semester.id,
        semester_number=semester.number,
        academic_year=semester.academic_year,
        admission_year=profile.admission_year,
        is_active=user.is_active,
        must_change_password=user.must_change_password,
        created_at=user.created_at,
    )


def _faculty_subject_ids(db: Session, faculty_profile_id: UUID) -> list[UUID]:
    return list(
        db.scalars(
            select(FacultyAssignment.subject_id)
            .join(Subject, Subject.id == FacultyAssignment.subject_id)
            .where(FacultyAssignment.faculty_id == faculty_profile_id)
            .order_by(Subject.code, Subject.id)
        )
    )


def _admin_faculty_response(
    profile: FacultyProfile,
    user: User,
    department: Department,
    subject_ids: list[UUID],
) -> AdminFacultyResponse:
    return AdminFacultyResponse(
        user_id=user.id,
        name=profile.name,
        email=user.email,
        employee_number=profile.employee_number,
        phone_number=profile.phone_number,
        department_id=department.id,
        department_code=department.code,
        department_name=department.name,
        subject_ids=subject_ids,
        is_active=user.is_active,
        must_change_password=user.must_change_password,
        created_at=user.created_at,
    )


def _validate_attendance_dates(date_from: date | None, date_to: date | None) -> None:
    if date_from is not None and date_to is not None and date_from > date_to:
        raise HTTPException(status_code=422, detail="date_from must not be after date_to")


def _faculty_profile_for_subject(db: Session, user: User, subject_id: UUID) -> FacultyProfile:
    faculty = db.scalar(select(FacultyProfile).where(FacultyProfile.user_id == user.id))
    if faculty is None:
        raise HTTPException(status_code=404, detail="Faculty profile not found")
    assigned = db.scalar(
        select(FacultyAssignment.id).where(
            FacultyAssignment.faculty_id == faculty.id,
            FacultyAssignment.subject_id == subject_id,
        )
    )
    if assigned is None:
        raise HTTPException(status_code=404, detail="Subject not found")
    return faculty


def _attendance_record_query():
    return (
        select(
            AttendanceRecord,
            StudentProfile.user_id,
            AttendanceSession,
            Subject,
            FacultyProfile.user_id,
        )
        .join(AttendanceSession, AttendanceRecord.session_id == AttendanceSession.id)
        .join(StudentProfile, AttendanceRecord.student_id == StudentProfile.id)
        .join(Subject, AttendanceSession.subject_id == Subject.id)
        .join(FacultyProfile, AttendanceSession.recorded_by_id == FacultyProfile.id)
    )


def _attendance_record_response(record, student_user_id, session, subject, faculty_user_id) -> dict[str, object]:
    return {
        "id": record.id,
        "session_id": session.id,
        "student_user_id": student_user_id,
        "subject_id": subject.id,
        "faculty_user_id": faculty_user_id,
        "timetable_entry_id": session.timetable_entry_id,
        "held_on": session.held_on,
        "session_cancelled": session.cancelled_at is not None,
        "status": record.status,
        "updated_at": record.updated_at,
    }


def _build_attendance_summary(
    db: Session,
    student_profile_id: UUID,
    *,
    subject_id: UUID | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
) -> AttendanceSummaryResponse:
    enrollment_query = select(Enrollment).where(Enrollment.student_id == student_profile_id)
    if subject_id is not None:
        enrollment_query = enrollment_query.where(Enrollment.subject_id == subject_id)
    enrollments = list(db.scalars(enrollment_query))
    if not enrollments:
        return AttendanceSummaryResponse(
            subjects=[],
            session_count=0,
            present_count=0,
            absent_count=0,
            excused_count=0,
            percentage=0.0,
        )

    enrollment_by_subject: dict[UUID, list[Enrollment]] = {}
    for enrollment in enrollments:
        enrollment_by_subject.setdefault(enrollment.subject_id, []).append(enrollment)
    session_query = (
        select(AttendanceSession, Subject)
        .join(Subject, Subject.id == AttendanceSession.subject_id)
        .where(
            AttendanceSession.subject_id.in_(enrollment_by_subject.keys()),
            AttendanceSession.cancelled_at.is_(None),
        )
    )
    if date_from is not None:
        session_query = session_query.where(AttendanceSession.held_on >= date_from)
    if date_to is not None:
        session_query = session_query.where(AttendanceSession.held_on <= date_to)
    sessions = list(db.execute(session_query.order_by(Subject.code, AttendanceSession.held_on)))
    session_ids = [session.id for session, _ in sessions]
    records_by_session = {}
    if session_ids:
        records_by_session = {
            record.session_id: record.status
            for record in db.scalars(
                select(AttendanceRecord).where(
                    AttendanceRecord.student_id == student_profile_id,
                    AttendanceRecord.session_id.in_(session_ids),
                )
            )
        }

    totals = {"session_count": 0, "present_count": 0, "absent_count": 0, "excused_count": 0}
    subject_summaries = []
    for current_subject_id, enrollment_periods in enrollment_by_subject.items():
        eligible = [
            (session, subject)
            for session, subject in sessions
            if session.subject_id == current_subject_id
            and any(
                session.held_on >= enrollment.enrolled_at.date()
                and (
                    enrollment.ended_at is None
                    or session.held_on <= enrollment.ended_at.date()
                )
                for enrollment in enrollment_periods
            )
        ]
        present_count = sum(
            records_by_session.get(session.id) == AttendanceStatus.PRESENT
            for session, _ in eligible
        )
        excused_count = sum(
            records_by_session.get(session.id) == AttendanceStatus.EXCUSED
            for session, _ in eligible
        )
        # Missing rows count as absent; EXCUSED is omitted from the denominator.
        absent_count = len(eligible) - present_count - excused_count
        denominator = len(eligible) - excused_count
        percent = round(100 * present_count / denominator, 2) if denominator else 0.0
        current_subject = next(
            (subject for _, subject in sessions if subject.id == current_subject_id), None
        )
        if current_subject is None:
            current_subject = db.get(Subject, current_subject_id)
        if current_subject is None:
            continue
        subject_summaries.append(
            AttendanceSubjectSummary(
                subject_id=current_subject.id,
                subject_code=current_subject.code,
                subject_name=current_subject.name,
                session_count=len(eligible),
                present_count=present_count,
                absent_count=absent_count,
                excused_count=excused_count,
                percentage=percent,
            )
        )
        totals["session_count"] += len(eligible)
        totals["present_count"] += present_count
        totals["absent_count"] += absent_count
        totals["excused_count"] += excused_count

    overall_denominator = totals["session_count"] - totals["excused_count"]
    overall_percentage = (
        round(100 * totals["present_count"] / overall_denominator, 2)
        if overall_denominator
        else 0.0
    )
    return AttendanceSummaryResponse(
        subjects=subject_summaries,
        **totals,
        percentage=overall_percentage,
    )


def _calculate_analytics_for_profiles(
    db: Session,
    profile_rows,
    rules,
    *,
    subject_scope_ids: set[UUID] | None = None,
) -> list[dict[str, object]]:
    profile_ids = [profile.id for profile, _user, _department, _semester in profile_rows]
    if not profile_ids or subject_scope_ids == set():
        return []

    enrollments_query = (
        select(
            Enrollment.student_id,
            Subject.id,
            Subject.code,
            Subject.name,
            Department.name,
            Semester.number,
            Semester.academic_year,
            Enrollment.enrolled_at,
            Enrollment.ended_at,
        )
        .join(Subject, Subject.id == Enrollment.subject_id)
        .join(Department, Department.id == Subject.department_id)
        .join(Semester, Semester.id == Subject.semester_id)
        .where(
            Enrollment.student_id.in_(profile_ids),
        )
    )
    if subject_scope_ids is not None:
        enrollments_query = enrollments_query.where(Subject.id.in_(subject_scope_ids))

    fact_rows: dict[tuple[UUID, UUID], dict[str, object]] = {}
    enrollment_periods: dict[tuple[UUID, UUID], list[tuple[datetime, datetime | None]]] = defaultdict(list)
    for (
        student_id,
        current_subject_id,
        code,
        name,
        department_name,
        sem_number,
        academic_year,
        enrolled_at,
        ended_at,
    ) in db.execute(enrollments_query.order_by(Subject.code, Enrollment.student_id, Enrollment.enrolled_at)):
        key = (student_id, current_subject_id)
        enrollment_periods[key].append((enrolled_at, ended_at))
        fact_rows.setdefault(key, {
            "subject_id": current_subject_id,
            "subject_code": code,
            "subject_name": name,
            "department_name": department_name,
            "semester_number": sem_number,
            "academic_year": academic_year,
            "is_currently_enrolled": False,
            "attendance_sessions": 0,
            "attendance_recorded": 0,
            "attendance_present": 0,
            "attendance_absent": 0,
            "attendance_excused": 0,
            "published_assessments": 0,
            "pending_assessments": 0,
            "graded_assessments": [],
        })

    if not fact_rows:
        return [
            {
                "student_user_id": user.id,
                "name": profile.name,
                "roll_number": profile.roll_number,
                "department_id": department.id,
                "department_code": department.code,
                "department_name": department.name,
                "semester_id": semester.id,
                "semester_number": semester.number,
                "academic_year": semester.academic_year,
                "analytics": calculate_student_analytics([], rules),
            }
            for profile, user, department, semester in profile_rows
        ]

    active_subject_ids = {subject_id for _student_id, subject_id in fact_rows}
    attendance_query = (
        select(Enrollment.student_id, Subject.id, AttendanceSession.id, AttendanceRecord.status)
        .join(Subject, Subject.id == Enrollment.subject_id)
        .join(AttendanceSession, AttendanceSession.subject_id == Subject.id)
        .outerjoin(
            AttendanceRecord,
            and_(
                AttendanceRecord.session_id == AttendanceSession.id,
                AttendanceRecord.student_id == Enrollment.student_id,
            ),
        )
        .where(
            Enrollment.student_id.in_(profile_ids),
            Enrollment.subject_id.in_(active_subject_ids),
            AttendanceSession.cancelled_at.is_(None),
            AttendanceSession.held_on >= func.date(Enrollment.enrolled_at),
            or_(Enrollment.ended_at.is_(None), AttendanceSession.held_on <= func.date(Enrollment.ended_at)),
        )
    )
    if subject_scope_ids is not None:
        attendance_query = attendance_query.where(Subject.id.in_(subject_scope_ids))
    seen_attendance_sessions: set[tuple[UUID, UUID]] = set()
    for student_id, current_subject_id, session_id, attendance_status in db.execute(attendance_query):
        session_key = (student_id, session_id)
        if session_key in seen_attendance_sessions:
            continue
        seen_attendance_sessions.add(session_key)
        facts = fact_rows.get((student_id, current_subject_id))
        if facts is None:
            continue
        facts["attendance_sessions"] += 1
        if attendance_status is not None:
            facts["attendance_recorded"] += 1
        if attendance_status == AttendanceStatus.PRESENT:
            facts["attendance_present"] += 1
        elif attendance_status == AttendanceStatus.ABSENT:
            facts["attendance_absent"] += 1
        elif attendance_status == AttendanceStatus.EXCUSED:
            facts["attendance_excused"] += 1

    assessment_query = (
        select(
            Enrollment.student_id,
            Subject.id,
            Assessment.id,
            Assessment.assessment_date,
            Assessment.max_marks,
            Mark.score,
        )
        .join(Subject, Subject.id == Enrollment.subject_id)
        .join(Assessment, Assessment.subject_id == Subject.id)
        .outerjoin(
            Mark,
            and_(Mark.assessment_id == Assessment.id, Mark.student_id == Enrollment.student_id),
        )
        .where(
            Enrollment.student_id.in_(profile_ids),
            Enrollment.subject_id.in_(active_subject_ids),
            Assessment.is_published.is_(True),
            Assessment.assessment_date.is_not(None),
            Assessment.assessment_date >= func.date(Enrollment.enrolled_at),
            or_(Enrollment.ended_at.is_(None), Assessment.assessment_date <= func.date(Enrollment.ended_at)),
        )
        .order_by(Subject.code, Assessment.assessment_date)
    )
    if subject_scope_ids is not None:
        assessment_query = assessment_query.where(Subject.id.in_(subject_scope_ids))
    seen_assessments: set[tuple[UUID, UUID]] = set()
    for student_id, current_subject_id, assessment_id, assessment_date, maximum, score in db.execute(
        assessment_query
    ):
        assessment_key = (student_id, assessment_id)
        if assessment_key in seen_assessments:
            continue
        seen_assessments.add(assessment_key)
        facts = fact_rows.get((student_id, current_subject_id))
        if facts is None:
            continue
        facts["published_assessments"] += 1
        if score is None or score < 0 or score > maximum or maximum <= 0:
            facts["pending_assessments"] += 1
            continue
        facts["graded_assessments"].append(
            AssessmentObservation(
                assessment_date=assessment_date,
                score=float(score),
                max_marks=float(maximum),
            )
        )

    rows: list[dict[str, object]] = []
    for profile, user, department, semester in profile_rows:
        facts = [
            SubjectFacts(
                **{
                    **values,
                    "is_currently_enrolled": any(
                        ended_at is None
                        for _enrolled_at, ended_at in enrollment_periods[(student_id, _subject_id)]
                    ),
                    "graded_assessments": tuple(values["graded_assessments"]),
                }
            )
            for (student_id, _subject_id), values in fact_rows.items()
            if student_id == profile.id
        ]
        rows.append(
            {
                "student_user_id": user.id,
                "name": profile.name,
                "roll_number": profile.roll_number,
                "department_id": department.id,
                "department_code": department.code,
                "department_name": department.name,
                "semester_id": semester.id,
                "semester_number": semester.number,
                "academic_year": semester.academic_year,
                "analytics": calculate_student_analytics(facts, rules),
            }
        )
    return rows


def _average_or_none(values: list[float]) -> float | None:
    return round(sum(values) / len(values), 2) if values else None


def _admin_analytics_response(
    students: list[dict[str, object]], rules, *, attention_offset: int = 0, attention_limit: int = 100
) -> AdminAnalyticsResponse:
    risk_counts = risk_category_counts(students)
    attendance_percentages = [
        float(student["analytics"]["attendance"]["percentage"])
        for student in students
        if student["analytics"]["attendance"]["percentage"] is not None
    ]
    assessment_percentages = [
        float(student["analytics"]["assessment"]["average_percentage"])
        for student in students
        if student["analytics"]["assessment"]["average_percentage"] is not None
    ]
    attendance_distribution = {
        "<50%": 0,
        "50–<75%": 0,
        "75–100%": 0,
        "Insufficient data": len(students) - len(attendance_percentages),
    }
    for percentage in attendance_percentages:
        attendance_distribution["<50%" if percentage < 50 else "50–<75%" if percentage < 75 else "75–100%"] += 1
    assessment_distribution = {
        "<40%": 0,
        "40–<60%": 0,
        "60–<80%": 0,
        "80–100%": 0,
        "Insufficient data": len(students) - len(assessment_percentages),
    }
    for percentage in assessment_percentages:
        bucket = "<40%" if percentage < 40 else "40–<60%" if percentage < 60 else "60–<80%" if percentage < 80 else "80–100%"
        assessment_distribution[bucket] += 1

    def group_by(field_id: str, label_builder) -> list[AnalyticsGroupSummary]:
        grouped: dict[UUID, list[dict[str, object]]] = defaultdict(list)
        for student in students:
            grouped[student[field_id]].append(student)
        summaries = []
        for group_id, group_students in grouped.items():
            group_attendance = [
                float(item["analytics"]["attendance"]["percentage"])
                for item in group_students
                if item["analytics"]["attendance"]["percentage"] is not None
            ]
            group_assessments = [
                float(item["analytics"]["assessment"]["average_percentage"])
                for item in group_students
                if item["analytics"]["assessment"]["average_percentage"] is not None
            ]
            summaries.append(
                AnalyticsGroupSummary(
                    id=group_id,
                    label=label_builder(group_students[0]),
                    student_count=len(group_students),
                    attendance_student_count=len(group_attendance),
                    average_attendance_percentage=_average_or_none(group_attendance),
                    assessment_student_count=len(group_assessments),
                    average_assessment_percentage=_average_or_none(group_assessments),
                )
            )
        return sorted(summaries, key=lambda item: item.label)

    department_performance = group_by(
        "department_id", lambda student: f"{student['department_code']} · {student['department_name']}"
    )
    semester_performance = group_by(
        "semester_id",
        lambda student: f"Semester {student['semester_number']} · {student['academic_year']}",
    )

    subject_groups: dict[UUID, list[dict[str, object]]] = defaultdict(list)
    for student in students:
        for subject in student["analytics"]["subjects"]:
            subject_groups[subject["subject_id"]].append(subject)
    subject_performance = []
    for subject_id, group in subject_groups.items():
        attendance_values = [
            float(item["attendance"]["percentage"])
            for item in group
            if item["attendance"]["percentage"] is not None
        ]
        assessment_values = [
            float(item["assessment"]["average_percentage"])
            for item in group
            if item["assessment"]["average_percentage"] is not None
        ]
        first = group[0]
        subject_performance.append(
            AnalyticsSubjectSummary(
                subject_id=subject_id,
                subject_code=first["subject_code"],
                subject_name=first["subject_name"],
                department_name=first["department_name"],
                semester_number=first["semester_number"],
                enrolled_student_count=len(group),
                attendance_student_count=len(attendance_values),
                average_attendance_percentage=_average_or_none(attendance_values),
                assessment_student_count=len(assessment_values),
                average_assessment_percentage=_average_or_none(assessment_values),
            )
        )
    subject_performance.sort(key=lambda item: (item.subject_code, item.subject_name))

    attention_students = [
        student
        for student in students
        if student["analytics"]["risk"]["category"] in {"medium", "high"}
    ]
    attention_students.sort(
        key=lambda item: (
            0 if item["analytics"]["risk"]["category"] == "high" else 1,
            -(item["analytics"]["risk"]["score"] or 0),
            item["roll_number"],
        )
    )
    return AdminAnalyticsResponse(
        rules=public_rules(rules),
        active_student_count=len(students),
        risk_counts=AnalyticsRiskCounts(**risk_counts),
        attendance_distribution=[
            {"label": label, "count": count} for label, count in attendance_distribution.items()
        ],
        assessment_distribution=[
            {"label": label, "count": count} for label, count in assessment_distribution.items()
        ],
        department_performance=department_performance,
        semester_performance=semester_performance,
        subject_performance=subject_performance,
        attention_student_count=len(attention_students),
        students_requiring_attention_offset=attention_offset,
        students_requiring_attention_limit=attention_limit,
        students_requiring_attention=[
            AnalyticsStudentView(**student)
            for student in attention_students[attention_offset : attention_offset + attention_limit]
        ],
    )


def _student_enrolled_on(
    db: Session,
    student_profile_id: UUID,
    subject_id: UUID,
    on_date: date,
) -> bool:
    periods = db.scalars(
        select(Enrollment).where(
            Enrollment.student_id == student_profile_id,
            Enrollment.subject_id == subject_id,
        )
    )
    return any(
        on_date >= enrollment.enrolled_at.date()
        and (enrollment.ended_at is None or on_date <= enrollment.ended_at.date())
        for enrollment in periods
    )


def _assessment_for_faculty(
    db: Session, faculty_user: User, assessment_id: UUID
) -> tuple[Assessment, FacultyProfile]:
    assessment = db.get(Assessment, assessment_id)
    if assessment is None:
        raise HTTPException(status_code=404, detail="Assessment not found")
    faculty = _faculty_profile_for_subject(db, faculty_user, assessment.subject_id)
    return assessment, faculty


def _mark_response(mark: Mark, assessment: Assessment, subject: Subject, student_user_id: UUID):
    return {
        "id": mark.id,
        "assessment_id": assessment.id,
        "subject_id": subject.id,
        "student_user_id": student_user_id,
        "score": mark.score,
        "max_marks": assessment.max_marks,
        "percentage": round(float(mark.score / assessment.max_marks * 100), 2),
        "assessment_type": assessment.assessment_type,
        "assessment_date": assessment.assessment_date,
        "is_published": assessment.is_published,
    }


def _resolve_assigned_faculty(
    db: Session, faculty_user_id: UUID, subject_id: UUID
) -> tuple[User, FacultyProfile]:
    faculty_user = db.get(User, faculty_user_id)
    if faculty_user is None:
        raise HTTPException(status_code=404, detail="Faculty account not found")
    if faculty_user.role != UserRole.FACULTY:
        raise HTTPException(status_code=422, detail="Account must have the faculty role")
    if not faculty_user.is_active:
        raise HTTPException(status_code=422, detail="Faculty account must be active")
    faculty_profile = db.scalar(
        select(FacultyProfile).where(FacultyProfile.user_id == faculty_user.id)
    )
    if faculty_profile is None:
        raise HTTPException(status_code=422, detail="Faculty profile not found")
    assigned = db.scalar(
        select(FacultyAssignment.id).where(
            FacultyAssignment.faculty_id == faculty_profile.id,
            FacultyAssignment.subject_id == subject_id,
        )
    )
    if assigned is None:
        raise HTTPException(status_code=422, detail="Faculty member is not assigned to this subject")
    return faculty_user, faculty_profile


def _lock_timetable_resources(
    db: Session,
    faculty_user_ids: set[UUID],
    semester_ids: set[UUID],
) -> None:
    ordered_users = sorted(faculty_user_ids, key=str)
    ordered_semesters = sorted(semester_ids, key=str)
    if ordered_users:
        list(
            db.scalars(
                select(User.id)
                .where(User.id.in_(ordered_users))
                .order_by(User.id)
                .with_for_update()
            )
        )
    if ordered_semesters:
        list(
            db.scalars(
                select(Semester.id)
                .where(Semester.id.in_(ordered_semesters))
                .order_by(Semester.id)
                .with_for_update()
            )
        )


def _check_timetable_conflicts(
    db: Session,
    *,
    subject: Subject,
    faculty_profile_id: UUID,
    weekday: str,
    starts_at: time,
    ends_at: time,
    exclude_id: UUID | None = None,
) -> None:
    overlaps = [
        ClassTimetableEntry.weekday == weekday,
        ClassTimetableEntry.cancelled_at.is_(None),
        ClassTimetableEntry.starts_at < ends_at,
        ClassTimetableEntry.ends_at > starts_at,
    ]
    if exclude_id is not None:
        overlaps.append(ClassTimetableEntry.id != exclude_id)
    faculty_conflict = db.scalar(
        select(ClassTimetableEntry.id)
        .where(*overlaps, ClassTimetableEntry.faculty_profile_id == faculty_profile_id)
        .limit(1)
        .with_for_update()
    )
    if faculty_conflict is not None:
        raise HTTPException(status_code=409, detail="Faculty member has an overlapping class")
    group_conflict = db.scalar(
        select(ClassTimetableEntry.id)
        .join(Subject, Subject.id == ClassTimetableEntry.subject_id)
        .where(
            *overlaps,
            Subject.department_id == subject.department_id,
            Subject.semester_id == subject.semester_id,
        )
        .limit(1)
        .with_for_update()
    )
    if group_conflict is not None:
        raise HTTPException(status_code=409, detail="Student group has an overlapping class")


def _class_timetable_response(entry, subject, faculty_user_id: UUID) -> dict[str, object]:
    return {
        "id": entry.id,
        "subject_id": subject.id,
        "subject_code": subject.code,
        "subject_name": subject.name,
        "faculty_user_id": faculty_user_id,
        "weekday": entry.weekday,
        "starts_at": entry.starts_at,
        "ends_at": entry.ends_at,
        "department_id": subject.department_id,
        "semester_id": subject.semester_id,
        "cancelled_at": entry.cancelled_at,
    }


def _timetable_weekday_order():
    return case(
        {
            "monday": 0,
            "tuesday": 1,
            "wednesday": 2,
            "thursday": 3,
            "friday": 4,
            "saturday": 5,
            "sunday": 6,
        },
        value=ClassTimetableEntry.weekday,
    )


@router.post(
    "/auth/register",
    response_model=UserResponse,
    status_code=status.HTTP_202_ACCEPTED,
    tags=["authentication"],
)
def register_student(
    payload: StudentRegistration,
    request: Request,
    db: Session = Depends(get_db),
) -> User:
    """Public registration always creates a student; role is not accepted from the caller."""
    settings = get_settings()
    auth_limiter.consume(
        "registration",
        auth_limiter.client_key(request),
        settings.auth_registration_requests_per_window,
        settings.auth_registration_window_seconds,
    )
    _ensure_academic_references(db, payload.department_id, payload.semester_id)
    user = User(
        email=_normalize_email(str(payload.email)),
        password_hash=hash_password(payload.password),
        role=UserRole.STUDENT,
        is_active=False,
    )
    db.add(user)
    try:
        db.flush()
        db.add(
            StudentProfile(
                user_id=user.id,
                roll_number=payload.roll_number,
                department_id=payload.department_id,
                semester_id=payload.semester_id,
                admission_year=payload.admission_year,
            )
        )
        db.add(AuditLog(action="student.registered", entity_type="user", entity_id=user.id))
        db.commit()
        db.refresh(user)
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email or roll number is already registered",
        ) from exc
    return user


@router.post(
    "/auth/mobile/request-otp",
    status_code=status.HTTP_202_ACCEPTED,
    tags=["authentication"],
)
def request_mobile_login_otp(
    payload: MobileOtpRequest,
    request: Request,
    db: Session = Depends(get_db),
) -> dict[str, str]:
    settings = get_settings()
    mobile_number = payload.mobile_number.strip()
    ip_key = client_ip(request, settings)
    shared_auth_limiter.consume(
        db, "mobile_otp_request_ip", ip_key,
        settings.auth_mobile_otp_requests_per_window,
        settings.auth_mobile_otp_request_window_seconds,
    )
    shared_auth_limiter.consume(
        db, "mobile_otp_request_number", mobile_number,
        settings.auth_mobile_otp_requests_per_window,
        settings.auth_mobile_otp_request_window_seconds,
    )
    now = utc_now()
    user = db.scalar(
        select(User).where(
            User.mobile_number == mobile_number,
            User.mobile_verified_at.is_not(None),
            User.is_active.is_(True),
        ).with_for_update()
    )
    duplicate_number = user is not None and db.scalar(
        select(User.id).where(User.mobile_number == mobile_number, User.id != user.id)
    ) is not None
    if user is not None and not duplicate_number:
        try:
            cooldown_started = shared_auth_limiter.consume(
                db, "mobile_otp_resend", mobile_number, 1,
                settings.auth_mobile_otp_resend_cooldown_seconds,
            )
        except HTTPException as exc:
            if exc.status_code != status.HTTP_429_TOO_MANY_REQUESTS:
                raise
        else:
            challenge, otp = _new_mobile_challenge(db, user, mobile_number, "mobile_login")
            db.commit()
            try:
                get_sms_provider(settings).send(
                    mobile_number,
                    f"Your CampusConnect sign-in code is {otp}. It expires in 5 minutes.",
                )
            except Exception:
                db.query(MobileOtpChallenge).filter(
                    MobileOtpChallenge.id == challenge.id,
                    MobileOtpChallenge.consumed_at.is_(None),
                ).update({MobileOtpChallenge.revoked_at: utc_now()}, synchronize_session=False)
                db.commit()
                shared_auth_limiter.clear_reservation(
                    db, "mobile_otp_resend", mobile_number, cooldown_started
                )
                db.commit()
    return {"detail": "If the mobile account is eligible, a sign-in code will be sent."}


@router.post(
    "/auth/mobile/verify-otp",
    response_model=TokenResponse,
    tags=["authentication"],
)
def verify_mobile_login_otp(
    payload: MobileOtpVerify,
    request: Request,
    db: Session = Depends(get_db),
) -> TokenResponse:
    settings = get_settings()
    mobile_number = payload.mobile_number.strip()
    ip_key = client_ip(request, settings)
    shared_auth_limiter.consume(
        db, "mobile_otp_verify_ip", ip_key,
        settings.auth_mobile_otp_verifications_per_window,
        settings.auth_mobile_otp_verification_window_seconds,
    )
    shared_auth_limiter.consume(
        db, "mobile_otp_verify_number", mobile_number,
        settings.auth_mobile_otp_verifications_per_window,
        settings.auth_mobile_otp_verification_window_seconds,
    )
    user = db.scalar(
        select(User).where(
            User.mobile_number == mobile_number,
            User.mobile_verified_at.is_not(None),
            User.is_active.is_(True),
        )
    )
    challenge = None
    if user is not None:
        challenge = db.scalar(
            select(MobileOtpChallenge)
            .where(
                MobileOtpChallenge.user_id == user.id,
                MobileOtpChallenge.mobile_number == mobile_number,
                MobileOtpChallenge.purpose == "mobile_login",
                MobileOtpChallenge.consumed_at.is_(None),
                MobileOtpChallenge.revoked_at.is_(None),
            )
            .order_by(MobileOtpChallenge.created_at.desc())
            .limit(1)
            .with_for_update()
        )
    if challenge is None:
        hmac.compare_digest(
            _mobile_otp_digest(UUID(int=0), user.id if user else UUID(int=0), mobile_number, payload.otp),
            "0" * 64,
        )
        raise _invalid_mobile_otp()
    now = utc_now()
    candidate = _mobile_otp_digest(challenge.id, user.id, mobile_number, payload.otp)
    if not hmac.compare_digest(candidate, challenge.code_digest):
        db.execute(
            update(MobileOtpChallenge)
            .where(
                MobileOtpChallenge.id == challenge.id,
                MobileOtpChallenge.code_digest != candidate,
                MobileOtpChallenge.consumed_at.is_(None),
                MobileOtpChallenge.revoked_at.is_(None),
                MobileOtpChallenge.expires_at > now,
                MobileOtpChallenge.attempts < settings.auth_mobile_otp_max_attempts,
            )
            .values(attempts=MobileOtpChallenge.attempts + 1)
            .execution_options(synchronize_session=False)
        )
        db.execute(
            update(MobileOtpChallenge)
            .where(
                MobileOtpChallenge.id == challenge.id,
                MobileOtpChallenge.attempts >= settings.auth_mobile_otp_max_attempts,
                MobileOtpChallenge.consumed_at.is_(None),
                MobileOtpChallenge.revoked_at.is_(None),
            )
            .values(revoked_at=now)
            .execution_options(synchronize_session=False)
        )
        db.commit()
        raise _invalid_mobile_otp()

    consumed = db.execute(
        update(MobileOtpChallenge)
        .where(
            MobileOtpChallenge.id == challenge.id,
            MobileOtpChallenge.code_digest == candidate,
            MobileOtpChallenge.consumed_at.is_(None),
            MobileOtpChallenge.revoked_at.is_(None),
            MobileOtpChallenge.expires_at > now,
            MobileOtpChallenge.attempts < settings.auth_mobile_otp_max_attempts,
        )
        .values(consumed_at=now)
        .execution_options(synchronize_session=False)
    )
    if consumed.rowcount != 1:
        db.commit()
        raise _invalid_mobile_otp()
    token_response = _issue_session(db, user)
    _audit_auth(db, user.id, "auth.mobile_login_succeeded", {"result": "success"})
    db.commit()
    return token_response


@router.get(
    "/auth/mobile/status",
    response_model=MobileStatusResponse,
    tags=["authentication"],
)
def read_mobile_status(user: User = Depends(get_current_user)) -> MobileStatusResponse:
    return MobileStatusResponse(
        mobile_number=user.mobile_number,
        verified=user.mobile_number is not None and user.mobile_verified_at is not None,
    )


@router.post(
    "/auth/mobile/verification/request",
    status_code=status.HTTP_202_ACCEPTED,
    tags=["authentication"],
)
def request_mobile_verification(
    payload: MobileVerificationRequest,
    request: Request,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, str]:
    settings = get_settings()
    if user.must_change_password:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Change your initial password to continue")
    user = db.scalar(select(User).where(User.id == user.id).with_for_update())
    if user is None or not user.is_active:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired access token")
    mobile_number = payload.mobile_number.strip()
    if not verify_password(payload.current_password, user.password_hash):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Current password is incorrect")
    duplicate_number = db.scalar(
        select(User.id).where(User.mobile_number == mobile_number, User.id != user.id)
    ) is not None
    ip_key = client_ip(request, settings)
    shared_auth_limiter.consume(
        db, "mobile_verify_ip", ip_key,
        settings.auth_mobile_otp_requests_per_window,
        settings.auth_mobile_otp_request_window_seconds,
    )
    shared_auth_limiter.consume(
        db, "mobile_verify_user", str(user.id),
        settings.auth_mobile_otp_requests_per_window,
        settings.auth_mobile_otp_request_window_seconds,
    )
    if duplicate_number:
        response = {"detail": "If the number is available, a verification code will be sent."}
        if settings.sms_provider == "mock":
            response["delivery_mode"] = "mock"
        return response
    now = utc_now()
    cooldown_started = shared_auth_limiter.consume(
        db, "mobile_verify_resend", str(user.id), 1,
        settings.auth_mobile_otp_resend_cooldown_seconds,
    )
    challenge, otp = _new_mobile_challenge(db, user, mobile_number, "mobile_verify")
    db.commit()
    try:
        get_sms_provider(settings).send(
            mobile_number,
            f"Your CampusConnect mobile verification code is {otp}. It expires in 5 minutes.",
        )
    except Exception:
        db.query(MobileOtpChallenge).filter(
            MobileOtpChallenge.id == challenge.id,
            MobileOtpChallenge.consumed_at.is_(None),
        ).update({MobileOtpChallenge.revoked_at: utc_now()}, synchronize_session=False)
        db.commit()
        shared_auth_limiter.clear_reservation(
            db, "mobile_verify_resend", str(user.id), cooldown_started
        )
        db.commit()
    response = {"detail": "If the number is available, a verification code will be sent."}
    if settings.sms_provider == "mock":
        # This is configuration metadata only; the OTP remains in the mock provider's
        # in-process capture and is never returned by the API.
        response["delivery_mode"] = "mock"
    return response


@router.post(
    "/auth/mobile/verification/confirm",
    tags=["authentication"],
)
def confirm_mobile_verification(
    payload: MobileVerificationConfirm,
    request: Request,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, str]:
    settings = get_settings()
    if user.must_change_password:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Change your initial password to continue")
    user = db.scalar(select(User).where(User.id == user.id).with_for_update())
    if user is None or not user.is_active:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired access token")
    mobile_number = payload.mobile_number.strip()
    ip_key = client_ip(request, settings)
    shared_auth_limiter.consume(
        db, "mobile_verify_code_ip", ip_key,
        settings.auth_mobile_otp_verifications_per_window,
        settings.auth_mobile_otp_verification_window_seconds,
    )
    shared_auth_limiter.consume(
        db, "mobile_verify_code_user", str(user.id),
        settings.auth_mobile_otp_verifications_per_window,
        settings.auth_mobile_otp_verification_window_seconds,
    )
    challenge = db.scalar(
        select(MobileOtpChallenge)
        .where(
            MobileOtpChallenge.user_id == user.id,
            MobileOtpChallenge.mobile_number == mobile_number,
            MobileOtpChallenge.purpose == "mobile_verify",
            MobileOtpChallenge.consumed_at.is_(None),
            MobileOtpChallenge.revoked_at.is_(None),
        )
        .order_by(MobileOtpChallenge.created_at.desc())
        .limit(1)
        .with_for_update()
    )
    if challenge is None:
        raise _invalid_mobile_otp()
    now = utc_now()
    candidate = _mobile_otp_digest(challenge.id, user.id, mobile_number, payload.otp)
    if not hmac.compare_digest(candidate, challenge.code_digest):
        db.execute(
            update(MobileOtpChallenge)
            .where(
                MobileOtpChallenge.id == challenge.id,
                MobileOtpChallenge.code_digest != candidate,
                MobileOtpChallenge.consumed_at.is_(None),
                MobileOtpChallenge.revoked_at.is_(None),
                MobileOtpChallenge.expires_at > now,
                MobileOtpChallenge.attempts < settings.auth_mobile_otp_max_attempts,
            )
            .values(attempts=MobileOtpChallenge.attempts + 1)
            .execution_options(synchronize_session=False)
        )
        db.execute(
            update(MobileOtpChallenge)
            .where(
                MobileOtpChallenge.id == challenge.id,
                MobileOtpChallenge.attempts >= settings.auth_mobile_otp_max_attempts,
                MobileOtpChallenge.consumed_at.is_(None),
                MobileOtpChallenge.revoked_at.is_(None),
            )
            .values(revoked_at=now)
            .execution_options(synchronize_session=False)
        )
        db.commit()
        raise _invalid_mobile_otp()

    consumed = db.execute(
        update(MobileOtpChallenge)
        .where(
            MobileOtpChallenge.id == challenge.id,
            MobileOtpChallenge.code_digest == candidate,
            MobileOtpChallenge.consumed_at.is_(None),
            MobileOtpChallenge.revoked_at.is_(None),
            MobileOtpChallenge.expires_at > now,
            MobileOtpChallenge.attempts < settings.auth_mobile_otp_max_attempts,
        )
        .values(consumed_at=now)
        .execution_options(synchronize_session=False)
    )
    if consumed.rowcount != 1:
        db.commit()
        raise _invalid_mobile_otp()
    duplicate = db.scalar(
        select(User.id).where(User.mobile_number == mobile_number, User.id != user.id)
    )
    if duplicate is not None:
        challenge.revoked_at = now
        db.commit()
        raise _invalid_mobile_otp()
    try:
        user.mobile_number = mobile_number
        user.mobile_verified_at = now
        _audit_auth(db, user.id, "auth.mobile_number_verified", {"result": "success"})
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise _invalid_mobile_otp() from exc
    return {"detail": "Mobile number verified for sign in."}


@router.post(
    "/auth/login",
    response_model=TokenResponse,
    tags=["authentication"],
)
def login(
    payload: LoginRequest,
    request: Request,
    db: Session = Depends(get_db),
) -> TokenResponse:
    settings = get_settings()
    client_key = auth_limiter.client_key(request)
    email = _normalize_email(str(payload.email))
    rate_limit_keys = (
        ("login_ip", client_key),
        ("login_account", token_digest(email)),
    )
    auth_limiter.check_many(
        rate_limit_keys,
        settings.auth_login_failures_per_window,
        settings.auth_login_window_seconds,
    )
    user = db.scalar(select(User).where(User.email == email))
    password_valid = verify_password(
        payload.password,
        user.password_hash if user is not None else DUMMY_PASSWORD_HASH,
    )
    if user is None or not password_valid or not user.is_active:
        auth_limiter.record_many(
            rate_limit_keys,
            settings.auth_login_window_seconds,
            limit=settings.auth_login_failures_per_window,
        )
        _audit_auth(db, user.id if user is not None else None, "auth.login_failed", {"result": "failure"})
        db.commit()
        raise _invalid_login()
    auth_limiter.clear_many(rate_limit_keys)
    token_response = _issue_session(db, user)
    _audit_auth(db, user.id, "auth.login_succeeded", {"result": "success"})
    db.commit()
    return token_response


@router.post("/auth/logout", status_code=status.HTTP_204_NO_CONTENT, tags=["authentication"])
def logout(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    if credentials is not None:
        try:
            from app.core.security import decode_access_claims

            session_id = UUID(decode_access_claims(credentials.credentials, get_settings())["jti"])
        except (ValueError, KeyError):
            session_id = None
        if session_id is not None:
            session = db.scalar(
                select(AuthToken).where(
                    AuthToken.user_id == user.id,
                    AuthToken.token_hash == token_digest(str(session_id)),
                    AuthToken.purpose == "access",
                    AuthToken.revoked_at.is_(None),
                )
            )
            if session is not None:
                session.revoked_at = utc_now()
                _audit_auth(db, user.id, "auth.logout", {"result": "success"})
                db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/auth/change-password", response_model=TokenResponse, tags=["authentication"])
def change_password(
    payload: PasswordChangeRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> TokenResponse:
    if not verify_password(payload.current_password, user.password_hash):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Current password is incorrect")
    user.password_hash = hash_password(payload.new_password)
    user.must_change_password = False
    user.auth_version += 1
    _revoke_auth_tokens(db, user.id)
    response = _issue_session(db, user)
    _audit_auth(db, user.id, "auth.password_changed", {"result": "success"})
    db.commit()
    return response


@router.post(
    "/auth/password-reset/request",
    status_code=status.HTTP_202_ACCEPTED,
    tags=["authentication"],
)
def request_password_reset(
    payload: PasswordResetRequest,
    request: Request,
    db: Session = Depends(get_db),
) -> dict[str, str]:
    settings = get_settings()
    client_key = auth_limiter.client_key(request)
    auth_limiter.consume(
        "password_reset",
        client_key,
        settings.auth_password_reset_requests_per_window,
        settings.auth_password_reset_window_seconds,
    )
    user = db.scalar(select(User).where(User.email == _normalize_email(str(payload.email))))
    if user is not None and user.is_active and settings.smtp_host and settings.smtp_from_email:
        now = utc_now()
        db.query(AuthToken).filter(
            AuthToken.user_id == user.id,
            AuthToken.purpose == "password_reset",
            AuthToken.used_at.is_(None),
            AuthToken.revoked_at.is_(None),
        ).update({AuthToken.revoked_at: now}, synchronize_session=False)
        raw_token = secrets.token_urlsafe(32)
        db.add(
            AuthToken(
                user_id=user.id,
                token_hash=token_digest(raw_token),
                purpose="password_reset",
                expires_at=now + timedelta(minutes=30),
            )
        )
        _audit_auth(db, user.id, "auth.password_reset_requested", {"result": "requested"})
        db.commit()
        try:
            send_password_reset_email(user.email, raw_token, settings)
        except Exception:
            db.query(AuthToken).filter(
                AuthToken.token_hash == token_digest(raw_token),
                AuthToken.purpose == "password_reset",
                AuthToken.revoked_at.is_(None),
            ).update({AuthToken.revoked_at: utc_now()}, synchronize_session=False)
            db.commit()
    return {"detail": "If the account is eligible, password reset instructions will be sent."}


@router.post("/auth/password-reset/confirm", tags=["authentication"])
def confirm_password_reset(
    payload: PasswordResetConfirm,
    db: Session = Depends(get_db),
) -> dict[str, str]:
    now = utc_now()
    reset = db.scalar(
        select(AuthToken)
        .where(
            AuthToken.token_hash == token_digest(payload.token),
            AuthToken.purpose == "password_reset",
            AuthToken.used_at.is_(None),
            AuthToken.revoked_at.is_(None),
            AuthToken.expires_at > now,
        )
        .with_for_update()
    )
    user = db.get(User, reset.user_id) if reset is not None else None
    if reset is None or user is None or not user.is_active:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Reset link is invalid or expired")
    reset.used_at = now
    user.password_hash = hash_password(payload.new_password)
    user.must_change_password = False
    user.auth_version += 1
    _revoke_auth_tokens(db, user.id)
    _audit_auth(db, user.id, "auth.password_reset_completed", {"result": "success"})
    db.commit()
    return {"detail": "Password updated. Sign in with your new password."}


@router.get("/auth/me", response_model=UserResponse, tags=["authentication"])
def read_current_user(user: User = Depends(get_current_user)) -> User:
    return user


@router.get(
    "/students/me",
    response_model=StudentProfileResponse,
    tags=["student"],
)
def read_own_student_profile(
    user: User = Depends(require_roles(UserRole.STUDENT)),
    db: Session = Depends(get_db),
) -> StudentProfileResponse:
    row = db.execute(
        select(StudentProfile, Department, Semester)
        .join(Department, Department.id == StudentProfile.department_id)
        .join(Semester, Semester.id == StudentProfile.semester_id)
        .where(StudentProfile.user_id == user.id)
    ).first()
    if row is None:
        raise HTTPException(status_code=404, detail="Student profile not found")
    profile, department, semester = row
    return StudentProfileResponse(
        id=profile.id,
        user_id=user.id,
        name=profile.name,
        email=user.email,
        roll_number=profile.roll_number,
        department_id=department.id,
        department_code=department.code,
        department_name=department.name,
        semester_id=semester.id,
        semester_number=semester.number,
        academic_year=semester.academic_year,
        admission_year=profile.admission_year,
    )


@router.get(
    "/students/subjects",
    response_model=list[StudentEnrolledSubjectResponse],
    tags=["student"],
)
def read_own_enrolled_subjects(
    user: User = Depends(require_roles(UserRole.STUDENT)),
    db: Session = Depends(get_db),
) -> list[dict[str, UUID | str | int]]:
    profile_id = db.scalar(select(StudentProfile.id).where(StudentProfile.user_id == user.id))
    if profile_id is None:
        raise HTTPException(status_code=404, detail="Student profile not found")
    rows = db.execute(
        select(Enrollment.id, Subject)
        .join(Subject, Enrollment.subject_id == Subject.id)
        .where(Enrollment.student_id == profile_id, Enrollment.ended_at.is_(None))
        .order_by(Subject.code)
    )
    return [
        {
            "enrollment_id": enrollment_id,
            "id": subject.id,
            "code": subject.code,
            "name": subject.name,
            "department_id": subject.department_id,
            "semester_id": subject.semester_id,
            "credits": subject.credits,
        }
        for enrollment_id, subject in rows
    ]


@router.get(
    "/faculty/subjects",
    response_model=list[FacultySubjectResponse],
    tags=["faculty"],
)
def read_assigned_subjects(
    user: User = Depends(require_roles(UserRole.FACULTY)),
    db: Session = Depends(get_db),
) -> list[Subject]:
    faculty_id = db.scalar(select(FacultyProfile.id).where(FacultyProfile.user_id == user.id))
    if faculty_id is None:
        raise HTTPException(status_code=404, detail="Faculty profile not found")
    return list(
        db.scalars(
            select(Subject)
            .join(FacultyAssignment, FacultyAssignment.subject_id == Subject.id)
            .where(FacultyAssignment.faculty_id == faculty_id)
            .order_by(Subject.code)
        )
    )


@router.get(
    "/faculty/analytics",
    response_model=FacultyAnalyticsResponse,
    tags=["faculty"],
)
def read_assigned_subject_analytics(
    subject_id: UUID | None = None,
    faculty_user: User = Depends(require_roles(UserRole.FACULTY)),
    db: Session = Depends(get_db),
) -> FacultyAnalyticsResponse:
    faculty_id = db.scalar(
        select(FacultyProfile.id).where(FacultyProfile.user_id == faculty_user.id)
    )
    if faculty_id is None:
        raise HTTPException(status_code=404, detail="Faculty profile not found")
    assigned_subject_ids = set(
        db.scalars(
            select(FacultyAssignment.subject_id).where(
                FacultyAssignment.faculty_id == faculty_id
            )
        )
    )
    if subject_id is not None and subject_id not in assigned_subject_ids:
        raise HTTPException(status_code=404, detail="Subject not found")
    subject_scope_ids = {subject_id} if subject_id is not None else assigned_subject_ids
    profile_rows = list(
        db.execute(
            select(StudentProfile, User, Department, Semester)
            .join(User, User.id == StudentProfile.user_id)
            .join(Department, Department.id == StudentProfile.department_id)
            .join(Semester, Semester.id == StudentProfile.semester_id)
            .join(Enrollment, Enrollment.student_id == StudentProfile.id)
            .where(
                User.is_active.is_(True),
                Enrollment.ended_at.is_(None),
                Enrollment.subject_id.in_(subject_scope_ids),
            )
            .distinct()
            .order_by(StudentProfile.roll_number)
        )
    )
    rules = analytics_rules_from_settings(get_settings())
    students = _calculate_analytics_for_profiles(
        db, profile_rows, rules, subject_scope_ids=subject_scope_ids
    )
    return FacultyAnalyticsResponse(
        rules=public_rules(rules),
        subject_id=subject_id,
        enrolled_student_count=len(students),
        risk_counts=AnalyticsRiskCounts(**risk_category_counts(students)),
        students=[AnalyticsStudentView(**student) for student in students],
    )


@router.get(
    "/faculty/profile",
    response_model=FacultyOwnProfileResponse,
    tags=["faculty"],
)
def read_own_faculty_profile(
    faculty_user: User = Depends(require_roles(UserRole.FACULTY)),
    db: Session = Depends(get_db),
) -> FacultyOwnProfileResponse:
    row = db.execute(
        select(FacultyProfile, Department)
        .join(Department, Department.id == FacultyProfile.department_id)
        .where(FacultyProfile.user_id == faculty_user.id)
    ).first()
    if row is None:
        raise HTTPException(status_code=404, detail="Faculty profile not found")
    profile, department = row
    return FacultyOwnProfileResponse(
        user_id=faculty_user.id,
        name=profile.name,
        email=faculty_user.email,
        employee_number=profile.employee_number,
        phone_number=profile.phone_number,
        department_id=department.id,
        department_code=department.code,
        department_name=department.name,
    )


@router.get(
    "/faculty/subjects/{subject_id}/students",
    response_model=list[EnrolledStudentResponse],
    tags=["faculty"],
)
def read_subject_students(
    subject_id: UUID,
    assessment_date: date | None = None,
    user: User = Depends(require_roles(UserRole.FACULTY)),
    db: Session = Depends(get_db),
) -> list[StudentProfile]:
    faculty_id = db.scalar(select(FacultyProfile.id).where(FacultyProfile.user_id == user.id))
    if faculty_id is None:
        raise HTTPException(status_code=404, detail="Faculty profile not found")
    assigned = db.scalar(
        select(FacultyAssignment.id).where(
            FacultyAssignment.faculty_id == faculty_id,
            FacultyAssignment.subject_id == subject_id,
        )
    )
    if assigned is None:
        raise HTTPException(status_code=404, detail="Subject not found")
    enrollment_query = (
        select(StudentProfile)
        .join(Enrollment, Enrollment.student_id == StudentProfile.id)
        .join(User, User.id == StudentProfile.user_id)
        .where(Enrollment.subject_id == subject_id, User.is_active.is_(True))
        .order_by(StudentProfile.roll_number)
    )
    if assessment_date is None:
        enrollment_query = enrollment_query.where(Enrollment.ended_at.is_(None))
    profiles = list(db.scalars(enrollment_query.distinct()))
    if assessment_date is not None:
        profiles = [
            profile
            for profile in profiles
            if _student_enrolled_on(db, profile.id, subject_id, assessment_date)
        ]
    return profiles


@router.post(
    "/faculty/subjects/{subject_id}/sessions",
    response_model=AttendanceSessionResponse,
    status_code=status.HTTP_201_CREATED,
    tags=["faculty"],
)
def create_attendance_session(
    subject_id: UUID,
    payload: AttendanceSessionCreate,
    response: Response,
    faculty_user: User = Depends(require_roles(UserRole.FACULTY)),
    db: Session = Depends(get_db),
) -> AttendanceSession:
    faculty = _faculty_profile_for_subject(db, faculty_user, subject_id)
    timetable_entry = db.scalar(
        select(ClassTimetableEntry)
        .where(ClassTimetableEntry.id == payload.timetable_entry_id)
        .with_for_update()
    )
    if timetable_entry is None or timetable_entry.subject_id != subject_id:
        raise HTTPException(status_code=404, detail="Timetable session not found")
    if timetable_entry.cancelled_at is not None:
        raise HTTPException(status_code=409, detail="Timetable session is cancelled")
    if timetable_entry.faculty_profile_id != faculty.id:
        raise HTTPException(status_code=404, detail="Timetable session not found")
    if timetable_entry.weekday != payload.held_on.strftime("%A").lower():
        raise HTTPException(status_code=422, detail="Attendance date does not match the timetable day")

    existing = db.scalar(
        select(AttendanceSession).where(
            AttendanceSession.timetable_entry_id == timetable_entry.id,
            AttendanceSession.held_on == payload.held_on,
        )
    )
    if existing is not None:
        if existing.cancelled_at is not None:
            raise HTTPException(status_code=409, detail="Attendance session was cancelled")
        response.status_code = status.HTTP_200_OK
        return existing

    session = AttendanceSession(
        subject_id=subject_id,
        recorded_by_id=faculty.id,
        timetable_entry_id=timetable_entry.id,
        held_on=payload.held_on,
    )
    db.add(session)
    try:
        db.flush()
        db.add(
            AuditLog(
                actor_user_id=faculty_user.id,
                action="attendance.session_created",
                entity_type="attendance_session",
                entity_id=session.id,
                changes={"subject_id": str(subject_id), "held_on": payload.held_on.isoformat()},
            )
        )
        db.commit()
        db.refresh(session)
    except IntegrityError as exc:
        db.rollback()
        existing = db.scalar(
            select(AttendanceSession).where(
                AttendanceSession.timetable_entry_id == timetable_entry.id,
                AttendanceSession.held_on == payload.held_on,
            )
        )
        if existing is not None:
            if existing.cancelled_at is not None:
                raise HTTPException(status_code=409, detail="Attendance session was cancelled") from exc
            response.status_code = status.HTTP_200_OK
            return existing
        raise HTTPException(
            status_code=409,
            detail="Attendance session could not be created",
        ) from exc
    return session


@router.get(
    "/faculty/subjects/{subject_id}/attendance",
    response_model=list[AttendanceRecordResponse],
    tags=["faculty"],
)
def list_faculty_attendance(
    subject_id: UUID,
    date_from: date | None = None,
    date_to: date | None = None,
    faculty_user: User = Depends(require_roles(UserRole.FACULTY)),
    db: Session = Depends(get_db),
) -> list[dict[str, object]]:
    _validate_attendance_dates(date_from, date_to)
    _faculty_profile_for_subject(db, faculty_user, subject_id)
    query = _attendance_record_query().where(AttendanceSession.subject_id == subject_id)
    if date_from is not None:
        query = query.where(AttendanceSession.held_on >= date_from)
    if date_to is not None:
        query = query.where(AttendanceSession.held_on <= date_to)
    return [
        _attendance_record_response(*row)
        for row in db.execute(query.order_by(AttendanceSession.held_on, StudentProfile.roll_number))
    ]


@router.post(
    "/faculty/sessions/{session_id}/attendance",
    response_model=AttendanceRecordResponse,
    status_code=status.HTTP_201_CREATED,
    tags=["faculty"],
)
def create_attendance_record(
    session_id: UUID,
    payload: AttendanceRecordCreate,
    faculty_user: User = Depends(require_roles(UserRole.FACULTY)),
    db: Session = Depends(get_db),
) -> dict[str, object]:
    session = db.get(AttendanceSession, session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Attendance session not found")
    faculty = _faculty_profile_for_subject(db, faculty_user, session.subject_id)
    if session.cancelled_at is not None:
        raise HTTPException(status_code=409, detail="Attendance session is cancelled")

    student_user = db.get(User, payload.student_user_id)
    if student_user is None:
        raise HTTPException(status_code=404, detail="Student account not found")
    if student_user.role != UserRole.STUDENT:
        raise HTTPException(status_code=422, detail="Account must have the student role")
    if not student_user.is_active:
        raise HTTPException(status_code=422, detail="Student account must be active")
    student = db.scalar(select(StudentProfile).where(StudentProfile.user_id == student_user.id))
    if student is None:
        raise HTTPException(status_code=422, detail="Student profile not found")
    enrollments = list(
        db.scalars(
            select(Enrollment).where(
                Enrollment.student_id == student.id,
                Enrollment.subject_id == session.subject_id,
            )
        )
    )
    was_enrolled = any(
        session.held_on >= enrollment.enrolled_at.date()
        and (enrollment.ended_at is None or session.held_on <= enrollment.ended_at.date())
        for enrollment in enrollments
    )
    if not was_enrolled:
        raise HTTPException(status_code=422, detail="Student was not enrolled for this session")

    record = AttendanceRecord(
        session_id=session.id,
        student_id=student.id,
        status=payload.status,
    )
    db.add(record)
    try:
        db.flush()
        db.add(
            AuditLog(
                actor_user_id=faculty_user.id,
                action="attendance.recorded",
                entity_type="attendance_record",
                entity_id=record.id,
                changes={
                    "student_user_id": str(student_user.id),
                    "session_id": str(session.id),
                    "status": payload.status.value,
                },
            )
        )
        db.commit()
        db.refresh(record)
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="Attendance already exists for this student and session",
        ) from exc
    subject = db.get(Subject, session.subject_id)
    return _attendance_record_response(record, student_user.id, session, subject, faculty_user.id)


@router.patch(
    "/faculty/attendance/{record_id}",
    response_model=AttendanceRecordResponse,
    tags=["faculty"],
)
def correct_attendance_record(
    record_id: UUID,
    payload: AttendanceCorrection,
    faculty_user: User = Depends(require_roles(UserRole.FACULTY)),
    db: Session = Depends(get_db),
) -> dict[str, object]:
    record = db.get(AttendanceRecord, record_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Attendance record not found")
    session = db.get(AttendanceSession, record.session_id)
    _faculty_profile_for_subject(db, faculty_user, session.subject_id)
    if session.cancelled_at is not None:
        raise HTTPException(status_code=409, detail="Attendance session is cancelled")
    student = db.get(StudentProfile, record.student_id)
    previous_status = record.status
    record.status = payload.status
    db.add(
        AuditLog(
            actor_user_id=faculty_user.id,
            action="attendance.corrected",
            entity_type="attendance_record",
            entity_id=record.id,
            changes={
                "previous_status": previous_status.value,
                "new_status": payload.status.value,
                "reason": payload.reason,
            },
        )
    )
    db.commit()
    db.refresh(record)
    subject = db.get(Subject, session.subject_id)
    return _attendance_record_response(record, student.user_id, session, subject, faculty_user.id)


@router.patch(
    "/faculty/sessions/{session_id}/cancel",
    response_model=AttendanceSessionResponse,
    tags=["faculty"],
)
def cancel_attendance_session(
    session_id: UUID,
    payload: AttendanceSessionCancel,
    faculty_user: User = Depends(require_roles(UserRole.FACULTY)),
    db: Session = Depends(get_db),
) -> AttendanceSession:
    session = db.get(AttendanceSession, session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Attendance session not found")
    _faculty_profile_for_subject(db, faculty_user, session.subject_id)
    if session.cancelled_at is not None:
        raise HTTPException(status_code=409, detail="Attendance session is already cancelled")
    session.cancelled_at = datetime.now(timezone.utc)
    db.add(
        AuditLog(
            actor_user_id=faculty_user.id,
            action="attendance.session_cancelled",
            entity_type="attendance_session",
            entity_id=session.id,
            changes={"reason": payload.reason},
        )
    )
    db.commit()
    db.refresh(session)
    return session


@router.get(
    "/students/attendance",
    response_model=list[AttendanceRecordResponse],
    tags=["student"],
)
def list_own_attendance(
    date_from: date | None = None,
    date_to: date | None = None,
    student_user: User = Depends(require_roles(UserRole.STUDENT)),
    db: Session = Depends(get_db),
) -> list[dict[str, object]]:
    _validate_attendance_dates(date_from, date_to)
    profile = db.scalar(select(StudentProfile).where(StudentProfile.user_id == student_user.id))
    if profile is None:
        raise HTTPException(status_code=404, detail="Student profile not found")
    query = _attendance_record_query().where(AttendanceRecord.student_id == profile.id)
    if date_from is not None:
        query = query.where(AttendanceSession.held_on >= date_from)
    if date_to is not None:
        query = query.where(AttendanceSession.held_on <= date_to)
    return [
        _attendance_record_response(*row)
        for row in db.execute(query.order_by(AttendanceSession.held_on, Subject.code))
    ]


@router.get(
    "/students/attendance/summary",
    response_model=AttendanceSummaryResponse,
    tags=["student"],
)
def read_own_attendance_summary(
    date_from: date | None = None,
    date_to: date | None = None,
    student_user: User = Depends(require_roles(UserRole.STUDENT)),
    db: Session = Depends(get_db),
) -> AttendanceSummaryResponse:
    _validate_attendance_dates(date_from, date_to)
    profile_id = db.scalar(
        select(StudentProfile.id).where(StudentProfile.user_id == student_user.id)
    )
    if profile_id is None:
        raise HTTPException(status_code=404, detail="Student profile not found")
    return _build_attendance_summary(
        db,
        profile_id,
        date_from=date_from,
        date_to=date_to,
    )


@router.get(
    "/admin/attendance",
    response_model=list[AttendanceRecordResponse],
    tags=["administrator"],
)
def list_all_attendance(
    student_user_id: UUID | None = None,
    subject_id: UUID | None = None,
    faculty_user_id: UUID | None = None,
    department_id: UUID | None = None,
    semester_id: UUID | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    _admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> list[dict[str, object]]:
    _validate_attendance_dates(date_from, date_to)
    query = _attendance_record_query()
    if student_user_id is not None:
        query = query.where(StudentProfile.user_id == student_user_id)
    if subject_id is not None:
        query = query.where(AttendanceSession.subject_id == subject_id)
    if faculty_user_id is not None:
        query = query.where(FacultyProfile.user_id == faculty_user_id)
    if department_id is not None:
        query = query.where(Subject.department_id == department_id)
    if semester_id is not None:
        query = query.where(Subject.semester_id == semester_id)
    if date_from is not None:
        query = query.where(AttendanceSession.held_on >= date_from)
    if date_to is not None:
        query = query.where(AttendanceSession.held_on <= date_to)
    return [
        _attendance_record_response(*row)
        for row in db.execute(
            query.order_by(AttendanceSession.held_on, Subject.code, StudentProfile.roll_number)
        )
    ]


@router.get(
    "/admin/attendance/summary",
    response_model=AttendanceSummaryResponse,
    tags=["administrator"],
)
def read_student_attendance_summary(
    student_user_id: UUID,
    subject_id: UUID | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    _admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> AttendanceSummaryResponse:
    _validate_attendance_dates(date_from, date_to)
    student = db.get(User, student_user_id)
    if student is None:
        raise HTTPException(status_code=404, detail="Student account not found")
    if student.role != UserRole.STUDENT:
        raise HTTPException(status_code=422, detail="Account must have the student role")
    profile_id = db.scalar(select(StudentProfile.id).where(StudentProfile.user_id == student.id))
    if profile_id is None:
        raise HTTPException(status_code=404, detail="Student profile not found")
    return _build_attendance_summary(
        db,
        profile_id,
        subject_id=subject_id,
        date_from=date_from,
        date_to=date_to,
    )


@router.post(
    "/faculty/assessments",
    response_model=AssessmentResponse,
    status_code=status.HTTP_201_CREATED,
    tags=["faculty"],
)
def create_assessment(
    payload: AssessmentCreate,
    faculty_user: User = Depends(require_roles(UserRole.FACULTY)),
    db: Session = Depends(get_db),
) -> Assessment:
    _faculty_profile_for_subject(db, faculty_user, payload.subject_id)
    db.scalar(
        select(Subject.id)
        .where(Subject.id == payload.subject_id)
        .with_for_update()
    )
    duplicate = db.scalar(
        select(Assessment.id).where(
            Assessment.subject_id == payload.subject_id,
            func.lower(Assessment.title) == payload.title.lower(),
            Assessment.assessment_date == payload.assessment_date,
        ).with_for_update()
    )
    if duplicate is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An assessment with this title and date already exists for the subject",
        )
    assessment = Assessment(
        subject_id=payload.subject_id,
        title=payload.title,
        assessment_type=payload.assessment_type,
        assessment_date=payload.assessment_date,
        max_marks=payload.max_marks,
        is_published=False,
    )
    db.add(assessment)
    try:
        db.flush()
        db.add(
            AuditLog(
                actor_user_id=faculty_user.id,
                action="assessment.created",
                entity_type="assessment",
                entity_id=assessment.id,
                changes={
                    "subject_id": str(assessment.subject_id),
                    "assessment_type": assessment.assessment_type,
                    "assessment_date": assessment.assessment_date.isoformat(),
                    "max_marks": str(assessment.max_marks),
                },
            )
        )
        db.commit()
        db.refresh(assessment)
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=422,
            detail="Assessment values violate academic constraints",
        ) from exc
    return assessment


@router.get(
    "/faculty/subjects/{subject_id}/assessments",
    response_model=list[AssessmentResponse],
    tags=["faculty"],
)
def list_faculty_assessments(
    subject_id: UUID,
    faculty_user: User = Depends(require_roles(UserRole.FACULTY)),
    db: Session = Depends(get_db),
) -> list[Assessment]:
    _faculty_profile_for_subject(db, faculty_user, subject_id)
    return list(
        db.scalars(
            select(Assessment)
            .where(Assessment.subject_id == subject_id)
            .order_by(Assessment.assessment_date, Assessment.title)
        )
    )


@router.post(
    "/faculty/assessments/{assessment_id}/publish",
    response_model=AssessmentResponse,
    tags=["faculty"],
)
def publish_assessment(
    assessment_id: UUID,
    faculty_user: User = Depends(require_roles(UserRole.FACULTY)),
    db: Session = Depends(get_db),
) -> Assessment:
    assessment, _faculty = _assessment_for_faculty(db, faculty_user, assessment_id)
    if assessment.is_published:
        raise HTTPException(status_code=409, detail="Assessment is already published")
    if assessment.assessment_date is None:
        raise HTTPException(status_code=409, detail="Assessment date is required before publication")
    marks = list(db.scalars(select(Mark).where(Mark.assessment_id == assessment.id)))
    for mark in marks:
        student = db.get(StudentProfile, mark.student_id)
        if (
            mark.score > assessment.max_marks
            or student is None
            or not _student_enrolled_on(
                db, student.id, assessment.subject_id, assessment.assessment_date
            )
        ):
            raise HTTPException(
                status_code=409,
                detail="Assessment marks must be valid and belong to enrolled students before publication",
            )
    assessment.is_published = True
    db.add(
        AuditLog(
            actor_user_id=faculty_user.id,
            action="assessment.published",
            entity_type="assessment",
            entity_id=assessment.id,
            changes={
                "subject_id": str(assessment.subject_id),
                "validated_mark_count": len(marks),
            },
        )
    )
    db.commit()
    db.refresh(assessment)
    return assessment


@router.post(
    "/faculty/assessments/{assessment_id}/marks",
    response_model=MarkResponse,
    status_code=status.HTTP_201_CREATED,
    tags=["faculty"],
)
def create_mark(
    assessment_id: UUID,
    payload: MarkCreate,
    faculty_user: User = Depends(require_roles(UserRole.FACULTY)),
    db: Session = Depends(get_db),
) -> dict[str, object]:
    assessment, _faculty = _assessment_for_faculty(db, faculty_user, assessment_id)
    if assessment.assessment_date is None:
        raise HTTPException(status_code=409, detail="Assessment date is required for mark entry")
    student_user = db.get(User, payload.student_user_id)
    if student_user is None:
        raise HTTPException(status_code=404, detail="Student account not found")
    if student_user.role != UserRole.STUDENT:
        raise HTTPException(status_code=422, detail="Account must have the student role")
    if not student_user.is_active:
        raise HTTPException(status_code=422, detail="Student account must be active")
    student = db.scalar(select(StudentProfile).where(StudentProfile.user_id == student_user.id))
    if student is None:
        raise HTTPException(status_code=422, detail="Student profile not found")
    if not _student_enrolled_on(db, student.id, assessment.subject_id, assessment.assessment_date):
        raise HTTPException(
            status_code=422,
            detail="Student was not enrolled on the assessment date",
        )
    if payload.score > assessment.max_marks:
        raise HTTPException(status_code=422, detail="Score cannot exceed maximum marks")

    mark = Mark(assessment_id=assessment.id, student_id=student.id, score=payload.score)
    db.add(mark)
    try:
        db.flush()
        db.add(
            AuditLog(
                actor_user_id=faculty_user.id,
                action="mark.recorded",
                entity_type="mark",
                entity_id=mark.id,
                changes={
                    "assessment_id": str(assessment.id),
                    "student_user_id": str(student_user.id),
                    "score": str(mark.score),
                },
            )
        )
        db.commit()
        db.refresh(mark)
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="Mark already exists for this assessment and student",
        ) from exc
    return _mark_response(mark, assessment, db.get(Subject, assessment.subject_id), student_user.id)


@router.get(
    "/faculty/assessments/{assessment_id}/marks",
    response_model=list[MarkResponse],
    tags=["faculty"],
)
def list_faculty_marks(
    assessment_id: UUID,
    faculty_user: User = Depends(require_roles(UserRole.FACULTY)),
    db: Session = Depends(get_db),
) -> list[dict[str, object]]:
    assessment, _faculty = _assessment_for_faculty(db, faculty_user, assessment_id)
    subject = db.get(Subject, assessment.subject_id)
    rows = db.execute(
        select(Mark, StudentProfile.user_id)
        .join(StudentProfile, StudentProfile.id == Mark.student_id)
        .where(Mark.assessment_id == assessment.id)
        .order_by(StudentProfile.roll_number)
    )
    return [_mark_response(mark, assessment, subject, user_id) for mark, user_id in rows]


@router.patch(
    "/faculty/marks/{mark_id}",
    response_model=MarkResponse,
    tags=["faculty"],
)
def update_mark(
    mark_id: UUID,
    payload: MarkUpdate,
    faculty_user: User = Depends(require_roles(UserRole.FACULTY)),
    db: Session = Depends(get_db),
) -> dict[str, object]:
    mark = db.get(Mark, mark_id)
    if mark is None:
        raise HTTPException(status_code=404, detail="Mark not found")
    assessment, _faculty = _assessment_for_faculty(db, faculty_user, mark.assessment_id)
    if payload.score > assessment.max_marks:
        raise HTTPException(status_code=422, detail="Score cannot exceed maximum marks")
    student = db.get(StudentProfile, mark.student_id)
    student_user = db.get(User, student.user_id)
    previous_score = mark.score
    mark.score = payload.score
    db.add(
        AuditLog(
            actor_user_id=faculty_user.id,
            action="mark.updated",
            entity_type="mark",
            entity_id=mark.id,
            changes={
                "assessment_id": str(assessment.id),
                "student_user_id": str(student_user.id),
                "previous_score": str(previous_score),
                "new_score": str(payload.score),
                "reason": payload.reason,
                "assessment_published": assessment.is_published,
            },
        )
    )
    db.commit()
    db.refresh(mark)
    subject = db.get(Subject, assessment.subject_id)
    return _mark_response(mark, assessment, subject, student_user.id)


@router.get(
    "/students/results",
    response_model=list[StudentResultResponse],
    tags=["student"],
)
def list_own_results(
    student_user: User = Depends(require_roles(UserRole.STUDENT)),
    db: Session = Depends(get_db),
) -> list[dict[str, object]]:
    student = db.scalar(select(StudentProfile).where(StudentProfile.user_id == student_user.id))
    if student is None:
        raise HTTPException(status_code=404, detail="Student profile not found")
    enrollments = list(db.scalars(select(Enrollment).where(Enrollment.student_id == student.id)))
    subjects = {enrollment.subject_id for enrollment in enrollments}
    if not subjects:
        return []
    rows = db.execute(
        select(Assessment, Subject, Mark)
        .join(Subject, Subject.id == Assessment.subject_id)
        .outerjoin(
            Mark,
            (Mark.assessment_id == Assessment.id) & (Mark.student_id == student.id),
        )
        .where(Assessment.subject_id.in_(subjects), Assessment.is_published.is_(True))
        .order_by(Assessment.assessment_date, Subject.code)
    )
    results = []
    for assessment, subject, mark in rows:
        eligible = any(
            assessment.assessment_date is not None
            and assessment.assessment_date >= enrollment.enrolled_at.date()
            and (
                enrollment.ended_at is None
                or assessment.assessment_date <= enrollment.ended_at.date()
            )
            for enrollment in enrollments
            if enrollment.subject_id == assessment.subject_id
        )
        if not eligible or assessment.assessment_date is None:
            continue
        score = mark.score if mark is not None else None
        results.append(
            {
                "assessment_id": assessment.id,
                "subject_id": subject.id,
                "subject_code": subject.code,
                "assessment_title": assessment.title,
                "assessment_type": assessment.assessment_type,
                "assessment_date": assessment.assessment_date,
                "max_marks": assessment.max_marks,
                "score": score,
                "percentage": round(float(score / assessment.max_marks * 100), 2)
                if score is not None
                else None,
                "result_status": "graded" if mark is not None else "pending",
            }
        )
    return results


@router.get(
    "/students/analytics",
    response_model=StudentAnalyticsResponse,
    tags=["student"],
)
def read_own_analytics(
    student_user: User = Depends(require_roles(UserRole.STUDENT)),
    db: Session = Depends(get_db),
) -> StudentAnalyticsResponse:
    profile_rows = list(
        db.execute(
            select(StudentProfile, User, Department, Semester)
            .join(User, User.id == StudentProfile.user_id)
            .join(Department, Department.id == StudentProfile.department_id)
            .join(Semester, Semester.id == StudentProfile.semester_id)
            .where(StudentProfile.user_id == student_user.id)
        )
    )
    if not profile_rows:
        raise HTTPException(status_code=404, detail="Student profile not found")
    rules = analytics_rules_from_settings(get_settings())
    student = _calculate_analytics_for_profiles(db, profile_rows, rules)[0]
    return StudentAnalyticsResponse(rules=public_rules(rules), analytics=student["analytics"])


@router.get(
    "/admin/analytics",
    response_model=AdminAnalyticsResponse,
    tags=["administrator"],
)
def read_admin_analytics(
    department_id: UUID | None = None,
    semester_id: UUID | None = None,
    academic_year: str | None = Query(default=None, min_length=4, max_length=9),
    attention_offset: int = Query(default=0, ge=0),
    attention_limit: int = Query(default=100, ge=1, le=200),
    _admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> AdminAnalyticsResponse:
    profiles_query = (
        select(StudentProfile, User, Department, Semester)
        .join(User, User.id == StudentProfile.user_id)
        .join(Department, Department.id == StudentProfile.department_id)
        .join(Semester, Semester.id == StudentProfile.semester_id)
        .where(User.is_active.is_(True))
    )
    if department_id is not None:
        profiles_query = profiles_query.where(StudentProfile.department_id == department_id)
    if semester_id is not None:
        profiles_query = profiles_query.where(StudentProfile.semester_id == semester_id)
    if academic_year is not None:
        profiles_query = profiles_query.where(Semester.academic_year == academic_year)
    profile_rows = list(
        db.execute(profiles_query.order_by(Department.code, Semester.number, StudentProfile.roll_number))
    )
    rules = analytics_rules_from_settings(get_settings())
    students = _calculate_analytics_for_profiles(db, profile_rows, rules)
    return _admin_analytics_response(
        students,
        rules,
        attention_offset=attention_offset,
        attention_limit=attention_limit,
    )


@router.get(
    "/admin/assessments",
    response_model=list[AssessmentResponse],
    tags=["administrator"],
)
def list_all_assessments(
    subject_id: UUID | None = None,
    is_published: bool | None = None,
    faculty_user_id: UUID | None = None,
    department_id: UUID | None = None,
    semester_id: UUID | None = None,
    _admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> list[Assessment]:
    query = select(Assessment)
    if faculty_user_id is not None or department_id is not None or semester_id is not None:
        query = query.join(Subject, Subject.id == Assessment.subject_id)
    if subject_id is not None:
        query = query.where(Assessment.subject_id == subject_id)
    if is_published is not None:
        query = query.where(Assessment.is_published.is_(is_published))
    if department_id is not None:
        query = query.where(Subject.department_id == department_id)
    if semester_id is not None:
        query = query.where(Subject.semester_id == semester_id)
    if faculty_user_id is not None:
        query = (
            query.join(FacultyAssignment, FacultyAssignment.subject_id == Subject.id)
            .join(FacultyProfile, FacultyProfile.id == FacultyAssignment.faculty_id)
            .where(FacultyProfile.user_id == faculty_user_id)
        )
    return list(
        db.scalars(
            query.distinct().order_by(Assessment.assessment_date, Assessment.title)
        )
    )


@router.get(
    "/admin/marks",
    response_model=list[MarkResponse],
    tags=["administrator"],
)
def list_all_marks(
    student_user_id: UUID | None = None,
    subject_id: UUID | None = None,
    assessment_id: UUID | None = None,
    is_published: bool | None = None,
    faculty_user_id: UUID | None = None,
    department_id: UUID | None = None,
    semester_id: UUID | None = None,
    _admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> list[dict[str, object]]:
    query = (
        select(Mark, Assessment, Subject, StudentProfile.user_id)
        .join(Assessment, Assessment.id == Mark.assessment_id)
        .join(Subject, Subject.id == Assessment.subject_id)
        .join(StudentProfile, StudentProfile.id == Mark.student_id)
    )
    if student_user_id is not None:
        query = query.where(StudentProfile.user_id == student_user_id)
    if subject_id is not None:
        query = query.where(Assessment.subject_id == subject_id)
    if assessment_id is not None:
        query = query.where(Assessment.id == assessment_id)
    if is_published is not None:
        query = query.where(Assessment.is_published.is_(is_published))
    if department_id is not None:
        query = query.where(Subject.department_id == department_id)
    if semester_id is not None:
        query = query.where(Subject.semester_id == semester_id)
    if faculty_user_id is not None:
        query = (
            query.join(FacultyAssignment, FacultyAssignment.subject_id == Subject.id)
            .join(FacultyProfile, FacultyProfile.id == FacultyAssignment.faculty_id)
            .where(FacultyProfile.user_id == faculty_user_id)
        )
    rows = db.execute(
        query.order_by(Assessment.assessment_date, Subject.code, StudentProfile.roll_number)
    )
    return [
        _mark_response(mark, assessment, subject, user_id)
        for mark, assessment, subject, user_id in rows
    ]


@router.post(
    "/admin/timetable",
    response_model=ClassTimetableResponse,
    status_code=status.HTTP_201_CREATED,
    tags=["administrator"],
)
def create_class_timetable_entry(
    payload: ClassTimetableCreate,
    admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> dict[str, object]:
    subject = db.get(Subject, payload.subject_id)
    if subject is None:
        raise HTTPException(status_code=404, detail="Subject not found")
    faculty_user, faculty_profile = _resolve_assigned_faculty(
        db, payload.faculty_user_id, subject.id
    )
    _lock_timetable_resources(db, {faculty_user.id}, {subject.semester_id})
    db.refresh(faculty_user)
    if not faculty_user.is_active or faculty_user.role != UserRole.FACULTY:
        raise HTTPException(status_code=422, detail="Faculty account must be active")
    _check_timetable_conflicts(
        db,
        subject=subject,
        faculty_profile_id=faculty_profile.id,
        weekday=payload.weekday,
        starts_at=payload.starts_at,
        ends_at=payload.ends_at,
    )
    entry = ClassTimetableEntry(
        subject_id=subject.id,
        faculty_profile_id=faculty_profile.id,
        weekday=payload.weekday,
        starts_at=payload.starts_at,
        ends_at=payload.ends_at,
    )
    db.add(entry)
    try:
        db.flush()
        db.add(
            AuditLog(
                actor_user_id=admin.id,
                action="timetable.entry_created",
                entity_type="class_timetable_entry",
                entity_id=entry.id,
                changes={
                    "subject_id": str(subject.id),
                    "faculty_user_id": str(faculty_user.id),
                    "weekday": entry.weekday,
                    "starts_at": entry.starts_at.isoformat(),
                    "ends_at": entry.ends_at.isoformat(),
                },
            )
        )
        db.commit()
        db.refresh(entry)
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="Timetable entry conflicts with a subject or faculty assignment constraint",
        ) from exc
    return _class_timetable_response(entry, subject, faculty_user.id)


@router.get(
    "/admin/timetable",
    response_model=list[ClassTimetableResponse],
    tags=["administrator"],
)
def list_class_timetable(
    weekday: Weekday | None = None,
    faculty_user_id: UUID | None = None,
    subject_id: UUID | None = None,
    department_id: UUID | None = None,
    semester_id: UUID | None = None,
    include_cancelled: bool = False,
    _admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> list[dict[str, object]]:
    query = (
        select(ClassTimetableEntry, Subject, FacultyProfile.user_id)
        .join(Subject, Subject.id == ClassTimetableEntry.subject_id)
        .join(FacultyProfile, FacultyProfile.id == ClassTimetableEntry.faculty_profile_id)
    )
    if not include_cancelled:
        query = query.where(ClassTimetableEntry.cancelled_at.is_(None))
    if weekday is not None:
        query = query.where(ClassTimetableEntry.weekday == weekday)
    if faculty_user_id is not None:
        faculty_profile_id = db.scalar(
            select(FacultyProfile.id).where(FacultyProfile.user_id == faculty_user_id)
        )
        if faculty_profile_id is None:
            raise HTTPException(status_code=404, detail="Faculty profile not found")
        query = query.where(ClassTimetableEntry.faculty_profile_id == faculty_profile_id)
    if subject_id is not None:
        if db.get(Subject, subject_id) is None:
            raise HTTPException(status_code=404, detail="Subject not found")
        query = query.where(ClassTimetableEntry.subject_id == subject_id)
    if department_id is not None:
        if db.get(Department, department_id) is None:
            raise HTTPException(status_code=404, detail="Department not found")
        query = query.where(Subject.department_id == department_id)
    if semester_id is not None:
        if db.get(Semester, semester_id) is None:
            raise HTTPException(status_code=404, detail="Semester not found")
        query = query.where(Subject.semester_id == semester_id)
    rows = db.execute(
        query.order_by(_timetable_weekday_order(), ClassTimetableEntry.starts_at, Subject.code)
    )
    return [
        _class_timetable_response(entry, subject, faculty_user_id)
        for entry, subject, faculty_user_id in rows
    ]


@router.patch(
    "/admin/timetable/{entry_id}",
    response_model=ClassTimetableResponse,
    tags=["administrator"],
)
def update_class_timetable_entry(
    entry_id: UUID,
    payload: ClassTimetableUpdate,
    admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> dict[str, object]:
    entry = db.scalar(
        select(ClassTimetableEntry)
        .where(ClassTimetableEntry.id == entry_id)
        .with_for_update()
    )
    if entry is None:
        raise HTTPException(status_code=404, detail="Timetable entry not found")
    if entry.cancelled_at is not None:
        raise HTTPException(status_code=409, detail="Cancelled timetable entries cannot be changed")
    changes = payload.model_dump(exclude_unset=True)
    subject_id = changes.get("subject_id", entry.subject_id)
    subject = db.get(Subject, subject_id)
    if subject is None:
        raise HTTPException(status_code=404, detail="Subject not found")
    current_faculty_user_id = db.scalar(
        select(FacultyProfile.user_id).where(
            FacultyProfile.id == entry.faculty_profile_id
        )
    )
    faculty_user_id = changes.get("faculty_user_id", current_faculty_user_id)
    faculty_user, faculty_profile = _resolve_assigned_faculty(db, faculty_user_id, subject.id)
    old_subject = db.get(Subject, entry.subject_id)
    _lock_timetable_resources(
        db,
        {current_faculty_user_id, faculty_user.id},
        {old_subject.semester_id, subject.semester_id},
    )
    db.refresh(faculty_user)
    if not faculty_user.is_active or faculty_user.role != UserRole.FACULTY:
        raise HTTPException(status_code=422, detail="Faculty account must be active")
    weekday = changes.get("weekday", entry.weekday)
    starts_at = changes.get("starts_at", entry.starts_at)
    ends_at = changes.get("ends_at", entry.ends_at)
    if ends_at <= starts_at:
        raise HTTPException(status_code=422, detail="ends_at must be later than starts_at")
    _check_timetable_conflicts(
        db,
        subject=subject,
        faculty_profile_id=faculty_profile.id,
        weekday=weekday,
        starts_at=starts_at,
        ends_at=ends_at,
        exclude_id=entry.id,
    )
    previous = {
        "subject_id": str(entry.subject_id),
        "faculty_profile_id": str(entry.faculty_profile_id),
        "weekday": entry.weekday,
        "starts_at": entry.starts_at.isoformat(),
        "ends_at": entry.ends_at.isoformat(),
    }
    entry.subject_id = subject.id
    entry.faculty_profile_id = faculty_profile.id
    entry.weekday = weekday
    entry.starts_at = starts_at
    entry.ends_at = ends_at
    db.add(
        AuditLog(
            actor_user_id=admin.id,
            action="timetable.entry_updated",
            entity_type="class_timetable_entry",
            entity_id=entry.id,
            changes={
                "before": previous,
                "after": {
                    "subject_id": str(subject.id),
                    "faculty_profile_id": str(faculty_profile.id),
                    "weekday": weekday,
                    "starts_at": starts_at.isoformat(),
                    "ends_at": ends_at.isoformat(),
                },
            },
        )
    )
    try:
        db.commit()
        db.refresh(entry)
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=409, detail="Timetable entry violates a database constraint") from exc
    return _class_timetable_response(entry, subject, faculty_user.id)


@router.delete(
    "/admin/timetable/{entry_id}",
    response_model=ClassTimetableResponse,
    tags=["administrator"],
)
def cancel_class_timetable_entry(
    entry_id: UUID,
    admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> dict[str, object]:
    entry = db.scalar(
        select(ClassTimetableEntry)
        .where(ClassTimetableEntry.id == entry_id)
        .with_for_update()
    )
    if entry is None:
        raise HTTPException(status_code=404, detail="Timetable entry not found")
    if entry.cancelled_at is not None:
        raise HTTPException(status_code=409, detail="Timetable entry is already cancelled")
    entry.cancelled_at = datetime.now(timezone.utc)
    subject = db.get(Subject, entry.subject_id)
    faculty_user_id = db.scalar(
        select(FacultyProfile.user_id).where(
            FacultyProfile.id == entry.faculty_profile_id
        )
    )
    db.add(
        AuditLog(
            actor_user_id=admin.id,
            action="timetable.entry_cancelled",
            entity_type="class_timetable_entry",
            entity_id=entry.id,
            changes={"weekday": entry.weekday, "subject_id": str(entry.subject_id)},
        )
    )
    db.commit()
    db.refresh(entry)
    return _class_timetable_response(entry, subject, faculty_user_id)


@router.get(
    "/faculty/timetable",
    response_model=list[ClassTimetableResponse],
    tags=["faculty"],
)
def read_own_faculty_timetable(
    weekday: Weekday | None = None,
    faculty_user: User = Depends(require_roles(UserRole.FACULTY)),
    db: Session = Depends(get_db),
) -> list[dict[str, object]]:
    faculty_profile_id = db.scalar(
        select(FacultyProfile.id).where(FacultyProfile.user_id == faculty_user.id)
    )
    if faculty_profile_id is None:
        raise HTTPException(status_code=404, detail="Faculty profile not found")
    query = (
        select(ClassTimetableEntry, Subject, FacultyProfile.user_id)
        .join(Subject, Subject.id == ClassTimetableEntry.subject_id)
        .join(FacultyProfile, FacultyProfile.id == ClassTimetableEntry.faculty_profile_id)
        .where(
            ClassTimetableEntry.faculty_profile_id == faculty_profile_id,
            ClassTimetableEntry.cancelled_at.is_(None),
        )
    )
    if weekday is not None:
        query = query.where(ClassTimetableEntry.weekday == weekday)
    rows = db.execute(
        query.order_by(_timetable_weekday_order(), ClassTimetableEntry.starts_at, Subject.code)
    )
    return [
        _class_timetable_response(entry, subject, user_id)
        for entry, subject, user_id in rows
    ]


@router.get(
    "/students/timetable",
    response_model=list[ClassTimetableResponse],
    tags=["student"],
)
def read_student_group_timetable(
    weekday: Weekday | None = None,
    student_user: User = Depends(require_roles(UserRole.STUDENT)),
    db: Session = Depends(get_db),
) -> list[dict[str, object]]:
    profile = db.scalar(select(StudentProfile).where(StudentProfile.user_id == student_user.id))
    if profile is None:
        raise HTTPException(status_code=404, detail="Student profile not found")
    query = (
        select(ClassTimetableEntry, Subject, FacultyProfile.user_id)
        .join(Subject, Subject.id == ClassTimetableEntry.subject_id)
        .join(FacultyProfile, FacultyProfile.id == ClassTimetableEntry.faculty_profile_id)
        .join(Enrollment, Enrollment.subject_id == ClassTimetableEntry.subject_id)
        .where(
            Enrollment.student_id == profile.id,
            Enrollment.ended_at.is_(None),
            Subject.department_id == profile.department_id,
            Subject.semester_id == profile.semester_id,
            ClassTimetableEntry.cancelled_at.is_(None),
        )
    )
    if weekday is not None:
        query = query.where(ClassTimetableEntry.weekday == weekday)
    rows = db.execute(
        query.order_by(_timetable_weekday_order(), ClassTimetableEntry.starts_at, Subject.code)
    )
    return [
        _class_timetable_response(entry, subject, faculty_user_id)
        for entry, subject, faculty_user_id in rows
    ]


@router.get(
    "/admin/faculty",
    response_model=AdminFacultyPageResponse,
    tags=["administrator"],
)
def list_faculty(
    search: str | None = Query(default=None, max_length=120),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=25, ge=1, le=100),
    _admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> AdminFacultyPageResponse:
    faculty_query = (
        select(FacultyProfile, User, Department)
        .join(User, User.id == FacultyProfile.user_id)
        .join(Department, Department.id == FacultyProfile.department_id)
    )
    filters = []
    search_value = search.strip() if search else ""
    if search_value:
        search_term = f"%{search_value}%"
        filters.append(
            or_(
                FacultyProfile.name.ilike(search_term),
                User.email.ilike(search_term),
                FacultyProfile.employee_number.ilike(search_term),
                FacultyProfile.phone_number.ilike(search_term),
                Department.code.ilike(search_term),
                Department.name.ilike(search_term),
            )
        )
    total = db.scalar(
        select(func.count(FacultyProfile.id))
        .join(User, User.id == FacultyProfile.user_id)
        .join(Department, Department.id == FacultyProfile.department_id)
        .where(*filters)
    ) or 0
    rows = list(
        db.execute(
            faculty_query.where(*filters)
            .order_by(FacultyProfile.employee_number, User.email)
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
    )
    profile_ids = [profile.id for profile, _user, _department in rows]
    assignments: dict[UUID, list[UUID]] = {profile_id: [] for profile_id in profile_ids}
    if profile_ids:
        assignment_rows = db.execute(
            select(FacultyAssignment.faculty_id, FacultyAssignment.subject_id)
            .join(Subject, Subject.id == FacultyAssignment.subject_id)
            .where(FacultyAssignment.faculty_id.in_(profile_ids))
            .order_by(Subject.code, Subject.id)
        )
        for faculty_profile_id, subject_id in assignment_rows:
            assignments[faculty_profile_id].append(subject_id)

    return AdminFacultyPageResponse(
        items=[
            _admin_faculty_response(profile, user, department, assignments[profile.id])
            for profile, user, department in rows
        ],
        page=page,
        page_size=page_size,
        total=total,
    )


@router.post(
    "/admin/faculty",
    response_model=AdminFacultyResponse,
    status_code=status.HTTP_201_CREATED,
    tags=["administrator"],
)
def create_faculty(
    payload: AdminFacultyCreate,
    admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> AdminFacultyResponse:
    department = db.get(Department, payload.department_id)
    if department is None:
        raise HTTPException(status_code=422, detail="Unknown department")
    subjects = list(db.scalars(select(Subject).where(Subject.id.in_(payload.subject_ids)))) if payload.subject_ids else []
    if len(subjects) != len(payload.subject_ids):
        raise HTTPException(status_code=422, detail="One or more subjects were not found")

    user = User(
        email=_normalize_email(str(payload.email)),
        password_hash=hash_password(payload.password),
        role=UserRole.FACULTY,
        is_active=True,
        must_change_password=True,
    )
    db.add(user)
    try:
        db.flush()
        profile = FacultyProfile(
            user_id=user.id,
            employee_number=payload.employee_number,
            name=payload.name,
            phone_number=payload.phone_number,
            department_id=payload.department_id,
        )
        db.add(profile)
        db.flush()
        db.add_all(
            FacultyAssignment(faculty_id=profile.id, subject_id=subject.id)
            for subject in subjects
        )
        db.add(
            AuditLog(
                actor_user_id=admin.id,
                action="faculty.created",
                entity_type="faculty_profile",
                entity_id=profile.id,
                changes={
                    "department_id": str(profile.department_id),
                    "subject_ids": [str(subject.id) for subject in subjects],
                },
            )
        )
        db.commit()
        db.refresh(user)
        db.refresh(profile)
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email or employee ID is already in use",
        ) from exc
    return _admin_faculty_response(
        profile,
        user,
        department,
        _faculty_subject_ids(db, profile.id),
    )


@router.patch(
    "/admin/faculty/{user_id}",
    response_model=AdminFacultyResponse,
    tags=["administrator"],
)
def update_faculty(
    user_id: UUID,
    payload: AdminFacultyUpdate,
    admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> AdminFacultyResponse:
    user = db.scalar(select(User).where(User.id == user_id, User.role == UserRole.FACULTY))
    if user is None:
        raise HTTPException(status_code=404, detail="Faculty account not found")
    profile = db.scalar(select(FacultyProfile).where(FacultyProfile.user_id == user.id))
    if profile is None:
        raise HTTPException(status_code=404, detail="Faculty profile not found")
    updates = payload.model_dump(exclude_unset=True)

    if "department_id" in updates and db.get(Department, updates["department_id"]) is None:
        raise HTTPException(status_code=422, detail="Unknown department")

    removed_subject_ids: set[UUID] = set()
    if "subject_ids" in updates:
        requested_subject_ids = set(updates["subject_ids"])
        existing_subject_ids = set(
            db.scalars(
                select(FacultyAssignment.subject_id).where(
                    FacultyAssignment.faculty_id == profile.id
                )
            )
        )
        found_subject_ids = set(
            db.scalars(select(Subject.id).where(Subject.id.in_(requested_subject_ids)))
        ) if requested_subject_ids else set()
        if found_subject_ids != requested_subject_ids:
            raise HTTPException(status_code=422, detail="One or more subjects were not found")

        removed_subject_ids = existing_subject_ids - requested_subject_ids
        if removed_subject_ids and db.scalar(
            select(ClassTimetableEntry.id)
            .where(
                ClassTimetableEntry.faculty_profile_id == profile.id,
                ClassTimetableEntry.subject_id.in_(removed_subject_ids),
            )
            .limit(1)
        ) is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="A subject assignment cannot be removed because timetable entries depend on it",
            )

    profile_fields = {
        "name": "name",
        "employee_number": "employee_number",
        "phone_number": "phone_number",
        "department_id": "department_id",
    }
    for field, value in updates.items():
        if field == "email":
            user.email = _normalize_email(str(value))
        elif field == "is_active":
            _set_account_active(db, user, value)
        elif field == "subject_ids":
            continue
        else:
            setattr(profile, profile_fields[field], value)

    if "subject_ids" in updates:
        requested_subject_ids = set(updates["subject_ids"])
        existing_assignments = list(
            db.scalars(
                select(FacultyAssignment).where(FacultyAssignment.faculty_id == profile.id)
            )
        )
        existing_subject_ids = {assignment.subject_id for assignment in existing_assignments}
        for assignment in existing_assignments:
            if assignment.subject_id not in requested_subject_ids:
                db.delete(assignment)
        db.add_all(
            FacultyAssignment(faculty_id=profile.id, subject_id=subject_id)
            for subject_id in requested_subject_ids - existing_subject_ids
        )

    action = "faculty.updated"
    if set(updates) == {"is_active"}:
        action = "faculty.activated" if user.is_active else "faculty.deactivated"
    db.add(
        AuditLog(
            actor_user_id=admin.id,
            action=action,
            entity_type="faculty_profile",
            entity_id=profile.id,
            changes={"fields": sorted(updates)},
        )
    )
    try:
        db.commit()
        db.refresh(user)
        db.refresh(profile)
    except IntegrityError as exc:
        db.rollback()
        if removed_subject_ids and db.scalar(
            select(ClassTimetableEntry.id)
            .where(
                ClassTimetableEntry.faculty_profile_id == profile.id,
                ClassTimetableEntry.subject_id.in_(removed_subject_ids),
            )
            .limit(1)
        ) is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="A subject assignment cannot be removed because timetable entries depend on it",
            ) from exc
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email or employee ID is already in use",
        ) from exc

    department = db.get(Department, profile.department_id)
    return _admin_faculty_response(
        profile,
        user,
        department,
        _faculty_subject_ids(db, profile.id),
    )


@router.get(
    "/admin/students",
    response_model=AdminStudentPageResponse,
    tags=["administrator"],
)
def list_students(
    search: str | None = Query(default=None, max_length=120),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=25, ge=1, le=100),
    _admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> AdminStudentPageResponse:
    student_query = (
        select(StudentProfile, User, Department, Semester)
        .join(User, User.id == StudentProfile.user_id)
        .join(Department, Department.id == StudentProfile.department_id)
        .join(Semester, Semester.id == StudentProfile.semester_id)
    )
    filters = []
    search_value = search.strip() if search else ""
    if search_value:
        search_term = f"%{search_value}%"
        filters.append(
            or_(
                StudentProfile.name.ilike(search_term),
                User.email.ilike(search_term),
                StudentProfile.roll_number.ilike(search_term),
                StudentProfile.phone_number.ilike(search_term),
            )
        )
    total = db.scalar(
        select(func.count(StudentProfile.id))
        .join(User, User.id == StudentProfile.user_id)
        .where(*filters)
    ) or 0
    rows = db.execute(
        student_query.where(*filters)
        .order_by(StudentProfile.roll_number, User.email)
        .offset((page - 1) * page_size)
        .limit(page_size)
    )
    return AdminStudentPageResponse(
        items=[
            _admin_student_response(profile, user, department, semester)
            for profile, user, department, semester in rows
        ],
        page=page,
        page_size=page_size,
        total=total,
    )


@router.post(
    "/admin/students",
    response_model=AdminStudentResponse,
    status_code=status.HTTP_201_CREATED,
    tags=["administrator"],
)
def create_student(
    payload: AdminStudentManagementCreate,
    admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> AdminStudentResponse:
    _ensure_academic_references(db, payload.department_id, payload.semester_id)
    user = User(
        email=_normalize_email(str(payload.email)),
        password_hash=hash_password(payload.password),
        role=UserRole.STUDENT,
        is_active=True,
        must_change_password=True,
    )
    db.add(user)
    try:
        db.flush()
        profile = StudentProfile(
            user_id=user.id,
            name=payload.name,
            roll_number=payload.hall_ticket_number,
            phone_number=payload.phone_number,
            department_id=payload.department_id,
            semester_id=payload.semester_id,
            admission_year=payload.admission_year,
        )
        db.add(profile)
        db.flush()
        db.add(
            AuditLog(
                actor_user_id=admin.id,
                action="student.created",
                entity_type="user",
                entity_id=user.id,
                changes={"role": UserRole.STUDENT.value},
            )
        )
        db.commit()
        db.refresh(user)
        db.refresh(profile)
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email or hall ticket number is already in use",
        ) from exc
    department = db.get(Department, profile.department_id)
    semester = db.get(Semester, profile.semester_id)
    return _admin_student_response(profile, user, department, semester)


@router.patch(
    "/admin/students/{user_id}",
    response_model=AdminStudentResponse,
    tags=["administrator"],
)
def update_student(
    user_id: UUID,
    payload: AdminStudentUpdate,
    admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> AdminStudentResponse:
    user = db.scalar(select(User).where(User.id == user_id, User.role == UserRole.STUDENT))
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Student not found")
    profile = db.scalar(select(StudentProfile).where(StudentProfile.user_id == user.id))
    if profile is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Student profile not found")

    updates = payload.model_dump(exclude_unset=True)
    if "department_id" in updates and db.get(Department, updates["department_id"]) is None:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Unknown department")
    if "semester_id" in updates and db.get(Semester, updates["semester_id"]) is None:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Unknown semester")

    profile_fields = {
        "name": "name",
        "hall_ticket_number": "roll_number",
        "phone_number": "phone_number",
        "department_id": "department_id",
        "semester_id": "semester_id",
        "admission_year": "admission_year",
    }
    for field, value in updates.items():
        if field == "email":
            user.email = _normalize_email(str(value))
        elif field == "is_active":
            _set_account_active(db, user, value)
        else:
            setattr(profile, profile_fields[field], value)
    db.add(
        AuditLog(
            actor_user_id=admin.id,
            action="student.updated",
            entity_type="user",
            entity_id=user.id,
            changes={"fields": sorted(updates)},
        )
    )
    try:
        db.commit()
        db.refresh(user)
        db.refresh(profile)
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email or hall ticket number is already in use",
        ) from exc
    department = db.get(Department, profile.department_id)
    semester = db.get(Semester, profile.semester_id)
    return _admin_student_response(profile, user, department, semester)


@router.get("/admin/users", response_model=list[UserResponse], tags=["administrator"])
def list_users(
    _admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> list[User]:
    return list(db.scalars(select(User).order_by(User.created_at, User.email)))


def _safe_audit_changes(value):
    if isinstance(value, dict):
        return {
            key: _safe_audit_changes(item)
            for key, item in value.items()
            if not any(secret in key.casefold() for secret in ("password", "token", "secret", "hash", "credential"))
        }
    if isinstance(value, list):
        return [_safe_audit_changes(item) for item in value]
    return value


@router.get("/admin/audit-logs", response_model=AuditLogPageResponse, tags=["administrator"])
def list_audit_logs(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
    action: str | None = Query(default=None, max_length=100),
    entity_type: str | None = Query(default=None, max_length=100),
    actor_user_id: UUID | None = None,
    _admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> AuditLogPageResponse:
    filters = []
    if action:
        filters.append(AuditLog.action == action)
    if entity_type:
        filters.append(AuditLog.entity_type == entity_type)
    if actor_user_id:
        filters.append(AuditLog.actor_user_id == actor_user_id)
    total = db.scalar(select(func.count(AuditLog.id)).where(*filters)) or 0
    rows = db.execute(
        select(AuditLog, User.email)
        .outerjoin(User, User.id == AuditLog.actor_user_id)
        .where(*filters)
        .order_by(AuditLog.created_at.desc(), AuditLog.id.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    )
    return AuditLogPageResponse(
        items=[
            AuditLogResponse(
                id=entry.id,
                actor_user_id=entry.actor_user_id,
                actor_email=email,
                action=entry.action,
                entity_type=entry.entity_type,
                entity_id=entry.entity_id,
                changes=_safe_audit_changes(entry.changes),
                created_at=entry.created_at,
            )
            for entry, email in rows
        ],
        page=page,
        page_size=page_size,
        total=total,
    )


@router.post(
    "/admin/users/{user_id}/activate",
    response_model=UserResponse,
    tags=["administrator"],
)
def activate_user(
    user_id: UUID,
    admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> User:
    user = db.get(User, user_id)
    if user is None or user.role == UserRole.ADMIN:
        raise HTTPException(status_code=404, detail="Account not found")
    if not user.is_active:
        _set_account_active(db, user, True)
        db.add(
            AuditLog(
                actor_user_id=admin.id,
                action="account.activated",
                entity_type="user",
                entity_id=user.id,
                changes={"role": user.role.value},
            )
        )
        db.commit()
        db.refresh(user)
    return user


@router.post(
    "/admin/users",
    response_model=CreatedAccountResponse,
    status_code=status.HTTP_201_CREATED,
    tags=["administrator"],
)
def create_managed_account(
    payload: ManagedAccountCreate,
    admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> User:
    if isinstance(payload, StudentRegistration):
        _ensure_academic_references(db, payload.department_id, payload.semester_id)
        role = UserRole.STUDENT
    else:
        if db.get(Department, payload.department_id) is None:
            raise HTTPException(status_code=422, detail="Unknown department")
        role = UserRole.FACULTY

    user = User(
        email=_normalize_email(str(payload.email)),
        password_hash=hash_password(payload.password),
        role=role,
        must_change_password=True,
    )
    db.add(user)
    try:
        db.flush()
        if isinstance(payload, StudentRegistration):
            db.add(
                StudentProfile(
                    user_id=user.id,
                    roll_number=payload.roll_number,
                    department_id=payload.department_id,
                    semester_id=payload.semester_id,
                    admission_year=payload.admission_year,
                )
            )
        else:
            db.add(
                FacultyProfile(
                    user_id=user.id,
                    employee_number=payload.employee_number,
                    department_id=payload.department_id,
                )
            )
        db.add(
            AuditLog(
                actor_user_id=admin.id,
                action="account.created",
                entity_type="user",
                entity_id=user.id,
                changes={"role": role.value},
            )
        )
        db.commit()
        db.refresh(user)
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email or profile identifier is already in use",
        ) from exc
    return user


@router.get(
    "/admin/departments",
    response_model=list[DepartmentResponse],
    tags=["administrator"],
)
def list_departments(
    _admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> list[Department]:
    return list(db.scalars(select(Department).order_by(Department.code)))


@router.post(
    "/admin/departments",
    response_model=DepartmentResponse,
    status_code=status.HTTP_201_CREATED,
    tags=["administrator"],
)
def create_department(
    payload: DepartmentCreate,
    admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> Department:
    department = Department(code=payload.code.upper(), name=payload.name)
    db.add(department)
    try:
        db.flush()
        db.add(
            AuditLog(
                actor_user_id=admin.id,
                action="department.created",
                entity_type="department",
                entity_id=department.id,
                changes={"code": department.code, "name": department.name},
            )
        )
        db.commit()
        db.refresh(department)
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A department with this code or name already exists",
        ) from exc
    return department


@router.patch(
    "/admin/departments/{department_id}",
    response_model=DepartmentResponse,
    tags=["administrator"],
)
def update_department(
    department_id: UUID,
    payload: DepartmentUpdate,
    admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> Department:
    department = db.get(Department, department_id)
    if department is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Department not found")
    updates = payload.model_dump(exclude_unset=True)
    if "code" in updates:
        updates["code"] = updates["code"].upper()
    for field, value in updates.items():
        setattr(department, field, value)
    try:
        db.add(
            AuditLog(
                actor_user_id=admin.id,
                action="department.updated",
                entity_type="department",
                entity_id=department.id,
                changes=updates,
            )
        )
        db.commit()
        db.refresh(department)
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A department with this code or name already exists",
        ) from exc
    return department


@router.delete(
    "/admin/departments/{department_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    tags=["administrator"],
)
def delete_department(
    department_id: UUID,
    admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> None:
    department = db.get(Department, department_id)
    if department is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Department not found")
    detail = "Department is in use by student, faculty, or subject records and cannot be deleted"
    _ensure_no_dependents(
        db,
        department.id,
        (
            (StudentProfile, "department_id"),
            (FacultyProfile, "department_id"),
            (Subject, "department_id"),
        ),
        detail,
    )
    db.add(
        AuditLog(
            actor_user_id=admin.id,
            action="department.deleted",
            entity_type="department",
            entity_id=department.id,
            changes={"code": department.code, "name": department.name},
        )
    )
    db.delete(department)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=detail) from exc


@router.get(
    "/admin/semesters",
    response_model=list[SemesterResponse],
    tags=["administrator"],
)
def list_semesters(
    _admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> list[Semester]:
    return list(db.scalars(select(Semester).order_by(Semester.academic_year, Semester.number)))


@router.post(
    "/admin/semesters",
    response_model=SemesterResponse,
    status_code=status.HTTP_201_CREATED,
    tags=["administrator"],
)
def create_semester(
    payload: SemesterCreate,
    admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> Semester:
    semester = Semester(**payload.model_dump())
    db.add(semester)
    try:
        db.flush()
        db.add(
            AuditLog(
                actor_user_id=admin.id,
                action="semester.created",
                entity_type="semester",
                entity_id=semester.id,
                changes={"academic_year": semester.academic_year, "number": semester.number},
            )
        )
        db.commit()
        db.refresh(semester)
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A semester with this academic year and number already exists",
        ) from exc
    return semester


@router.patch(
    "/admin/semesters/{semester_id}",
    response_model=SemesterResponse,
    tags=["administrator"],
)
def update_semester(
    semester_id: UUID,
    payload: SemesterUpdate,
    admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> Semester:
    semester = db.get(Semester, semester_id)
    if semester is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Semester not found")
    updates = payload.model_dump(exclude_unset=True)
    starts_on = updates.get("starts_on", semester.starts_on)
    ends_on = updates.get("ends_on", semester.ends_on)
    if starts_on is not None and ends_on is not None and ends_on < starts_on:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Semester end date must not be before its start date",
        )
    for field, value in updates.items():
        setattr(semester, field, value)
    changes = {
        field: value.isoformat() if isinstance(value, date) else value
        for field, value in updates.items()
    }
    try:
        db.add(
            AuditLog(
                actor_user_id=admin.id,
                action="semester.updated",
                entity_type="semester",
                entity_id=semester.id,
                changes=changes,
            )
        )
        db.commit()
        db.refresh(semester)
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A semester with this academic year and number already exists",
        ) from exc
    return semester


@router.delete(
    "/admin/semesters/{semester_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    tags=["administrator"],
)
def delete_semester(
    semester_id: UUID,
    admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> None:
    semester = db.get(Semester, semester_id)
    if semester is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Semester not found")
    detail = "Semester is in use by student, subject, or exam timetable records and cannot be deleted"
    _ensure_no_dependents(
        db,
        semester.id,
        (
            (StudentProfile, "semester_id"),
            (Subject, "semester_id"),
            (ExamTimetable, "semester_id"),
        ),
        detail,
    )
    db.add(
        AuditLog(
            actor_user_id=admin.id,
            action="semester.deleted",
            entity_type="semester",
            entity_id=semester.id,
            changes={"academic_year": semester.academic_year, "number": semester.number},
        )
    )
    db.delete(semester)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=detail) from exc


@router.get(
    "/admin/subjects",
    response_model=list[SubjectResponse],
    tags=["administrator"],
)
def list_subjects(
    _admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> list[Subject]:
    return list(db.scalars(select(Subject).order_by(Subject.code, Subject.semester_id)))


@router.post(
    "/admin/subjects",
    response_model=SubjectResponse,
    status_code=status.HTTP_201_CREATED,
    tags=["administrator"],
)
def create_subject(
    payload: SubjectCreate,
    admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> Subject:
    _ensure_academic_references(db, payload.department_id, payload.semester_id)
    subject = Subject(
        code=payload.code.upper(),
        name=payload.name,
        department_id=payload.department_id,
        semester_id=payload.semester_id,
        credits=payload.credits,
    )
    db.add(subject)
    try:
        db.flush()
        db.add(
            AuditLog(
                actor_user_id=admin.id,
                action="subject.created",
                entity_type="subject",
                entity_id=subject.id,
                changes={"code": subject.code},
            )
        )
        db.commit()
        db.refresh(subject)
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="Subject identifier already exists for semester",
        ) from exc
    return subject


@router.patch(
    "/admin/subjects/{subject_id}",
    response_model=SubjectResponse,
    tags=["administrator"],
)
def update_subject(
    subject_id: UUID,
    payload: SubjectUpdate,
    admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> Subject:
    subject = db.get(Subject, subject_id)
    if subject is None:
        raise HTTPException(status_code=404, detail="Subject not found")
    updates = payload.model_dump(exclude_unset=True)
    if "department_id" in updates and db.get(Department, updates["department_id"]) is None:
        raise HTTPException(status_code=422, detail="Unknown department")
    if "semester_id" in updates and db.get(Semester, updates["semester_id"]) is None:
        raise HTTPException(status_code=422, detail="Unknown semester")
    if "code" in updates:
        updates["code"] = updates["code"].upper()
    for field, value in updates.items():
        setattr(subject, field, value)
    try:
        db.add(
            AuditLog(
                actor_user_id=admin.id,
                action="subject.updated",
                entity_type="subject",
                entity_id=subject.id,
                changes={
                    field: str(value) if isinstance(value, UUID) else value
                    for field, value in updates.items()
                },
            )
        )
        db.commit()
        db.refresh(subject)
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="Subject identifier already exists for semester",
        ) from exc
    return subject


@router.delete(
    "/admin/subjects/{subject_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    tags=["administrator"],
)
def delete_subject(
    subject_id: UUID,
    admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> None:
    subject = db.get(Subject, subject_id)
    if subject is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Subject not found")
    detail = "Subject has dependent academic records and cannot be deleted"
    _ensure_no_dependents(
        db,
        subject.id,
        (
            (FacultyAssignment, "subject_id"),
            (Enrollment, "subject_id"),
            (AttendanceSession, "subject_id"),
            (Assessment, "subject_id"),
            (ExamTimetable, "subject_id"),
            (ClassTimetableEntry, "subject_id"),
            (StudyPlan, "subject_id"),
        ),
        detail,
    )
    db.add(
        AuditLog(
            actor_user_id=admin.id,
            action="subject.deleted",
            entity_type="subject",
            entity_id=subject.id,
            changes={"code": subject.code, "name": subject.name},
        )
    )
    db.delete(subject)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=detail) from exc


@router.post(
    "/admin/subjects/{subject_id}/faculty",
    response_model=FacultyAssignmentResponse,
    status_code=status.HTTP_201_CREATED,
    tags=["administrator"],
)
def assign_faculty_to_subject(
    subject_id: UUID,
    payload: FacultyAssignmentCreate,
    admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> dict[str, UUID]:
    subject = db.get(Subject, subject_id)
    if subject is None:
        raise HTTPException(status_code=404, detail="Subject not found")
    faculty_user = db.get(User, payload.faculty_user_id)
    if faculty_user is None:
        raise HTTPException(status_code=404, detail="Faculty account not found")
    if faculty_user.role != UserRole.FACULTY or not faculty_user.is_active:
        raise HTTPException(status_code=422, detail="An active faculty account is required")
    faculty = db.scalar(select(FacultyProfile).where(FacultyProfile.user_id == faculty_user.id))
    if faculty is None:
        raise HTTPException(status_code=422, detail="Faculty profile not found")

    assignment = FacultyAssignment(faculty_id=faculty.id, subject_id=subject.id)
    db.add(assignment)
    try:
        db.flush()
        db.add(
            AuditLog(
                actor_user_id=admin.id,
                action="faculty.assigned_to_subject",
                entity_type="faculty_assignment",
                entity_id=assignment.id,
                changes={"subject_id": str(subject.id), "faculty_user_id": str(faculty_user.id)},
            )
        )
        db.commit()
        db.refresh(assignment)
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="Faculty member is already assigned to this subject",
        ) from exc
    return {
        "id": assignment.id,
        "subject_id": assignment.subject_id,
        "faculty_user_id": faculty_user.id,
    }


@router.get(
    "/admin/enrollments",
    response_model=list[EnrollmentResponse],
    tags=["administrator"],
)
def list_enrollments(
    student_user_id: UUID | None = None,
    subject_id: UUID | None = None,
    _admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> list[dict[str, UUID | object]]:
    query = select(Enrollment, StudentProfile.user_id).join(
        StudentProfile, Enrollment.student_id == StudentProfile.id
    )
    if student_user_id is not None:
        query = query.where(StudentProfile.user_id == student_user_id)
    if subject_id is not None:
        query = query.where(Enrollment.subject_id == subject_id)
    query = query.order_by(Enrollment.enrolled_at, Enrollment.id)
    return [
        {
            "id": enrollment.id,
            "student_user_id": user_id,
            "subject_id": enrollment.subject_id,
            "enrolled_at": enrollment.enrolled_at,
            "ended_at": enrollment.ended_at,
        }
        for enrollment, user_id in db.execute(query)
    ]


@router.post(
    "/admin/enrollments",
    response_model=EnrollmentResponse,
    status_code=status.HTTP_201_CREATED,
    tags=["administrator"],
)
def create_enrollment(
    payload: EnrollmentCreate,
    admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> dict[str, UUID | object]:
    student_user = db.get(User, payload.student_user_id)
    if student_user is None:
        raise HTTPException(status_code=404, detail="Student account not found")
    if student_user.role != UserRole.STUDENT:
        raise HTTPException(status_code=422, detail="Account must have the student role")
    if not student_user.is_active:
        raise HTTPException(status_code=422, detail="Student account must be active")
    student = db.scalar(select(StudentProfile).where(StudentProfile.user_id == student_user.id))
    if student is None:
        raise HTTPException(status_code=422, detail="Student profile not found")
    subject = db.get(Subject, payload.subject_id)
    if subject is None:
        raise HTTPException(status_code=404, detail="Subject not found")

    enrollment = Enrollment(
        student_id=student.id,
        subject_id=subject.id,
        active_key=f"{student.id}:{subject.id}",
    )
    db.add(enrollment)
    try:
        db.flush()
        db.add(
            AuditLog(
                actor_user_id=admin.id,
                action="student.enrolled_in_subject",
                entity_type="enrollment",
                entity_id=enrollment.id,
                changes={
                    "student_user_id": str(student_user.id),
                    "subject_id": str(subject.id),
                },
            )
        )
        db.commit()
        db.refresh(enrollment)
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="Student is already enrolled in this subject",
        ) from exc
    return {
        "id": enrollment.id,
        "student_user_id": student_user.id,
        "subject_id": enrollment.subject_id,
        "enrolled_at": enrollment.enrolled_at,
        "ended_at": enrollment.ended_at,
    }


@router.delete(
    "/admin/enrollments/{enrollment_id}",
    tags=["administrator"],
)
def remove_enrollment(
    enrollment_id: UUID,
    admin: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> dict[str, str]:
    enrollment = db.get(Enrollment, enrollment_id)
    if enrollment is None:
        raise HTTPException(status_code=404, detail="Enrollment not found")
    if enrollment.ended_at is not None:
        raise HTTPException(status_code=409, detail="Enrollment has already ended")
    enrollment.ended_at = datetime.now(timezone.utc)
    enrollment.active_key = None
    db.add(
        AuditLog(
            actor_user_id=admin.id,
            action="student.withdrawn_from_subject",
            entity_type="enrollment",
            entity_id=enrollment.id,
            changes={
                "student_profile_id": str(enrollment.student_id),
                "subject_id": str(enrollment.subject_id),
            },
        )
    )
    db.commit()
    return {"status": "ended"}
