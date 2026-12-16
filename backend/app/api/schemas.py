from datetime import date, datetime, time
from decimal import Decimal
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    EmailStr,
    AfterValidator,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

from app.models.entities import AttendanceStatus, UserRole
from app.core.security import validate_new_password

PasswordInput = Annotated[str, StringConstraints(min_length=1, max_length=1024)]
NewPasswordInput = Annotated[
    str,
    StringConstraints(min_length=12, max_length=128),
    AfterValidator(validate_new_password),
]
ShortText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]
CodeText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]
SubjectCode = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=2,
        max_length=30,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]*$",
    ),
]
StudentName = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=160),
]
PhoneNumber = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=7,
        max_length=32,
        pattern=r"^\+?[0-9][0-9\s().-]*$",
    ),
]
MobileNumber = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=9,
        max_length=16,
        pattern=r"^\+[1-9][0-9]{7,14}$",
    ),
]
OtpCode = Annotated[str, StringConstraints(min_length=6, max_length=6, pattern=r"^[0-9]{6}$")]
DepartmentCode = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=2,
        max_length=20,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]*$",
    ),
]
DepartmentName = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=120),
]
AcademicYear = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=9, max_length=9, pattern=r"^\d{4}-\d{4}$"),
]


def _validate_academic_year(value: str) -> str:
    start_year, end_year = (int(year) for year in value.split("-"))
    if end_year != start_year + 1:
        raise ValueError("Academic year must contain consecutive years")
    return value


class DepartmentCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: DepartmentCode
    name: DepartmentName


class DepartmentUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: DepartmentCode | None = None
    name: DepartmentName | None = None

    @model_validator(mode="after")
    def require_updates(self):
        if not self.model_fields_set:
            raise ValueError("At least one department field must be provided")
        if any(getattr(self, field) is None for field in self.model_fields_set):
            raise ValueError("Department fields cannot be null")
        return self


class DepartmentResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    code: str
    name: str


class SemesterCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    academic_year: AcademicYear
    number: int = Field(ge=1)
    starts_on: date | None = None
    ends_on: date | None = None

    @field_validator("academic_year")
    @classmethod
    def validate_academic_year(cls, value: str) -> str:
        return _validate_academic_year(value)

    @model_validator(mode="after")
    def validate_date_range(self):
        if self.starts_on and self.ends_on and self.ends_on < self.starts_on:
            raise ValueError("Semester end date must not be before its start date")
        return self


class SemesterUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    academic_year: AcademicYear | None = None
    number: int | None = Field(default=None, ge=1)
    starts_on: date | None = None
    ends_on: date | None = None

    @field_validator("academic_year")
    @classmethod
    def validate_academic_year(cls, value: str | None) -> str | None:
        return _validate_academic_year(value) if value is not None else None

    @model_validator(mode="after")
    def require_updates(self):
        if not self.model_fields_set:
            raise ValueError("At least one semester field must be provided")
        if any(
            getattr(self, field) is None and field not in {"starts_on", "ends_on"}
            for field in self.model_fields_set
        ):
            raise ValueError("Academic year and semester number cannot be null")
        return self


class SemesterResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    academic_year: str
    number: int
    starts_on: date | None
    ends_on: date | None


