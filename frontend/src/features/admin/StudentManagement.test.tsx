import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import type { AdminStudent } from '../../api/types'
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

function makeStudent(index: number): AdminStudent {
  const studentNumber = String(index).padStart(3, '0')
  return {
    user_id: `student-${studentNumber}`,
    name: `Student ${studentNumber}`,
    email: `student${studentNumber}@college.edu`,
    hall_ticket_number: `HT-${studentNumber}`,
    phone_number: `+1 555 123 ${studentNumber}`,
    department_id: 'department-cse',
    department_code: 'CSE',
    department_name: 'Computer Science',
    semester_id: 'semester-one',
    semester_number: 1,
    academic_year: '2026-2027',
    admission_year: 2026,
    is_active: true,
    must_change_password: false,
    created_at: '2026-01-01T00:00:00Z',
  }
}

function installStudentApi(studentCount = 11) {
  const state = {
    students: Array.from({ length: studentCount }, (_, index) => makeStudent(index + 1)),
    rejectCreate: false,
    rejectStatusChange: false,
  }
  const calls: ApiCall[] = []
  const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    const url = new URL(String(input))
    const method = options?.method || 'GET'
    const body = typeof options?.body === 'string'
      ? JSON.parse(options.body) as Record<string, unknown>
      : undefined
    calls.push({
      url: `${url.pathname}${url.search}`,
      method,
      authorization: new Headers(options?.headers).get('Authorization'),
      body,
    })

    if (url.pathname === '/auth/login' && method === 'POST') {
      return jsonResponse({ access_token: 'student-test-token', token_type: 'bearer', expires_in: 1800 })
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
    if (url.pathname === '/admin/faculty') {
      return jsonResponse({ items: [], page: 1, page_size: 10, total: 0 })
    }
    if (url.pathname === '/admin/departments') {
      return jsonResponse([{ id: 'department-cse', code: 'CSE', name: 'Computer Science' }])
    }
    if (url.pathname === '/admin/semesters') {
      return jsonResponse([{
        id: 'semester-one', academic_year: '2026-2027', number: 1, starts_on: null, ends_on: null,
      }])
    }
    if (url.pathname === '/admin/subjects') return jsonResponse([])

    if (url.pathname === '/admin/students' && method === 'GET') {
      const search = (url.searchParams.get('search') || '').toLocaleLowerCase()
      const matchingStudents = state.students.filter((student) => [
        student.name,
        student.email,
        student.hall_ticket_number,
        student.phone_number,
      ].some((value) => value?.toLocaleLowerCase().includes(search)))
      const page = Number(url.searchParams.get('page') || 1)
      const pageSize = Number(url.searchParams.get('page_size') || 10)
      const start = (page - 1) * pageSize
      return jsonResponse({
        items: matchingStudents.slice(start, start + pageSize),
        page,
        page_size: pageSize,
        total: matchingStudents.length,
      })
    }
    if (url.pathname === '/admin/students' && method === 'POST' && body) {
      if (state.rejectCreate) {
        return jsonResponse({ detail: 'Email or hall ticket number is already in use' }, 409)
      }
      const departmentId = String(body.department_id)
      const semesterId = String(body.semester_id)
      const student: AdminStudent = {
        user_id: 'student-created',
        name: String(body.name),
        email: String(body.email),
        hall_ticket_number: String(body.hall_ticket_number),
        phone_number: body.phone_number ? String(body.phone_number) : null,
        department_id: departmentId,
        department_code: 'CSE',
        department_name: 'Computer Science',
        semester_id: semesterId,
        semester_number: 1,
        academic_year: '2026-2027',
        admission_year: Number(body.admission_year),
        is_active: true,
        must_change_password: true,
        created_at: '2026-01-01T00:00:00Z',
      }
      state.students.unshift(student)
      return jsonResponse(student, 201)
    }

    const studentPath = url.pathname.match(/^\/admin\/students\/([^/]+)$/)
    if (studentPath && method === 'PATCH' && body) {
      if (state.rejectStatusChange) {
        return jsonResponse({ detail: 'Student account could not be updated' }, 409)
      }
      const student = state.students.find((item) => item.user_id === studentPath[1])
      if (!student) return jsonResponse({ detail: 'Student not found' }, 404)
      Object.assign(student, body)
      return jsonResponse(student)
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
  expect(await screen.findByRole('heading', { name: 'Student Management' })).toBeInTheDocument()
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('administrator student management', () => {
  it('loads authenticated records with search and server pagination', async () => {
    const api = installStudentApi()
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderAdmin()
    await signInAdmin(user)

    expect(await screen.findByText('Student 001')).toBeInTheDocument()
    expect(screen.getByText('Page 1 of 2')).toBeInTheDocument()
    const initialListCall = api.calls.find((call) => call.url.startsWith('/admin/students?'))
    expect(initialListCall?.url).toContain('page=1')
    expect(initialListCall?.authorization).toBe('Bearer student-test-token')

    await user.click(screen.getByRole('button', { name: 'Next page' }))
    expect(await screen.findByText('Student 011')).toBeInTheDocument()
    expect(screen.getByText('Page 2 of 2')).toBeInTheDocument()

    await user.type(screen.getByLabelText('Search students'), 'HT-006')
    await user.click(within(screen.getByRole('region', { name: 'Student Management' }))
      .getByRole('button', { name: 'Search' }))
    expect(await screen.findByText('Student 006')).toBeInTheDocument()
    expect(screen.queryByText('Student 001')).not.toBeInTheDocument()
    expect(api.calls.some((call) => call.url.includes('search=HT-006'))).toBe(true)
  })

  it('validates, creates, edits, and confirms account activation changes', async () => {
    const api = installStudentApi(1)
    vi.stubGlobal('fetch', api.fetchMock)
    const confirmMock = vi.fn().mockReturnValue(false)
    vi.stubGlobal('confirm', confirmMock)
    const user = userEvent.setup()
    renderAdmin()
    await signInAdmin(user)

    await user.click(screen.getByRole('button', { name: 'Add student' }))
    const studentSection = screen.getByRole('region', { name: 'Student Management' })
    await user.click(screen.getByRole('button', { name: 'Create student' }))
    expect(api.calls.some((call) => call.url === '/admin/students' && call.method === 'POST')).toBe(false)

    await user.type(screen.getByLabelText('Student name'), 'Taylor Student')
    await user.type(screen.getByLabelText('Email address'), 'taylor@example.com')
    await user.type(screen.getByLabelText('Initial password'), 'Secure-test-student-password-2026!')
    await user.type(screen.getByLabelText('Hall ticket number'), 'HT-TAYLOR')
    await user.type(screen.getByLabelText('Phone number Optional'), '+1 555 111 2222')
    await user.selectOptions(within(studentSection).getByLabelText('Department'), 'department-cse')
    await user.selectOptions(within(studentSection).getByLabelText('Semester'), 'semester-one')
    await user.clear(screen.getByLabelText('Admission year'))
    await user.type(screen.getByLabelText('Admission year'), '2026')
    await user.click(screen.getByRole('button', { name: 'Create student' }))
    expect(await screen.findByText('Student account created.')).toBeInTheDocument()
    expect(await screen.findByText('Taylor Student')).toBeInTheDocument()
    const createCall = api.calls.find((call) => call.url === '/admin/students' && call.method === 'POST')
    expect(createCall?.authorization).toBe('Bearer student-test-token')
    expect(createCall?.body).toMatchObject({
      name: 'Taylor Student',
      email: 'taylor@example.com',
      hall_ticket_number: 'HT-TAYLOR',
      department_id: 'department-cse',
      semester_id: 'semester-one',
      admission_year: 2026,
    })
    expect(createCall?.body?.password).toBe('Secure-test-student-password-2026!')

    let studentRow = screen.getByRole('row', { name: /Taylor Student/ })
    await user.click(within(studentRow).getByRole('button', { name: 'Edit student Taylor Student' }))
    const nameInput = screen.getByLabelText('Student name')
    await user.clear(nameInput)
    await user.type(nameInput, 'Taylor Updated')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('Student profile updated.')).toBeInTheDocument()
    studentRow = screen.getByRole('row', { name: /Taylor Updated/ })

    const patchesBeforeDecline = api.calls.filter((call) => call.url === '/admin/students/student-created' && call.method === 'PATCH').length
    await user.click(within(studentRow).getByRole('button', { name: 'Deactivate' }))
    expect(confirmMock).toHaveBeenCalledOnce()
    expect(api.calls.filter((call) => call.url === '/admin/students/student-created' && call.method === 'PATCH'))
      .toHaveLength(patchesBeforeDecline)
    confirmMock.mockReturnValue(true)
    await user.click(within(studentRow).getByRole('button', { name: 'Deactivate' }))
    expect(await screen.findByText('Student account deactivated.')).toBeInTheDocument()
    studentRow = screen.getByRole('row', { name: /Taylor Updated/ })
    expect(within(studentRow).getByText('Inactive')).toBeInTheDocument()
    await user.click(within(studentRow).getByRole('button', { name: 'Activate' }))
    expect(await screen.findByText('Student account activated.')).toBeInTheDocument()
    expect(within(screen.getByRole('row', { name: /Taylor Updated/ })).getByText('Active'))
      .toBeInTheDocument()
  })

  it('shows API errors when a student account update is rejected', async () => {
    const api = installStudentApi(1)
    api.state.rejectStatusChange = true
    vi.stubGlobal('fetch', api.fetchMock)
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true))
    const user = userEvent.setup()
    renderAdmin()
    await signInAdmin(user)

    const studentRow = await screen.findByRole('row', { name: /Student 001/ })
    await user.click(within(studentRow).getByRole('button', { name: 'Deactivate' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Student account could not be updated')
    expect(within(screen.getByRole('row', { name: /Student 001/ })).getByText('Active'))
      .toBeInTheDocument()
  })
})
