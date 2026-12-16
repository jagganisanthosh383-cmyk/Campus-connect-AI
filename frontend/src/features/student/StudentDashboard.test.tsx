import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { AppRoutes } from '../../app/AppRoutes'
import { AuthProvider } from '../auth/AuthContext'

function response(data: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => data } as Response
}

function installApi({ empty = false, failOnce = false, failAnalyticsOnce = false, hold = false, shortage = false } = {}) {
  const calls: Array<{ path: string; auth: string | null }> = []
  let failed = false
  let analyticsFailed = false
  let release: (() => void) | undefined
  const profile = { id: 'student-profile', user_id: 'student-user', name: 'Avery Student', email: 'avery@college.edu', roll_number: 'HT-2026-001', department_id: 'dept', department_code: 'CSE', department_name: 'Computer Science', semester_id: 'sem', semester_number: 4, academic_year: '2026-2027', admission_year: 2023 }
  const subjects = empty ? [] : [{ enrollment_id: 'enrollment-1', id: 'subject-1', code: 'CS401', name: 'Distributed Systems', department_id: 'dept', semester_id: 'sem', credits: 4 }]
  const attendance = empty
    ? { subjects: [], session_count: 0, present_count: 0, absent_count: 0, excused_count: 0, percentage: 0 }
    : shortage
      ? { subjects: [{ subject_id: 'subject-1', subject_code: 'CS401', subject_name: 'Distributed Systems', session_count: 10, present_count: 5, absent_count: 4, excused_count: 1, percentage: 55.56 }], session_count: 10, present_count: 5, absent_count: 4, excused_count: 1, percentage: 55.56 }
      : { subjects: [{ subject_id: 'subject-1', subject_code: 'CS401', subject_name: 'Distributed Systems', session_count: 10, present_count: 8, absent_count: 1, excused_count: 1, percentage: 88.89 }], session_count: 10, present_count: 8, absent_count: 1, excused_count: 1, percentage: 88.89 }
  const results = empty ? [] : [{ assessment_id: 'assessment-1', subject_id: 'subject-1', subject_code: 'CS401', assessment_title: 'Systems Quiz', assessment_type: 'quiz', assessment_date: '2026-10-20', max_marks: '20.00', score: '18.00', percentage: 90, result_status: 'graded' }]
  const timetable = empty ? [] : [
    { id: 'class-1', subject_id: 'subject-1', subject_code: 'CS401', subject_name: 'Distributed Systems', faculty_user_id: 'faculty', weekday: 'monday', starts_at: '09:00:00', ends_at: '10:00:00', department_id: 'dept', semester_id: 'sem', cancelled_at: null },
    { id: 'class-other', subject_id: 'subject-not-enrolled', subject_code: 'CS999', subject_name: 'Unenrolled course', faculty_user_id: 'faculty', weekday: 'monday', starts_at: '10:00:00', ends_at: '11:00:00', department_id: 'dept', semester_id: 'sem', cancelled_at: null },
  ]
  const analytics = {
    rules: { attendance_threshold: 75, assessment_threshold: 60, minimum_attendance_sessions: 3, minimum_assessments: 2, trend_minimum_assessments: 4, trend_minimum_dates: 3, trend_change_threshold: 10, attendance_risk_points: 30, assessment_risk_points: 30, decline_risk_points: 20, medium_risk_score: 30, high_risk_score: 60, provisional: true, formula: 'Rule-based score from available evidence.', assumptions: ['Missing records are not zero.'] },
    analytics: {
      attendance: { session_count: empty ? 0 : 10, recorded_count: empty ? 0 : 10, missing_record_count: 0, present_count: empty ? 0 : 8, absent_count: empty ? 0 : 1, excused_count: empty ? 0 : 1, countable_session_count: empty ? 0 : 9, percentage: empty ? null : 88.89, data_status: empty ? 'insufficient' : 'available' },
      assessment: { published_assessment_count: empty ? 0 : 1, graded_assessment_count: empty ? 0 : 1, pending_assessment_count: 0, average_score: empty ? null : 18, average_percentage: empty ? null : 90, data_status: empty ? 'insufficient' : 'available' },
      trend: null,
      risk: { category: null, score: null, data_status: 'insufficient', reasons: [] },
      subjects: [], subjects_requiring_improvement: [], recommendations: [],
    },
  }
  const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    const path = new URL(String(input)).pathname
    calls.push({ path, auth: new Headers(options?.headers).get('Authorization') })
    if (path === '/auth/login') return response({ access_token: 'student-token', token_type: 'bearer', expires_in: 1800 })
    if (path === '/auth/me') return response({ id: 'student-user', email: 'avery@college.edu', role: 'student', is_active: true, created_at: '2026-01-01T00:00:00Z' })
    if (path === '/students/me') {
      if (hold) return new Promise<Response>((resolve) => { release = () => resolve(response(profile)) })
      if (failOnce && !failed) { failed = true; return response({ detail: 'Service temporarily unavailable' }, 503) }
      return response(profile)
    }
    if (path === '/students/subjects') return response(subjects)
    if (path === '/students/attendance/summary') return response(attendance)
    if (path === '/students/results') return response(results)
    if (path === '/students/timetable') return response(timetable)
    if (path === '/students/analytics') {
      if (failAnalyticsOnce && !analyticsFailed) { analyticsFailed = true; return response({ detail: 'Analytics temporarily unavailable' }, 503) }
      return response(analytics)
    }
    return response({ detail: 'Unexpected request' }, 404)
  })
  return { calls, fetchMock, release: () => release?.() }
}