class StudentRegistration(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: EmailStr
    password: NewPasswordInput
    roll_number: CodeText
    department_id: UUID
    semester_id: UUID
    admission_year: int = Field(ge=2000, le=2100)


class LoginRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: EmailStr
    password: PasswordInput


class MobileOtpRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mobile_number: MobileNumber


class MobileOtpVerify(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mobile_number: MobileNumber
    otp: OtpCode


class MobileVerificationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mobile_number: MobileNumber
    current_password: PasswordInput


class MobileVerificationConfirm(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mobile_number: MobileNumber
    otp: OtpCode


class MobileStatusResponse(BaseModel):
    mobile_number: str | None
    verified: bool


class TokenResponse(BaseModel):
    access_token: str
    token_type: Literal["bearer"] = "bearer"
    expires_in: int


class UserResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    email: EmailStr
    role: UserRole
    is_active: bool
    must_change_password: bool = False
    created_at: datetime


class PasswordChangeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    current_password: PasswordInput
    new_password: NewPasswordInput


class PasswordResetRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: EmailStr


class PasswordResetConfirm(BaseModel):
    model_config = ConfigDict(extra="forbid")

    token: Annotated[str, StringConstraints(min_length=32, max_length=256)]
    new_password: NewPasswordInput


class AuditLogResponse(BaseModel):
    id: UUID
    actor_user_id: UUID | None
    actor_email: EmailStr | None
    action: str
    entity_type: str
    entity_id: UUID | None
    changes: dict[str, Any] | None
    created_at: datetime


class AuditLogPageResponse(BaseModel):
    items: list[AuditLogResponse]
    page: int
    page_size: int
    total: int


class StudentProfileResponse(BaseModel):
    id: UUID
    user_id: UUID
    name: str | None
    email: EmailStr
    roll_number: str
    department_id: UUID
    department_code: str
    department_name: str
    semester_id: UUID
    semester_number: int
    academic_year: str
    admission_year: int


class AdminStudentManagementCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: StudentName
    email: EmailStr
    password: NewPasswordInput
    hall_ticket_number: CodeText
    phone_number: PhoneNumber | None = None
    department_id: UUID
    semester_id: UUID
    admission_year: int = Field(ge=2000, le=2100)


class AdminStudentUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: StudentName | None = None
    email: EmailStr | None = None
    hall_ticket_number: CodeText | None = None
    phone_number: PhoneNumber | None = None
    department_id: UUID | None = None
    semester_id: UUID | None = None
    admission_year: int | None = Field(default=None, ge=2000, le=2100)
    is_active: bool | None = None

    @model_validator(mode="after")
    def require_updates(self):
        if not self.model_fields_set:
            raise ValueError("At least one student field must be provided")
        if any(
            getattr(self, field) is None and field != "phone_number"
            for field in self.model_fields_set
        ):
            raise ValueError("Student fields cannot be null")
        return self


class AdminStudentResponse(BaseModel):
    user_id: UUID
    name: str | None
    email: EmailStr
    hall_ticket_number: str
    phone_number: str | None
    department_id: UUID
    department_code: str
    department_name: str
    semester_id: UUID
    semester_number: int
    academic_year: str
    admission_year: int
    is_active: bool
    must_change_password: bool = False
    created_at: datetime


class AdminStudentPageResponse(BaseModel):
    items: list[AdminStudentResponse]
    page: int
    page_size: int
    total: int


class AdminFacultyCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: StudentName
    email: EmailStr
    password: NewPasswordInput
    employee_number: CodeText
    phone_number: PhoneNumber | None = None
    department_id: UUID
    subject_ids: list[UUID] = Field(default_factory=list)

    @field_validator("subject_ids")
    @classmethod
    def require_unique_subjects(cls, value: list[UUID]) -> list[UUID]:
        if len(set(value)) != len(value):
            raise ValueError("Subject IDs must not contain duplicates")
        return value


class AdminFacultyUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: StudentName | None = None
    email: EmailStr | None = None
    employee_number: CodeText | None = None
    phone_number: PhoneNumber | None = None
    department_id: UUID | None = None
    subject_ids: list[UUID] | None = None
    is_active: bool | None = None

    @field_validator("subject_ids")
    @classmethod
    def require_unique_subjects(cls, value: list[UUID] | None) -> list[UUID] | None:
        if value is not None and len(set(value)) != len(value):
            raise ValueError("Subject IDs must not contain duplicates")
        return value

    @model_validator(mode="after")
    def require_updates(self):
        if not self.model_fields_set:
            raise ValueError("At least one faculty field must be provided")
        if any(
            getattr(self, field) is None and field != "phone_number"
            for field in self.model_fields_set
        ):
            raise ValueError("Faculty fields cannot be null")
        return self


class AdminFacultyResponse(BaseModel):
    user_id: UUID
    name: str | None
    email: EmailStr
    employee_number: str
    phone_number: str | None
    department_id: UUID
    department_code: str
    department_name: str
    subject_ids: list[UUID]
    is_active: bool
    must_change_password: bool = False
    created_at: datetime


class AdminFacultyPageResponse(BaseModel):
    items: list[AdminFacultyResponse]
    page: int
    page_size: int
    total: int


class FacultyOwnProfileResponse(BaseModel):
    user_id: UUID
    name: str | None
    email: EmailStr
    employee_number: str
    phone_number: str | None
    department_id: UUID
    department_code: str
    department_name: str


class FacultyAccountCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: Literal["faculty"]
    email: EmailStr
    password: NewPasswordInput
    employee_number: CodeText
    department_id: UUID


class AdminStudentCreate(StudentRegistration):
    role: Literal["student"]


ManagedAccountCreate = Annotated[
    AdminStudentCreate | FacultyAccountCreate,
    Field(discriminator="role"),
]


class FacultySubjectResponse(BaseModel):
    id: UUID
    code: str
    name: str
    semester_id: UUID


class SubjectCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: SubjectCode
    name: ShortText
    department_id: UUID
    semester_id: UUID
    credits: int = Field(ge=1, le=30)


class SubjectUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: SubjectCode | None = None
    name: ShortText | None = None
    department_id: UUID | None = None
    semester_id: UUID | None = None
    credits: int | None = Field(default=None, ge=1, le=30)

    @model_validator(mode="after")
    def require_updates(self):
        if not self.model_fields_set:
            raise ValueError("At least one subject field must be provided")
        if any(getattr(self, field) is None for field in self.model_fields_set):
            raise ValueError("Subject fields cannot be null")
        return self


class SubjectResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    code: str
    name: str
    department_id: UUID
    semester_id: UUID
    credits: int


class FacultyAssignmentCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    faculty_user_id: UUID


class FacultyAssignmentResponse(BaseModel):
    id: UUID
    subject_id: UUID
    faculty_user_id: UUID


class EnrollmentCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    student_user_id: UUID
    subject_id: UUID


class EnrollmentResponse(BaseModel):
    id: UUID
    student_user_id: UUID
    subject_id: UUID
    enrolled_at: datetime
    ended_at: datetime | None = None


class StudentEnrolledSubjectResponse(BaseModel):
    enrollment_id: UUID
    id: UUID
    code: str
    name: str
    department_id: UUID
    semester_id: UUID
    credits: int


class AttendanceSessionCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    held_on: date
    timetable_entry_id: UUID


class AttendanceSessionCancel(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=10, max_length=500)]


class AttendanceSessionResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    subject_id: UUID
    timetable_entry_id: UUID | None = None
    held_on: date
    cancelled_at: datetime | None = None


class AttendanceRecordCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    student_user_id: UUID
    status: AttendanceStatus


class AttendanceCorrection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: AttendanceStatus
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=10, max_length=500)]


