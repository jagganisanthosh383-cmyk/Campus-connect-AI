import { useCallback, useEffect, useMemo, useState } from 'react'
import { Download, RefreshCw } from 'lucide-react'
import type {
  AdminFaculty,
  AdminFacultyPage,
  AdminStudent,
  AdminStudentPage,
  AdminSubject,
  DepartmentRecord,
  FacultyAssessment,
  FacultyMark,
  SemesterRecord,
} from '../../api/types'
import { useAuth } from '../auth/AuthContext'

interface AssessmentOptions {
  students: AdminStudent[]
  faculty: AdminFaculty[]
  subjects: AdminSubject[]
  departments: DepartmentRecord[]
  semesters: SemesterRecord[]
}

const directoryPageSize = 100
const csvCell = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`
const message = (error: unknown) => error instanceof Error ? error.message : 'Assessment reports could not be loaded.'

export function AssessmentManagement() {
  const { request } = useAuth()
  const [open, setOpen] = useState(false)
  const [options, setOptions] = useState<AssessmentOptions | null>(null)
  const [assessments, setAssessments] = useState<FacultyAssessment[] | null>(null)
  const [marks, setMarks] = useState<FacultyMark[] | null>(null)
  const [optionsLoading, setOptionsLoading] = useState(false)
  const [assessmentsLoading, setAssessmentsLoading] = useState(false)
  const [marksLoading, setMarksLoading] = useState(false)
  const [optionsError, setOptionsError] = useState('')
  const [assessmentsError, setAssessmentsError] = useState('')
  const [marksError, setMarksError] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const [departmentId, setDepartmentId] = useState('')
  const [semesterId, setSemesterId] = useState('')
  const [facultyUserId, setFacultyUserId] = useState('')
  const [subjectId, setSubjectId] = useState('')
  const [publication, setPublication] = useState('all')
  const [assessmentId, setAssessmentId] = useState('')

  const loadOptions = useCallback(async () => {
    const [firstStudents, firstFaculty, subjects, departments, semesters] = await Promise.all([
      request<AdminStudentPage>(`/admin/students?page=1&page_size=${directoryPageSize}`),
      request<AdminFacultyPage>(`/admin/faculty?page=1&page_size=${directoryPageSize}`),
      request<AdminSubject[]>('/admin/subjects'),
      request<DepartmentRecord[]>('/admin/departments'),
      request<SemesterRecord[]>('/admin/semesters'),
    ])
    const studentPages = Math.ceil(firstStudents.total / directoryPageSize)
    const facultyPages = Math.ceil(firstFaculty.total / directoryPageSize)
    const [moreStudents, moreFaculty] = await Promise.all([
      Promise.all(Array.from({ length: Math.max(0, studentPages - 1) }, (_, index) =>
        request<AdminStudentPage>(`/admin/students?page=${index + 2}&page_size=${directoryPageSize}`))),
      Promise.all(Array.from({ length: Math.max(0, facultyPages - 1) }, (_, index) =>
        request<AdminFacultyPage>(`/admin/faculty?page=${index + 2}&page_size=${directoryPageSize}`))),
    ])
    return {
      students: [...firstStudents.items, ...moreStudents.flatMap((page) => page.items)],
      faculty: [...firstFaculty.items, ...moreFaculty.flatMap((page) => page.items)],
      subjects,
      departments,
      semesters,
    }
  }, [request])

  useEffect(() => {
    if (!open) return
    let current = true
    setOptionsLoading(true)
    setOptionsError('')
    void loadOptions().then((loaded) => { if (current) setOptions(loaded) })
      .catch((error: unknown) => { if (current) setOptionsError(message(error)) })
      .finally(() => { if (current) setOptionsLoading(false) })
    return () => { current = false }
  }, [open, loadOptions, refreshKey])

  useEffect(() => {
    if (!open) return
    let current = true
    const params = new URLSearchParams()
    if (departmentId) params.set('department_id', departmentId)
    if (semesterId) params.set('semester_id', semesterId)
    if (facultyUserId) params.set('faculty_user_id', facultyUserId)
    if (subjectId) params.set('subject_id', subjectId)
    if (publication !== 'all') params.set('is_published', publication)
    setAssessmentsLoading(true)
    setAssessmentsError('')
    void request<FacultyAssessment[]>(`/admin/assessments${params.size ? `?${params}` : ''}`)
      .then((loaded) => { if (current) setAssessments(loaded) })
      .catch((error: unknown) => { if (current) setAssessmentsError(message(error)) })
      .finally(() => { if (current) setAssessmentsLoading(false) })
    return () => { current = false }
  }, [open, request, departmentId, semesterId, facultyUserId, subjectId, publication, refreshKey])

  useEffect(() => {
    if (!open) return
    let current = true
    const params = new URLSearchParams()
    if (departmentId) params.set('department_id', departmentId)
    if (semesterId) params.set('semester_id', semesterId)
    if (facultyUserId) params.set('faculty_user_id', facultyUserId)
    if (subjectId) params.set('subject_id', subjectId)
    if (publication !== 'all') params.set('is_published', publication)
    if (assessmentId) params.set('assessment_id', assessmentId)
    setMarksLoading(true)
    setMarksError('')
    void request<FacultyMark[]>(`/admin/marks${params.size ? `?${params}` : ''}`)
      .then((loaded) => { if (current) setMarks(loaded) })
      .catch((error: unknown) => { if (current) setMarksError(message(error)) })
      .finally(() => { if (current) setMarksLoading(false) })
    return () => { current = false }
  }, [open, request, departmentId, semesterId, facultyUserId, subjectId, publication, assessmentId, refreshKey])

  useEffect(() => {
    if (!assessmentId || !assessments || assessments.some((assessment) => assessment.id === assessmentId)) return
    setAssessmentId('')
  }, [assessments, assessmentId])

  const studentsById = useMemo(() => new Map((options?.students ?? []).map((student) => [student.user_id, student])), [options])
  const facultyBySubject = useMemo(() => {
    const result = new Map<string, AdminFaculty[]>()
    for (const faculty of options?.faculty ?? []) {
      for (const assignedSubject of faculty.subject_ids) {
        result.set(assignedSubject, [...(result.get(assignedSubject) ?? []), faculty])
      }
    }
    return result
  }, [options])
  const subjectsById = useMemo(() => new Map((options?.subjects ?? []).map((subject) => [subject.id, subject])), [options])
  const departmentsById = useMemo(() => new Map((options?.departments ?? []).map((department) => [department.id, department])), [options])
  const semestersById = useMemo(() => new Map((options?.semesters ?? []).map((semester) => [semester.id, semester])), [options])
  const assessmentsById = useMemo(() => new Map((assessments ?? []).map((assessment) => [assessment.id, assessment])), [assessments])
  const subjectPerformance = useMemo(() => {
    const groups = new Map<string, FacultyMark[]>()
    for (const mark of marks ?? []) groups.set(mark.subject_id, [...(groups.get(mark.subject_id) ?? []), mark])
    return [...groups.entries()].map(([id, items]) => ({
      id,
      count: items.length,
      average: items.reduce((sum, item) => sum + Number(item.percentage), 0) / items.length,
    })).sort((left, right) => (subjectsById.get(left.id)?.code ?? '').localeCompare(subjectsById.get(right.id)?.code ?? ''))
  }, [marks, subjectsById])

  function exportReport() {
    const header = ['Student', 'Hall ticket', 'Department', 'Semester', 'Subject', 'Assessment', 'Status', 'Obtained marks', 'Maximum marks', 'Percentage']
    const lines = (marks ?? []).map((mark) => {
        const student = studentsById.get(mark.student_user_id)
        const subject = subjectsById.get(mark.subject_id)
        const assessment = assessmentsById.get(mark.assessment_id)
        const department = subject ? departmentsById.get(subject.department_id) : undefined
        const semester = subject ? semestersById.get(subject.semester_id) : undefined
        return [
          student?.name || student?.email || mark.student_user_id,
          student?.hall_ticket_number ?? '',
          department?.name ?? '',
          semester ? `${semester.number} · ${semester.academic_year}` : '',
          subject ? `${subject.code} · ${subject.name}` : mark.subject_id,
          assessment?.title ?? mark.assessment_id,
          mark.is_published ? 'Published' : 'Draft',
          mark.score,
          mark.max_marks,
          mark.percentage,
        ].map(csvCell).join(',')
      })
    const rows = [header.map(csvCell).join(','), ...lines].join('\r\n')
    const url = URL.createObjectURL(new Blob([rows], { type: 'text/csv;charset=utf-8' }))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = 'campusconnect-assessment-report.csv'
    anchor.click()
    URL.revokeObjectURL(url)
  }

  return <section className="admin-assessment-management" aria-labelledby="admin-assessment-heading">
    <div className="admin-assessment-heading">
      <div><p className="attendance-management-kicker">ACADEMIC REPORTS</p><h2 id="admin-assessment-heading">Assessment and marks reports</h2>
        <p>Review drafts and published results across subjects, departments, faculty, and semesters.</p></div>
      <button className="admin-assessment-toggle" type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        {open ? 'Hide reports' : 'Assessment reports'}
      </button>
    </div>
    {open && <div className="admin-assessment-content">
      {optionsLoading && <p className="admin-assessment-status" role="status">Loading assessment report filters…</p>}
      {optionsError && <div className="admin-assessment-error" role="alert"><span>{optionsError}</span>
        <button type="button" onClick={() => setRefreshKey((value) => value + 1)}>Try again</button>
      </div>}
      {options && <div className="admin-assessment-filters" aria-label="Assessment report filters">
        <label>Department<select value={departmentId} onChange={(event) => { setDepartmentId(event.target.value); setSubjectId('') }}><option value="">All departments</option>{options.departments.map((item) => <option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}</select></label>
        <label>Semester<select value={semesterId} onChange={(event) => { setSemesterId(event.target.value); setSubjectId('') }}><option value="">All semesters</option>{options.semesters.map((item) => <option key={item.id} value={item.id}>Semester {item.number} · {item.academic_year}</option>)}</select></label>
        <label>Faculty<select value={facultyUserId} onChange={(event) => setFacultyUserId(event.target.value)}><option value="">All faculty</option>{options.faculty.map((item) => <option key={item.user_id} value={item.user_id}>{item.name || item.employee_number}</option>)}</select></label>
        <label>Subject<select value={subjectId} onChange={(event) => setSubjectId(event.target.value)}><option value="">All subjects</option>{options.subjects.filter((item) => (!departmentId || item.department_id === departmentId) && (!semesterId || item.semester_id === semesterId)).map((item) => <option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}</select></label>
        <label>Publication<select value={publication} onChange={(event) => setPublication(event.target.value)}><option value="all">Published and drafts</option><option value="true">Published</option><option value="false">Unpublished drafts</option></select></label>
        <label>Assessment<select value={assessmentId} onChange={(event) => setAssessmentId(event.target.value)}><option value="">All matching assessments</option>{(assessments ?? []).map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
      </div>}

      {assessmentsLoading && <p className="admin-assessment-status" role="status">Loading assessments…</p>}
      {assessmentsError && <div className="admin-assessment-error" role="alert"><span>{assessmentsError}</span>
        <button type="button" onClick={() => setRefreshKey((value) => value + 1)}>Try again</button>
      </div>}
      {!assessmentsLoading && !assessmentsError && assessments && <section className="admin-assessment-section" aria-labelledby="admin-assessments-list-heading">
        <div className="admin-assessment-section-heading"><h3 id="admin-assessments-list-heading">Assessments</h3><span>{assessments.length}</span></div>
        {assessments.length ? <div className="admin-assessment-table-wrap"><table className="admin-assessment-table"><thead><tr><th>Assessment</th><th>Subject</th><th>Department · semester</th><th>Faculty</th><th>Date · type</th><th>Maximum</th><th>Status</th></tr></thead>
          <tbody>{assessments.map((item) => {
            const subject = subjectsById.get(item.subject_id)
            const department = subject ? departmentsById.get(subject.department_id) : undefined
            const semester = subject ? semestersById.get(subject.semester_id) : undefined
            const faculty = facultyBySubject.get(item.subject_id) ?? []
            return <tr key={item.id}><td><strong>{item.title}</strong></td>
              <td>{subject ? `${subject.code} · ${subject.name}` : item.subject_id}</td>
              <td>{department?.code ?? '—'} · {semester ? `Sem ${semester.number}` : '—'}</td>
              <td>{faculty.length ? faculty.map((member) => member.name || member.employee_number).join(', ') : 'Unassigned'}</td>
              <td>{item.assessment_date || '—'} · {item.assessment_type}</td><td>{item.max_marks}</td>
              <td><span className={`admin-assessment-status-pill${item.is_published ? ' is-published' : ''}`}>{item.is_published ? 'Published' : 'Draft'}</span></td>
            </tr>
          })}</tbody></table></div> : <p className="admin-assessment-empty">No assessments match these filters.</p>}
      </section>}

      {marksLoading && <p className="admin-assessment-status" role="status">Loading student marks…</p>}
      {marksError && <div className="admin-assessment-error" role="alert"><span>{marksError}</span>
        <button type="button" onClick={() => setRefreshKey((value) => value + 1)}>Try again</button>
      </div>}
      {!marksLoading && !marksError && marks && <>
        <section className="admin-assessment-section" aria-labelledby="admin-subject-performance-heading">
          <div className="admin-assessment-section-heading"><h3 id="admin-subject-performance-heading">Subject-wise performance</h3><span>{subjectPerformance.length} subjects</span></div>
          {subjectPerformance.length ? <div className="admin-assessment-table-wrap"><table className="admin-assessment-table"><thead><tr><th>Subject</th><th>Department · semester</th><th>Marks entered</th><th>Average percentage</th></tr></thead>
            <tbody>{subjectPerformance.map((item) => {
              const subject = subjectsById.get(item.id)
              const department = subject ? departmentsById.get(subject.department_id) : undefined
              const semester = subject ? semestersById.get(subject.semester_id) : undefined
              return <tr key={item.id}><td>{subject ? `${subject.code} · ${subject.name}` : item.id}</td>
                <td>{department?.code ?? '—'} · {semester ? `Sem ${semester.number}` : '—'}</td><td>{item.count}</td><td>{item.average.toFixed(2)}%</td></tr>
            })}</tbody></table></div> : <p className="admin-assessment-empty">No marks are available for this selection.</p>}
        </section>
        <section className="admin-assessment-section" aria-labelledby="admin-student-performance-heading">
          <div className="admin-assessment-section-heading"><div><h3 id="admin-student-performance-heading">Student-wise marks</h3><p>Results show draft or published visibility status.</p></div>
            <button type="button" className="admin-assessment-export" onClick={exportReport} disabled={!marks.length}><Download size={14} aria-hidden="true" /> Export CSV</button>
          </div>
          {marks.length ? <div className="admin-assessment-table-wrap"><table className="admin-assessment-table"><thead><tr><th>Student</th><th>Subject · assessment</th><th>Obtained</th><th>Maximum</th><th>Percentage</th><th>Visibility</th></tr></thead>
            <tbody>{marks.map((mark) => {
              const student = studentsById.get(mark.student_user_id)
              const subject = subjectsById.get(mark.subject_id)
              const assessment = assessmentsById.get(mark.assessment_id)
              return <tr key={mark.id}><td><strong>{student?.name || 'Student'}</strong><small>{student?.hall_ticket_number || mark.student_user_id}</small></td>
                <td>{subject?.code || mark.subject_id} · {assessment?.title || mark.assessment_id}</td><td>{mark.score}</td><td>{mark.max_marks}</td>
                <td>{Number(mark.percentage).toFixed(2)}%</td><td><span className={`admin-assessment-status-pill${mark.is_published ? ' is-published' : ''}`}>{mark.is_published ? 'Published' : 'Draft'}</span></td>
              </tr>
            })}</tbody></table></div> : <p className="admin-assessment-empty">No student marks match these filters.</p>}
        </section>
      </>}
      <div className="admin-assessment-actions"><button className="admin-assessment-retry" type="button" onClick={() => setRefreshKey((value) => value + 1)}><RefreshCw size={14} aria-hidden="true" /> Refresh reports</button>
        {(assessmentsLoading || marksLoading || optionsLoading) && <span role="status">Report refresh in progress…</span>}
      </div>
    </div>}
  </section>
}
