import { useEffect, useMemo, useState } from 'react'
import {
  ArrowLeft,
  BookOpen,
  CalendarDays,
  ClipboardCheck,
  Clock3,
  RefreshCw,
} from 'lucide-react'
import type {
  FacultyAssessment,
  FacultyAttendanceRecord,
  FacultyEnrolledStudent,
  FacultyProfile,
  FacultySubject,
  FacultyTimetableEntry,
} from '../../api/types'
import { AssessmentManagement } from './AssessmentManagement'
import { SubjectAnalytics } from './SubjectAnalytics'
import { useAuth } from '../auth/AuthContext'

const weekdays = [
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
] as const

interface FacultyDashboardData {
  profile: FacultyProfile
  subjects: FacultySubject[]
  timetable: FacultyTimetableEntry[]
}

type FacultyTool = { kind: 'attendance' | 'assessments' | 'analytics'; subject: FacultySubject }

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'The faculty workspace could not be loaded.'
}

function dateKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(`${value}T00:00:00`))
}

function titleCase(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1)
}

export function FacultyDashboard() {
  const { request } = useAuth()
  const [data, setData] = useState<FacultyDashboardData | null>(null)
  const [assessments, setAssessments] = useState<Record<string, FacultyAssessment[] | null>>({})
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const [activeTool, setActiveTool] = useState<FacultyTool | null>(null)
  const [attendance, setAttendance] = useState<FacultyAttendanceRecord[] | null>(null)
  const [attendanceLoading, setAttendanceLoading] = useState(false)
  const [attendanceError, setAttendanceError] = useState('')
  const [attendanceRefreshKey, setAttendanceRefreshKey] = useState(0)

  useEffect(() => {
    let isCurrent = true
    setIsLoading(true)
    setError('')
    setData(null)
    setAssessments({})

    Promise.all([
      request<FacultyProfile>('/faculty/profile'),
      request<FacultySubject[]>('/faculty/subjects'),
      request<FacultyTimetableEntry[]>('/faculty/timetable'),
    ]).then(async ([profile, subjects, timetable]) => {
      if (!isCurrent) return
      setData({ profile, subjects, timetable })
      const subjectAssessments = await Promise.all(subjects.map(async (subject) => {
        try {
          const records = await request<FacultyAssessment[]>(`/faculty/subjects/${encodeURIComponent(subject.id)}/assessments`)
          return [subject.id, records] as const
        } catch {
          return [subject.id, null] as const
        }
      }))
      if (isCurrent) setAssessments(Object.fromEntries(subjectAssessments))
    }).catch((loadError: unknown) => {
      if (isCurrent) setError(errorMessage(loadError))
    }).finally(() => {
      if (isCurrent) setIsLoading(false)
    })

    return () => { isCurrent = false }
  }, [request, refreshKey])

  useEffect(() => {
    if (!activeTool || activeTool.kind !== 'attendance') return
    let isCurrent = true
    setAttendance(null)
    setAttendanceError('')
    setAttendanceLoading(true)
    request<FacultyAttendanceRecord[]>(`/faculty/subjects/${encodeURIComponent(activeTool.subject.id)}/attendance`)
      .then((records) => { if (isCurrent) setAttendance(records) })
      .catch((loadError: unknown) => { if (isCurrent) setAttendanceError(errorMessage(loadError)) })
      .finally(() => { if (isCurrent) setAttendanceLoading(false) })
    return () => { isCurrent = false }
  }, [activeTool, request, attendanceRefreshKey])

  const allAssessments = useMemo(
    () => Object.values(assessments).flatMap((records) => records ?? []),
    [assessments],
  )
  const upcomingAssessmentCount = allAssessments.filter((assessment) =>
    assessment.assessment_date !== null && assessment.assessment_date >= dateKey(new Date()),
  ).length
  const hasAssessmentErrors = Object.values(assessments).some((records) => records === null)

  if (isLoading) {
    return <main className="faculty-dashboard" aria-label="Faculty dashboard">
      <h1 className="visually-hidden">Faculty dashboard</h1>
      <p className="faculty-dashboard-message" role="status">Loading your faculty workspace…</p>
    </main>
  }

  if (error || !data) {
    return <main className="faculty-dashboard" aria-labelledby="faculty-dashboard-heading">
      <section className="faculty-dashboard-error" role="alert">
        <h1 id="faculty-dashboard-heading">Faculty dashboard unavailable</h1>
        <p>{error || 'Your faculty profile could not be loaded.'}</p>
        <button className="button button-primary" type="button" onClick={() => setRefreshKey((value) => value + 1)}>
          <RefreshCw size={16} aria-hidden="true" /> Try again
        </button>
      </section>
    </main>
  }

  const selectedAssessments = activeTool?.kind === 'assessments'
    ? assessments[activeTool.subject.id]
    : undefined

  return <main className="faculty-dashboard" aria-labelledby="faculty-dashboard-heading">
    <section className="faculty-welcome">
      <div className="faculty-welcome-copy">
        <p className="faculty-kicker">FACULTY WORKSPACE</p>
        <h1 id="faculty-dashboard-heading">Welcome, {data.profile.name || 'Faculty member'}</h1>
        <p>Keep your teaching schedule, subjects, attendance, and assessments in view.</p>
      </div>
      <dl className="faculty-identity">
        <div><dt>Employee ID</dt><dd>{data.profile.employee_number}</dd></div>
        <div><dt>Department</dt><dd>{data.profile.department_code} · {data.profile.department_name}</dd></div>
        <div><dt>Email</dt><dd>{data.profile.email}</dd></div>
      </dl>
    </section>

    <section className="faculty-statistics" aria-label="Faculty dashboard statistics">
      <article className="faculty-stat-card">
        <span className="faculty-stat-icon"><BookOpen size={18} aria-hidden="true" /></span>
        <div><p>Assigned subjects</p><strong>{data.subjects.length}</strong></div>
      </article>
      <article className="faculty-stat-card">
        <span className="faculty-stat-icon"><CalendarDays size={18} aria-hidden="true" /></span>
        <div><p>Weekly classes</p><strong>{data.timetable.length}</strong></div>
      </article>
      <article className="faculty-stat-card">
        <span className="faculty-stat-icon"><ClipboardCheck size={18} aria-hidden="true" /></span>
        <div><p>Upcoming assessments</p><strong>{upcomingAssessmentCount}</strong></div>
      </article>
    </section>

    {hasAssessmentErrors && <p className="faculty-dashboard-notice" role="status">
      Some assessment information is unavailable. Other dashboard information is still available.
    </p>}

    <div className="faculty-dashboard-grid">
      <section className="faculty-dashboard-panel" aria-labelledby="faculty-subjects-heading">
        <div className="faculty-panel-heading">
          <div><p className="faculty-panel-kicker">YOUR TEACHING</p><h2 id="faculty-subjects-heading">Assigned subjects</h2></div>
          <span className="faculty-count-pill">{data.subjects.length}</span>
        </div>
        {data.subjects.length ? <ul className="faculty-subject-list">
          {data.subjects.map((subject) => <li className="faculty-subject-card" key={subject.id}>
            <div className="faculty-subject-title"><span>{subject.code}</span><h3>{subject.name}</h3></div>
            <div className="faculty-subject-actions" aria-label={`${subject.code} tools`}>
              <button type="button" onClick={() => setActiveTool({ kind: 'attendance', subject })}>Attendance</button>
              <button type="button" onClick={() => setActiveTool({ kind: 'assessments', subject })}>Assessments</button>
              <button type="button" onClick={() => setActiveTool({ kind: 'analytics', subject })}>Analytics</button>
            </div>
          </li>)}
        </ul> : <p className="faculty-empty-state">No subjects are currently assigned to your account.</p>}
      </section>

      <section className="faculty-dashboard-panel" aria-labelledby="faculty-timetable-heading">
        <div className="faculty-panel-heading">
          <div><p className="faculty-panel-kicker">CLASS SCHEDULE</p><h2 id="faculty-timetable-heading">Weekly timetable</h2></div>
          <span className="faculty-count-pill">{data.timetable.length}</span>
        </div>
        {data.timetable.length ? <ol className="faculty-timetable-list">
          {weekdays.flatMap((weekday) => data.timetable
            .filter((entry) => entry.weekday === weekday)
            .map((entry) => <li className="faculty-timetable-entry" key={entry.id}>
              <span className="faculty-timetable-day">{titleCase(weekday)}</span>
              <span className="faculty-timetable-time"><Clock3 size={14} aria-hidden="true" />{entry.starts_at.slice(0, 5)}–{entry.ends_at.slice(0, 5)}</span>
              <span className="faculty-timetable-subject"><strong>{entry.subject_code}</strong>{entry.subject_name}</span>
            </li>))}
        </ol> : <p className="faculty-empty-state">No timetable entries are scheduled yet.</p>}
      </section>
    </div>

    {activeTool && <section className="faculty-tool-panel" aria-labelledby="faculty-tool-heading">
      <div className="faculty-tool-heading">
        <div>
          <p className="faculty-panel-kicker">{activeTool.subject.code} · {activeTool.subject.name}</p>
          <h2 id="faculty-tool-heading">{activeTool.kind === 'attendance' ? 'Attendance' : activeTool.kind === 'assessments' ? 'Assessments' : 'Student analytics'}</h2>
        </div>
        <button className="faculty-back-button" type="button" onClick={() => setActiveTool(null)}>
          <ArrowLeft size={15} aria-hidden="true" /> Back to dashboard
        </button>
      </div>

      {activeTool.kind === 'attendance' && <AttendanceView
        subject={activeTool.subject}
        timetable={data.timetable}
        records={attendance}
        isLoading={attendanceLoading}
        error={attendanceError}
        onRetry={() => setAttendanceRefreshKey((value) => value + 1)}
        onSaved={() => setAttendanceRefreshKey((value) => value + 1)}
      />}
      {activeTool.kind === 'assessments' && (selectedAssessments === null
        ? <div className="faculty-tool-message faculty-tool-error" role="alert">
          Assessment information could not be loaded for this subject. Use “Try again” to refresh the dashboard.
          <button className="faculty-inline-retry" type="button" onClick={() => setRefreshKey((value) => value + 1)}>Try again</button>
        </div>
        : selectedAssessments === undefined
          ? <p className="faculty-tool-message" role="status">Loading assessments…</p>
          : <AssessmentManagement
            subject={activeTool.subject}
            assessments={selectedAssessments}
            onAssessmentsChange={(records) => setAssessments((current) => ({
              ...current,
              [activeTool.subject.id]: records,
            }))}
          />)}
      {activeTool.kind === 'analytics' && <SubjectAnalytics subject={activeTool.subject} />}
    </section>}
  </main>
}

