import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { AppRoutes } from '../../app/AppRoutes'
import { AuthProvider } from '../auth/AuthContext'

function json(data: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => data } as Response
}

function installApi(options: { empty?: boolean; holdRecords?: boolean; failRecordsOnce?: boolean; emptyAssessments?: boolean; holdAssessments?: boolean; failAssessmentsOnce?: boolean } = {}) {
  const calls: Array<{ path: string; method: string; auth: string | null }> = []
  const department = { id: 'dept-cs', code: 'CSE', name: 'Computer Science' }
  const semester = { id: 'semester-4', academic_year: '2026-2027', number: 4, starts_on: null, ends_on: null }
  const students = [
    { user_id: 'student-1', name: 'Avery Student', email: 'avery@college.edu', hall_ticket_number: 'HT-001', phone_number: null, department_id: department.id, department_code: department.code, department_name: department.name, semester_id: semester.id, semester_number: 4, academic_year: semester.academic_year, admission_year: 2023, is_active: true, created_at: '2026-01-01T00:00:00Z' },
    { user_id: 'student-2', name: 'Jordan Student', email: 'jordan@college.edu', hall_ticket_number: 'HT-002', phone_number: null, department_id: department.id, department_code: department.code, department_name: department.name, semester_id: semester.id, semester_number: 4, academic_year: semester.academic_year, admission_year: 2023, is_active: true, created_at: '2026-01-01T00:00:00Z' },
  ]
  const faculty = [{ user_id: 'faculty-1', name: 'Morgan Lee', email: 'morgan@college.edu', employee_number: 'FAC-204', phone_number: null, department_id: department.id, department_code: department.code, department_name: department.name, subject_ids: ['subject-1'], is_active: true, created_at: '2026-01-01T00:00:00Z' }]
  const subject = { id: 'subject-1', code: 'CS401', name: 'Distributed Systems', department_id: department.id, semester_id: semester.id, credits: 4 }
  const assessments = options.emptyAssessments ? [] : [
    { id: 'assessment-draft', subject_id: subject.id, title: 'Systems Quiz', assessment_type: 'quiz', assessment_date: '2026-10-20', max_marks: '20.00', is_published: false },
    { id: 'assessment-published', subject_id: subject.id, title: 'Final Exam', assessment_type: 'final', assessment_date: '2026-10-25', max_marks: '100.00', is_published: true },
  ]
  const marks = options.emptyAssessments ? [] : [
    { id: 'mark-1', assessment_id: assessments[0]?.id, subject_id: subject.id, student_user_id: 'student-1', score: '18.00', max_marks: '20.00', percentage: 90, assessment_type: 'quiz', assessment_date: '2026-10-20', is_published: false },
    { id: 'mark-2', assessment_id: assessments[1]?.id, subject_id: subject.id, student_user_id: 'student-2', score: '80.00', max_marks: '100.00', percentage: 80, assessment_type: 'final', assessment_date: '2026-10-25', is_published: true },
  ]
  const records = options.empty ? [] : Array.from({ length: 12 }, (_, index) => ({
    id: `record-${index + 1}`, session_id: `session-${index + 1}`, student_user_id: index % 2 ? 'student-2' : 'student-1',
    subject_id: subject.id, faculty_user_id: 'faculty-1', timetable_entry_id: null, held_on: `2026-10-${String(index + 1).padStart(2, '0')}`,
    session_cancelled: false, status: index % 4 ? 'present' : 'absent', updated_at: '2026-10-31T10:00:00Z',
  }))
  let failRecords = Boolean(options.failRecordsOnce)
  let failAssessments = Boolean(options.failAssessmentsOnce)
  let releaseRecords: (() => void) | undefined
  let releaseAssessments: (() => void) | undefined
  const fetchMock = vi.fn(async (input: RequestInfo | URL, requestOptions?: RequestInit) => {
    const url = new URL(String(input))
    const path = url.pathname
    const method = requestOptions?.method || 'GET'
    calls.push({ path: `${path}${url.search}`, method, auth: new Headers(requestOptions?.headers).get('Authorization') })
    if (path === '/auth/login') return json({ access_token: 'admin-attendance-token', token_type: 'bearer', expires_in: 1800 })
    if (path === '/auth/me') return json({ id: 'admin-user', email: 'admin@college.edu', role: 'admin', is_active: true, created_at: '2026-01-01T00:00:00Z' })
    if (path === '/admin/users') return json([])
    if (path === '/admin/students') return json({ items: students, page: 1, page_size: 100, total: students.length })
    if (path === '/admin/faculty') return json({ items: faculty, page: 1, page_size: 100, total: faculty.length })
    if (path === '/admin/subjects') return json([subject])
    if (path === '/admin/departments') return json([department])
    if (path === '/admin/semesters') return json([semester])
    if (path === '/admin/enrollments') return json([])
    if (path === '/admin/timetable') return json([])
    if (path === '/admin/attendance' && method === 'GET') {
      if (failRecords) { failRecords = false; return json({ detail: 'Attendance service unavailable' }, 503) }
      if (options.holdRecords && !releaseRecords) return new Promise<Response>((resolve) => { releaseRecords = () => resolve(json(records)) })
      return json(records)
    }
    if (path === '/admin/assessments') {
      if (failAssessments) { failAssessments = false; return json({ detail: 'Assessment reports unavailable' }, 503) }
      if (options.holdAssessments && !releaseAssessments) return new Promise<Response>((resolve) => { releaseAssessments = () => resolve(json(assessments)) })
      const publicationFilter = url.searchParams.get('is_published')
      return json(assessments.filter((assessment) =>
        (!url.searchParams.has('subject_id') || assessment.subject_id === url.searchParams.get('subject_id')) &&
        (!url.searchParams.has('department_id') || subject.department_id === url.searchParams.get('department_id')) &&
        (!url.searchParams.has('semester_id') || subject.semester_id === url.searchParams.get('semester_id')) &&
        (!url.searchParams.has('faculty_user_id') || faculty.some((item) => item.user_id === url.searchParams.get('faculty_user_id') && item.subject_ids.includes(assessment.subject_id))) &&
        (publicationFilter === null || String(assessment.is_published) === publicationFilter)))
    }
    if (path === '/admin/marks') {
      const publicationFilter = url.searchParams.get('is_published')
      return json(marks.filter((mark) => {
        const assessment = assessments.find((item) => item.id === mark.assessment_id)
        return (!url.searchParams.has('assessment_id') || mark.assessment_id === url.searchParams.get('assessment_id')) &&
          (!url.searchParams.has('subject_id') || mark.subject_id === url.searchParams.get('subject_id')) &&
          (!url.searchParams.has('department_id') || subject.department_id === url.searchParams.get('department_id')) &&
          (!url.searchParams.has('semester_id') || subject.semester_id === url.searchParams.get('semester_id')) &&
          (!url.searchParams.has('faculty_user_id') || faculty.some((item) => item.user_id === url.searchParams.get('faculty_user_id') && item.subject_ids.includes(mark.subject_id))) &&
          (publicationFilter === null || String(assessment?.is_published) === publicationFilter)
      }))
    }
    if (path === '/admin/attendance/summary') return json({
      subjects: [{ subject_id: subject.id, subject_code: subject.code, subject_name: subject.name, session_count: 5, present_count: 4, absent_count: 1, excused_count: 0, percentage: 80 }],
      session_count: 5, present_count: 4, absent_count: 1, excused_count: 0, percentage: 80,
    })
    return json({ detail: `Unexpected API request: ${path}` }, 404)
  })
  return { calls, fetchMock, releaseRecords: () => releaseRecords?.(), releaseAssessments: () => releaseAssessments?.() }
}

