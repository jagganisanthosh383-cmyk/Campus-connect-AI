export type UserRole = 'admin' | 'faculty' | 'student'

export interface LoginRequest {
  email: string
  password: string
}

export interface TokenResponse {
  access_token: string
  token_type: 'bearer'
  expires_in: number
}

export interface UserAccount {
  id: string
  email: string
  role: UserRole
  is_active: boolean
  must_change_password?: boolean
  created_at: string
}

export interface AdminStudent {
  user_id: string
  name: string | null
  email: string
  hall_ticket_number: string
  phone_number: string | null
  department_id: string
  department_code: string
  department_name: string
  semester_id: string
  semester_number: number
  academic_year: string
  admission_year: number
  is_active: boolean
  must_change_password: boolean
  created_at: string
}

export interface StudentProfile {
  id: string
  user_id: string
  name: string | null
  email: string
  roll_number: string
  department_id: string
  department_code: string
  department_name: string
  semester_id: string
  semester_number: number
  academic_year: string
  admission_year: number
}

export interface StudentSubject {
  enrollment_id: string
  id: string
  code: string
  name: string
  department_id: string
  semester_id: string
  credits: number
}

export interface StudentAttendanceSummary {
  subjects: Array<{
    subject_id: string
    subject_code: string
    subject_name: string
    session_count: number
    present_count: number
    absent_count: number
    excused_count: number
    percentage: number
  }>
  session_count: number
  present_count: number
  absent_count: number
  excused_count: number
  percentage: number
}

export interface StudentResult {
  assessment_id: string
  subject_id: string
  subject_code: string
  assessment_title: string
  assessment_type: 'quiz' | 'assignment' | 'midterm' | 'final' | 'lab' | 'project' | 'other'
  assessment_date: string
  max_marks: number | string
  score: number | string | null
  percentage: number | null
  result_status: 'pending' | 'graded'
}

export type AnalyticsRiskCategory = 'low' | 'medium' | 'high'

export interface AnalyticsAttendance {
  session_count: number
  recorded_count: number
  missing_record_count: number
  present_count: number
  absent_count: number
  excused_count: number
  countable_session_count: number
  percentage: number | null
  data_status: 'available' | 'incomplete' | 'insufficient'
}

export interface AnalyticsAssessment {
  published_assessment_count: number
  graded_assessment_count: number
  pending_assessment_count: number
  average_score: number | null
  average_percentage: number | null
  data_status: 'available' | 'insufficient'
}

export interface AnalyticsTrend {
  direction: 'improving' | 'stable' | 'declining'
  change_percentage_points: number
  assessment_count: number
  date_count: number
  method: string
}

export interface AnalyticsRiskReason {
  code: string
  points: number
  reason: string
}

export interface AnalyticsRisk {
  category: AnalyticsRiskCategory | null
  score: number | null
  data_status: 'insufficient' | 'partial' | 'sufficient'
  reasons: AnalyticsRiskReason[]
}

export interface AnalyticsSubject {
  subject_id: string
  subject_code: string
  subject_name: string
  department_name: string
  semester_number: number
  academic_year: string
  is_currently_enrolled: boolean
  attendance: AnalyticsAttendance
  assessment: AnalyticsAssessment
  trend: AnalyticsTrend | null
}

export interface AnalyticsRecommendation {
  subject_id: string
  subject_code: string
  kind: 'attendance' | 'assessment_performance' | 'declining_trend'
  priority: 'high' | 'medium'
  recommendation: string
  reason: string
}

export interface StudentAnalyticsSummary {
  attendance: AnalyticsAttendance
  assessment: AnalyticsAssessment
  trend: AnalyticsTrend | null
  risk: AnalyticsRisk
  subjects: AnalyticsSubject[]
  subjects_requiring_improvement: Array<{
    subject_id: string
    subject_code: string
    subject_name: string
    reasons: string[]
  }>
  recommendations: AnalyticsRecommendation[]
}

export interface AnalyticsStudentView {
  student_user_id: string
  name: string | null
  roll_number: string
  department_id: string
  department_code: string
  department_name: string
  semester_id: string
  semester_number: number
  academic_year: string
  analytics: StudentAnalyticsSummary
}

export interface AnalyticsRules {
  attendance_threshold: number
  assessment_threshold: number
  minimum_attendance_sessions: number
  minimum_assessments: number
  trend_minimum_assessments: number
  trend_minimum_dates: number
  trend_change_threshold: number
  attendance_risk_points: number
  assessment_risk_points: number
  decline_risk_points: number
  medium_risk_score: number
  high_risk_score: number
  provisional: boolean
  formula: string
  assumptions: string[]
}

export interface StudentAnalyticsResponse {
  rules: AnalyticsRules
  analytics: StudentAnalyticsSummary
}

