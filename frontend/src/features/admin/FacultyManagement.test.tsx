import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import type { AdminFaculty } from '../../api/types'
import { AppRoutes } from '../../app/AppRoutes'
import { AuthProvider } from '../auth/AuthContext'

interface ApiCall {
  url: string
  method: string
  authorization: string | null
  body?: Record<string, unknown>
}

function jsonResponse(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  } as Response
}

function makeFaculty(index: number): AdminFaculty {
  const number = String(index).padStart(3, '0')
  return {
    user_id: `faculty-${number}`,
    name: `Faculty ${number}`,
    email: `faculty${number}@college.edu`,
    employee_number: `EMP-${number}`,
    phone_number: `+1 555 123 ${number}`,
    department_id: 'department-cse',
    department_code: 'CSE',
    department_name: 'Computer Science',
    subject_ids: index % 2 === 1 ? ['subject-cs'] : [],
    is_active: true,
    must_change_password: false,
    created_at: '2026-01-01T00:00:00Z',
  }
}

function installFacultyApi(
  facultyCount = 11,
  options: { holdList?: boolean; rejectList?: boolean } = {},
) {
  const state = {
    faculties: Array.from({ length: facultyCount }, (_, index) => makeFaculty(index + 1)),
    rejectCreate: false,
    rejectStatusChange: false,
    rejectList: options.rejectList ?? false,
    holdList: options.holdList ?? false,
    releaseList: (() => undefined) as () => void,
  }
  const calls: ApiCall[] = []
  const fetchMock = vi.fn(async (input: RequestInfo | URL, requestOptions?: RequestInit) => {
    const url = new URL(String(input))
    const method = requestOptions?.method || 'GET'
    const body = typeof requestOptions?.body === 'string'
      ? JSON.parse(requestOptions.body) as Record<string, unknown>
      : undefined
    calls.push({
      url: `${url.pathname}${url.search}`,
      method,
      authorization: new Headers(requestOptions?.headers).get('Authorization'),
      body,
    })

    if (url.pathname === '/auth/login' && method === 'POST') {
      return jsonResponse({ access_token: 'faculty-admin-token', token_type: 'bearer', expires_in: 1800 })
    }
    if (url.pathname === '/auth/me') {
      return jsonResponse({
        id: 'admin-test',
        email: 'admin@college.edu',
        role: 'admin',
        is_active: true,
        created_at: '2026-01-01T00:00:00Z',
      })
    }
    if (url.pathname === '/admin/audit-logs') return jsonResponse({ items: [], page: 1, page_size: 25, total: 0 })
    if (url.pathname === '/admin/users' || url.pathname === '/admin/enrollments') {
      return jsonResponse([])
    }
    if (url.pathname === '/admin/timetable') return jsonResponse([])
    if (url.pathname === '/admin/students') {
      return jsonResponse({ items: [], page: 1, page_size: 10, total: 0 })
    }
    if (url.pathname === '/admin/departments') {
      return jsonResponse([
        { id: 'department-cse', code: 'CSE', name: 'Computer Science' },
        { id: 'department-ece', code: 'ECE', name: 'Electrical Engineering' },
      ])
    }
    if (url.pathname === '/admin/semesters') {
      return jsonResponse([{ id: 'semester-one', academic_year: '2026-2027', number: 1 }])
    }
    if (url.pathname === '/admin/subjects') {
      return jsonResponse([
        { id: 'subject-cs', code: 'CS101', name: 'Programming', department_id: 'department-cse', semester_id: 'semester-one', credits: 3 },
        { id: 'subject-math', code: 'MA201', name: 'Discrete Mathematics', department_id: 'department-cse', semester_id: 'semester-one', credits: 3 },
      ])
    }

    if (url.pathname === '/admin/faculty' && method === 'GET') {
      const pageSize = Number(url.searchParams.get('page_size') || 10)
      if (state.holdList && pageSize !== 100) {
        await new Promise<void>((resolve) => { state.releaseList = resolve })
      }
      if (state.rejectList && pageSize !== 100) return jsonResponse({ detail: 'Faculty directory is unavailable' }, 503)
      const search = (url.searchParams.get('search') || '').toLocaleLowerCase()
      const matching = state.faculties.filter((faculty) => [
        faculty.name,
        faculty.email,
        faculty.employee_number,
        faculty.phone_number,
        faculty.department_code,
        faculty.department_name,
      ].some((value) => value?.toLocaleLowerCase().includes(search)))
      const page = Number(url.searchParams.get('page') || 1)
      const start = (page - 1) * pageSize
      return jsonResponse({
        items: matching.slice(start, start + pageSize),
        page,
        page_size: pageSize,
        total: matching.length,
      })
    }
    if (url.pathname === '/admin/faculty' && method === 'POST' && body) {
      if (state.rejectCreate) {
        return jsonResponse({ detail: 'Email or employee ID is already in use' }, 409)
      }
      const faculty: AdminFaculty = {
        user_id: 'faculty-created',
        name: String(body.name),
        email: String(body.email),
        employee_number: String(body.employee_number),
        phone_number: body.phone_number ? String(body.phone_number) : null,
        department_id: String(body.department_id),
        department_code: 'CSE',
        department_name: 'Computer Science',
        subject_ids: Array.isArray(body.subject_ids) ? body.subject_ids.map(String) : [],
        is_active: true,
        must_change_password: true,
        created_at: '2026-01-01T00:00:00Z',
      }
      state.faculties.unshift(faculty)
      return jsonResponse(faculty, 201)
    }

    const facultyPath = url.pathname.match(/^\/admin\/faculty\/([^/]+)$/)
    if (facultyPath && method === 'PATCH' && body) {
      if (state.rejectStatusChange) {
        return jsonResponse({ detail: 'A timetable entry prevents removing this subject assignment' }, 409)
      }
      const faculty = state.faculties.find((item) => item.user_id === facultyPath[1])
      if (!faculty) return jsonResponse({ detail: 'Faculty account not found' }, 404)
      Object.assign(faculty, body)
      return jsonResponse(faculty)
    }
    return jsonResponse({ detail: 'Unexpected API request' }, 404)
  })

  return { calls, fetchMock, state }
}