class AttendanceRecordResponse(BaseModel):
    id: UUID
    session_id: UUID
    student_user_id: UUID
    subject_id: UUID
    faculty_user_id: UUID
    timetable_entry_id: UUID | None = None
    held_on: date
    session_cancelled: bool
    status: AttendanceStatus
    updated_at: datetime


class AttendanceSubjectSummary(BaseModel):
    subject_id: UUID
    subject_code: str
    subject_name: str
    session_count: int
    present_count: int
    absent_count: int
    excused_count: int
    percentage: float


class AttendanceSummaryResponse(BaseModel):
    subjects: list[AttendanceSubjectSummary]
    session_count: int
    present_count: int
    absent_count: int
    excused_count: int
    percentage: float


AssessmentType = Literal["quiz", "assignment", "midterm", "final", "lab", "project", "other"]
MarkScore = Annotated[Decimal, Field(ge=0, max_digits=7, decimal_places=2)]


class AssessmentCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    subject_id: UUID
    title: ShortText
    assessment_type: AssessmentType
    assessment_date: date
    max_marks: Annotated[Decimal, Field(gt=0, max_digits=7, decimal_places=2)]


class AssessmentResponse(BaseModel):
    id: UUID
    subject_id: UUID
    title: str
    assessment_type: AssessmentType
    assessment_date: date | None
    max_marks: Decimal
    is_published: bool


class MarkCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    student_user_id: UUID
    score: MarkScore


class MarkUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    score: MarkScore
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=10, max_length=500)]


class MarkResponse(BaseModel):
    id: UUID
    assessment_id: UUID
    subject_id: UUID
    student_user_id: UUID
    score: Decimal
    max_marks: Decimal
    percentage: float
    assessment_type: AssessmentType
    assessment_date: date | None
    is_published: bool


class StudentResultResponse(BaseModel):
    assessment_id: UUID
    subject_id: UUID
    subject_code: str
    assessment_title: str
    assessment_type: AssessmentType
    assessment_date: date
    max_marks: Decimal
    score: Decimal | None
    percentage: float | None
    result_status: Literal["pending", "graded"]


class AnalyticsAttendance(BaseModel):
    session_count: int
    recorded_count: int
    missing_record_count: int
    present_count: int
    absent_count: int
    excused_count: int
    countable_session_count: int
    percentage: float | None
    data_status: Literal["available", "incomplete", "insufficient"]


class AnalyticsAssessment(BaseModel):
    published_assessment_count: int
    graded_assessment_count: int
    pending_assessment_count: int
    average_score: float | None = None
    average_percentage: float | None
    data_status: Literal["available", "insufficient"]


class AnalyticsTrend(BaseModel):
    direction: Literal["improving", "stable", "declining"]
    change_percentage_points: float
    assessment_count: int
    date_count: int
    method: str


class AnalyticsRiskReason(BaseModel):
    code: str
    points: int
    reason: str


class AnalyticsRisk(BaseModel):
    category: Literal["low", "medium", "high"] | None
    score: int | None
    data_status: Literal["insufficient", "partial", "sufficient"]
    reasons: list[AnalyticsRiskReason]


class AnalyticsSubject(BaseModel):
    subject_id: UUID
    subject_code: str
    subject_name: str
    department_name: str
    semester_number: int
    academic_year: str
    is_currently_enrolled: bool
    attendance: AnalyticsAttendance
    assessment: AnalyticsAssessment
    trend: AnalyticsTrend | None