export interface FacultyAnalyticsResponse {
  rules: AnalyticsRules
  subject_id: string | null
  enrolled_student_count: number
  risk_counts: { low: number; medium: number; high: number; insufficient: number }
  students: AnalyticsStudentView[]
}

export interface AnalyticsDistributionBucket {
  label: string
  count: number
}

export interface AnalyticsGroupSummary {
  id: string
  label: string
  student_count: number
  attendance_student_count: number
  average_attendance_percentage: number | null
  assessment_student_count: number
  average_assessment_percentage: number | null
}

export interface AnalyticsSubjectSummary {
  subject_id: string
  subject_code: string
  subject_name: string
  department_name: string
  semester_number: number
  enrolled_student_count: number
  attendance_student_count: number
  average_attendance_percentage: number | null
  assessment_student_count: number
  average_assessment_percentage: number | null
}

export interface AdminAnalyticsResponse {
  rules: AnalyticsRules
  active_student_count: number
  risk_counts: { low: number; medium: number; high: number; insufficient: number }
  attendance_distribution: AnalyticsDistributionBucket[]
  assessment_distribution: AnalyticsDistributionBucket[]
  department_performance: AnalyticsGroupSummary[]
  semester_performance: AnalyticsGroupSummary[]
  subject_performance: AnalyticsSubjectSummary[]
  attention_student_count: number
  students_requiring_attention_offset: number
  students_requiring_attention_limit: number
  students_requiring_attention: AnalyticsStudentView[]
}

export interface StudentTimetableEntry {
  id: string
  subject_id: string
  subject_code: string
  subject_name: string
  faculty_user_id: string
  weekday: 'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday' | 'sunday'
  starts_at: string
  ends_at: string
  department_id: string
  semester_id: string
  cancelled_at: string | null
}

export interface AdminStudentPage {
  items: AdminStudent[]
  page: number
  page_size: number
  total: number
}

export interface AdminFaculty {
  user_id: string
  name: string | null
  email: string
  employee_number: string
  phone_number: string | null
  department_id: string
  department_code: string
  department_name: string
  subject_ids: string[]
  is_active: boolean
  must_change_password: boolean
  created_at: string
}

export interface AdminFacultyPage {
  items: AdminFaculty[]
  page: number
  page_size: number
  total: number
}

export interface FacultyProfile {
  user_id: string
  name: string | null
  email: string
  employee_number: string
  phone_number: string | null
  department_id: string
  department_code: string
  department_name: string
}

export interface FacultySubject {
  id: string
  code: string
  name: string
  semester_id: string
}

export interface FacultyTimetableEntry {
  id: string
  subject_id: string
  subject_code: string
  subject_name: string
  faculty_user_id: string
  weekday: 'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday' | 'sunday'
  starts_at: string
  ends_at: string
  department_id: string
  semester_id: string
  cancelled_at: string | null
}

export interface AdminTimetableEntry extends FacultyTimetableEntry {}

export interface FacultyAttendanceRecord {
  id: string
  session_id: string
  student_user_id: string
  subject_id: string
  faculty_user_id: string
  timetable_entry_id: string | null
  held_on: string
  session_cancelled: boolean
  status: 'present' | 'absent' | 'excused'
  updated_at: string
}

export interface FacultyEnrolledStudent {
  id: string
  user_id: string
  name: string | null
  roll_number: string
  department_id: string
  semester_id: string
}

export interface AdminAttendanceRecord extends FacultyAttendanceRecord {}

export interface FacultyAssessment {
  id: string
  subject_id: string
  title: string
  assessment_type: 'quiz' | 'assignment' | 'midterm' | 'final' | 'lab' | 'project' | 'other'
  assessment_date: string | null
  max_marks: number | string
  is_published: boolean
}

export interface FacultyMark {
  id: string
  assessment_id: string
  subject_id: string
  student_user_id: string
  score: number | string
  max_marks: number | string
  percentage: number
  assessment_type: FacultyAssessment['assessment_type']
  assessment_date: string | null
  is_published: boolean
}

export interface DepartmentRecord {
  id: string
  code: string
  name: string
}

export interface SemesterRecord {
  id: string
  academic_year: string
  number: number
  starts_on: string | null
  ends_on: string | null
}

export interface AdminSubject {
  id: string
  code: string
  name: string
  department_id: string
  semester_id: string
  credits: number
}

export interface AdminEnrollment {
  id: string
  student_user_id: string
  subject_id: string
  enrolled_at: string
  ended_at: string | null
}

export interface ApiErrorBody {
  detail?: string | Array<{ msg?: string }>
}

export interface AuditLogPage {
  items: Array<{
    id: string
    actor_user_id: string | null
    actor_email: string | null
    action: string
    entity_type: string
    entity_id: string | null
    changes: Record<string, unknown> | null
    created_at: string
  }>
  page: number
  page_size: number
  total: number
}
