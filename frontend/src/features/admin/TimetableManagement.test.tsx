import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { AppRoutes } from '../../app/AppRoutes'
import { AuthProvider } from '../auth/AuthContext'

function json(data: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => data } as Response
}

function installApi(options: { count?: number; empty?: boolean; failOnce?: boolean; hold?: boolean; conflict?: boolean } = {}) {
  const calls: Array<{ path: string; method: string; auth: string | null; body?: unknown }> = []
  let failed = Boolean(options.failOnce)
  let release: (() => void) | undefined
  const departments = [
    { id: 'department-cs', code: 'CSE', name: 'Computer Science' },
    { id: 'department-ee', code: 'EEE', name: 'Electrical Engineering' },
  ]
  const semesters = [
    { id: 'semester-one', academic_year: '2026-2027', number: 1, starts_on: null, ends_on: null },
    { id: 'semester-two', academic_year: '2026-2027', number: 2, starts_on: null, ends_on: null },
  ]
  const subjects = [
    { id: 'subject-cs1', code: 'CS101', name: 'Programming', department_id: 'department-cs', semester_id: 'semester-one', credits: 3 },
    { id: 'subject-cs2', code: 'CS102', name: 'Data Structures', department_id: 'department-cs', semester_id: 'semester-one', credits: 4 },
    { id: 'subject-ee', code: 'EE201', name: 'Circuits', department_id: 'department-ee', semester_id: 'semester-two', credits: 3 },
  ]
  const faculty = [
    { user_id: 'faculty-jordan', name: 'Jordan Lee', email: 'jordan@college.edu', employee_number: 'FAC-101', phone_number: null, department_id: 'department-cs', department_code: 'CSE', department_name: 'Computer Science', subject_ids: ['subject-cs1'], is_active: true, created_at: '2026-01-01T00:00:00Z' },
    { user_id: 'faculty-taylor', name: 'Taylor Chen', email: 'taylor@college.edu', employee_number: 'FAC-202', phone_number: null, department_id: 'department-cs', department_code: 'CSE', department_name: 'Computer Science', subject_ids: ['subject-cs2'], is_active: true, created_at: '2026-01-01T00:00:00Z' },
    { user_id: 'faculty-inactive', name: 'Inactive Faculty', email: 'inactive@college.edu', employee_number: 'FAC-303', phone_number: null, department_id: 'department-cs', department_code: 'CSE', department_name: 'Computer Science', subject_ids: ['subject-cs1'], is_active: false, created_at: '2026-01-01T00:00:00Z' },
  ]
  const count = options.empty ? 0 : options.count ?? 2
  const entries = Array.from({ length: count }, (_, index) => {
    const subject = index % 2 ? subjects[1] : subjects[0]
    return {
      id: `schedule-${index + 1}`, subject_id: subject.id, subject_code: subject.code, subject_name: subject.name,
      faculty_user_id: index % 2 ? 'faculty-taylor' : 'faculty-jordan', weekday: index % 2 ? 'tuesday' : 'monday',
      starts_at: index % 2 ? '10:00:00' : '09:00:00', ends_at: index % 2 ? '11:00:00' : '10:00:00',
      department_id: subject.department_id, semester_id: subject.semester_id, cancelled_at: null as string | null,
    }
  })
  const fetchMock = vi.fn(async (input: RequestInfo | URL, requestOptions?: RequestInit) => {
    const url = new URL(String(input))
    const path = url.pathname
    const method = requestOptions?.method ?? 'GET'
    let body: unknown
    if (typeof requestOptions?.body === 'string') body = JSON.parse(requestOptions.body)
    calls.push({ path: `${path}${url.search}`, method, auth: new Headers(requestOptions?.headers).get('Authorization'), body })
    if (path === '/auth/login') return json({ access_token: 'admin-timetable-token', token_type: 'bearer', expires_in: 1800 })
    if (path === '/auth/me') return json({ id: 'admin-user', email: 'admin@college.edu', role: 'admin', is_active: true, created_at: '2026-01-01T00:00:00Z' })
    if (path === '/admin/users') return json([])
    if (path === '/admin/students') return json({ items: [], page: 1, page_size: 100, total: 0 })
    if (path === '/admin/enrollments') return json([])
    if (path === '/admin/departments') return json(departments)
    if (path === '/admin/semesters') return json(semesters)
    if (path === '/admin/subjects') return json(subjects)
    if (path === '/admin/faculty') return json({ items: faculty, page: 1, page_size: 100, total: faculty.length })
    if (path === '/admin/timetable' && method === 'GET') {
      if (failed) { failed = false; return json({ detail: 'Timetable service unavailable' }, 503) }
      if (options.hold && !release) return new Promise<Response>((resolve) => { release = () => resolve(json(entries)) })
      return json(entries.filter((entry) =>
        (!url.searchParams.has('department_id') || entry.department_id === url.searchParams.get('department_id')) &&
        (!url.searchParams.has('semester_id') || entry.semester_id === url.searchParams.get('semester_id')) &&
        (!url.searchParams.has('faculty_user_id') || entry.faculty_user_id === url.searchParams.get('faculty_user_id')) &&
        (!url.searchParams.has('subject_id') || entry.subject_id === url.searchParams.get('subject_id')) &&
        (!url.searchParams.has('weekday') || entry.weekday === url.searchParams.get('weekday'))))
    }
    if (path === '/admin/timetable' && method === 'POST') {
      if (options.conflict) return json({ detail: 'Faculty member has an overlapping class' }, 409)
      const input = body as { subject_id: string; faculty_user_id: string; weekday: string; starts_at: string; ends_at: string }
      const subject = subjects.find((item) => item.id === input.subject_id)!
      const created = { id: 'schedule-created', ...input, subject_code: subject.code, subject_name: subject.name, department_id: subject.department_id, semester_id: subject.semester_id, cancelled_at: null }
      entries.push(created as typeof entries[number])
      return json(created, 201)
    }
    if (path.startsWith('/admin/timetable/') && method === 'PATCH') {
      const id = path.split('/').at(-1)!
      const existing = entries.find((entry) => entry.id === id)!
      Object.assign(existing, body)
      const subject = subjects.find((item) => item.id === existing.subject_id)!
      existing.subject_code = subject.code
      existing.subject_name = subject.name
      existing.department_id = subject.department_id
      existing.semester_id = subject.semester_id
      return json(existing)
    }
    if (path.startsWith('/admin/timetable/') && method === 'DELETE') {
      const existing = entries.find((entry) => entry.id === path.split('/').at(-1))!
      existing.cancelled_at = '2026-10-31T10:00:00Z'
      return json(existing)
    }
    if (path === '/admin/faculty' && method === 'GET') return json({ items: [], page: 1, page_size: 25, total: 0 })
    return json({ detail: 'Unexpected request' }, 404)
  })
  return { calls, fetchMock, entries, release: () => release?.() }
}