function renderAdmin() {
  return render(<MemoryRouter initialEntries={['/admin']}><AuthProvider><AppRoutes /></AuthProvider></MemoryRouter>)
}

async function openReports(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Gmail + password' }))
  await user.type(screen.getByLabelText('Gmail or college email'), 'admin@college.edu')
  await user.type(screen.getByLabelText('Password'), 'secure-password')
  await user.click(screen.getByRole('button', { name: 'Continue to campus' }))
  const section = (await screen.findByRole('heading', { name: 'Attendance Management' })).closest('section')!
  await user.click(within(section).getByRole('button', { name: 'Open attendance reports' }))
  return section
}

async function openAssessmentReports(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Gmail + password' }))
  await user.type(screen.getByLabelText('Gmail or college email'), 'admin@college.edu')
  await user.type(screen.getByLabelText('Password'), 'secure-password')
  await user.click(screen.getByRole('button', { name: 'Continue to campus' }))
  const section = (await screen.findByRole('heading', { name: 'Assessment and marks reports' })).closest('section')!
  await user.click(within(section).getByRole('button', { name: 'Assessment reports' }))
  return section
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('admin attendance management', () => {
  it('loads real records, searches, paginates, and applies server filters', async () => {
    const api = installApi()
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderAdmin()
    const section = await openReports(user)
    await within(section).findByText(/Showing 1.+10 of 12 records/)
    const firstRow = within(within(section).getByRole('table')).getAllByRole('row')[1]
    expect(within(firstRow).getByText('Avery Student')).toBeInTheDocument()
    expect(within(firstRow).getByText(/HT-001/)).toBeInTheDocument()
    expect(within(firstRow).getByText(/avery@college.edu/)).toBeInTheDocument()
    expect(within(firstRow).getByText('CS401')).toBeInTheDocument()
    await user.click(within(section).getByRole('button', { name: 'Next attendance page' }))
    expect(within(section).getByText(/Showing 11.+12 of 12 records/)).toBeInTheDocument()
    await user.type(within(section).getByLabelText('Search attendance records'), 'HT-002')
    expect(within(section).getByText(/Showing 1.+6 of 6 records/)).toBeInTheDocument()
    await user.selectOptions(within(section).getByLabelText('Attendance department filter'), 'dept-cs')
    await user.selectOptions(within(section).getByLabelText('Attendance semester filter'), 'semester-4')
    await user.selectOptions(within(section).getByLabelText('Attendance faculty filter'), 'faculty-1')
    await user.selectOptions(within(section).getByLabelText('Attendance subject filter'), 'subject-1')
    await user.type(within(section).getByLabelText('Attendance from date'), '2026-10-01')
    await user.type(within(section).getByLabelText('Attendance to date'), '2026-10-31')
    expect(api.calls.some((call) => call.path.includes('department_id=dept-cs') && call.path.includes('semester_id=semester-4') &&
      call.path.includes('faculty_user_id=faculty-1') && call.path.includes('subject_id=subject-1') &&
      call.path.includes('date_from=2026-10-01') && call.path.includes('date_to=2026-10-31'))).toBe(true)
    expect(api.calls.filter((call) => call.path.startsWith('/admin/attendance')).every((call) => call.auth === 'Bearer admin-attendance-token')).toBe(true)
  })

  it('shows loading, empty, and retry states', async () => {
    const api = installApi({ empty: true, holdRecords: true })
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderAdmin()
    const section = await openReports(user)
    expect(await within(section).findByText(/Loading attendance records/)).toBeInTheDocument()
    api.releaseRecords()
    expect(await within(section).findByText('No attendance records have been saved yet.')).toBeInTheDocument()

    cleanup()
    const failedApi = installApi({ failRecordsOnce: true })
    vi.stubGlobal('fetch', failedApi.fetchMock)
    const retryUser = userEvent.setup()
    renderAdmin()
    const retrySection = await openReports(retryUser)
    expect(await within(retrySection).findByRole('alert')).toHaveTextContent('Attendance service unavailable')
    await retryUser.click(within(retrySection).getByRole('button', { name: 'Retry' }))
    expect(await within(retrySection).findByText(/Showing 1.+10 of 12 records/)).toBeInTheDocument()
  })

  it('shows authenticated student attendance totals and an empty report state', async () => {
    const api = installApi()
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderAdmin()
    const section = await openReports(user)
    await within(section).findByText(/Showing 1.+10 of 12 records/)
    await user.selectOptions(within(section).getByLabelText('Student attendance report'), 'student-1')
    expect((await within(section).findAllByText('80%')).length).toBeGreaterThan(0)
    expect((await within(section).findAllByText('Distributed Systems')).length).toBeGreaterThan(0)
    expect(within(section).getByText('Total classes')).toBeInTheDocument()
    expect(api.calls.some((call) => call.path === '/admin/attendance/summary?student_user_id=student-1')).toBe(true)
  })

  it('shows assessment publication states, student and subject performance, and filterable reports', async () => {
    const api = installApi()
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderAdmin()
    const section = await openAssessmentReports(user)

    expect(await within(section).findByRole('heading', { name: 'Assessments' })).toBeInTheDocument()
    expect(within(section).getAllByText('Systems Quiz')).toHaveLength(2)
    expect(within(section).getAllByText('Final Exam')).toHaveLength(2)
    expect(within(section).getByText('Subject-wise performance')).toBeInTheDocument()
    expect(within(section).getByText('Student-wise marks')).toBeInTheDocument()
    expect(within(section).getByText('Avery Student')).toBeInTheDocument()
    expect(within(section).getByText('90.00%')).toBeInTheDocument()

    await user.selectOptions(within(section).getByLabelText('Department'), 'dept-cs')
    await user.selectOptions(within(section).getByLabelText('Semester'), 'semester-4')
    await user.selectOptions(within(section).getByLabelText('Faculty'), 'faculty-1')
    await user.selectOptions(within(section).getByLabelText('Subject'), 'subject-1')
    await user.selectOptions(within(section).getByLabelText('Publication'), 'false')
    expect(api.calls.some((call) => call.path.startsWith('/admin/assessments?') && call.path.includes('department_id=dept-cs') &&
      call.path.includes('semester_id=semester-4') && call.path.includes('faculty_user_id=faculty-1') &&
      call.path.includes('subject_id=subject-1') && call.path.includes('is_published=false'))).toBe(true)
    expect(api.calls.some((call) => call.path.startsWith('/admin/marks?') && call.path.includes('department_id=dept-cs') &&
      call.path.includes('semester_id=semester-4') && call.path.includes('faculty_user_id=faculty-1') &&
      call.path.includes('subject_id=subject-1') && call.path.includes('is_published=false'))).toBe(true)

    await user.selectOptions(within(section).getByLabelText('Assessment'), 'assessment-draft')
    const studentReport = within(section).getByRole('heading', { name: 'Student-wise marks' }).closest('section')!
    expect(await within(studentReport).findByText('HT-001')).toBeInTheDocument()
    expect(within(section).getByRole('button', { name: 'Export CSV' })).toBeEnabled()
    expect(api.calls.filter((call) => call.path.includes('assessment_id=assessment-draft')).length).toBeGreaterThan(0)
  })

  it('shows assessment report loading, empty, error, and retry states', async () => {
    const heldApi = installApi({ emptyAssessments: true, holdAssessments: true })
    vi.stubGlobal('fetch', heldApi.fetchMock)
    const user = userEvent.setup()
    renderAdmin()
    let section = await openAssessmentReports(user)
    expect(await within(section).findByText('Loading assessments…')).toBeInTheDocument()
    heldApi.releaseAssessments()
    expect(await within(section).findByText('No assessments match these filters.')).toBeInTheDocument()
    expect(within(section).getByText('No marks are available for this selection.')).toBeInTheDocument()

    cleanup()
    const failedApi = installApi({ failAssessmentsOnce: true })
    vi.stubGlobal('fetch', failedApi.fetchMock)
    const retryUser = userEvent.setup()
    renderAdmin()
    section = await openAssessmentReports(retryUser)
    const error = await within(section).findByRole('alert')
    expect(error).toHaveTextContent('Assessment reports unavailable')
    await retryUser.click(within(error).getByRole('button', { name: 'Try again' }))
    expect((await within(section).findAllByText('Systems Quiz')).length).toBeGreaterThan(0)
  })
})