function renderAdmin() {
  render(<MemoryRouter initialEntries={['/login']}><AuthProvider><AppRoutes /></AuthProvider></MemoryRouter>)
}

async function signInAdmin(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Gmail + password' }))
  await user.type(screen.getByLabelText('Gmail or college email'), 'admin@college.edu')
  await user.type(screen.getByLabelText('Password'), 'test-only-admin-password')
  await user.click(screen.getByRole('button', { name: 'Continue to campus' }))
  expect(await screen.findByRole('heading', { name: 'Faculty Management' })).toBeInTheDocument()
}

async function fillFacultyForm(user: ReturnType<typeof userEvent.setup>, region: HTMLElement) {
  await within(region).findByRole('checkbox', { name: /CS101.*Programming/ })
  await user.type(within(region).getByLabelText('Faculty name'), 'Morgan Faculty')
  await user.type(within(region).getByLabelText('Email address'), 'morgan.faculty@example.com')
  await user.type(within(region).getByLabelText('Initial password'), 'Secure-faculty-test-password-2026!')
  await user.type(within(region).getByLabelText('Employee ID'), 'FAC-MORGAN-01')
  await user.type(within(region).getByLabelText('Phone number Optional'), '+1 555 444 5555')
  await user.selectOptions(within(region).getByLabelText('Department'), 'department-cse')
  await user.click(within(region).getByRole('checkbox', { name: /CS101.*Programming/ }))
  await user.click(within(region).getByRole('checkbox', { name: /MA201.*Discrete Mathematics/ }))
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('administrator faculty management', () => {
  it('shows loading, authenticated records, search, and server pagination', async () => {
    const api = installFacultyApi(11, { holdList: true })
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderAdmin()
    await signInAdmin(user)

    const region = screen.getByRole('region', { name: 'Faculty Management' })
    expect(within(region).getByText('Loading faculty…')).toBeInTheDocument()
    await waitFor(() => expect(api.calls.some((call) => call.url.includes('page_size=10'))).toBe(true))
    api.state.holdList = false
    api.state.releaseList()
    expect(await within(region).findByText('Faculty 001')).toBeInTheDocument()
    expect(within(region).getByText('Page 1 of 2')).toBeInTheDocument()
    const initialListCall = api.calls.find((call) => call.url.includes('page_size=10'))
    expect(initialListCall?.url).toContain('page=1')
    expect(initialListCall?.authorization).toBe('Bearer faculty-admin-token')

    await user.click(within(region).getByRole('button', { name: 'Next faculty page' }))
    expect(await within(region).findByText('Faculty 011')).toBeInTheDocument()
    expect(within(region).getByText('Page 2 of 2')).toBeInTheDocument()

    const searchInput = within(region).getByLabelText('Search faculty')
    await user.type(searchInput, 'EMP-006')
    await user.click(within(region).getByRole('button', { name: 'Search' }))
    expect(await within(region).findByText('Faculty 006')).toBeInTheDocument()
    expect(within(region).queryByText('Faculty 001')).not.toBeInTheDocument()
    expect(api.calls.some((call) => call.url.includes('search=EMP-006'))).toBe(true)
  })

  it('validates and creates an account with multiple assigned subjects', async () => {
    const api = installFacultyApi(0)
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderAdmin()
    await signInAdmin(user)
    const region = screen.getByRole('region', { name: 'Faculty Management' })

    await user.click(within(region).getByRole('button', { name: 'Add faculty' }))
    await user.click(within(region).getByRole('button', { name: 'Create faculty' }))
    expect(api.calls.some((call) => call.url === '/admin/faculty' && call.method === 'POST')).toBe(false)

    await fillFacultyForm(user, region)
    const phoneInput = within(region).getByLabelText('Phone number Optional')
    await user.clear(phoneInput)
    await user.type(phoneInput, 'not-a-phone')
    await user.click(within(region).getByRole('button', { name: 'Create faculty' }))
    expect(await within(region).findByRole('alert'))
      .toHaveTextContent('Enter a valid phone number')
    expect(api.calls.some((call) => call.url === '/admin/faculty' && call.method === 'POST')).toBe(false)
    await user.clear(phoneInput)
    await user.type(phoneInput, '+1 555 444 5555')
    await user.click(within(region).getByRole('button', { name: 'Create faculty' }))
    expect(await within(region).findByText('Faculty account created.')).toBeInTheDocument()
    expect(await within(region).findByText('Morgan Faculty')).toBeInTheDocument()

    const createCall = api.calls.find((call) => call.url === '/admin/faculty' && call.method === 'POST')
    expect(createCall?.authorization).toBe('Bearer faculty-admin-token')
    expect(createCall?.body).toMatchObject({
      name: 'Morgan Faculty',
      email: 'morgan.faculty@example.com',
      employee_number: 'FAC-MORGAN-01',
      phone_number: '+1 555 444 5555',
      department_id: 'department-cse',
      subject_ids: ['subject-cs', 'subject-math'],
    })
    expect(createCall?.body?.password).toBe('Secure-faculty-test-password-2026!')
  })

  it('edits profile and subjects and confirms deactivation before reactivation', async () => {
    const api = installFacultyApi(1)
    vi.stubGlobal('fetch', api.fetchMock)
    const confirmMock = vi.fn().mockReturnValue(false)
    vi.stubGlobal('confirm', confirmMock)
    const user = userEvent.setup()
    renderAdmin()
    await signInAdmin(user)
    const region = screen.getByRole('region', { name: 'Faculty Management' })
    let facultyRow = await within(region).findByRole('row', { name: /Faculty 001/ })

    await user.click(within(facultyRow).getByRole('button', { name: 'Edit faculty Faculty 001' }))
    const nameInput = within(region).getByLabelText('Faculty name')
    await user.clear(nameInput)
    await user.type(nameInput, 'Morgan Updated')
    const emailInput = within(region).getByLabelText('Email address')
    await user.clear(emailInput)
    await user.type(emailInput, 'morgan.updated@example.com')
    const employeeInput = within(region).getByLabelText('Employee ID')
    await user.clear(employeeInput)
    await user.type(employeeInput, 'FAC-UPDATED')
    const phoneInput = within(region).getByLabelText('Phone number Optional')
    await user.clear(phoneInput)
    await user.type(phoneInput, '+1 555 000 1111')
    await user.click(within(region).getByRole('checkbox', { name: /CS101.*Programming/ }))
    await user.click(within(region).getByRole('checkbox', { name: /MA201.*Discrete Mathematics/ }))
    await user.click(within(region).getByRole('button', { name: 'Save changes' }))
    expect(await within(region).findByText('Faculty profile updated.')).toBeInTheDocument()
    facultyRow = await within(region).findByRole('row', { name: /Morgan Updated/ })

    const updateCall = api.calls.find((call) => call.url === '/admin/faculty/faculty-001' && call.method === 'PATCH')
    expect(updateCall?.body).toMatchObject({
      name: 'Morgan Updated',
      email: 'morgan.updated@example.com',
      employee_number: 'FAC-UPDATED',
      phone_number: '+1 555 000 1111',
      subject_ids: ['subject-math'],
    })

    const patchesBeforeDecline = api.calls.filter((call) => call.url === '/admin/faculty/faculty-001' && call.method === 'PATCH').length
    await user.click(within(facultyRow).getByRole('button', { name: 'Deactivate' }))
    expect(confirmMock).toHaveBeenCalledOnce()
    expect(api.calls.filter((call) => call.url === '/admin/faculty/faculty-001' && call.method === 'PATCH'))
      .toHaveLength(patchesBeforeDecline)

    confirmMock.mockReturnValue(true)
    await user.click(within(facultyRow).getByRole('button', { name: 'Deactivate' }))
    expect(await within(region).findByText('Faculty account deactivated.')).toBeInTheDocument()
    facultyRow = await within(region).findByRole('row', { name: /Morgan Updated/ })
    expect(within(facultyRow).getByText('Inactive')).toBeInTheDocument()
    await user.click(within(facultyRow).getByRole('button', { name: 'Activate' }))
    expect(await within(region).findByText('Faculty account activated.')).toBeInTheDocument()
    expect(within(await within(region).findByRole('row', { name: /Morgan Updated/ })).getByText('Active'))
      .toBeInTheDocument()
  })

  it('displays backend duplicate and assignment errors', async () => {
    const api = installFacultyApi(1)
    api.state.rejectCreate = true
    api.state.rejectStatusChange = true
    vi.stubGlobal('fetch', api.fetchMock)
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true))
    const user = userEvent.setup()
    renderAdmin()
    await signInAdmin(user)
    const region = screen.getByRole('region', { name: 'Faculty Management' })

    await user.click(within(region).getByRole('button', { name: 'Add faculty' }))
    await fillFacultyForm(user, region)
    await user.click(within(region).getByRole('button', { name: 'Create faculty' }))
    expect(await within(region).findByRole('alert')).toHaveTextContent('Email or employee ID is already in use')

    const facultyRow = await within(region).findByRole('row', { name: /Faculty 001/ })
    await user.click(within(facultyRow).getByRole('button', { name: 'Deactivate' }))
    expect(await within(region).findByRole('alert')).toHaveTextContent('A timetable entry prevents removing this subject assignment')
    expect(within(facultyRow).getByText('Active')).toBeInTheDocument()
  })

  it('shows a directory loading error without inserting placeholder records', async () => {
    const api = installFacultyApi(0, { rejectList: true })
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderAdmin()
    await signInAdmin(user)
    const region = screen.getByRole('region', { name: 'Faculty Management' })
    expect(await within(region).findByRole('alert')).toHaveTextContent('Faculty directory is unavailable')
    expect(within(region).queryByText('Faculty 001')).not.toBeInTheDocument()
    expect(within(region).queryByText('No faculty records found.')).not.toBeInTheDocument()
  })
})
