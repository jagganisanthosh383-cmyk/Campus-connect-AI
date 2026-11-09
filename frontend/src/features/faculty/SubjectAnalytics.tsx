import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { FacultyAnalyticsResponse, FacultySubject } from '../../api/types'
import { useAuth } from '../auth/AuthContext'

const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'Subject analytics could not be loaded.'

export function SubjectAnalytics({ subject }: { subject: FacultySubject }) {
  const { request } = useAuth()
  const [data, setData] = useState<FacultyAnalyticsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [retryKey, setRetryKey] = useState(0)

  useEffect(() => {
    let current = true
    setData(null)
    setError('')
    setLoading(true)
    const params = new URLSearchParams({ subject_id: subject.id })
    request<FacultyAnalyticsResponse>(`/faculty/analytics?${params}`)
      .then((loaded) => { if (current) setData(loaded) })
      .catch((loadError: unknown) => { if (current) setError(errorMessage(loadError)) })
      .finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [request, subject.id, retryKey])

  if (loading) return <p className="faculty-tool-message" role="status">Loading analytics for {subject.code}…</p>
  if (error) return <div className="faculty-tool-message faculty-tool-error" role="alert"><p>Subject analytics could not be loaded: {error}</p><button className="faculty-inline-retry" type="button" onClick={() => setRetryKey((key) => key + 1)}><RefreshCw size={14} /> Try again</button></div>
  if (!data || !data.students.length) return <div className="faculty-tool-message"><p>No active students are enrolled in this assigned subject.</p>{data && <p>Risk counts: {data.risk_counts.low} low · {data.risk_counts.medium} medium · {data.risk_counts.high} high · {data.risk_counts.insufficient} insufficient evidence.</p>}</div>

  return <div className="faculty-analytics">
    <div className="faculty-analytics-summary" aria-label="Subject risk counts"><article><span>Enrolled</span><strong>{data.enrolled_student_count}</strong></article><article><span>High risk</span><strong>{data.risk_counts.high}</strong></article><article><span>Medium risk</span><strong>{data.risk_counts.medium}</strong></article><article><span>Insufficient data</span><strong>{data.risk_counts.insufficient}</strong></article></div>
    <p className="faculty-analytics-note">Provisional support flags use only this assigned subject. Missing attendance and ungraded marks are not treated as zero.</p>
    <div className="analytics-table-wrap"><table><thead><tr><th>Student</th><th>Risk</th><th>Attendance</th><th>Assessment avg.</th><th>Trend</th><th>Reasons / next steps</th></tr></thead><tbody>{data.students.map((student) => <tr key={student.student_user_id}>
      <td><strong>{student.name || 'Student'}</strong><small>{student.roll_number}</small></td>
      <td>{student.analytics.risk.category ? <span className={`analytics-risk-pill analytics-risk-${student.analytics.risk.category}`}>{student.analytics.risk.category} · {student.analytics.risk.score}</span> : 'Insufficient evidence'}</td>
      <td>{student.analytics.attendance.percentage === null ? 'Insufficient' : `${student.analytics.attendance.percentage}%`}<small>{student.analytics.attendance.countable_session_count} recorded, countable · {student.analytics.attendance.missing_record_count} missing</small></td>
      <td>{student.analytics.assessment.average_percentage === null ? 'Insufficient' : `${student.analytics.assessment.average_percentage}%`}<small>{student.analytics.assessment.graded_assessment_count} graded · {student.analytics.assessment.pending_assessment_count} pending</small></td>
      <td>{student.analytics.trend ? `${student.analytics.trend.direction} (${student.analytics.trend.change_percentage_points} pp)` : 'Not enough history'}</td>
      <td>{student.analytics.risk.reasons.map((reason) => <p className="analytics-reason" key={reason.code}>{reason.reason}</p>)}{student.analytics.recommendations.map((recommendation) => <p className="analytics-recommendation" key={recommendation.kind}><strong>Suggestion:</strong> {recommendation.recommendation}<small>Why: {recommendation.reason}</small></p>)}</td>
    </tr>)}</tbody></table></div>
    <details className="analytics-rules"><summary>Scoring rules and assumptions</summary><p>{data.rules.formula}</p><ul>{data.rules.assumptions.map((assumption) => <li key={assumption}>{assumption}</li>)}</ul><p>Attendance guidance {data.rules.attendance_threshold}%; assessment guidance {data.rules.assessment_threshold}%; medium from {data.rules.medium_risk_score}; high from {data.rules.high_risk_score}.</p></details>
  </div>
}
