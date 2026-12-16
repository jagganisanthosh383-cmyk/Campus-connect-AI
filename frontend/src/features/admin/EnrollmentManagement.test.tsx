import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { AppRoutes } from '../../app/AppRoutes'
import { AuthProvider } from '../auth/AuthContext'

function json(data: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => data } as Response
}

function installApi(options: { empty?: boolean; failOnce?: boolean; hold?: boolean; duplicate?: boolean } = {}) {
  const calls: Array<{ path: string; method: string; auth: string | null; body?: unknown }> = []
  let failNext = Boolean(options.failOnce)
  let release: (() => void) | undefined
  const department = { id: 'dept-cs', code: 'CSE', name: 'Computer Science' }
  const semester = { id: 'semester-4', academic_year: '2026-2027', number: 4, starts_on: null, ends_on: null }
  const students = options.empty ? [] : [
    { user_id: 'student-1', name: 'Avery Student', email: 'avery@college.edu', hall_ticket_number: 'HT-001', phone_number: null, department_id: department.id, department_code: department.code, department_name: department.name, semester_id: semester.id, semester_number: semester.number, academic_year: semester.academic_year, admission_year: 2023, is_active: true, created_at: '2026-01-01T00:00:00Z' },
    { user_id: 'student-2', name: 'Bailey Student', email: 'bailey@college.edu', hall_ticket_number: 'HT-002', phone_number: null, department_id: department.id, department_code: department.code, department_name: department.name, semester_id: semester.id, semester_number: semester.number, academic_year: semester.academic_year, admission_year: 2023, is_active: true, created_at: '2026-01-01T00:00:00Z' },
    { user_id: 'student-inactive', name: 'Inactive Student', email: 'inactive@college.edu', hall_ticket_number: 'HT-003', phone_number: null, department_id: department.id, department_code: department.code, department_name: department.name, semester_id: semester.id, semester_number: semester.number, academic_year: semester.academic_year, admission_year: 2023, is_active: false, created_at: '2026-01-01T00:00:00Z' },
  ]
  const subjects = options.empty ? [] : [
    { id: 'subject-1', code: 'CS401', name: 'Distributed Systems', department_id: department.id, semester_id: semester.id, credits: 4 },
    { id: 'subject-2', code: 'CS402', name: 'Cloud Computing', department_id: department.id, semester_id: semester.id, credits: 3 },
    { id: 'subject-other', code: 'EE202', name: 'Circuit Design', department_id: 'dept-ee', semester_id: 'semester-2', credits: 3 },
  ]
  const enrollments = options.empty ? [] : Array.from({ length: 12 }, (_, index) => ({
    id: `enrollment-${index + 1}`, student_user_id: index % 2 ? 'student-2' : 'student-1', subject_id: index % 2 ? 'subject-2' : 'subject-1',
    enrolled_at: `2026-09-${String(index + 1).padStart(2, '0')}T10:00:00Z`, ended_at: index === 0 ? '2026-10-01T10:00:00Z' : null,
  }))
  const fetchMock = vi.fn(async (input: RequestInfo | URL, requestOptions?: RequestInit) => {
    const url = new URL(String(input))
    const path = url.pathname
    const method = requestOptions?.method || 'GET'
    let body: unknown
    if (typeof requestOptions?.body === 'string') body = JSON.parse(requestOptions.body)
    calls.push({ path, method, auth: new Headers(requestOptions?.headers).get('Authorization'), body })
    if (path === '/auth/login') return json({ access_token: 'admin-token', token_type: 'bearer', expires_in: 1800 })
    if (path === '/auth/me') return json({ id: 'admin-user', email: 'admin@college.edu', role: 'admin', is_active: true, created_at: '2026-01-01T00:00:00Z' })
    if (path === '/admin/users') return json([])
    if (path === '/admin/faculty') return json({ items: [], page: 1, page_size: 25, total: 0 })
    if (path === '/admin/departments') return json([department, { id: 'dept-ee', code: 'EEE', name: 'Electrical Engineering' }])
    if (path === '/admin/semesters') return json([semester, { id: 'semester-2', academic_year: '2026-2027', number: 2, starts_on: null, ends_on: null }])
    if (path === '/admin/subjects') return json(subjects)
    if (path === '/admin/students') {
      if (url.searchParams.get('page') === '1' && !url.searchParams.get('search') && options.hold) {
        return new Promise<Response>((resolve) => { release = () => resolve(json({ items: students, page: 1, page_size: 100, total: students.length })) })
      }
      return json({ items: students, page: 1, page_size: 100, total: students.length })
    }
    if (path === '/admin/enrollments' && method === 'GET') {
      if (failNext) { failNext = false; return json({ detail: 'Enrollment service unavailable' }, 503) }
      return json(enrollments)
    }
    if (path === '/admin/enrollments' && method === 'POST') {
      if (options.duplicate) return json({ detail: 'Student is already enrolled in this subject' }, 409)
      const created = { id: 'new-enrollment', ...(body as object), enrolled_at: '2026-10-31T10:00:00Z', ended_at: null }
      enrollments.push(created as typeof enrollments[number])
      return json(created, 201)
    }
    if (path.startsWith('/admin/enrollments/') && method === 'DELETE') {
      const id = path.split('/').at(-1)
      const found = enrollments.find((item) => item.id === id)
      if (found) found.ended_at = '2026-10-31T10:00:00Z'
      return json({ status: 'ended' })
    }
    return json({ detail: 'Unexpected API request' }, 404)
  })
  return { calls, fetchMock, release: () => release?.() }
}