function AttendanceView({
  subject,
  timetable,
  records,
  isLoading,
  error,
  onRetry,
  onSaved,
}: {
  subject: FacultySubject
  timetable: FacultyTimetableEntry[]
  records: FacultyAttendanceRecord[] | null
  isLoading: boolean
  error: string
  onRetry: () => void
  onSaved: () => void
}) {
  const { request } = useAuth()
  const [students, setStudents] = useState<FacultyEnrolledStudent[] | null>(null)
  const [studentsLoading, setStudentsLoading] = useState(true)
  const [studentsError, setStudentsError] = useState('')
  const [rosterRefreshKey, setRosterRefreshKey] = useState(0)
  const [heldOn, setHeldOn] = useState(dateKey(new Date()))
  const [selectedTimetableId, setSelectedTimetableId] = useState('')
  const [marks, setMarks] = useState<Record<string, 'present' | 'absent' | 'excused' | ''>>({})
  const [correctionReason, setCorrectionReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const [historyEditId, setHistoryEditId] = useState('')
  const [historyCorrectionStatus, setHistoryCorrectionStatus] = useState<'present' | 'absent' | 'excused'>('present')
  const [historyCorrectionReason, setHistoryCorrectionReason] = useState('')

  useEffect(() => {
    let current = true
    setStudentsLoading(true)
    setStudentsError('')
    request<FacultyEnrolledStudent[]>(`/faculty/subjects/${encodeURIComponent(subject.id)}/students`)
      .then((loaded) => { if (current) setStudents(loaded) })
      .catch((loadError: unknown) => { if (current) setStudentsError(errorMessage(loadError)) })
      .finally(() => { if (current) setStudentsLoading(false) })
    return () => { current = false }
  }, [request, subject.id, rosterRefreshKey])

  const weekdayIndex = heldOn ? new Date(`${heldOn}T00:00:00`).getDay() : -1
  const dayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
  const matchingTimetable = timetable.filter((entry) => entry.subject_id === subject.id &&
    entry.weekday === dayNames[weekdayIndex] && !entry.cancelled_at)
  const selectedTimetable = matchingTimetable.find((entry) => entry.id === selectedTimetableId) ?? matchingTimetable[0]
  const existingSessionId = records?.find((record) => record.held_on === heldOn &&
    record.timetable_entry_id === selectedTimetable?.id)?.session_id
  const sessionRecords = useMemo(
    () => records?.filter((record) => record.session_id === existingSessionId) ?? [],
    [records, existingSessionId],
  )
  const sessionCancelled = sessionRecords.some((record) => record.session_cancelled)

  useEffect(() => {
    if (!students) return
    const savedByStudent = new Map(sessionRecords.map((record) => [record.student_user_id, record.status]))
    setMarks(Object.fromEntries(students.map((student) => [student.user_id, savedByStudent.get(student.user_id) ?? ''])))
    setActionError('')
  }, [students, sessionRecords])

  const retry = () => {
    onRetry()
    setRosterRefreshKey((value) => value + 1)
  }

  const saveAttendance = async () => {
    if (!students?.length || !selectedTimetable) return
    const unmarked = students.filter((student) => !marks[student.user_id])
    if (unmarked.length) {
      setActionError(`Mark attendance for all enrolled students. ${unmarked.length} still need a status.`)
      return
    }
    const savedByStudent = new Map(sessionRecords.map((record) => [record.student_user_id, record]))
    const corrections = students.filter((student) => {
      const saved = savedByStudent.get(student.user_id)
      return saved && saved.status !== marks[student.user_id]
    })
    if (corrections.length && correctionReason.trim().length < 10) {
      setActionError('Enter a correction reason of at least 10 characters before changing saved attendance.')
      return
    }
    const updates = students.filter((student) => {
      const saved = savedByStudent.get(student.user_id)
      return !saved || saved.status !== marks[student.user_id]
    })
    if (!updates.length) {
      setNotice('Attendance is already saved for this timetable session.')
      setActionError('')
      return
    }
    if (!window.confirm(`Save attendance for ${updates.length} students in ${subject.code} on ${formatDate(heldOn)}?`)) return

    setSaving(true)
    setActionError('')
    setNotice('')
    try {
      let sessionId = existingSessionId
      if (!sessionId) {
        const session = await request<{ id: string }>(`/faculty/subjects/${encodeURIComponent(subject.id)}/sessions`, {
          method: 'POST',
          body: JSON.stringify({ held_on: heldOn, timetable_entry_id: selectedTimetable.id }),
        })
        sessionId = session.id
      }
      let savedCount = 0
      const failures: string[] = []
      for (const student of updates) {
        const saved = savedByStudent.get(student.user_id)
        try {
          if (saved) {
            await request(`/faculty/attendance/${encodeURIComponent(saved.id)}`, {
              method: 'PATCH',
              body: JSON.stringify({ status: marks[student.user_id], reason: correctionReason.trim() }),
            })
          } else {
            await request(`/faculty/sessions/${encodeURIComponent(sessionId)}/attendance`, {
              method: 'POST',
              body: JSON.stringify({ student_user_id: student.user_id, status: marks[student.user_id] }),
            })
          }
          savedCount += 1
        } catch {
          failures.push(student.roll_number)
        }
      }
      if (failures.length) {
        setActionError(`Saved ${savedCount} updates. Could not save ${failures.length} students (${failures.join(', ')}); retry after checking the roster.`)
      } else {
        setNotice(`Attendance saved for ${savedCount} students on ${formatDate(heldOn)}.`)
        setCorrectionReason('')
      }
      onSaved()
    } catch (saveError) {
      setActionError(errorMessage(saveError))
    } finally {
      setSaving(false)
    }
  }

  const saveHistoryCorrection = async (record: FacultyAttendanceRecord, rollNumber: string) => {
    if (historyCorrectionReason.trim().length < 10) {
      setActionError('Enter a correction reason of at least 10 characters before changing saved attendance.')
      return
    }
    if (!window.confirm(`Save the attendance correction for ${rollNumber} on ${formatDate(record.held_on)}?`)) return

    setSaving(true)
    setActionError('')
    setNotice('')
    try {
      await request(`/faculty/attendance/${encodeURIComponent(record.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: historyCorrectionStatus, reason: historyCorrectionReason.trim() }),
      })
      setNotice(`Attendance corrected for ${rollNumber}.`)
      setHistoryEditId('')
      setHistoryCorrectionReason('')
      onSaved()
    } catch (saveError) {
      setActionError(errorMessage(saveError))
    } finally {
      setSaving(false)
    }
  }

  if (error || studentsError) return <div className="faculty-tool-message faculty-tool-error" role="alert">
    <p>Attendance could not be loaded: {error || studentsError}</p>
    <button className="faculty-inline-retry" type="button" onClick={retry}>Try again</button>
  </div>
  if (isLoading || studentsLoading) return <p className="faculty-tool-message" role="status">Loading attendance and enrolled students?</p>
  if (!records || !students) return <p className="faculty-tool-message" role="status">Attendance data is not available yet.</p>

  const studentsByUserId = new Map(students.map((student) => [student.user_id, student]))
  const orderedHistory = [...records].sort((left, right) => right.held_on.localeCompare(left.held_on) || left.student_user_id.localeCompare(right.student_user_id))
  const presentCount = sessionRecords.filter((record) => record.status === 'present').length
  const absentCount = sessionRecords.filter((record) => record.status === 'absent').length
  const excusedCount = sessionRecords.filter((record) => record.status === 'excused').length
  const hasChanges = students.some((student) => {
    const saved = sessionRecords.find((record) => record.student_user_id === student.user_id)
    return !saved || saved.status !== marks[student.user_id]
  })

  return <div className="faculty-attendance-workspace">
    <div className="faculty-attendance-controls">
      <label>Class date<input aria-label="Attendance class date" type="date" value={heldOn} onChange={(event) => { setHeldOn(event.target.value); setActionError(''); setNotice('') }} /></label>
      <label>Timetable session<select aria-label="Attendance timetable session" value={selectedTimetable?.id ?? ''} onChange={(event) => { setSelectedTimetableId(event.target.value); setActionError(''); setNotice('') }}><option value="">Choose a scheduled class</option>{matchingTimetable.map((entry) => <option value={entry.id} key={entry.id}>{entry.starts_at.slice(0, 5)}?{entry.ends_at.slice(0, 5)} ? {entry.subject_code}</option>)}</select></label>
      <p className="faculty-attendance-date-hint">Choose the date of a scheduled {subject.code} class. The session is tied to this timetable entry to prevent duplicates.</p>
    </div>
    {actionError && <p className="faculty-tool-message faculty-tool-error" role="alert">{actionError}</p>}
    {notice && <p className="faculty-attendance-success" role="status">{notice}</p>}
    {!matchingTimetable.length && <p className="faculty-empty-state">No {subject.code} timetable session is scheduled on this date.</p>}
    {sessionCancelled && <p className="faculty-attendance-warning" role="status">This attendance session was cancelled. Its records remain visible and cannot be changed.</p>}
    {selectedTimetable && <>
      <div className="faculty-attendance-stats" aria-label="Selected session attendance totals">
        <div><span>Enrolled students</span><strong>{students.length}</strong></div><div><span>Present</span><strong>{presentCount}</strong></div><div><span>Absent</span><strong>{absentCount}</strong></div><div><span>Excused</span><strong>{excusedCount}</strong></div>
      </div>
      {!students.length ? <p className="faculty-empty-state">No active students are enrolled in this subject.</p> : <div className="faculty-attendance-roster-wrap"><table className="faculty-attendance-roster"><thead><tr><th>Student</th><th>Hall-ticket number</th><th>Attendance status</th></tr></thead><tbody>{students.map((student) => <tr key={student.user_id}><td>{student.name || 'Name not provided'}</td><td>{student.roll_number}</td><td><select aria-label={`Attendance for ${student.roll_number}`} value={marks[student.user_id] ?? ''} onChange={(event) => setMarks((current) => ({ ...current, [student.user_id]: event.target.value as 'present' | 'absent' | 'excused' | '' }))} disabled={sessionCancelled || saving}><option value="">Choose status</option><option value="present">Present</option><option value="absent">Absent</option><option value="excused">Excused</option></select></td></tr>)}</tbody></table></div>}
      {sessionRecords.length > 0 && <label className="faculty-attendance-correction">Correction reason <span>Required when changing saved attendance; at least 10 characters.</span><textarea aria-label="Attendance correction reason" maxLength={500} minLength={10} value={correctionReason} onChange={(event) => setCorrectionReason(event.target.value)} disabled={sessionCancelled || saving} /></label>}
      <div className="faculty-attendance-actions"><button className="button button-primary" type="button" onClick={() => void saveAttendance()} disabled={!hasChanges || saving || sessionCancelled}>{saving ? 'Saving attendance?' : sessionRecords.length ? 'Save attendance changes' : 'Review and save attendance'}</button><span>Saving asks for confirmation. Existing records require a correction reason.</span></div>
    </>}
    {orderedHistory.length > 0 && <div className="faculty-attendance-history"><h3>Recorded attendance history</h3><div className="faculty-attendance-roster-wrap"><table className="faculty-attendance-roster"><thead><tr><th>Date</th><th>Student</th><th>Status</th><th>Session</th><th>Correction</th></tr></thead><tbody>{orderedHistory.slice(0, 30).map((record) => {
      const student = studentsByUserId.get(record.student_user_id)
      const rollNumber = student?.roll_number || 'Former enrollee'
      const isEditing = historyEditId === record.id
      return <tr key={record.id}>
        <td>{formatDate(record.held_on)}</td>
        <td>{student ? `${student.name || 'Name not provided'} · ${student.roll_number}` : rollNumber}</td>
        <td><span className={`faculty-attendance-status is-${record.status}`}>{record.status}</span></td>
        <td>{record.session_cancelled ? 'Cancelled' : 'Recorded'}</td>
        <td>{record.session_cancelled ? '—' : isEditing ? <div className="faculty-history-correction">
          <label>Status<select aria-label={`Correct status for ${rollNumber}`} value={historyCorrectionStatus} onChange={(event) => setHistoryCorrectionStatus(event.target.value as 'present' | 'absent' | 'excused')} disabled={saving}><option value="present">Present</option><option value="absent">Absent</option><option value="excused">Excused</option></select></label>
          <label>Reason<textarea aria-label={`Correction reason for ${rollNumber}`} minLength={10} maxLength={500} value={historyCorrectionReason} onChange={(event) => setHistoryCorrectionReason(event.target.value)} disabled={saving} /></label>
          <button type="button" className="button button-primary" disabled={saving} onClick={() => void saveHistoryCorrection(record, rollNumber)}>Save correction</button>
          <button type="button" className="button button-secondary" disabled={saving} onClick={() => setHistoryEditId('')}>Cancel</button>
        </div> : <button type="button" className="faculty-inline-retry" onClick={() => { setHistoryEditId(record.id); setHistoryCorrectionStatus(record.status); setHistoryCorrectionReason(''); setActionError(''); setNotice('') }}>Edit {rollNumber} on {formatDate(record.held_on)}</button>}</td>
      </tr>
    })}</tbody></table></div></div>}
    {!orderedHistory.length && <p className="faculty-empty-state">No attendance records are available for this subject yet.</p>}
  </div>
}
