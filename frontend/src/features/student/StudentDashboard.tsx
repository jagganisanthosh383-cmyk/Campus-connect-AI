import { useEffect, useMemo, useState } from 'react'
import { BookOpen, CalendarDays, ChartNoAxesColumnIncreasing, Clock3, RefreshCw, UserRound } from 'lucide-react'
import type { StudentAnalyticsResponse, StudentAttendanceSummary, StudentProfile, StudentResult, StudentSubject, StudentTimetableEntry } from '../../api/types'
import { attendancePolicy } from '../../config/attendancePolicy'
import { useAuth } from '../auth/AuthContext'

interface DashboardData {
  profile: StudentProfile
  subjects: StudentSubject[]
  attendance: StudentAttendanceSummary
  results: StudentResult[]
  timetable: StudentTimetableEntry[]
}

const weekdays: StudentTimetableEntry['weekday'][] = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
const dayName = (value: string) => value.charAt(0).toUpperCase() + value.slice(1)
const asNumber = (value: number | string | null) => value === null ? null : Number(value)

function requiredConsecutiveClasses(present: number, sessionCount: number, excused: number, targetPercent: number) {
  const countedSessions = Math.max(0, sessionCount - excused)
  if (!countedSessions || present / countedSessions >= targetPercent / 100) return 0
  if (targetPercent >= 100) return null
  return Math.max(1, Math.ceil(((targetPercent / 100) * countedSessions - present) / (1 - targetPercent / 100)))
}

function retryable(message: string, onRetry: () => void) {
  return <div className="student-dashboard-error" role="alert"><p>{message}</p><button className="button button-secondary" onClick={onRetry}><RefreshCw size={15} aria-hidden="true" /> Retry</button></div>
}

