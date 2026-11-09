import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { RefreshCw, Save, Upload } from 'lucide-react'
import type { FacultyAssessment, FacultyEnrolledStudent, FacultyMark, FacultySubject } from '../../api/types'
import { useAuth } from '../auth/AuthContext'

const assessmentTypes: FacultyAssessment['assessment_type'][] = [
  'quiz', 'assignment', 'midterm', 'final', 'lab', 'project', 'other',
]

function today() {
  const value = new Date()
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'The assessment request could not be completed.'
}

function asNumber(value: number | string) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

export function AssessmentManagement({
  subject,
  assessments,
  onAssessmentsChange,
}: {
  subject: FacultySubject
  assessments: FacultyAssessment[]
  onAssessmentsChange: (assessments: FacultyAssessment[]) => void
}) {
  const { request } = useAuth()
  const [selectedId, setSelectedId] = useState('')
  const [title, setTitle] = useState('')
  const [assessmentType, setAssessmentType] = useState<FacultyAssessment['assessment_type']>('quiz')
  const [assessmentDate, setAssessmentDate] = useState(today)
  const [maxMarks, setMaxMarks] = useState('20')
  const [students, setStudents] = useState<FacultyEnrolledStudent[] | null>(null)
  const [marks, setMarks] = useState<FacultyMark[] | null>(null)
  const [scores, setScores] = useState<Record<string, string>>({})
  const [reasons, setReasons] = useState<Record<string, string>>({})
  const [detailError, setDetailError] = useState('')
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [savingStudent, setSavingStudent] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)

  const selectedAssessment = useMemo(
    () => assessments.find((assessment) => assessment.id === selectedId) ?? assessments[0] ?? null,
    [assessments, selectedId],
  )
  const marksByStudent = useMemo(
    () => new Map((marks ?? []).map((mark) => [mark.student_user_id, mark])),
    [marks],
  )

  useEffect(() => {
    if (!selectedAssessment) {
      setStudents([])
      setMarks([])
      setDetailError('')
      return
    }
    let current = true
    const params = new URLSearchParams()
    if (selectedAssessment.assessment_date) params.set('assessment_date', selectedAssessment.assessment_date)
    setStudents(null)
    setMarks(null)
    setDetailError('')
    setActionError('')
    setLoading(true)
    const rosterUrl = `/faculty/subjects/${encodeURIComponent(subject.id)}/students${params.size ? `?${params}` : ''}`
    Promise.all([
      request<FacultyEnrolledStudent[]>(rosterUrl),
      request<FacultyMark[]>(`/faculty/assessments/${encodeURIComponent(selectedAssessment.id)}/marks`),
    ]).then(([loadedStudents, loadedMarks]) => {
      if (!current) return
      setStudents(loadedStudents)
      setMarks(loadedMarks)
      setScores(Object.fromEntries(loadedStudents.map((student) => [
        student.user_id,
        String(loadedMarks.find((mark) => mark.student_user_id === student.user_id)?.score ?? ''),
      ])))
      setReasons({})
    }).catch((error: unknown) => {
      if (current) setDetailError(errorMessage(error))
    }).finally(() => {
      if (current) setLoading(false)
    })
    return () => { current = false }
  }, [request, selectedAssessment?.id, selectedAssessment?.assessment_date, subject.id, refreshKey])

  async function createDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setActionError('')
    setNotice('')
    setSaving(true)
    try {
      const created = await request<FacultyAssessment>('/faculty/assessments', {
        method: 'POST',
        body: JSON.stringify({
          subject_id: subject.id,
          title: title.trim(),
          assessment_type: assessmentType,
          assessment_date: assessmentDate,
          max_marks: maxMarks,
        }),
      })
      onAssessmentsChange([...assessments, created])
      setSelectedId(created.id)
      setTitle('')
      setNotice('Assessment draft saved. Enter marks below, then publish when they are ready.')
    } catch (error) {
      setActionError(errorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  async function saveMark(student: FacultyEnrolledStudent) {
    if (!selectedAssessment) return
    setActionError('')
    setNotice('')
    const value = scores[student.user_id]?.trim() ?? ''
    const score = Number(value)
    if (!/^\d+(?:\.\d{1,2})?$/.test(value) || !Number.isFinite(score) || score > asNumber(selectedAssessment.max_marks)) {
      setActionError(`Enter a mark from 0 to ${selectedAssessment.max_marks} with at most two decimal places for ${student.roll_number}.`)
      return
    }
    const existing = marksByStudent.get(student.user_id)
    if (existing && asNumber(existing.score) !== score && (reasons[student.user_id]?.trim().length ?? 0) < 10) {
      setActionError('Enter a correction reason of at least 10 characters before saving a changed mark.')
      return
    }

    setSavingStudent(student.user_id)
    try {
      const saved = await request<FacultyMark>(existing
        ? `/faculty/marks/${encodeURIComponent(existing.id)}`
        : `/faculty/assessments/${encodeURIComponent(selectedAssessment.id)}/marks`, {
        method: existing ? 'PATCH' : 'POST',
        body: JSON.stringify(existing
          ? { score: value, reason: reasons[student.user_id].trim() }
          : { student_user_id: student.user_id, score: value }),
      })
      setMarks((current) => {
        const remaining = (current ?? []).filter((mark) => mark.id !== saved.id)
        return [...remaining, saved]
      })
      setReasons((current) => ({ ...current, [student.user_id]: '' }))
      setNotice(existing ? 'Mark correction saved and recorded in the audit history.' : 'Mark saved to the assessment draft.')
    } catch (error) {
      setActionError(errorMessage(error))
    } finally {
      setSavingStudent('')
    }
  }

  async function publish() {
    if (!selectedAssessment) return
    setActionError('')
    setNotice('')
    setSaving(true)
    try {
      const published = await request<FacultyAssessment>(
        `/faculty/assessments/${encodeURIComponent(selectedAssessment.id)}/publish`,
        { method: 'POST' },
      )
      onAssessmentsChange(assessments.map((assessment) => assessment.id === published.id ? published : assessment))
      setNotice('Results published. Students with no mark entered will see a pending result.')
    } catch (error) {
      setActionError(errorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  const enteredCount = marks?.length ?? 0
  const missingCount = Math.max(0, (students?.length ?? 0) - enteredCount)

  return <div className="faculty-assessment-manager">
    <form className="faculty-assessment-create" onSubmit={createDraft}>
      <div className="faculty-assessment-create-heading">
        <div><h3>Create an assessment</h3><p>New assessments are saved as drafts.</p></div>
      </div>
      <div className="faculty-assessment-form">
        <label>Assessment name<input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={160} required /></label>
        <label>Type<select value={assessmentType} onChange={(event) => setAssessmentType(event.target.value as FacultyAssessment['assessment_type'])}>
          {assessmentTypes.map((type) => <option key={type} value={type}>{type.charAt(0).toUpperCase() + type.slice(1)}</option>)}
        </select></label>
        <label>Date<input type="date" value={assessmentDate} onChange={(event) => setAssessmentDate(event.target.value)} required /></label>
        <label>Maximum marks<input type="number" min="0.01" max="99999.99" step="0.01" value={maxMarks} onChange={(event) => setMaxMarks(event.target.value)} required /></label>
        <button className="button button-primary" type="submit" disabled={saving}><Save size={15} aria-hidden="true" /> Save assessment draft</button>
      </div>
    </form>

    {assessments.length > 0 && <div className="faculty-assessment-select">
      <label htmlFor="faculty-assessment-select">Previously created assessments</label>
      <select id="faculty-assessment-select" value={selectedAssessment?.id ?? ''} onChange={(event) => setSelectedId(event.target.value)}>
        {assessments.map((assessment) => <option key={assessment.id} value={assessment.id}>
          {assessment.title} · {assessment.is_published ? 'Published' : 'Draft'}
        </option>)}
      </select>
    </div>}

    {actionError && <p className="faculty-assessment-message is-error" role="alert">{actionError}</p>}
    {notice && <p className="faculty-assessment-message is-success" role="status">{notice}</p>}
    {!assessments.length && <p className="faculty-empty-state">No assessments are available for this subject yet.</p>}

    {selectedAssessment && <section className="faculty-assessment-detail" aria-labelledby="faculty-assessment-detail-heading">
      <div className="faculty-assessment-detail-heading">
        <div><p className="faculty-panel-kicker">{selectedAssessment.assessment_type.toUpperCase()} · {selectedAssessment.assessment_date || 'Date not set'} · {selectedAssessment.max_marks} marks</p>
          <h3 id="faculty-assessment-detail-heading">{selectedAssessment.title}</h3></div>
        <span className={`faculty-publication-status${selectedAssessment.is_published ? ' is-published' : ''}`}>
          {selectedAssessment.is_published ? 'Published' : 'Draft'}
        </span>
      </div>
      {loading && <p className="faculty-tool-message" role="status">Loading enrolled students and marks…</p>}
      {detailError && <div className="faculty-tool-message faculty-tool-error" role="alert">{detailError}
        <button className="faculty-inline-retry" type="button" onClick={() => setRefreshKey((value) => value + 1)}><RefreshCw size={13} aria-hidden="true" /> Try again</button>
      </div>}
      {!loading && !detailError && students && marks && <>
        <p className="faculty-assessment-progress">{enteredCount} of {students.length} enrolled students have marks. {missingCount} pending.</p>
        {!students.length ? <p className="faculty-empty-state">No students were enrolled in this subject on the assessment date.</p> :
          <div className="faculty-mark-table-wrap"><table className="faculty-mark-table"><thead><tr><th>Student</th><th>Obtained marks</th><th>Correction reason</th><th>Action</th></tr></thead>
            <tbody>{students.map((student) => {
              const existing = marksByStudent.get(student.user_id)
              const changed = existing && Number(scores[student.user_id]) !== asNumber(existing.score)
              const reasonReady = (reasons[student.user_id]?.trim().length ?? 0) >= 10
              return <tr key={student.user_id}>
                <td><strong>{student.name || 'Name not provided'}</strong><small>{student.roll_number}</small></td>
                <td><input aria-label={`Marks for ${student.roll_number}`} type="number" min="0" max={asNumber(selectedAssessment.max_marks)} step="0.01" value={scores[student.user_id] ?? ''} onChange={(event) => setScores((current) => ({ ...current, [student.user_id]: event.target.value }))} placeholder="Not entered" /></td>
                <td>{existing ? <input aria-label={`Correction reason for ${student.roll_number}`} value={reasons[student.user_id] ?? ''} onChange={(event) => setReasons((current) => ({ ...current, [student.user_id]: event.target.value }))} placeholder="Required for corrections" /> : <span className="faculty-mark-new">New mark</span>}</td>
                <td><button className="faculty-mark-save" type="button" disabled={saving || savingStudent === student.user_id || (Boolean(changed) && !reasonReady) || (Boolean(existing) && !changed)} onClick={() => void saveMark(student)}>
                  <Save size={13} aria-hidden="true" /> {savingStudent === student.user_id ? 'Saving…' : existing ? 'Save correction' : 'Save mark'}
                </button></td>
              </tr>
            })}</tbody>
          </table></div>}
        <div className="faculty-assessment-publish">
          <p>Each entered mark is checked against the maximum and enrollment before it is saved. Unentered marks remain pending for students.</p>
          <button className="button button-primary" type="button" disabled={saving || selectedAssessment.is_published || loading || Boolean(detailError)} onClick={() => void publish()}>
            <Upload size={15} aria-hidden="true" /> {selectedAssessment.is_published ? 'Results published' : 'Publish results'}
          </button>
        </div>
      </>}
    </section>}
  </div>
}