function renderDashboard() {
  return render(<MemoryRouter initialEntries={['/student']}><AuthProvider><AppRoutes /></AuthProvider></MemoryRouter>)
}

async function signIn(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Gmail + password' }))
  await user.type(screen.getByLabelText('Gmail or college email'), 'avery@college.edu')
  await user.type(screen.getByLabelText('Password'), 'correct-horse-battery')
  await user.click(screen.getByRole('button', { name: 'Continue to campus' }))
}

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('student dashboard', () => {
  it('loads own profile and academic data from authenticated self APIs', async () => {
    const api = installApi()
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderDashboard()
    await signIn(user)
    expect(await screen.findByRole('heading', { name: 'Welcome, Avery Student' })).toBeInTheDocument()
    expect(screen.getAllByText('HT-2026-001')).toHaveLength(2)
    expect(screen.getAllByText('Computer Science (CSE)')).toHaveLength(2)
    expect(screen.getAllByText('88.89%').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Distributed Systems').length).toBeGreaterThan(0)
    expect(screen.getByText('Systems Quiz')).toBeInTheDocument()
    expect(screen.getByText('18 / 20')).toBeInTheDocument()
    expect(screen.getByText('Monday')).toBeInTheDocument()
    expect(screen.queryByText('CS999')).not.toBeInTheDocument()
    expect(screen.queryByText('Unenrolled course')).not.toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: 'Student dashboard sections' })).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'Academic insights' })).toBeInTheDocument()
    expect(screen.getByText('Not classified')).toBeInTheDocument()
    const studentCalls = api.calls.filter((call) => call.path.startsWith('/students/'))
    expect(studentCalls.map((call) => call.path)).toEqual(expect.arrayContaining(['/students/me', '/students/subjects', '/students/attendance/summary', '/students/results', '/students/timetable', '/students/analytics']))
    expect(studentCalls.every((call) => call.auth === 'Bearer student-token')).toBe(true)
    expect(studentCalls.every((call) => !call.path.includes('student-user') && !call.path.includes('student-profile'))).toBe(true)
  })

  it('shows loading then an empty state when the authenticated student has no academic records', async () => {
    const api = installApi({ empty: true, hold: true })
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderDashboard()
    await signIn(user)
    expect(await screen.findByRole('status')).toHaveTextContent('Loading your academic dashboard')
    api.release()
    expect(await screen.findByText('No active subjects are enrolled for your account.')).toBeInTheDocument()
    expect(screen.getByText('No published assessments are available yet.')).toBeInTheDocument()
    expect(screen.getByText('No classes are scheduled for your enrolled subjects.')).toBeInTheDocument()
  })

  it('shows an informational shortage target and calculates consecutive classes to recover', async () => {
    const api = installApi({ shortage: true })
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderDashboard()
    await signIn(user)

    expect(await screen.findByText('Informational guidance target: 75%')).toBeInTheDocument()
    expect(screen.getByText(/75% is guidance only, not a confirmed college policy/)).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Attend the next 7 classes in a row to reach 75%')
    expect(screen.getByRole('status')).toHaveTextContent('(5 attended + n) / (9 counted classes + n)')
    expect(screen.getAllByText(/5 attended/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/4 missed/).length).toBeGreaterThan(0)
  })

  it('exposes a retry state and reloads after a profile request failure', async () => {
    const api = installApi({ failOnce: true })
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderDashboard()
    await signIn(user)
    expect(await screen.findByRole('alert')).toHaveTextContent('Service temporarily unavailable')
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('heading', { name: 'Welcome, Avery Student' })).toBeInTheDocument()
    expect(api.calls.filter((call) => call.path === '/students/me')).toHaveLength(2)
  })

  it('offers in-page links to every academic section', async () => {
    const api = installApi()
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderDashboard()
    await signIn(user)
    const nav = await screen.findByRole('navigation', { name: 'Student dashboard sections' })
    for (const [label, target] of [['Subjects', '#student-subjects'], ['Attendance', '#student-attendance'], ['Marks', '#student-results'], ['Insights', '#student-insights'], ['Timetable', '#student-timetable'], ['Profile', '#student-profile']]) {
      expect(within(nav).getByRole('link', { name: new RegExp(label) })).toHaveAttribute('href', target)
    }
  })

  it('offers a separate retry state when analytics alone cannot be loaded', async () => {
    const api = installApi({ failAnalyticsOnce: true })
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderDashboard()
    await signIn(user)

    expect(await screen.findByRole('alert')).toHaveTextContent('Analytics temporarily unavailable')
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('Not classified')).toBeInTheDocument()
    expect(api.calls.filter((call) => call.path === '/students/analytics')).toHaveLength(2)
  })
})