class AnalyticsImprovementSubject(BaseModel):
    subject_id: UUID
    subject_code: str
    subject_name: str
    reasons: list[str]


class AnalyticsRecommendation(BaseModel):
    subject_id: UUID
    subject_code: str
    kind: Literal["attendance", "assessment_performance", "declining_trend"]
    priority: Literal["high", "medium"]
    recommendation: str
    reason: str


class StudentAnalyticsSummary(BaseModel):
    attendance: AnalyticsAttendance
    assessment: AnalyticsAssessment
    trend: AnalyticsTrend | None
    risk: AnalyticsRisk
    subjects: list[AnalyticsSubject]
    subjects_requiring_improvement: list[AnalyticsImprovementSubject]
    recommendations: list[AnalyticsRecommendation]


class AnalyticsStudentView(BaseModel):
    student_user_id: UUID
    name: str | None
    roll_number: str
    department_id: UUID
    department_code: str
    department_name: str
    semester_id: UUID
    semester_number: int
    academic_year: str
    analytics: StudentAnalyticsSummary


class AnalyticsRiskCounts(BaseModel):
    low: int
    medium: int
    high: int
    insufficient: int


class AnalyticsDistributionBucket(BaseModel):
    label: str
    count: int


class AnalyticsGroupSummary(BaseModel):
    id: UUID
    label: str
    student_count: int
    attendance_student_count: int
    average_attendance_percentage: float | None
    assessment_student_count: int
    average_assessment_percentage: float | None


class AnalyticsSubjectSummary(BaseModel):
    subject_id: UUID
    subject_code: str
    subject_name: str
    department_name: str
    semester_number: int
    enrolled_student_count: int
    attendance_student_count: int
    average_attendance_percentage: float | None
    assessment_student_count: int
    average_assessment_percentage: float | None


class StudentAnalyticsResponse(BaseModel):
    rules: dict[str, Any]
    analytics: StudentAnalyticsSummary


class FacultyAnalyticsResponse(BaseModel):
    rules: dict[str, Any]
    subject_id: UUID | None
    enrolled_student_count: int
    risk_counts: AnalyticsRiskCounts
    students: list[AnalyticsStudentView]


class AdminAnalyticsResponse(BaseModel):
    rules: dict[str, Any]
    active_student_count: int
    risk_counts: AnalyticsRiskCounts
    attendance_distribution: list[AnalyticsDistributionBucket]
    assessment_distribution: list[AnalyticsDistributionBucket]
    department_performance: list[AnalyticsGroupSummary]
    semester_performance: list[AnalyticsGroupSummary]
    subject_performance: list[AnalyticsSubjectSummary]
    attention_student_count: int
    students_requiring_attention_offset: int
    students_requiring_attention_limit: int
    students_requiring_attention: list[AnalyticsStudentView]


Weekday = Literal[
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
]


class ClassTimetableCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    subject_id: UUID
    faculty_user_id: UUID
    weekday: Weekday
    starts_at: time
    ends_at: time

    @model_validator(mode="after")
    def validate_time_range(self):
        if self.starts_at.tzinfo is not None or self.ends_at.tzinfo is not None:
            raise ValueError("Timetable times must use the campus local time zone")
        if self.ends_at <= self.starts_at:
            raise ValueError("ends_at must be later than starts_at")
        return self


class ClassTimetableUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    subject_id: UUID | None = None
    faculty_user_id: UUID | None = None
    weekday: Weekday | None = None
    starts_at: time | None = None
    ends_at: time | None = None

    @model_validator(mode="after")
    def validate_update_fields(self):
        if not self.model_fields_set:
            raise ValueError("At least one timetable field must be provided")
        if any(getattr(self, field) is None for field in self.model_fields_set):
            raise ValueError("Timetable fields cannot be null")
        for field in ("starts_at", "ends_at"):
            value = getattr(self, field)
            if value is not None and value.tzinfo is not None:
                raise ValueError("Timetable times must use the campus local time zone")
        if self.starts_at is not None and self.ends_at is not None and self.ends_at <= self.starts_at:
            raise ValueError("ends_at must be later than starts_at")
        return self


class ClassTimetableResponse(BaseModel):
    id: UUID
    subject_id: UUID
    subject_code: str
    subject_name: str
    faculty_user_id: UUID
    weekday: Weekday
    starts_at: time
    ends_at: time
    department_id: UUID
    semester_id: UUID
    cancelled_at: datetime | None


class EnrolledStudentResponse(BaseModel):
    id: UUID
    user_id: UUID
    name: str | None = None
    roll_number: str
    department_id: UUID
    semester_id: UUID


class CreatedAccountResponse(BaseModel):
    id: UUID
    email: EmailStr
    role: UserRole
    must_change_password: bool = False
