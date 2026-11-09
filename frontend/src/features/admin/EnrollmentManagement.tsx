import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { ChevronLeft, ChevronRight, ClipboardList, Plus, RefreshCw, Search, X } from 'lucide-react'
import type { AdminEnrollment, AdminStudent, AdminStudentPage, AdminSubject, DepartmentRecord, SemesterRecord } from '../../api/types'
import { useAuth } from '../auth/AuthContext'

interface EnrollmentRecords {
  enrollments: AdminEnrollment[]
  students: AdminStudent[]
  subjects: AdminSubject[]
  departments: DepartmentRecord[]
  semesters: SemesterRecord[]
}

const enrollmentPageSize = 10
const studentPageSize = 100

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Enrollment data could not be loaded.'
}

function formatDateTime(value: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
}

export function EnrollmentManagement() {
  const { request } = useAuth()
  const [records, setRecords] = useState<EnrollmentRecords | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [reloadKey, setReloadKey] = useState(0)
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(enrollmentPageSize)
  const [formOpen, setFormOpen] = useState(false)
  const [studentId, setStudentId] = useState('')
  const [subjectId, setSubjectId] = useState('')
  const [reviewing, setReviewing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [endingId, setEndingId] = useState<string | null>(null)

  const loadRecords = useCallback(async (): Promise<EnrollmentRecords> => {
    const [enrollments, firstStudentPage, subjects, departments, semesters] = await Promise.all([
      request<AdminEnrollment[]>('/admin/enrollments'),
      request<AdminStudentPage>(`/admin/students?page=1&page_size=${studentPageSize}`),
      request<AdminSubject[]>('/admin/subjects'),
      request<DepartmentRecord[]>('/admin/departments'),
      request<SemesterRecord[]>('/admin/semesters'),
    ])
    const pages = Math.ceil(firstStudentPage.total / studentPageSize)
    const remainingStudents = await Promise.all(Array.from({ length: Math.max(0, pages - 1) }, (_, index) =>
      request<AdminStudentPage>(`/admin/students?page=${index + 2}&page_size=${studentPageSize}`),
    ))
    return {
      enrollments,
      students: [...firstStudentPage.items, ...remainingStudents.flatMap((result) => result.items)],
      subjects,
      departments,
      semesters,
    }
  }, [request])

  useEffect(() => {
    let current = true
    setLoading(true)
    setLoadError('')
    void loadRecords().then((loaded) => { if (current) setRecords(loaded) })
      .catch((requestError: unknown) => { if (current) setLoadError(errorMessage(requestError)) })
      .finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [loadRecords, reloadKey])

  const studentsById = useMemo(() => new Map(records?.students.map((student) => [student.user_id, student]) ?? []), [records])
  const subjectsById = useMemo(() => new Map(records?.subjects.map((subject) => [subject.id, subject]) ?? []), [records])
  const departmentsById = useMemo(() => new Map(records?.departments.map((department) => [department.id, department]) ?? []), [records])
  const semestersById = useMemo(() => new Map(records?.semesters.map((semester) => [semester.id, semester]) ?? []), [records])
  const selectedStudent = records?.students.find((student) => student.user_id === studentId)
  const availableSubjects = records?.subjects ?? []
  const selectedSubject = availableSubjects.find((subject) => subject.id === subjectId)

  const visibleEnrollments = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase()
    const enrollments = records?.enrollments ?? []
    if (!normalized) return enrollments
    return enrollments.filter((enrollment) => {
      const student = studentsById.get(enrollment.student_user_id)
      const subject = subjectsById.get(enrollment.subject_id)
      const department = student ? departmentsById.get(student.department_id) : undefined
      const semester = student ? semestersById.get(student.semester_id) : undefined
      return [student?.name, student?.hall_ticket_number, student?.email, subject?.name, subject?.code,
        department?.name, department?.code, semester?.number, semester?.academic_year,
        enrollment.ended_at ? 'ended' : 'active', enrollment.enrolled_at, enrollment.ended_at]
        .some((value) => String(value ?? '').toLocaleLowerCase().includes(normalized))
    })
  }, [records, query, studentsById, subjectsById, departmentsById, semestersById])
  const pageCount = Math.max(1, Math.ceil(visibleEnrollments.length / pageSize))
  const currentPage = Math.min(page, pageCount)
  const pageRows = visibleEnrollments.slice((currentPage - 1) * pageSize, currentPage * pageSize)
  const firstRow = visibleEnrollments.length ? (currentPage - 1) * pageSize + 1 : 0
  const lastRow = Math.min(currentPage * pageSize, visibleEnrollments.length)

  const startEnrollment = () => {
    setFormOpen(true)
    setReviewing(false)
    setStudentId('')
    setSubjectId('')
    setError('')
    setNotice('')
  }
  const closeForm = () => {
    setFormOpen(false)
    setReviewing(false)
    setStudentId('')
    setSubjectId('')
  }
  const reviewEnrollment = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!selectedStudent || !selectedSubject) {
      setError('Choose an active student and a subject before reviewing the enrollment.')
      return
    }
    setError('')
    setReviewing(true)
  }
  const createEnrollment = async () => {
    if (!selectedStudent || !selectedSubject) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      await request<AdminEnrollment>('/admin/enrollments', {
        method: 'POST',
        body: JSON.stringify({ student_user_id: selectedStudent.user_id, subject_id: selectedSubject.id }),
      })
      setNotice(`${selectedSubject.code} · ${selectedSubject.name} enrolled for ${selectedStudent.name || selectedStudent.email}.`)
      setFormOpen(false)
      setReviewing(false)
      setStudentId('')
      setSubjectId('')
      setPage(1)
      setReloadKey((value) => value + 1)
    } catch (saveError) {
      setError(errorMessage(saveError))
      setReviewing(false)
    } finally {
      setSaving(false)
    }
  }

  const endEnrollment = async (enrollment: AdminEnrollment) => {
    const student = studentsById.get(enrollment.student_user_id)
    const subject = subjectsById.get(enrollment.subject_id)
    const studentName = student?.name || student?.email || 'this student'
    if (!window.confirm(`End ${studentName}'s enrollment in ${subject?.code || 'this subject'}? Attendance and marks history will be retained.`)) return
    setEndingId(enrollment.id)
    setError('')
    setNotice('')
    try {
      await request<{ status: string }>(`/admin/enrollments/${encodeURIComponent(enrollment.id)}`, { method: 'DELETE' })
      setNotice(`${studentName}'s enrollment was ended. Academic history is retained.`)
      setReloadKey((value) => value + 1)
    } catch (endError) {
      setError(errorMessage(endError))
    } finally {
      setEndingId(null)
    }
  }

  const search = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setPage(1)
  }
  const departmentLabel = (id: string) => {
    const department = departmentsById.get(id)
    return department ? `${department.code} · ${department.name}` : '—'
  }
  const semesterLabel = (id: string) => {
    const semester = semestersById.get(id)
    return semester ? `Semester ${semester.number} · ${semester.academic_year}` : '—'
  }

  return <section className="enrollment-management" aria-labelledby="enrollment-management-heading">
    <div className="enrollment-management-heading"><div><p className="enrollment-management-kicker">ACADEMIC REGISTRAR</p><h2 id="enrollment-management-heading">Enrollment Management</h2><p>Enroll active students in subjects and manage their enrollment history.</p></div>
      <button className="button button-primary enrollment-add-button" type="button" onClick={startEnrollment}><Plus size={16} aria-hidden="true" /> Create enrollment</button>
    </div>
    {loadError && records && <div className="enrollment-message enrollment-error" role="alert"><span>{loadError}</span><button className="enrollment-inline-retry" type="button" onClick={() => setReloadKey((value) => value + 1)}>Retry loading</button></div>}
    {error && <div className="enrollment-message enrollment-error" role="alert">{error}</div>}
    {notice && <p className="enrollment-message enrollment-success" role="status">{notice}</p>}
    {formOpen && <section className="enrollment-form-panel" aria-labelledby="enrollment-form-heading">
      <div className="enrollment-form-heading"><div><h3 id="enrollment-form-heading">{reviewing ? 'Review enrollment' : 'New enrollment'}</h3><p>Select an active student and an existing subject.</p></div><button className="enrollment-icon-button" type="button" aria-label="Close enrollment form" onClick={closeForm}><X size={16} /></button></div>
      {!reviewing ? <form className="enrollment-form" onSubmit={reviewEnrollment}>
        <label>Student<select aria-label="Student" required value={studentId} onChange={(event) => { setStudentId(event.target.value); setSubjectId('') }}><option value="">Choose a student</option>{(records?.students ?? []).filter((student) => student.is_active).map((student) => <option key={student.user_id} value={student.user_id}>{student.name || 'Unnamed student'} · {student.hall_ticket_number} · {student.email}</option>)}</select></label>
        <label>Subject<select aria-label="Subject" required value={subjectId} onChange={(event) => setSubjectId(event.target.value)}><option value="">Choose a subject</option>{availableSubjects.map((subject) => <option key={subject.id} value={subject.id}>{subject.code} · {subject.name}</option>)}</select></label>
        {selectedStudent && <div className="enrollment-selection-card"><strong>{selectedStudent.name || 'Name not provided'}</strong><span>{selectedStudent.hall_ticket_number} · {selectedStudent.email}</span><span>{departmentLabel(selectedStudent.department_id)} · {semesterLabel(selectedStudent.semester_id)}</span></div>}
        {selectedSubject && <div className="enrollment-selection-card"><strong>{selectedSubject.code} · {selectedSubject.name}</strong><span>{departmentLabel(selectedSubject.department_id)} · {semesterLabel(selectedSubject.semester_id)} · {selectedSubject.credits} credits</span></div>}
        <div className="enrollment-form-actions"><button className="button button-primary" type="submit" disabled={!selectedStudent || !selectedSubject}>Review enrollment</button><button className="button button-quiet" type="button" onClick={closeForm}>Cancel</button></div>
      </form> : <div className="enrollment-review"><p>Confirm the following enrollment. Existing records and attendance history will remain unchanged.</p><dl><div><dt>Student</dt><dd>{selectedStudent?.name || 'Name not provided'}</dd></div><div><dt>Hall-ticket number</dt><dd>{selectedStudent?.hall_ticket_number}</dd></div><div><dt>Email</dt><dd>{selectedStudent?.email}</dd></div><div><dt>Subject</dt><dd>{selectedSubject?.code} · {selectedSubject?.name}</dd></div><div><dt>Department</dt><dd>{selectedStudent ? departmentLabel(selectedStudent.department_id) : ''}</dd></div><div><dt>Semester</dt><dd>{selectedStudent ? semesterLabel(selectedStudent.semester_id) : ''}</dd></div></dl><div className="enrollment-form-actions"><button className="button button-primary" type="button" onClick={() => void createEnrollment()} disabled={saving}>{saving ? 'Saving…' : 'Confirm enrollment'}</button><button className="button button-quiet" type="button" onClick={() => setReviewing(false)} disabled={saving}>Back</button></div></div>}
    </section>}
    <form className="enrollment-search" onSubmit={search}><label htmlFor="enrollment-search">Search enrollments</label><div className="enrollment-search-controls"><div className="enrollment-search-input-wrap"><Search size={15} aria-hidden="true" /><input id="enrollment-search" value={query} onChange={(event) => { setQuery(event.target.value); setPage(1) }} placeholder="Name, hall-ticket, email, subject, department…" /></div><button className="button button-secondary" type="submit">Search</button></div></form>
    {loading && <p className="enrollment-load-message" role="status">Loading enrollment records…</p>}
    {!loading && loadError && !records && <div className="enrollment-load-error" role="alert"><p>Enrollment records could not be loaded: {loadError}</p><button className="button button-secondary" type="button" onClick={() => setReloadKey((value) => value + 1)}><RefreshCw size={14} /> Retry</button></div>}
    {!loading && records && <><div className="enrollment-table-wrap"><table className="enrollment-table"><thead><tr><th scope="col">Student</th><th scope="col">Subject</th><th scope="col">Department</th><th scope="col">Semester</th><th scope="col">Enrollment details</th><th scope="col">Status</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead><tbody>
      {pageRows.map((enrollment) => { const student = studentsById.get(enrollment.student_user_id); const subject = subjectsById.get(enrollment.subject_id); return <tr key={enrollment.id}>
        <td><strong className="enrollment-cell-primary">{student?.name || 'Name not provided'}</strong><span className="enrollment-cell-secondary">{student?.hall_ticket_number || 'Unknown hall-ticket'} · {student?.email || 'Unknown email'}</span></td>
        <td><strong className="enrollment-cell-primary">{subject?.name || 'Unknown subject'}</strong><span className="enrollment-cell-secondary">{subject?.code || '—'}</span></td>
        <td>{student ? departmentLabel(student.department_id) : '—'}</td><td>{student ? semesterLabel(student.semester_id) : '—'}</td>
        <td><span className="enrollment-cell-secondary">Started {formatDateTime(enrollment.enrolled_at)}</span>{enrollment.ended_at && <span className="enrollment-cell-secondary">Ended {formatDateTime(enrollment.ended_at)}</span>}</td>
        <td><span className={`enrollment-status${enrollment.ended_at ? ' enrollment-status-ended' : ''}`}>{enrollment.ended_at ? 'Ended' : 'Active'}</span></td>
        <td>{!enrollment.ended_at && <button className="enrollment-end-button" type="button" onClick={() => void endEnrollment(enrollment)} disabled={endingId === enrollment.id}>{endingId === enrollment.id ? 'Ending…' : 'End enrollment'}</button>}</td>
      </tr> })}
      {!pageRows.length && <tr><td className="enrollment-empty-cell" colSpan={7}><ClipboardList size={19} aria-hidden="true" />{visibleEnrollments.length ? 'No enrollments match this search.' : 'No enrollments found.'}</td></tr>}
    </tbody></table></div><div className="enrollment-pagination"><p>Showing {firstRow}–{lastRow} of {visibleEnrollments.length} enrollments</p><div className="enrollment-pagination-controls"><label>Rows<select aria-label="Enrollment rows per page" value={pageSize} onChange={(event) => { setPageSize(Number(event.target.value)); setPage(1) }}><option value={10}>10</option><option value={25}>25</option><option value={50}>50</option></select></label><button type="button" aria-label="Previous enrollment page" className="enrollment-icon-button" disabled={currentPage <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}><ChevronLeft size={16} /></button><span>Page {currentPage} of {pageCount}</span><button type="button" aria-label="Next enrollment page" className="enrollment-icon-button" disabled={currentPage >= pageCount} onClick={() => setPage((value) => Math.min(pageCount, value + 1))}><ChevronRight size={16} /></button></div></div></>}
  </section>
}
