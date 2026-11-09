import { useCallback, useEffect, useState } from 'react'
import { Activity, Download, RefreshCw, ShieldAlert } from 'lucide-react'
import type {
  AdminAnalyticsResponse,
  DepartmentRecord,
  SemesterRecord,
} from '../../api/types'
import { useAuth } from '../auth/AuthContext'

const csvCell = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`
const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'Analytics could not be loaded.'

function Distribution({ title, items }: { title: string; items: AdminAnalyticsResponse['attendance_distribution'] }) {
  const maximum = Math.max(1, ...items.map((item) => item.count))
  return <section className="analytics-card" aria-label={title}>
    <h3>{title}</h3>
    {items.length ? <ul className="analytics-distribution">{items.map((item) => <li key={item.label}>
      <span>{item.label}</span><div className="analytics-bar-track"><span style={{ width: `${Math.max(0, item.count / maximum * 100)}%` }} /></div><strong>{item.count}</strong>
    </li>)}</ul> : <p className="analytics-empty">No records to summarize.</p>}
  </section>
}

export function StudentAnalytics() {
  const { request } = useAuth()
  const [open, setOpen] = useState(false)
  const [departments, setDepartments] = useState<DepartmentRecord[] | null>(null)
  const [semesters, setSemesters] = useState<SemesterRecord[] | null>(null)
  const [filtersError, setFiltersError] = useState('')
  const [data, setData] = useState<AdminAnalyticsResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [departmentId, setDepartmentId] = useState('')
  const [semesterId, setSemesterId] = useState('')
  const [academicYear, setAcademicYear] = useState('')
  const [attentionOffset, setAttentionOffset] = useState(0)
  const [retryKey, setRetryKey] = useState(0)

  const loadFilters = useCallback(async () => {
    const [loadedDepartments, loadedSemesters] = await Promise.all([
      request<DepartmentRecord[]>('/admin/departments'),
      request<SemesterRecord[]>('/admin/semesters'),
    ])
    setDepartments(loadedDepartments)
    setSemesters(loadedSemesters)
  }, [request])

  useEffect(() => {
    if (!open) return
    let current = true
    setFiltersError('')
    void loadFilters().catch((loadError: unknown) => {
      if (current) setFiltersError(errorMessage(loadError))
    })
    return () => { current = false }
  }, [open, loadFilters, retryKey])

  useEffect(() => {
    if (!open) return
    let current = true
    const params = new URLSearchParams()
    if (departmentId) params.set('department_id', departmentId)
    if (semesterId) params.set('semester_id', semesterId)
    if (academicYear) params.set('academic_year', academicYear)
    if (attentionOffset > 0) params.set('attention_offset', String(attentionOffset))
    setLoading(true)
    setError('')
    setData(null)
    void request<AdminAnalyticsResponse>(`/admin/analytics${params.size ? `?${params}` : ''}`)
      .then((loaded) => { if (current) setData(loaded) })
      .catch((loadError: unknown) => { if (current) setError(errorMessage(loadError)) })
      .finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [open, request, departmentId, semesterId, academicYear, attentionOffset, retryKey])

  const downloadReport = () => {
    if (!data) return
    const rows = [
      ['Roll number', 'Name', 'Department', 'Semester', 'Academic year', 'Risk', 'Risk score', 'Attendance %', 'Assessment %', 'Reasons'],
      ...data.students_requiring_attention.map((student) => [
        student.roll_number,
        student.name,
        student.department_code,
        student.semester_number,
        student.academic_year,
        student.analytics.risk.category,
        student.analytics.risk.score,
        student.analytics.attendance.percentage,
        student.analytics.assessment.average_percentage,
        student.analytics.risk.reasons.map((reason) => reason.reason).join('; '),
      ]),
    ]
    const blob = new Blob([rows.map((row) => row.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = 'student-analytics-attention.csv'
    anchor.click()
    URL.revokeObjectURL(url)
  }

  return <section className="analytics-dashboard" aria-labelledby="admin-analytics-heading">
    <div className="analytics-toggle-heading">
      <div><p className="analytics-eyebrow">ACADEMIC SUPPORT</p><h2 id="admin-analytics-heading">Student analytics</h2></div>
      <button className="button button-secondary" type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <Activity size={16} aria-hidden="true" /> {open ? 'Hide analytics' : 'Open analytics'}
      </button>
    </div>
    {!open ? <p className="analytics-intro">Review attendance, published assessment performance, and explainable support flags.</p> : <>
      <div className="analytics-filters" aria-label="Analytics filters">
        <label>Department<select value={departmentId} onChange={(event) => { setAttentionOffset(0); setDepartmentId(event.target.value) }}><option value="">All departments</option>{(departments ?? []).map((item) => <option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}</select></label>
        <label>Semester<select value={semesterId} onChange={(event) => { setAttentionOffset(0); setSemesterId(event.target.value) }}><option value="">All semesters</option>{(semesters ?? []).map((item) => <option key={item.id} value={item.id}>Semester {item.number} · {item.academic_year}</option>)}</select></label>
        <label>Academic year<select value={academicYear} onChange={(event) => { setAttentionOffset(0); setAcademicYear(event.target.value) }}><option value="">All years</option>{[...new Set((semesters ?? []).map((item) => item.academic_year))].sort().map((year) => <option key={year} value={year}>{year}</option>)}</select></label>
      </div>
      {filtersError && <p className="analytics-filter-notice" role="status">Filter options could not be loaded: {filtersError}. Analytics results can still be reviewed.</p>}
      {loading && <p className="analytics-message" role="status">Loading student analytics…</p>}
      {error && <div className="analytics-error" role="alert"><p>Analytics could not be loaded: {error}</p><button className="button button-secondary" type="button" onClick={() => setRetryKey((key) => key + 1)}><RefreshCw size={15} /> Retry</button></div>}
      {data && <>
        <div className="analytics-statistics" aria-label="Analytics overview">
          <article><span>Active students</span><strong>{data.active_student_count}</strong></article>
          <article><span>High risk</span><strong>{data.risk_counts.high}</strong></article>
          <article><span>Medium risk</span><strong>{data.risk_counts.medium}</strong></article>
          <article><span>Insufficient evidence</span><strong>{data.risk_counts.insufficient}</strong></article>
        </div>
        <p className="analytics-provisional"><ShieldAlert size={15} aria-hidden="true" /> Provisional rules-based support flags; no predictive accuracy is claimed. Missing information is excluded from averages.</p>
        <div className="analytics-charts">
          <Distribution title="Attendance distribution" items={data.attendance_distribution} />
          <Distribution title="Published assessment distribution" items={data.assessment_distribution} />
        </div>
        <div className="analytics-table-grid">
          <AnalyticsGroupTable title="Department performance" rows={data.department_performance} />
          <AnalyticsGroupTable title="Semester performance" rows={data.semester_performance} />
        </div>
        <section className="analytics-card">
          <div className="analytics-card-heading"><div><h3>Students requiring attention</h3><p>{data.attention_student_count} flagged · showing {data.attention_student_count ? data.students_requiring_attention_offset + 1 : 0}–{data.students_requiring_attention_offset + data.students_requiring_attention.length} on this page</p></div><button className="button button-secondary" type="button" onClick={downloadReport} disabled={!data.students_requiring_attention.length}><Download size={15} /> Export page CSV</button></div>
          {data.students_requiring_attention.length ? <div className="analytics-table-wrap"><table><thead><tr><th>Student</th><th>Department / semester</th><th>Risk</th><th>Attendance</th><th>Assessment avg.</th><th>Why flagged</th></tr></thead><tbody>{data.students_requiring_attention.map((student) => <tr key={student.student_user_id}>
            <td><strong>{student.name || 'Student'}</strong><small>{student.roll_number}</small></td>
            <td>{student.department_code} · Semester {student.semester_number}<small>{student.academic_year}</small></td>
            <td><span className={`analytics-risk-pill analytics-risk-${student.analytics.risk.category}`}>{student.analytics.risk.category} · {student.analytics.risk.score}</span></td>
            <td>{student.analytics.attendance.percentage === null ? 'Insufficient' : `${student.analytics.attendance.percentage}%`}</td>
            <td>{student.analytics.assessment.average_percentage === null ? 'Insufficient' : `${student.analytics.assessment.average_percentage}%`}</td>
            <td>{student.analytics.risk.reasons.map((reason) => <p className="analytics-reason" key={reason.code}>{reason.reason}</p>)}</td>
          </tr>)}</tbody></table></div> : <p className="analytics-empty">No students meet the current medium or high support rules.</p>}
          {data.attention_student_count > 0 && <div className="analytics-pagination"><button className="button button-secondary" type="button" disabled={data.students_requiring_attention_offset === 0} onClick={() => setAttentionOffset(Math.max(0, data.students_requiring_attention_offset - data.students_requiring_attention_limit))}>Previous</button><span>Page {Math.floor(data.students_requiring_attention_offset / data.students_requiring_attention_limit) + 1} of {Math.ceil(data.attention_student_count / data.students_requiring_attention_limit)}</span><button className="button button-secondary" type="button" disabled={data.students_requiring_attention_offset + data.students_requiring_attention_limit >= data.attention_student_count} onClick={() => setAttentionOffset(data.students_requiring_attention_offset + data.students_requiring_attention_limit)}>Next</button></div>}
        </section>
        <section className="analytics-card"><h3>Subject performance</h3>{data.subject_performance.length ? <div className="analytics-table-wrap"><table><thead><tr><th>Subject</th><th>Department / semester</th><th>Enrolled students</th><th>Attendance avg.</th><th>Assessment avg.</th></tr></thead><tbody>{data.subject_performance.map((subject) => <tr key={subject.subject_id}><td><strong>{subject.subject_code}</strong><small>{subject.subject_name}</small></td><td>{subject.department_name}<small>Semester {subject.semester_number}</small></td><td>{subject.enrolled_student_count}</td><td>{subject.average_attendance_percentage === null ? 'Insufficient' : `${subject.average_attendance_percentage}%`}<small>{subject.attendance_student_count} with data</small></td><td>{subject.average_assessment_percentage === null ? 'Insufficient' : `${subject.average_assessment_percentage}%`}<small>{subject.assessment_student_count} with data</small></td></tr>)}</tbody></table></div> : <p className="analytics-empty">No active subject enrollments are available for this filter.</p>}</section>
        <details className="analytics-rules"><summary>How these flags are calculated</summary><p>{data.rules.formula}</p><ul>{data.rules.assumptions.map((assumption) => <li key={assumption}>{assumption}</li>)}</ul><p>Thresholds: attendance {data.rules.attendance_threshold}%; assessment {data.rules.assessment_threshold}%; medium from {data.rules.medium_risk_score} points; high from {data.rules.high_risk_score} points.</p></details>
      </>}
    </>}
  </section>
}

function AnalyticsGroupTable({ title, rows }: { title: string; rows: AdminAnalyticsResponse['department_performance'] }) {
  return <section className="analytics-card"><h3>{title}</h3>{rows.length ? <div className="analytics-table-wrap"><table><thead><tr><th>Group</th><th>Students</th><th>Attendance avg.</th><th>Assessment avg.</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td>{row.label}</td><td>{row.student_count}</td><td>{row.average_attendance_percentage === null ? 'Insufficient' : `${row.average_attendance_percentage}%`}<small>{row.attendance_student_count} with data</small></td><td>{row.average_assessment_percentage === null ? 'Insufficient' : `${row.average_assessment_percentage}%`}<small>{row.assessment_student_count} with data</small></td></tr>)}</tbody></table></div> : <p className="analytics-empty">No students are available for this filter.</p>}</section>
}