export function StudentDashboard() {
  const { request } = useAuth()
  const [data, setData] = useState<DashboardData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const [analytics, setAnalytics] = useState<StudentAnalyticsResponse | null>(null)
  const [analyticsLoading, setAnalyticsLoading] = useState(true)
  const [analyticsError, setAnalyticsError] = useState('')
  const [analyticsRefreshKey, setAnalyticsRefreshKey] = useState(0)

  useEffect(() => {
    let current = true
    setLoading(true)
    setError('')
    setData(null)
    Promise.all([
      request<StudentProfile>('/students/me'),
      request<StudentSubject[]>('/students/subjects'),
      request<StudentAttendanceSummary>('/students/attendance/summary'),
      request<StudentResult[]>('/students/results'),
      request<StudentTimetableEntry[]>('/students/timetable'),
    ]).then(([profile, subjects, attendance, results, timetable]) => {
      if (current) setData({ profile, subjects, attendance, results, timetable })
    }).catch((loadError: unknown) => {
      if (current) setError(loadError instanceof Error ? loadError.message : 'Student data could not be loaded.')
    }).finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [request, refreshKey])

  useEffect(() => {
    let current = true
    setAnalyticsLoading(true)
    setAnalyticsError('')
    setAnalytics(null)
    request<StudentAnalyticsResponse>('/students/analytics')
      .then((loaded) => { if (current) setAnalytics(loaded) })
      .catch((loadError: unknown) => {
        if (current) setAnalyticsError(loadError instanceof Error ? loadError.message : 'Academic analytics could not be loaded.')
      })
      .finally(() => { if (current) setAnalyticsLoading(false) })
    return () => { current = false }
  }, [request, analyticsRefreshKey])

  const performance = useMemo(() => {
    if (!data) return null
    const graded = data.results.filter((result) => result.result_status === 'graded' && result.percentage !== null)
    return graded.length ? Math.round(graded.reduce((sum, result) => sum + (result.percentage ?? 0), 0) / graded.length) : null
  }, [data])
  const retry = () => setRefreshKey((key) => key + 1)

  if (loading) return <main className="student-dashboard"><p className="student-kicker">Student access</p><p className="student-dashboard-message" role="status">Loading your academic dashboard…</p></main>
  if (error || !data) return <main className="student-dashboard"><p className="student-kicker">Student access</p><h1>Student dashboard</h1>{retryable(error || 'Student data could not be loaded.', retry)}</main>

  const { profile, subjects, attendance, results, timetable } = data
  const attendanceBySubject = new Map(attendance.subjects.map((item) => [item.subject_id, item]))
  const targetPercent = attendancePolicy.thresholdPercent
  const overallClassesNeeded = requiredConsecutiveClasses(
    attendance.present_count,
    attendance.session_count,
    attendance.excused_count,
    targetPercent,
  )
  const enrolledSubjectIds = new Set(subjects.map((subject) => subject.id))
  const ownEnrolledTimetable = timetable.filter((entry) => enrolledSubjectIds.has(entry.subject_id))
  const schedule = weekdays.map((day) => ({ day, entries: ownEnrolledTimetable.filter((entry) => entry.weekday === day) })).filter((group) => group.entries.length)
  const gradedCount = results.filter((result) => result.result_status === 'graded').length
  return <main className="student-dashboard">
    <p className="student-kicker">Student access</p>
    <section className="student-welcome" aria-labelledby="student-welcome-heading">
      <div className="student-welcome-copy"><p className="student-kicker">STUDENT WORKSPACE</p><h1 id="student-welcome-heading">Welcome, {profile.name || 'Student'}</h1><p>Your academic overview for {profile.academic_year}.</p></div>
      <dl className="student-identity">
        <div><dt>Hall-ticket number</dt><dd>{profile.roll_number}</dd></div>
        <div><dt>Department</dt><dd>{profile.department_name} ({profile.department_code})</dd></div>
        <div><dt>Semester</dt><dd>{profile.semester_number}</dd></div>
        <div><dt>Admission year</dt><dd>{profile.admission_year}</dd></div>
      </dl>
    </section>
    <nav className="student-dashboard-nav" aria-label="Student dashboard sections">
      <a href="#student-subjects"><BookOpen size={15} /> Subjects</a><a href="#student-attendance"><ChartNoAxesColumnIncreasing size={15} /> Attendance</a><a href="#student-results"><ChartNoAxesColumnIncreasing size={15} /> Marks</a><a href="#student-insights"><ChartNoAxesColumnIncreasing size={15} /> Insights</a><a href="#student-timetable"><CalendarDays size={15} /> Timetable</a><a href="#student-profile"><UserRound size={15} /> Profile</a>
    </nav>
    <section className="student-statistics" aria-label="Academic statistics">
      <article><span className="student-stat-icon"><BookOpen size={18} /></span><div><p>Enrolled subjects</p><strong>{subjects.length}</strong></div></article>
      <article><span className="student-stat-icon"><ChartNoAxesColumnIncreasing size={18} /></span><div><p>Overall attendance</p><strong>{attendance.session_count ? `${attendance.percentage}%` : '—'}</strong></div></article>
      <article><span className="student-stat-icon"><ChartNoAxesColumnIncreasing size={18} /></span><div><p>Average assessment score</p><strong>{performance === null ? '—' : `${performance}%`}</strong></div></article>
      <article><span className="student-stat-icon"><CalendarDays size={18} /></span><div><p>Published assessments</p><strong>{results.length}</strong><small>{gradedCount} graded</small></div></article>
    </section>
    <div className="student-dashboard-grid">
      <section className="student-dashboard-panel" id="student-subjects"><div className="student-panel-heading"><div><p className="student-panel-kicker">CURRENT ENROLLMENTS</p><h2>My subjects</h2></div><span className="student-count-pill">{subjects.length}</span></div>
        {subjects.length ? <ul className="student-subject-list">{subjects.map((subject) => { const record = attendanceBySubject.get(subject.id); return <li key={subject.enrollment_id}><div><span>{subject.code}</span><h3>{subject.name}</h3><small>{subject.credits} credits</small></div><div className="student-subject-attendance"><span>Attendance</span><strong>{record?.session_count ? `${record.percentage}%` : '—'}</strong></div></li> })}</ul> : <p className="student-empty-state">No active subjects are enrolled for your account.</p>}
      </section>
      <section className="student-dashboard-panel" id="student-attendance">
        <div className="student-panel-heading"><div><p className="student-panel-kicker">CLASS PARTICIPATION</p><h2>Attendance</h2></div><strong className="student-big-number">{attendance.session_count ? `${attendance.percentage}%` : '?'}</strong></div>
        <p className="student-panel-summary">{attendance.present_count} attended ? {attendance.absent_count} missed ? {attendance.excused_count} excused across {attendance.session_count} classes</p>
        <div className="student-attendance-target" role="note">
          <strong>{attendancePolicy.isConfigured ? `Configured attendance target: ${targetPercent}%` : `Informational guidance target: ${targetPercent}%`}</strong>
          <p>{attendancePolicy.isConfigured ? 'This value comes from VITE_ATTENDANCE_THRESHOLD_PERCENT.' : `${targetPercent}% is guidance only, not a confirmed college policy.`} Excused sessions are excluded from the percentage denominator. Consecutive-class estimates assume all future classes are attended.</p>
        </div>
        {attendance.session_count > 0 && attendance.percentage < targetPercent && <p className="student-attendance-warning" role="status">
          Below the {targetPercent}% guidance target. {overallClassesNeeded === null
            ? 'Past absences mean a 100% target cannot be reached through future attendance alone.'
            : `Attend the next ${overallClassesNeeded} classes in a row to reach ${targetPercent}%. Calculation: (${attendance.present_count} attended + n) / (${attendance.session_count - attendance.excused_count} counted classes + n) must be at least ${targetPercent}%.`}
        </p>}
        {attendance.subjects.length ? <div className="student-attendance-breakdown"><h3>Subject attendance</h3><ul>{attendance.subjects.map((item) => {
          const classesNeeded = requiredConsecutiveClasses(item.present_count, item.session_count, item.excused_count, targetPercent)
          return <li key={item.subject_id}>
            <div className="student-attendance-course"><strong>{item.subject_code}</strong><span>{item.subject_name}</span></div>
            <span>{item.present_count} attended</span><span>{item.absent_count} missed</span><span>{item.session_count} total classes</span>
            <strong>{item.session_count ? `${item.percentage}%` : '?'}</strong>
            {item.session_count > 0 && item.percentage < targetPercent && <small className="student-attendance-course-warning">Below target ? {classesNeeded === null ? '100% cannot be recovered through future attendance alone' : `attend ${classesNeeded} consecutive classes to reach ${targetPercent}%`}</small>}
          </li>
        })}</ul></div> : <p className="student-empty-state">No attendance sessions have been recorded yet.</p>}
      </section>
      <section className="student-dashboard-panel" id="student-results"><div className="student-panel-heading"><div><p className="student-panel-kicker">PUBLISHED RESULTS</p><h2>Assessment marks</h2></div><span className="student-count-pill">{results.length}</span></div>
        {results.length ? <ul className="student-result-list">{results.map((result) => { const score = asNumber(result.score); const maximum = asNumber(result.max_marks); return <li key={result.assessment_id}><div><span>{result.subject_code} · {dayName(result.assessment_type)}</span><h3>{result.assessment_title}</h3><small>{new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(`${result.assessment_date}T00:00:00`))}</small></div><strong>{score === null || maximum === null ? 'Pending' : `${score} / ${maximum}`}{result.percentage !== null && <small>{result.percentage}%</small>}</strong></li> })}</ul> : <p className="student-empty-state">No published assessments are available yet.</p>}
      </section>
      <section className="student-dashboard-panel student-insights-panel" id="student-insights" aria-labelledby="student-insights-heading">
        <div className="student-panel-heading"><div><p className="student-panel-kicker">PERSONAL ACADEMIC SUPPORT</p><h2 id="student-insights-heading">Academic insights</h2></div><ChartNoAxesColumnIncreasing size={18} aria-hidden="true" /></div>
        {analyticsLoading && <p className="student-empty-state" role="status">Loading your academic insights…</p>}
        {analyticsError && <div className="student-dashboard-error" role="alert"><p>Academic insights could not be loaded: {analyticsError}</p><button className="button button-secondary" onClick={() => setAnalyticsRefreshKey((key) => key + 1)}><RefreshCw size={15} aria-hidden="true" /> Retry</button></div>}
        {analytics && <>
          <div className="student-insights-summary">
            <div><span>Recorded attendance</span><strong>{analytics.analytics.attendance.percentage === null ? 'Insufficient data' : `${analytics.analytics.attendance.percentage}%`}</strong><small>{analytics.analytics.attendance.recorded_count} recorded · {analytics.analytics.attendance.missing_record_count} missing</small></div>
            <div><span>Published assessment average</span><strong>{analytics.analytics.assessment.average_percentage === null ? 'Insufficient data' : `${analytics.analytics.assessment.average_percentage}%`}</strong><small>{analytics.analytics.assessment.graded_assessment_count} graded · {analytics.analytics.assessment.pending_assessment_count} pending</small></div>
            <div><span>Support category</span><strong className={analytics.analytics.risk.category ? `student-risk-${analytics.analytics.risk.category}` : ''}>{analytics.analytics.risk.category ? dayName(analytics.analytics.risk.category) : 'Not classified'}</strong><small>{analytics.analytics.risk.score === null ? 'Not enough records to score' : `${analytics.analytics.risk.score}/100 · ${analytics.analytics.risk.data_status} evidence`}</small></div>
          </div>
          <p className="student-insights-provisional">These are provisional rule-based guidance flags, not a prediction. Missing attendance and ungraded marks are not counted as zero.</p>
          {analytics.analytics.risk.reasons.length > 0 && <div className="student-insights-reasons"><h3>Risk calculation</h3><ul>{analytics.analytics.risk.reasons.map((reason) => <li key={reason.code}><strong>+{reason.points} points</strong><span>{reason.reason}</span></li>)}</ul></div>}
          {analytics.analytics.trend && <p className="student-insights-trend">Assessment trend: <strong>{analytics.analytics.trend.direction}</strong> by {analytics.analytics.trend.change_percentage_points} percentage points across {analytics.analytics.trend.date_count} assessment dates.</p>}
          {analytics.analytics.subjects.length > 0 && <div className="student-insights-subjects"><h3>Subject performance</h3><ul>{analytics.analytics.subjects.map((subject) => <li key={subject.subject_id}><div><strong>{subject.subject_code}</strong><span>{subject.subject_name}</span><small>{subject.is_currently_enrolled ? 'Current enrollment' : 'Completed enrollment'}</small></div><span>Attendance: {subject.attendance.percentage === null ? 'Insufficient' : `${subject.attendance.percentage}%`}{subject.attendance.data_status === 'incomplete' && <small>{subject.attendance.missing_record_count} missing record(s)</small>}</span><span>Assessment: {subject.assessment.average_percentage === null ? 'Insufficient' : `${subject.assessment.average_percentage}%`}</span><span>Trend: {subject.trend?.direction || 'Not enough history'}</span></li>)}</ul></div>}
          {analytics.analytics.subjects_requiring_improvement.length > 0 && <div className="student-insights-reasons"><h3>Subjects to prioritize</h3><ul>{analytics.analytics.subjects_requiring_improvement.map((subject) => <li key={subject.subject_id}><strong>{subject.subject_code}</strong><span>{subject.reasons.join(' ')}</span></li>)}</ul></div>}
          <div className="student-insights-recommendations"><h3>Study recommendations</h3>{analytics.analytics.recommendations.length ? <ul>{analytics.analytics.recommendations.map((recommendation, index) => <li key={`${recommendation.subject_id}-${recommendation.kind}-${index}`}><div><strong>{recommendation.subject_code} · {recommendation.priority} priority</strong><p>{recommendation.recommendation}</p></div><small>Why: {recommendation.reason}</small></li>)}</ul> : <p className="student-empty-state">No subject-specific recommendations yet. More published marks or recorded attendance may provide enough evidence.</p>}</div>
          <details className="student-insights-rules"><summary>How the support category is calculated</summary><p>{analytics.rules.formula}</p><ul>{analytics.rules.assumptions.map((assumption) => <li key={assumption}>{assumption}</li>)}</ul><p>Guidance thresholds: attendance {analytics.rules.attendance_threshold}%; assessment {analytics.rules.assessment_threshold}%; medium from {analytics.rules.medium_risk_score} points; high from {analytics.rules.high_risk_score} points.</p></details>
        </>}
      </section>
      <section className="student-dashboard-panel" id="student-timetable"><div className="student-panel-heading"><div><p className="student-panel-kicker">WEEKLY SCHEDULE</p><h2>Timetable</h2></div><Clock3 size={18} aria-hidden="true" /></div>
        {schedule.length ? <div className="student-schedule">{schedule.map(({ day, entries }) => <div className="student-schedule-day" key={day}><h3>{dayName(day)}</h3><ul>{entries.map((entry) => <li key={entry.id}><span>{entry.starts_at.slice(0, 5)}–{entry.ends_at.slice(0, 5)}</span><div><strong>{entry.subject_code}</strong><small>{entry.subject_name}</small></div></li>)}</ul></div>)}</div> : <p className="student-empty-state">No classes are scheduled for your enrolled subjects.</p>}
      </section>
      <section className="student-dashboard-panel student-profile-panel" id="student-profile"><div className="student-panel-heading"><div><p className="student-panel-kicker">YOUR ACCOUNT</p><h2>Academic profile</h2></div><UserRound size={18} aria-hidden="true" /></div><dl className="student-profile-details"><div><dt>Full name</dt><dd>{profile.name || 'Name not provided'}</dd></div><div><dt>Email</dt><dd>{profile.email}</dd></div><div><dt>Hall-ticket number</dt><dd>{profile.roll_number}</dd></div><div><dt>Department</dt><dd>{profile.department_name} ({profile.department_code})</dd></div><div><dt>Semester / academic year</dt><dd>{profile.semester_number} · {profile.academic_year}</dd></div><div><dt>Admission year</dt><dd>{profile.admission_year}</dd></div></dl></section>
    </div>
  </main>
}
