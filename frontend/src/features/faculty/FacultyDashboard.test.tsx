import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { AppRoutes } from '../../app/AppRoutes'
import { AuthProvider } from '../auth/AuthContext'

interface ApiCall {
  path: string
  method: string
  authorization: string | null
  body?: Record<string, unknown>
}

interface ApiOptions {
  role?: 'faculty' | 'student' | 'admin'
  empty?: boolean
  holdProfile?: boolean
  failProfileOnce?: boolean
  failAssessments?: boolean
  failMarkListOnce?: boolean
  emptyAssessments?: boolean
  failAttendance?: boolean
  emptyAttendance?: boolean
}

function jsonResponse(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  } as Response
}

function offsetDate(offset: number) {
  const date = new Date()
  date.setDate(date.getDate() + offset)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function previousWeekdayDate(weekday: number, weeksAgo = 0) {
  const date = new Date()
  let daysAgo = (date.getDay() - weekday + 7) % 7
  if (!daysAgo) daysAgo = 7
  date.setDate(date.getDate() - daysAgo - weeksAgo * 7)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function installApi(options: ApiOptions = {}) {
  const role = options.role ?? 'faculty'
  const calls: ApiCall[] = []
  let profileCalls = 0
  let attendanceCalls = 0
  let releaseProfile: (() => void) | undefined
  const subjects = options.empty ? [] : [
    { id: 'subject-1', code: 'CS101', name: 'Computing Fundamentals', semester_id: 'semester-1' },
    { id: 'subject-2', code: 'CS202', name: 'Data Systems', semester_id: 'semester-2' },
  ]
  const timetable = options.empty ? [] : [
    {
      id: 'class-1', subject_id: 'subject-1', subject_code: 'CS101', subject_name: 'Computing Fundamentals',
      faculty_user_id: 'faculty-1', weekday: 'monday', starts_at: '09:00:00', ends_at: '10:00:00',
      department_id: 'department-1', semester_id: 'semester-1', cancelled_at: null,
    },
    {
      id: 'class-2', subject_id: 'subject-2', subject_code: 'CS202', subject_name: 'Data Systems',
      faculty_user_id: 'faculty-1', weekday: 'wednesday', starts_at: '11:00:00', ends_at: '12:00:00',
      department_id: 'department-1', semester_id: 'semester-2', cancelled_at: null,
    },
  ]
  const assessments = options.emptyAssessments ? [] : [
    {
      id: 'assessment-1', subject_id: 'subject-1', title: 'Foundations Quiz', assessment_type: 'quiz',
      assessment_date: offsetDate(1), max_marks: '20.00', is_published: true,
    },
  ]
  const attendance: Array<Record<string, unknown>> = options.emptyAttendance ? [] : [
    {
      id: 'record-1', session_id: 'session-1', student_user_id: 'student-1', subject_id: 'subject-1',
      faculty_user_id: 'faculty-1', timetable_entry_id: 'class-1', held_on: previousWeekdayDate(1), session_cancelled: false, status: 'present', updated_at: `${previousWeekdayDate(1)}T10:00:00Z`,
    },
    {
      id: 'record-2', session_id: 'session-1', student_user_id: 'student-2', subject_id: 'subject-1',
      faculty_user_id: 'faculty-1', timetable_entry_id: 'class-1', held_on: previousWeekdayDate(1), session_cancelled: false, status: 'absent', updated_at: `${previousWeekdayDate(1)}T10:00:00Z`,
    },
    {
      id: 'record-3', session_id: 'session-2', student_user_id: 'student-3', subject_id: 'subject-1',
      faculty_user_id: 'faculty-1', timetable_entry_id: null, held_on: previousWeekdayDate(1, 1), session_cancelled: false, status: 'excused', updated_at: `${previousWeekdayDate(1, 1)}T10:00:00Z`,
    },
  ]
  const roster = [
    { id: 'profile-1', user_id: 'student-1', name: 'Avery Student', roll_number: 'HT-001', department_id: 'department-1', semester_id: 'semester-1' },
    { id: 'profile-2', user_id: 'student-2', name: 'Jordan Student', roll_number: 'HT-002', department_id: 'department-1', semester_id: 'semester-1' },
  ]
  const marks: Array<Record<string, unknown>> = []
  let failMarkList = Boolean(options.failMarkListOnce)

  const fetchMock = vi.fn(async (input: RequestInfo | URL, requestOptions?: RequestInit) => {
    const path = new URL(String(input)).pathname
    const method = requestOptions?.method || 'GET'
    const body = typeof requestOptions?.body === 'string' ? JSON.parse(requestOptions.body) as Record<string, unknown> : undefined
    calls.push({
      path,
      method,
      authorization: new Headers(requestOptions?.headers).get('Authorization'),
      body,
    })

    if (path === '/auth/login') {
      return jsonResponse({ access_token: 'faculty-session-token', token_type: 'bearer', expires_in: 1800 })
    }
    if (path === '/auth/me') {
      return jsonResponse({
        id: `${role}-1`, email: `${role}@college.edu`, role, is_active: true, created_at: '2026-01-01T00:00:00Z',
      })
    }
    if (path === '/faculty/profile') {
      profileCalls += 1
      if (options.holdProfile && profileCalls === 1) {
        return new Promise<Response>((resolve) => {
          releaseProfile = () => resolve(jsonResponse({
            user_id: 'faculty-1', name: 'Morgan Lee', email: 'faculty@college.edu', employee_number: 'FAC-204',
            phone_number: null, department_id: 'department-1', department_code: 'CSE', department_name: 'Computer Science',
          }))
        })
      }
      if (options.failProfileOnce && profileCalls === 1) return jsonResponse({ detail: 'Faculty service unavailable' }, 503)
      return jsonResponse({
        user_id: 'faculty-1', name: 'Morgan Lee', email: 'faculty@college.edu', employee_number: 'FAC-204',
        phone_number: null, department_id: 'department-1', department_code: 'CSE', department_name: 'Computer Science',
      })
    }
    if (path === '/faculty/subjects') return jsonResponse(subjects)
    if (path === '/faculty/timetable') return jsonResponse(timetable)
    if (path === '/faculty/subjects/subject-1/students') return jsonResponse(roster)
    if (/^\/faculty\/subjects\/subject-[12]\/assessments$/.test(path)) {
      return options.failAssessments
        ? jsonResponse({ detail: 'Assessment service unavailable' }, 503)
        : jsonResponse(path.endsWith('subject-1/assessments') ? assessments.slice() : [])
    }
    if (path === '/faculty/assessments' && method === 'POST' && body) {
      const created = {
        id: 'assessment-new', subject_id: body.subject_id, title: body.title,
        assessment_type: body.assessment_type, assessment_date: body.assessment_date,
        max_marks: String(body.max_marks), is_published: false,
      }
      assessments.push(created as typeof assessments[number])
      return jsonResponse(created, 201)
    }
    if (/^\/faculty\/assessments\/[^/]+\/marks$/.test(path)) {
      if (method === 'GET') {
        if (failMarkList) { failMarkList = false; return jsonResponse({ detail: 'Marks service unavailable' }, 503) }
        return jsonResponse(marks.filter((mark) => mark.assessment_id === path.split('/')[3]))
      }
      if (method === 'POST' && body) {
        const assessmentId = path.split('/')[3]
        const assessment = assessments.find((item) => item.id === assessmentId)!
        const created = {
          id: `mark-${body.student_user_id}`, assessment_id: assessmentId, subject_id: 'subject-1',
          student_user_id: body.student_user_id, score: String(body.score), max_marks: assessment.max_marks,
          percentage: Number(body.score) / Number(assessment.max_marks) * 100,
          assessment_type: assessment.assessment_type, assessment_date: assessment.assessment_date, is_published: assessment.is_published,
        }
        marks.push(created)
        return jsonResponse(created, 201)
      }
    }
    const markCorrection = path.match(/^\/faculty\/marks\/(.+)$/)
    if (markCorrection && method === 'PATCH' && body) {
      const mark = marks.find((item) => item.id === markCorrection[1])!
      mark.score = String(body.score)
      mark.percentage = Number(body.score) / Number(mark.max_marks) * 100
      return jsonResponse(mark)
    }
    const publish = path.match(/^\/faculty\/assessments\/([^/]+)\/publish$/)
    if (publish && method === 'POST') {
      const assessment = assessments.find((item) => item.id === publish[1])!
      assessment.is_published = true
      return jsonResponse(assessment)
    }
    if (path === '/faculty/subjects/subject-1/attendance') {
      attendanceCalls += 1
      return options.failAttendance && attendanceCalls === 1
        ? jsonResponse({ detail: 'Attendance service unavailable' }, 503)
        : jsonResponse(attendance)
    }
    if (path === '/faculty/subjects/subject-1/sessions' && method === 'POST' && body) {
      return jsonResponse({ id: 'session-new', subject_id: 'subject-1', timetable_entry_id: body.timetable_entry_id, held_on: body.held_on, cancelled_at: null }, 201)
    }
    if (path === '/faculty/sessions/session-new/attendance' && method === 'POST' && body) {
      attendance.push({
        id: `record-new-${attendance.length + 1}`, session_id: 'session-new', student_user_id: body.student_user_id,
        subject_id: 'subject-1', faculty_user_id: 'faculty-1', timetable_entry_id: 'class-1',
        held_on: previousWeekdayDate(1), session_cancelled: false, status: body.status, updated_at: `${previousWeekdayDate(1)}T10:00:00Z`,
      })
      return jsonResponse(attendance[attendance.length - 1], 201)
    }
    const correction = path.match(/^\/faculty\/attendance\/(record-\d+)$/)
    if (correction && method === 'PATCH' && body) {
      const record = attendance.find((item) => item.id === correction[1])
      if (record) record.status = body.status
      return jsonResponse(record)
    }
    return jsonResponse({ detail: 'Unexpected API request' }, 404)
  })

  return { calls, fetchMock, attendance, marks, releaseProfile: () => releaseProfile?.() }
}

function renderFacultyDashboard() {
  return render(<MemoryRouter initialEntries={['/faculty']}><AuthProvider><AppRoutes /></AuthProvider></MemoryRouter>)
}

async function signIn(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Gmail + password' }))
  await user.type(screen.getByLabelText('Gmail or college email'), 'faculty@college.edu')
  await user.type(screen.getByLabelText('Password'), 'correct-horse-battery')
  await user.click(screen.getByRole('button', { name: 'Continue to campus' }))
}

async function openDashboard(user: ReturnType<typeof userEvent.setup>) {
  await signIn(user)
  expect(await screen.findByRole('heading', { name: 'Welcome, Morgan Lee' })).toBeInTheDocument()
}

function assignedSubject(title: string) {
  const section = screen.getByRole('heading', { name: 'Assigned subjects' }).closest('section')!
  return within(section).getByText(title).closest('li')!
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('faculty dashboard', () => {
  it('loads the authenticated faculty profile, assigned subjects, timetable, and statistics', async () => {
    const api = installApi()
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderFacultyDashboard()
    await openDashboard(user)

    expect(screen.getByText('FAC-204')).toBeInTheDocument()
    expect(screen.getByText('CSE · Computer Science')).toBeInTheDocument()
    const subjectsSection = screen.getByRole('heading', { name: 'Assigned subjects' }).closest('section')!
    expect(within(subjectsSection).getByText('Computing Fundamentals')).toBeInTheDocument()
    expect(within(subjectsSection).getByText('Data Systems')).toBeInTheDocument()
    expect(screen.getByText('Monday')).toBeInTheDocument()
    expect(screen.getByText('Wednesday')).toBeInTheDocument()
    expect(screen.getByText('Upcoming assessments').parentElement).toHaveTextContent('1')
    expect(api.calls.filter((call) => call.path.startsWith('/faculty/')).every(
      (call) => call.authorization === 'Bearer faculty-session-token',
    )).toBe(true)
    expect(api.calls.filter((call) => call.path.endsWith('/assessments')).map((call) => call.path)).toEqual([
      '/faculty/subjects/subject-1/assessments',
      '/faculty/subjects/subject-2/assessments',
    ])
    expect(api.calls.some((call) => call.path.startsWith('/admin/'))).toBe(false)
    expect(api.calls.some((call) => call.path.startsWith('/students/'))).toBe(false)
  })

  it('shows a loading state until the faculty APIs respond', async () => {
    const api = installApi({ holdProfile: true })
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderFacultyDashboard()
    await signIn(user)

    expect(await screen.findByRole('status')).toHaveTextContent('Loading your faculty workspace')
    api.releaseProfile()
    expect(await screen.findByRole('heading', { name: 'Welcome, Morgan Lee' })).toBeInTheDocument()
  })

  it('shows empty states when no subjects or timetable entries are assigned', async () => {
    const api = installApi({ empty: true })
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderFacultyDashboard()
    await openDashboard(user)

    expect(screen.getByText('No subjects are currently assigned to your account.')).toBeInTheDocument()
    expect(screen.getByText('No timetable entries are scheduled yet.')).toBeInTheDocument()
    expect(api.calls.some((call) => call.path.endsWith('/assessments'))).toBe(false)
  })

  it('shows a recoverable error when core dashboard data fails', async () => {
    const api = installApi({ failProfileOnce: true })
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderFacultyDashboard()
    await signIn(user)

    expect(await screen.findByRole('heading', { name: 'Faculty dashboard unavailable' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Faculty service unavailable')
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { name: 'Welcome, Morgan Lee' })).toBeInTheDocument()
  })

  it('opens attendance for an assigned subject and summarizes real attendance records', async () => {
    const api = installApi()
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderFacultyDashboard()
    await openDashboard(user)
    const subject = assignedSubject('Computing Fundamentals')
    await user.click(within(subject).getByRole('button', { name: 'Attendance' }))

    expect(await screen.findByRole('heading', { name: 'Attendance' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Attendance class date'), { target: { value: api.attendance[0].held_on } })
    const summary = screen.getByLabelText('Selected session attendance totals')
    expect(within(summary).getByText('Enrolled students').parentElement).toHaveTextContent('2')
    expect(within(summary).getByText('Present').parentElement).toHaveTextContent('1')
    expect(within(summary).getByText('Absent').parentElement).toHaveTextContent('1')
    expect(within(summary).getByText('Excused').parentElement).toHaveTextContent('0')
    expect(screen.getByRole('heading', { name: 'Recorded attendance history' })).toBeInTheDocument()
    expect(api.calls.find((call) => call.path.endsWith('/subject-1/attendance'))?.authorization)
      .toBe('Bearer faculty-session-token')
    await user.click(screen.getByRole('button', { name: 'Back to dashboard' }))
    expect(screen.queryByRole('heading', { name: 'Attendance' })).not.toBeInTheDocument()
  })

  it('shows an empty attendance state for an assigned subject without records', async () => {
    const api = installApi({ emptyAttendance: true })
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderFacultyDashboard()
    await openDashboard(user)
    const subject = assignedSubject('Computing Fundamentals')
    await user.click(within(subject).getByRole('button', { name: 'Attendance' }))

    expect(await screen.findByText('No attendance records are available for this subject yet.')).toBeInTheDocument()
  })

  it('shows attendance API failures without hiding the rest of the dashboard', async () => {
    const api = installApi({ failAttendance: true })
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderFacultyDashboard()
    await openDashboard(user)
    const subject = assignedSubject('Computing Fundamentals')
    await user.click(within(subject).getByRole('button', { name: 'Attendance' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Attendance could not be loaded')
    expect(screen.getByRole('heading', { name: 'Welcome, Morgan Lee' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { name: 'Recorded attendance history' })).toBeInTheDocument()
  })

  it('requires complete marks, confirms, and creates a timetable-linked attendance session', async () => {
    const api = installApi({ emptyAttendance: true })
    vi.stubGlobal('fetch', api.fetchMock)
    const confirm = vi.fn(() => true)
    vi.stubGlobal('confirm', confirm)
    const user = userEvent.setup()
    renderFacultyDashboard()
    await openDashboard(user)
    const subject = assignedSubject('Computing Fundamentals')
    await user.click(within(subject).getByRole('button', { name: 'Attendance' }))
    const targetDate = previousWeekdayDate(1)
    fireEvent.change(screen.getByLabelText('Attendance class date'), { target: { value: targetDate } })
    await screen.findByLabelText('Attendance for HT-001')
    await user.selectOptions(screen.getByLabelText('Attendance for HT-001'), 'present')
    await user.click(screen.getByRole('button', { name: 'Review and save attendance' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('1 still need a status')
    expect(api.calls.some((call) => call.path.endsWith('/sessions') && call.method === 'POST')).toBe(false)

    await user.selectOptions(screen.getByLabelText('Attendance for HT-002'), 'absent')
    await user.click(screen.getByRole('button', { name: 'Review and save attendance' }))
    expect(confirm).toHaveBeenCalledOnce()
    expect(await screen.findByRole('status')).toHaveTextContent('Attendance saved for 2 students')
    expect(api.calls.find((call) => call.path.endsWith('/sessions') && call.method === 'POST')?.body)
      .toMatchObject({ held_on: targetDate, timetable_entry_id: 'class-1' })
    const markCalls = api.calls.filter((call) => call.path === '/faculty/sessions/session-new/attendance')
    expect(markCalls).toHaveLength(2)
    expect(markCalls.map((call) => call.body)).toEqual(expect.arrayContaining([
      { student_user_id: 'student-1', status: 'present' },
      { student_user_id: 'student-2', status: 'absent' },
    ]))
  })

  it('requires a reason before correcting saved attendance', async () => {
    const api = installApi()
    vi.stubGlobal('fetch', api.fetchMock)
    vi.stubGlobal('confirm', vi.fn(() => true))
    const user = userEvent.setup()
    renderFacultyDashboard()
    await openDashboard(user)
    const subject = assignedSubject('Computing Fundamentals')
    await user.click(within(subject).getByRole('button', { name: 'Attendance' }))
    fireEvent.change(screen.getByLabelText('Attendance class date'), { target: { value: api.attendance[0].held_on } })
    await screen.findByLabelText('Attendance for HT-001')
    await user.selectOptions(screen.getByLabelText('Attendance for HT-001'), 'absent')
    await user.click(screen.getByRole('button', { name: 'Save attendance changes' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('correction reason of at least 10 characters')
    expect(api.calls.some((call) => call.path === '/faculty/attendance/record-1' && call.method === 'PATCH')).toBe(false)

    await user.type(screen.getByLabelText('Attendance correction reason'), 'Corrected after class register review')
    await user.click(screen.getByRole('button', { name: 'Save attendance changes' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Attendance saved for 1 students')
    expect(api.calls.find((call) => call.path === '/faculty/attendance/record-1' && call.method === 'PATCH')?.body)
      .toMatchObject({ status: 'absent', reason: 'Corrected after class register review' })
  })

  it('can correct legacy history records for a former enrollee with an audit reason', async () => {
    const api = installApi()
    const confirm = vi.fn(() => true)
    vi.stubGlobal('fetch', api.fetchMock)
    vi.stubGlobal('confirm', confirm)
    const user = userEvent.setup()
    renderFacultyDashboard()
    await openDashboard(user)
    const subject = assignedSubject('Computing Fundamentals')
    await user.click(within(subject).getByRole('button', { name: 'Attendance' }))
    await screen.findByRole('heading', { name: 'Recorded attendance history' })
    await user.click(screen.getByRole('button', { name: /^Edit Former enrollee on/ }))
    await user.selectOptions(screen.getByLabelText('Correct status for Former enrollee'), 'absent')
    await user.click(screen.getByRole('button', { name: 'Save correction' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('correction reason of at least 10 characters')
    expect(api.calls.some((call) => call.path === '/faculty/attendance/record-3' && call.method === 'PATCH')).toBe(false)

    await user.type(screen.getByLabelText('Correction reason for Former enrollee'), 'Verified against the archived class register')
    await user.click(screen.getByRole('button', { name: 'Save correction' }))
    expect(confirm).toHaveBeenCalledOnce()
    expect(await screen.findByRole('status')).toHaveTextContent('Attendance corrected for Former enrollee')
    expect(api.calls.find((call) => call.path === '/faculty/attendance/record-3' && call.method === 'PATCH')?.body)
      .toMatchObject({ status: 'absent', reason: 'Verified against the archived class register' })
  })

  it('opens assessments for an assigned subject and shows backend publication data', async () => {
    const api = installApi()
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderFacultyDashboard()
    await openDashboard(user)
    const subject = assignedSubject('Computing Fundamentals')
    await user.click(within(subject).getByRole('button', { name: 'Assessments' }))

    expect(await screen.findByRole('heading', { name: 'Assessments' })).toBeInTheDocument()
    expect(screen.getByText('Foundations Quiz')).toBeInTheDocument()
    expect(screen.getByText('Published')).toBeInTheDocument()
    expect(await screen.findByText('0 of 2 enrolled students have marks. 2 pending.')).toBeInTheDocument()
    expect(api.calls.find((call) => call.path.endsWith('/subject-1/assessments'))?.authorization)
      .toBe('Bearer faculty-session-token')
  })

  it('creates a draft, saves marks, audits corrections, and publishes results', async () => {
    const api = installApi({ emptyAssessments: true })
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderFacultyDashboard()
    await openDashboard(user)
    await user.click(within(assignedSubject('Computing Fundamentals')).getByRole('button', { name: 'Assessments' }))

    await user.type(screen.getByLabelText('Assessment name'), 'Systems Quiz')
    await user.clear(screen.getByLabelText('Maximum marks'))
    await user.type(screen.getByLabelText('Maximum marks'), '20')
    await user.click(screen.getByRole('button', { name: 'Save assessment draft' }))
    expect(await screen.findByText(/Assessment draft saved/)).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'Systems Quiz' })).toBeInTheDocument()
    expect(await screen.findByText('0 of 2 enrolled students have marks. 2 pending.')).toBeInTheDocument()

    await user.type(screen.getByLabelText('Marks for HT-001'), '18.5')
    await user.click(within(screen.getByLabelText('Marks for HT-001').closest('tr')!).getByRole('button', { name: 'Save mark' }))
    expect(await screen.findByText('Mark saved to the assessment draft.')).toBeInTheDocument()
    expect(api.marks).toHaveLength(1)

    await user.clear(screen.getByLabelText('Marks for HT-001'))
    await user.type(screen.getByLabelText('Marks for HT-001'), '19')
    await user.type(screen.getByLabelText('Correction reason for HT-001'), 'Verified the original exam script')
    await user.click(within(screen.getByLabelText('Marks for HT-001').closest('tr')!).getByRole('button', { name: 'Save correction' }))
    expect(await screen.findByText('Mark correction saved and recorded in the audit history.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Publish results' }))
    expect(await screen.findByText(/Students with no mark entered will see a pending result/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Results published' })).toBeDisabled()
    expect(api.calls.some((call) => call.path === '/faculty/assessments' && call.method === 'POST' && call.body?.title === 'Systems Quiz')).toBe(true)
    expect(api.calls.some((call) => call.path === '/faculty/assessments/assessment-new/marks' && call.method === 'POST')).toBe(true)
    expect(api.calls.some((call) => call.path === '/faculty/marks/mark-student-1' && call.method === 'PATCH' && call.body?.reason === 'Verified the original exam script')).toBe(true)
    expect(api.calls.some((call) => call.path === '/faculty/assessments/assessment-new/publish' && call.method === 'POST')).toBe(true)
  })

  it('shows detail loading errors and retries the assessment roster and marks', async () => {
    const api = installApi({ failMarkListOnce: true })
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderFacultyDashboard()
    await openDashboard(user)
    await user.click(within(assignedSubject('Computing Fundamentals')).getByRole('button', { name: 'Assessments' }))
    const error = await screen.findByRole('alert')
    expect(error).toHaveTextContent('Marks service unavailable')
    await user.click(within(error).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('0 of 2 enrolled students have marks. 2 pending.')).toBeInTheDocument()
    expect(api.calls.filter((call) => call.path === '/faculty/assessments/assessment-1/marks')).toHaveLength(2)
  })

  it('shows an empty assessment state while still allowing draft creation', async () => {
    const api = installApi({ emptyAssessments: true })
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderFacultyDashboard()
    await openDashboard(user)
    await user.click(within(assignedSubject('Computing Fundamentals')).getByRole('button', { name: 'Assessments' }))
    expect(await screen.findByText('No assessments are available for this subject yet.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save assessment draft' })).toBeInTheDocument()
  })

  it('reports partial assessment failures and preserves profile, subjects, and timetable', async () => {
    const api = installApi({ failAssessments: true })
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderFacultyDashboard()
    await openDashboard(user)

    expect(screen.getByRole('status')).toHaveTextContent('Some assessment information is unavailable')
    const subjectsSection = screen.getByRole('heading', { name: 'Assigned subjects' }).closest('section')!
    expect(within(subjectsSection).getByText('Data Systems')).toBeInTheDocument()
    const subject = assignedSubject('Computing Fundamentals')
    await user.click(within(subject).getByRole('button', { name: 'Assessments' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Assessment information could not be loaded')
  })

  it('prevents a student session from opening the faculty dashboard', async () => {
    const api = installApi({ role: 'student' })
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderFacultyDashboard()
    await user.click(screen.getByRole('button', { name: 'Gmail + password' }))
  await user.type(screen.getByLabelText('Gmail or college email'), 'student@college.edu')
    await user.type(screen.getByLabelText('Password'), 'correct-horse-battery')
    await user.click(screen.getByRole('button', { name: 'Continue to campus' }))

    expect(await screen.findByText('Student access')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Faculty dashboard unavailable' })).not.toBeInTheDocument()
    expect(api.calls.some((call) => call.path.startsWith('/faculty/'))).toBe(false)
  })
})
