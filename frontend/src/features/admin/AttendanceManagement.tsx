import { useCallback, useEffect, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, RefreshCw, Search } from 'lucide-react'
import type {
  AdminAttendanceRecord,
  AdminFaculty,
  AdminFacultyPage,
  AdminStudent,
  AdminStudentPage,
  AdminSubject,
  DepartmentRecord,
  SemesterRecord,
  StudentAttendanceSummary,
} from '../../api/types'
import { useAuth } from '../auth/AuthContext'

interface AttendanceOptions {
  students: AdminStudent[]
  faculty: AdminFaculty[]
  subjects: AdminSubject[]
  departments: DepartmentRecord[]
  semesters: SemesterRecord[]
}

const pageLimit = 10
const directoryPageSize = 100
const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'Attendance reports could not be loaded.'
const dateLabel = (value: string) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(`${value}T00:00:00`))
const cell = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`

export function AttendanceManagement() {
  const { request } = useAuth()
  const [open, setOpen] = useState(false)
  const [options, setOptions] = useState<AttendanceOptions | null>(null)
  const [records, setRecords] = useState<AdminAttendanceRecord[]>([])
  const [report, setReport] = useState<StudentAttendanceSummary | null>(null)
  const [optionsLoading, setOptionsLoading] = useState(false)
  const [recordsLoading, setRecordsLoading] = useState(false)
  const [reportLoading, setReportLoading] = useState(false)
  const [optionsError, setOptionsError] = useState('')
  const [recordsError, setRecordsError] = useState('')
  const [reportError, setReportError] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const [search, setSearch] = useState('')
  const [departmentId, setDepartmentId] = useState('')
  const [semesterId, setSemesterId] = useState('')
  const [facultyUserId, setFacultyUserId] = useState('')
  const [subjectId, setSubjectId] = useState('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [studentUserId, setStudentUserId] = useState('')
  const [page, setPage] = useState(1)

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
    const [otherStudentPages, otherFacultyPages] = await Promise.all([
      Promise.all(Array.from({ length: Math.max(0, studentPages - 1) }, (_, index) =>
        request<AdminStudentPage>(`/admin/students?page=${index + 2}&page_size=${directoryPageSize}`))),
      Promise.all(Array.from({ length: Math.max(0, facultyPages - 1) }, (_, index) =>
        request<AdminFacultyPage>(`/admin/faculty?page=${index + 2}&page_size=${directoryPageSize}`))),
    ])
    return {
      students: [...firstStudents.items, ...otherStudentPages.flatMap((item) => item.items)],
      faculty: [...firstFaculty.items, ...otherFacultyPages.flatMap((item) => item.items)],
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
      .catch((error: unknown) => { if (current) setOptionsError(errorMessage(error)) })
      .finally(() => { if (current) setOptionsLoading(false) })
    return () => { current = false }
  }, [open, loadOptions, refreshKey])

  useEffect(() => {
    if (!open) return
    let current = true
    setRecordsLoading(true)
    setRecordsError('')
    const params = new URLSearchParams()
    if (departmentId) params.set('department_id', departmentId)
    if (semesterId) params.set('semester_id', semesterId)
    if (facultyUserId) params.set('faculty_user_id', facultyUserId)
    if (subjectId) params.set('subject_id', subjectId)
    if (dateFrom) params.set('date_from', dateFrom)
    if (dateTo) params.set('date_to', dateTo)
    void request<AdminAttendanceRecord[]>(`/admin/attendance${params.size ? `?${params}` : ''}`)
      .then((loaded) => { if (current) setRecords(loaded) })
      .catch((error: unknown) => { if (current) setRecordsError(errorMessage(error)) })
      .finally(() => { if (current) setRecordsLoading(false) })
    return () => { current = false }
  }, [open, request, departmentId, semesterId, facultyUserId, subjectId, dateFrom, dateTo, refreshKey])

  useEffect(() => {
    if (!open || !studentUserId) {
      setReport(null)
      setReportError('')
      return
    }
    let current = true
    setReportLoading(true)
    setReportError('')
    const params = new URLSearchParams({ student_user_id: studentUserId })
    if (subjectId) params.set('subject_id', subjectId)
    if (dateFrom) params.set('date_from', dateFrom)
    if (dateTo) params.set('date_to', dateTo)
    void request<StudentAttendanceSummary>(`/admin/attendance/summary?${params.toString()}`)
      .then((loaded) => { if (current) setReport(loaded) })
      .catch((error: unknown) => { if (current) setReportError(errorMessage(error)) })
      .finally(() => { if (current) setReportLoading(false) })
    return () => { current = false }
  }, [open, request, studentUserId, subjectId, dateFrom, dateTo, refreshKey])

  const studentsById = useMemo(() => new Map((options?.students ?? []).map((student) => [student.user_id, student])), [options])
  const facultyById = useMemo(() => new Map((options?.faculty ?? []).map((faculty) => [faculty.user_id, faculty])), [options])
  const subjectsById = useMemo(() => new Map((options?.subjects ?? []).map((subject) => [subject.id, subject])), [options])
  const departmentsById = useMemo(() => new Map((options?.departments ?? []).map((department) => [department.id, department])), [options])
  const semestersById = useMemo(() => new Map((options?.semesters ?? []).map((semester) => [semester.id, semester])), [options])
  const filteredRecords = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase()
    if (!needle) return records
    return records.filter((record) => {
      const student = studentsById.get(record.student_user_id)
      const faculty = facultyById.get(record.faculty_user_id)
      const subject = subjectsById.get(record.subject_id)
      const department = subject ? departmentsById.get(subject.department_id) : undefined
      const semester = subject ? semestersById.get(subject.semester_id) : undefined
      return [student?.name, student?.email, student?.hall_ticket_number, faculty?.name, faculty?.email,
        faculty?.employee_number, subject?.name, subject?.code, department?.name, department?.code,
        semester?.number, semester?.academic_year, record.held_on, record.status]
        .some((value) => String(value ?? '').toLocaleLowerCase().includes(needle))
    })
  }, [records, search, studentsById, facultyById, subjectsById, departmentsById, semestersById])
  const pageCount = Math.max(1, Math.ceil(filteredRecords.length / pageLimit))
  const currentPage = Math.min(page, pageCount)
  const pageRows = filteredRecords.slice((currentPage - 1) * pageLimit, currentPage * pageLimit)
  const sessionCount = new Set(filteredRecords.map((record) => record.session_id)).size
  const presentCount = filteredRecords.filter((record) => record.status === 'present').length
  const absentCount = filteredRecords.filter((record) => record.status === 'absent').length
  const firstRow = filteredRecords.length ? (currentPage - 1) * pageLimit + 1 : 0
  const lastRow = Math.min(currentPage * pageLimit, filteredRecords.length)

  const retry = () => setRefreshKey((value) => value + 1)
  const exportCsv = () => {
    const rows = [
      ['Date', 'Student', 'Hall-ticket', 'Email', 'Subject code', 'Subject', 'Department', 'Semester', 'Faculty', 'Status'],
      ...filteredRecords.map((record) => {
        const student = studentsById.get(record.student_user_id)
        const subject = subjectsById.get(record.subject_id)
        const faculty = facultyById.get(record.faculty_user_id)
        const department = subject ? departmentsById.get(subject.department_id) : undefined
        const semester = subject ? semestersById.get(subject.semester_id) : undefined
        return [record.held_on, student?.name || '', student?.hall_ticket_number || '', student?.email || '',
          subject?.code || '', subject?.name || '', department?.name || '', semester?.number ?? '',
          faculty?.name || faculty?.email || '', record.status]
      }),
    ]
    const blob = new Blob([rows.map((row) => row.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = 'campusconnect-attendance.csv'
    anchor.click()
    URL.revokeObjectURL(url)
  }

  return <section className="attendance-management" aria-labelledby="attendance-management-heading">
    <div className="attendance-management-heading">
      <div><p className="attendance-management-kicker">CAMPUS RECORDS</p><h2 id="attendance-management-heading">Attendance Management</h2><p>Review attendance records and individual student reports.</p></div>
      <button className="button button-secondary" type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open}>{open ? 'Close attendance reports' : 'Open attendance reports'}</button>
    </div>
    {open && <div className="attendance-management-body">
      {(optionsError || recordsError) && <div className="attendance-message attendance-error" role="alert"><p>{optionsError ? `Attendance filters could not be loaded: ${optionsError}` : `Attendance records could not be loaded: ${recordsError}`}</p><button type="button" className="button button-secondary" onClick={retry}><RefreshCw size={14} /> Retry</button></div>}
      {optionsLoading && <p className="attendance-load-message" role="status">Loading attendance filters…</p>}
      {recordsLoading && <p className="attendance-load-message" role="status">Loading attendance records…</p>}
      {options && <>
        <div className="attendance-filters">
          <label>Department<select aria-label="Attendance department filter" value={departmentId} onChange={(event) => { setDepartmentId(event.target.value); setPage(1) }}><option value="">All departments</option>{options.departments.map((item) => <option value={item.id} key={item.id}>{item.code} · {item.name}</option>)}</select></label>
          <label>Semester<select aria-label="Attendance semester filter" value={semesterId} onChange={(event) => { setSemesterId(event.target.value); setPage(1) }}><option value="">All semesters</option>{options.semesters.map((item) => <option value={item.id} key={item.id}>Semester {item.number} · {item.academic_year}</option>)}</select></label>
          <label>Faculty<select aria-label="Attendance faculty filter" value={facultyUserId} onChange={(event) => { setFacultyUserId(event.target.value); setPage(1) }}><option value="">All faculty</option>{options.faculty.map((item) => <option value={item.user_id} key={item.user_id}>{item.name || item.email} · {item.employee_number}</option>)}</select></label>
          <label>Subject<select aria-label="Attendance subject filter" value={subjectId} onChange={(event) => { setSubjectId(event.target.value); setPage(1) }}><option value="">All subjects</option>{options.subjects.map((item) => <option value={item.id} key={item.id}>{item.code} · {item.name}</option>)}</select></label>
          <label>From<input aria-label="Attendance from date" type="date" value={dateFrom} onChange={(event) => { setDateFrom(event.target.value); setPage(1) }} /></label>
          <label>To<input aria-label="Attendance to date" type="date" value={dateTo} onChange={(event) => { setDateTo(event.target.value); setPage(1) }} /></label>
        </div>
        {dateFrom && dateTo && dateFrom > dateTo && <p className="attendance-inline-error" role="alert">Start date must not be after end date.</p>}
        <div className="attendance-summary-cards" aria-label="Filtered attendance totals">
          <article><span>Sessions</span><strong>{sessionCount}</strong></article><article><span>Saved records</span><strong>{filteredRecords.length}</strong></article><article><span>Present records</span><strong>{presentCount}</strong></article><article><span>Absent records</span><strong>{absentCount}</strong></article>
        </div>
        <div className="attendance-search-row"><label className="attendance-search"><span className="visually-hidden">Search attendance records</span><Search size={15} aria-hidden="true" /><input aria-label="Search attendance records" value={search} onChange={(event) => { setSearch(event.target.value); setPage(1) }} placeholder="Student, hall-ticket, subject, faculty, or status" /></label><button type="button" className="button button-secondary" onClick={exportCsv} disabled={!filteredRecords.length}><Download size={14} /> Export CSV</button></div>
        {!optionsLoading && !recordsLoading && !optionsError && !recordsError && <>
          {pageRows.length ? <div className="attendance-table-wrap"><table className="attendance-table"><thead><tr><th>Date</th><th>Student</th><th>Subject</th><th>Department / semester</th><th>Faculty</th><th>Status</th></tr></thead><tbody>{pageRows.map((record) => {
            const student = studentsById.get(record.student_user_id)
            const subject = subjectsById.get(record.subject_id)
            const faculty = facultyById.get(record.faculty_user_id)
            const department = subject ? departmentsById.get(subject.department_id) : undefined
            const semester = subject ? semestersById.get(subject.semester_id) : undefined
            return <tr key={record.id}><td>{dateLabel(record.held_on)}</td><td><strong>{student?.name || 'Name not provided'}</strong><small>{student?.hall_ticket_number || 'Unknown hall-ticket'} · {student?.email || 'Unknown email'}</small></td><td><strong>{subject?.code || 'Unknown subject'}</strong><small>{subject?.name}</small></td><td>{department?.code || '—'} · Semester {semester?.number ?? '—'}</td><td>{faculty?.name || faculty?.email || 'Unknown faculty'}</td><td><span className={`attendance-status is-${record.status}`}>{record.status}</span></td></tr>
          })}</tbody></table></div> : <p className="attendance-empty" role="status">{records.length || search ? 'No attendance records match these filters.' : 'No attendance records have been saved yet.'}</p>}
          {filteredRecords.length > 0 && <div className="attendance-pagination"><p>Showing {firstRow}–{lastRow} of {filteredRecords.length} records</p><div><button type="button" aria-label="Previous attendance page" disabled={currentPage <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}><ChevronLeft size={15} /></button><span>Page {currentPage} of {pageCount}</span><button type="button" aria-label="Next attendance page" disabled={currentPage >= pageCount} onClick={() => setPage((value) => Math.min(pageCount, value + 1))}><ChevronRight size={15} /></button></div></div>}
        </>}
        <section className="attendance-student-report" aria-labelledby="attendance-student-report-heading">
          <div><p className="attendance-management-kicker">STUDENT REPORT</p><h3 id="attendance-student-report-heading">Subject and overall totals</h3></div>
          <label>Student<select aria-label="Student attendance report" value={studentUserId} onChange={(event) => setStudentUserId(event.target.value)}><option value="">Choose a student</option>{options.students.map((item) => <option key={item.user_id} value={item.user_id}>{item.name || 'Unnamed student'} · {item.hall_ticket_number} · {item.email}</option>)}</select></label>
          {reportLoading && <p role="status">Loading student attendance report…</p>}
          {reportError && <div role="alert"><p>Student report could not be loaded: {reportError}</p><button className="button button-secondary" type="button" onClick={retry}>Retry</button></div>}
          {!studentUserId && <p className="attendance-empty">Choose a student to view accurate totals, including unrecorded sessions counted as missed.</p>}
          {studentUserId && report && <>
            <div className="attendance-student-totals"><span>Overall <strong>{report.session_count ? `${report.percentage}%` : '—'}</strong></span><span>Attended <strong>{report.present_count}</strong></span><span>Missed <strong>{report.absent_count}</strong></span><span>Excused <strong>{report.excused_count}</strong></span><span>Total classes <strong>{report.session_count}</strong></span></div>
            {report.subjects.length ? <div className="attendance-subject-report"><table className="attendance-table"><thead><tr><th>Subject</th><th>Attended</th><th>Missed</th><th>Excused</th><th>Total</th><th>Attendance</th></tr></thead><tbody>{report.subjects.map((item) => <tr key={item.subject_id}><td><strong>{item.subject_code}</strong><small>{item.subject_name}</small></td><td>{item.present_count}</td><td>{item.absent_count}</td><td>{item.excused_count}</td><td>{item.session_count}</td><td>{item.session_count ? `${item.percentage}%` : '—'}</td></tr>)}</tbody></table></div> : <p className="attendance-empty">No attendance has been recorded for this student.</p>}
          </>}
        </section>
      </>}
    </div>}
  </section>
}