function renderAdmin() {
  return render(<MemoryRouter initialEntries={['/admin']}><AuthProvider><AppRoutes /></AuthProvider></MemoryRouter>)
}

async function signIn(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Gmail + password' }))
  await user.type(screen.getByLabelText('Gmail or college email'), 'admin@college.edu')
  await user.type(screen.getByLabelText('Password'), 'secure-password')
  await user.click(screen.getByRole('button', { name: 'Continue to campus' }))
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('admin enrollment management', () => {
  it('lists enrollment details with search and pagination from authenticated APIs', async () => {
    const api = installApi()
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderAdmin()
    await signIn(user)
    const heading = await screen.findByRole('heading', { name: 'Enrollment Management' })
    const section = heading.closest('section')!
    await within(section).findByText('Showing 1–10 of 12 enrollments')
    const firstRow = within(within(section).getByRole('table')).getAllByRole('row')[1]
    expect(within(firstRow).getByText('Avery Student')).toBeInTheDocument()
    expect(within(firstRow).getByText('HT-001 · avery@college.edu')).toBeInTheDocument()
    expect(within(firstRow).getByText('Distributed Systems')).toBeInTheDocument()
    expect(within(firstRow).getByText('CS401')).toBeInTheDocument()
    expect(within(firstRow).getByText('CSE · Computer Science')).toBeInTheDocument()
    expect(within(firstRow).getByText('Semester 4 · 2026-2027')).toBeInTheDocument()
    await user.click(within(section).getByRole('button', { name: 'Next enrollment page' }))
    expect(within(section).getByText('Showing 11–12 of 12 enrollments')).toBeInTheDocument()
    await user.type(within(section).getByLabelText('Search enrollments'), 'CS401')
    expect(within(section).getByText('Showing 1–6 of 6 enrollments')).toBeInTheDocument()
    expect(api.calls.filter((call) => call.path.startsWith('/admin/')).every((call) => call.auth === 'Bearer admin-token')).toBe(true)
    expect(api.calls.some((call) => call.path === '/admin/students' && call.auth === 'Bearer admin-token')).toBe(true)
  })

  it('shows loading and empty table states', async () => {
    const api = installApi({ empty: true, hold: true })
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderAdmin()
    await signIn(user)
    const section = (await screen.findByRole('heading', { name: 'Enrollment Management' })).closest('section')!
    expect(within(section).getByRole('status')).toHaveTextContent('Loading enrollment records')
    api.release()
    expect(await within(section).findByText('No enrollments found.')).toBeInTheDocument()
  })

  it('shows a load error and retries the API request', async () => {
    const api = installApi({ failOnce: true })
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderAdmin()
    await signIn(user)
    const section = (await screen.findByRole('heading', { name: 'Enrollment Management' })).closest('section')!
    expect(await within(section).findByRole('alert')).toHaveTextContent('Enrollment service unavailable')
    await user.click(within(section).getByRole('button', { name: 'Retry' }))
    expect((await within(section).findAllByText('Avery Student')).length).toBeGreaterThan(0)
    expect(api.calls.filter((call) => call.path === '/admin/enrollments' && call.method === 'GET')).toHaveLength(2)
  })

  it('previews student and subject details, confirms creation, and refreshes the table', async () => {
    const api = installApi()
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderAdmin()
    await signIn(user)
    const section = (await screen.findByRole('heading', { name: 'Enrollment Management' })).closest('section')!
    await user.click(within(section).getByRole('button', { name: 'Create enrollment' }))
    const student = within(section).getByLabelText('Student')
    await user.selectOptions(student, 'student-1')
    expect(within(section).getByRole('option', { name: /CS401 · Distributed Systems/ })).toBeInTheDocument()
    expect(within(section).getByRole('option', { name: /EE202 · Circuit Design/ })).toBeInTheDocument()
    await user.selectOptions(within(section).getByLabelText('Subject'), 'subject-1')
    await user.click(within(section).getByRole('button', { name: 'Review enrollment' }))
    expect(within(section).getByRole('heading', { name: 'Review enrollment' })).toBeInTheDocument()
    expect(within(section).getByText('HT-001')).toBeInTheDocument()
    await user.click(within(section).getByRole('button', { name: 'Confirm enrollment' }))
    expect(await within(section).findByRole('status')).toHaveTextContent('CS401 · Distributed Systems enrolled for Avery Student')
    const createCall = api.calls.find((call) => call.path === '/admin/enrollments' && call.method === 'POST')
    expect(createCall?.auth).toBe('Bearer admin-token')
    expect(createCall?.body).toEqual({ student_user_id: 'student-1', subject_id: 'subject-1' })
  })

  it('shows backend validation and duplicate messages without submitting invalid choices', async () => {
    const api = installApi({ duplicate: true })
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderAdmin()
    await signIn(user)
    const section = (await screen.findByRole('heading', { name: 'Enrollment Management' })).closest('section')!
    await user.click(within(section).getByRole('button', { name: 'Create enrollment' }))
    await user.click(within(section).getByRole('button', { name: 'Review enrollment' }))
    expect(api.calls.some((call) => call.method === 'POST' && call.path === '/admin/enrollments')).toBe(false)
    await user.selectOptions(within(section).getByLabelText('Student'), 'student-1')
    await user.selectOptions(within(section).getByLabelText('Subject'), 'subject-1')
    await user.click(within(section).getByRole('button', { name: 'Review enrollment' }))
    await user.click(within(section).getByRole('button', { name: 'Confirm enrollment' }))
    expect(await within(section).findByRole('alert')).toHaveTextContent('Student is already enrolled in this subject')
  })

  it('requires confirmation to end an enrollment and retains it as history', async () => {
    const api = installApi()
    vi.stubGlobal('fetch', api.fetchMock)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    renderAdmin()
    await signIn(user)
    const section = (await screen.findByRole('heading', { name: 'Enrollment Management' })).closest('section')!
    const endButton = (await within(section).findAllByRole('button', { name: 'End enrollment' }))[0]
    await user.click(endButton)
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Attendance and marks history will be retained.'))
    expect(api.calls.some((call) => call.method === 'DELETE')).toBe(false)
    confirm.mockReturnValue(true)
    await user.click(endButton)
    expect(await within(section).findByRole('status')).toHaveTextContent('Academic history is retained')
    expect(api.calls.some((call) => call.method === 'DELETE' && call.path === '/admin/enrollments/enrollment-2')).toBe(true)
  })
})