function renderAdmin() {
  return render(<MemoryRouter initialEntries={['/admin']}><AuthProvider><AppRoutes /></AuthProvider></MemoryRouter>)
}

async function signIn(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Gmail + password' }))
  await user.type(screen.getByLabelText('Gmail or college email'), 'admin@college.edu')
  await user.type(screen.getByLabelText('Password'), 'correct-horse-battery')
  await user.click(screen.getByRole('button', { name: 'Continue to campus' }))
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('admin timetable management', () => {
  it('loads the authenticated schedule, filters by day, and searches and paginates records', async () => {
    const api = installApi({ count: 12 })
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderAdmin()
    await signIn(user)
    const section = (await screen.findByRole('heading', { name: 'Timetable Management' })).closest('section')!
    await within(section).findByText('Showing 1–10 of 12 entries')
    const row = within(within(section).getByRole('table')).getAllByRole('row')[1]
    expect(within(row).getByText('CS101')).toBeInTheDocument()
    expect(within(row).getByText('Jordan Lee')).toBeInTheDocument()
    expect(row).toHaveTextContent('Computer Science')
    expect(within(row).getByText('Semester 1 · 2026-2027')).toBeInTheDocument()
    expect(api.calls.some((call) => call.path === '/admin/timetable?include_cancelled=true' && call.auth === 'Bearer admin-timetable-token')).toBe(true)
    await user.click(within(section).getByRole('button', { name: 'Next timetable page' }))
    expect(within(section).getByText('Showing 11–12 of 12 entries')).toBeInTheDocument()
    await user.type(within(section).getByRole('textbox', { name: 'Search timetable' }), 'Jordan')
    expect(within(section).getByText('Showing 1–6 of 6 entries')).toBeInTheDocument()
    await user.selectOptions(within(section).getByRole('combobox', { name: 'Filter by department' }), 'department-cs')
    await user.selectOptions(within(section).getByRole('combobox', { name: 'Filter by semester' }), 'semester-one')
    await user.selectOptions(within(section).getByRole('combobox', { name: 'Filter by faculty' }), 'faculty-jordan')
    await user.selectOptions(within(section).getByRole('combobox', { name: 'Filter by subject' }), 'subject-cs1')
    await user.selectOptions(within(section).getByRole('combobox', { name: 'Filter by day' }), 'monday')
    await waitFor(() => expect(api.calls.some((call) => call.path.includes('department_id=department-cs') &&
      call.path.includes('semester_id=semester-one') && call.path.includes('faculty_user_id=faculty-jordan') &&
      call.path.includes('subject_id=subject-cs1') && call.path.includes('weekday=monday'))).toBe(true))
    expect(within(section).getByText('Showing 1–6 of 6 entries')).toBeInTheDocument()
  })

  it('loads and renders the weekly timetable view', async () => {
    const api = installApi()
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderAdmin()
    await signIn(user)
    const section = (await screen.findByRole('heading', { name: 'Timetable Management' })).closest('section')!
    await within(section).findByText('CS101')
    await user.click(within(section).getByRole('button', { name: 'Week' }))
    expect(within(section).getByLabelText('Weekly timetable')).toBeInTheDocument()
    expect(within(section).getByRole('heading', { name: 'Monday' })).toBeInTheDocument()
    expect(within(section).getByText('Programming')).toBeInTheDocument()
    expect(within(section).getByRole('heading', { name: 'Wednesday' })).toBeInTheDocument()
  })

  it('shows loading and empty states', async () => {
    const api = installApi({ empty: true, hold: true })
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderAdmin()
    await signIn(user)
    const section = (await screen.findByRole('heading', { name: 'Timetable Management' })).closest('section')!
    expect(within(section).getByRole('status')).toHaveTextContent('Loading timetable records')
    await waitFor(() => expect(api.calls.some((call) => call.path === '/admin/timetable?include_cancelled=true')).toBe(true))
    api.release()
    expect(await within(section).findByText('No timetable entries have been scheduled yet.')).toBeInTheDocument()
  })

  it('shows an error and retries the failed timetable request', async () => {
    const api = installApi({ failOnce: true })
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderAdmin()
    await signIn(user)
    const section = (await screen.findByRole('heading', { name: 'Timetable Management' })).closest('section')!
    expect(await within(section).findByRole('alert')).toHaveTextContent('Timetable service unavailable')
    await user.click(within(section).getByRole('button', { name: 'Retry' }))
    expect(await within(section).findByText('CS101')).toBeInTheDocument()
  })

  it('validates time order, shows assigned faculty, and submits through the admin API', async () => {
    const api = installApi()
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderAdmin()
    await signIn(user)
    const section = (await screen.findByRole('heading', { name: 'Timetable Management' })).closest('section')!
    await within(section).findByText('CS101')
    await user.click(within(section).getByRole('button', { name: 'Add timetable entry' }))
    await user.selectOptions(within(section).getByRole('combobox', { name: 'Subject' }), 'subject-cs1')
    const faculty = within(section).getByRole('combobox', { name: 'Assigned faculty' })
    expect(within(faculty).getByRole('option', { name: /Jordan Lee · FAC-101/ })).toBeInTheDocument()
    expect(within(faculty).queryByRole('option', { name: /Taylor Chen/ })).not.toBeInTheDocument()
    await user.selectOptions(faculty, 'faculty-jordan')
    await user.selectOptions(within(section).getByRole('combobox', { name: 'Day' }), 'monday')
    await user.type(within(section).getByLabelText('Start time'), '10:00')
    await user.type(within(section).getByLabelText('End time'), '09:00')
    await user.click(within(section).getByRole('button', { name: 'Create entry' }))
    expect(await within(section).findByRole('alert')).toHaveTextContent('End time must be later than start time.')
    expect(api.calls.some((call) => call.method === 'POST' && call.path === '/admin/timetable')).toBe(false)
    await user.clear(within(section).getByLabelText('End time'))
    await user.type(within(section).getByLabelText('End time'), '11:00')
    await user.click(within(section).getByRole('button', { name: 'Create entry' }))
    expect(await within(section).findByRole('status')).toHaveTextContent('Timetable entry created.')
    const createCall = api.calls.find((call) => call.method === 'POST' && call.path === '/admin/timetable')
    expect(createCall?.auth).toBe('Bearer admin-timetable-token')
    expect(createCall?.body).toEqual({ subject_id: 'subject-cs1', faculty_user_id: 'faculty-jordan', weekday: 'monday', starts_at: '10:00', ends_at: '11:00' })
  })

  it('renders backend conflict validation and supports editing an existing entry', async () => {
    const api = installApi({ conflict: true })
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderAdmin()
    await signIn(user)
    const section = (await screen.findByRole('heading', { name: 'Timetable Management' })).closest('section')!
    await within(section).findByText('CS101')
    await user.click(within(section).getByRole('button', { name: 'Add timetable entry' }))
    await user.selectOptions(within(section).getByRole('combobox', { name: 'Subject' }), 'subject-cs1')
    await user.selectOptions(within(section).getByRole('combobox', { name: 'Assigned faculty' }), 'faculty-jordan')
    await user.selectOptions(within(section).getByRole('combobox', { name: 'Day' }), 'monday')
    await user.type(within(section).getByLabelText('Start time'), '09:30')
    await user.type(within(section).getByLabelText('End time'), '10:30')
    await user.click(within(section).getByRole('button', { name: 'Create entry' }))
    expect(await within(section).findByRole('alert')).toHaveTextContent('Faculty member has an overlapping class')

    await user.click(within(section).getByRole('button', { name: 'Close timetable form' }))
    await user.click(within(section).getByRole('button', { name: 'Edit CS101 monday' }))
    await user.selectOptions(within(section).getByRole('combobox', { name: 'Day' }), 'wednesday')
    await user.clear(within(section).getByLabelText('Start time'))
    await user.type(within(section).getByLabelText('Start time'), '13:00')
    await user.clear(within(section).getByLabelText('End time'))
    await user.type(within(section).getByLabelText('End time'), '14:00')
    await user.click(within(section).getByRole('button', { name: 'Save changes' }))
    expect(await within(section).findByRole('status')).toHaveTextContent('Timetable entry updated.')
    expect(api.calls.some((call) => call.method === 'PATCH' && call.path === '/admin/timetable/schedule-1')).toBe(true)
  })

  it('requires confirmation before cancelling and retains the cancelled schedule', async () => {
    const api = installApi()
    vi.stubGlobal('fetch', api.fetchMock)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    renderAdmin()
    await signIn(user)
    const section = (await screen.findByRole('heading', { name: 'Timetable Management' })).closest('section')!
    await within(section).findByText('CS101')
    const cancelButton = within(section).getByRole('button', { name: 'Cancel CS101 monday' })
    await user.click(cancelButton)
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('schedule entry will remain in the timetable history'))
    expect(api.calls.some((call) => call.method === 'DELETE')).toBe(false)
    confirm.mockReturnValue(true)
    await user.click(cancelButton)
    expect(await within(section).findByRole('status')).toHaveTextContent('Timetable entry cancelled.')
    expect(api.calls.some((call) => call.method === 'DELETE' && call.path === '/admin/timetable/schedule-1')).toBe(true)
    expect(await within(section).findByText('Cancelled')).toBeInTheDocument()
  })
})
