import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { AppRoutes } from '../../app/AppRoutes'
import { AuthProvider } from '../auth/AuthContext'

interface RequestRecord {
  path: string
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

function installApi() {
  const records = {
    departments: [{ id: 'department-1', code: 'CSE', name: 'Computer Science' }],
    semesters: [{
      id: 'semester-1', academic_year: '2026-2027', number: 1, starts_on: null, ends_on: null,
    }],
    subjects: [{
      id: 'subject-1',
      code: 'CS101',
      name: 'Computing Fundamentals',
      department_id: 'department-1',
      semester_id: 'semester-1',
      credits: 3,
    }],
  }
  const calls: RequestRecord[] = []
  let blockSubjectDelete = false
  const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    const path = new URL(String(input)).pathname
    const method = options?.method || 'GET'
    const body = typeof options?.body === 'string'
      ? JSON.parse(options.body) as Record<string, unknown>
      : undefined
    calls.push({
      path,
      method,
      authorization: new Headers(options?.headers).get('Authorization'),
      body,
    })

    if (path === '/auth/login' && method === 'POST') {
      return jsonResponse({ access_token: 'memory-only-token', token_type: 'bearer', expires_in: 1800 })
    }
    if (path === '/auth/me') {
      return jsonResponse({
        id: 'admin-1',
        email: 'admin@college.edu',
        role: 'admin',
        is_active: true,
        created_at: '2026-01-01T00:00:00Z',
      })
    }
    if (path === '/admin/audit-logs') return jsonResponse({ items: [], page: 1, page_size: 25, total: 0 })
    if (path === '/admin/users') return jsonResponse([])
    if (path === '/admin/enrollments') return jsonResponse([])
    if (path === '/admin/timetable') return jsonResponse([])
    if (path === '/admin/students') {
      return jsonResponse({ items: [], page: 1, page_size: 10, total: 0 })
    }
    if (path === '/admin/faculty') {
      return jsonResponse({ items: [], page: 1, page_size: 10, total: 0 })
    }
    if (method === 'GET' && path === '/admin/departments') return jsonResponse(records.departments)
    if (method === 'GET' && path === '/admin/semesters') return jsonResponse(records.semesters)
    if (method === 'GET' && path === '/admin/subjects') return jsonResponse(records.subjects)

    const departmentPath = path.match(/^\/admin\/departments(?:\/([^/]+))?$/)
    if (departmentPath && method === 'POST' && body) {
      const department = { id: `department-${records.departments.length + 1}`, ...body } as typeof records.departments[number]
      records.departments.push(department)
      return jsonResponse(department, 201)
    }
    if (departmentPath?.[1] && method === 'PATCH' && body) {
      const department = records.departments.find((item) => item.id === departmentPath[1])
      if (department) Object.assign(department, body)
      return jsonResponse(department)
    }
    if (departmentPath?.[1] && method === 'DELETE') {
      records.departments = records.departments.filter((item) => item.id !== departmentPath[1])
      return jsonResponse(undefined, 204)
    }

    const semesterPath = path.match(/^\/admin\/semesters(?:\/([^/]+))?$/)
    if (semesterPath && method === 'POST' && body) {
      const semester = { id: `semester-${records.semesters.length + 1}`, ...body } as typeof records.semesters[number]
      records.semesters.push(semester)
      return jsonResponse(semester, 201)
    }
    if (semesterPath?.[1] && method === 'PATCH' && body) {
      const semester = records.semesters.find((item) => item.id === semesterPath[1])
      if (semester) Object.assign(semester, body)
      return jsonResponse(semester)
    }
    if (semesterPath?.[1] && method === 'DELETE') {
      records.semesters = records.semesters.filter((item) => item.id !== semesterPath[1])
      return jsonResponse(undefined, 204)
    }

    const subjectPath = path.match(/^\/admin\/subjects(?:\/([^/]+))?$/)
    if (subjectPath && method === 'POST' && body) {
      const subject = { id: `subject-${records.subjects.length + 1}`, ...body } as typeof records.subjects[number]
      records.subjects.push(subject)
      return jsonResponse(subject, 201)
    }
    if (subjectPath?.[1] && method === 'PATCH' && body) {
      const subject = records.subjects.find((item) => item.id === subjectPath[1])
      if (subject) Object.assign(subject, body)
      return jsonResponse(subject)
    }
    if (subjectPath?.[1] && method === 'DELETE') {
      if (blockSubjectDelete) {
        return jsonResponse({ detail: 'Subject has dependent academic records and cannot be deleted' }, 409)
      }
      records.subjects = records.subjects.filter((item) => item.id !== subjectPath[1])
      return jsonResponse(undefined, 204)
    }
    return jsonResponse({ detail: 'Unexpected API request' }, 404)
  })

  return {
    calls,
    fetchMock,
    records,
    blockSubjectDelete: () => { blockSubjectDelete = true },
  }
}

function renderAdmin() {
  render(<MemoryRouter initialEntries={['/login']}><AuthProvider><AppRoutes /></AuthProvider></MemoryRouter>)
}

async function signIn(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Gmail + password' }))
  await user.type(screen.getByLabelText('Gmail or college email'), 'admin@college.edu')
  await user.type(screen.getByLabelText('Password'), 'correct-horse-battery')
  await user.click(screen.getByRole('button', { name: 'Continue to campus' }))
  expect(await screen.findByRole('heading', { name: 'Academic Management' })).toBeInTheDocument()
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('administrator academic management', () => {
  it('loads current records through authenticated APIs and displays subject relationships', async () => {
    const api = installApi()
    vi.stubGlobal('fetch', api.fetchMock)
    const user = userEvent.setup()
    renderAdmin()
    await signIn(user)

    const academic = screen.getByRole('region', { name: 'Academic Management' })
    expect(within(academic).getByText('CSE')).toBeInTheDocument()
    expect(within(academic).getByText(/Computer Science.*Semester 1.*2026-2027.*3 credits/)).toBeInTheDocument()
    for (const path of ['/admin/departments', '/admin/semesters', '/admin/subjects']) {
      expect(api.calls.some((call) => call.path === path && call.method === 'GET')).toBe(true)
      expect(api.calls.find((call) => call.path === path)?.authorization).toBe('Bearer memory-only-token')
    }
  })

  it('validates, creates, edits, and confirms deletion of records', async () => {
    const api = installApi()
    vi.stubGlobal('fetch', api.fetchMock)
    const confirmMock = vi.fn().mockReturnValue(false)
    vi.stubGlobal('confirm', confirmMock)
    const user = userEvent.setup()
    renderAdmin()
    await signIn(user)

    await user.click(screen.getByRole('button', { name: 'Add department' }))
    expect(api.calls.some((call) => call.path === '/admin/departments' && call.method === 'POST')).toBe(false)

    await user.type(screen.getByLabelText('Department code'), 'BIO')
    await user.type(screen.getByLabelText('Department name'), 'Biology')
    await user.click(screen.getByRole('button', { name: 'Add department' }))
    expect(await screen.findByText('Department added.')).toBeInTheDocument()
    expect(screen.getByText('Biology')).toBeInTheDocument()
    expect(api.calls.find((call) => call.path === '/admin/departments' && call.method === 'POST')?.body)
      .toEqual({ code: 'BIO', name: 'Biology' })

    await user.click(screen.getByRole('button', { name: 'Edit Semester 1 · 2026-2027' }))
    const academicYear = screen.getByLabelText('Academic year')
    await user.clear(academicYear)
    await user.type(academicYear, '2027-2028')
    await user.click(screen.getByRole('button', { name: 'Save semester' }))
    expect(await screen.findByText('Semester updated.')).toBeInTheDocument()
    expect(api.calls.find((call) => call.path === '/admin/semesters/semester-1' && call.method === 'PATCH')?.body)
      .toMatchObject({ academic_year: '2027-2028', number: 1 })

    await user.click(screen.getByRole('button', { name: 'Edit department Computer Science' }))
    const departmentName = screen.getByLabelText('Department name')
    await user.clear(departmentName)
    await user.type(departmentName, 'Computing')
    await user.click(screen.getByRole('button', { name: 'Save department' }))
    expect(await screen.findByText('Department updated.')).toBeInTheDocument()
    expect(screen.getByText('Computing')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Delete department Biology' }))
    expect(confirmMock).toHaveBeenCalledOnce()
    expect(api.calls.some((call) => call.path === '/admin/departments/department-2' && call.method === 'DELETE'))
      .toBe(false)
    confirmMock.mockReturnValue(true)
    await user.click(screen.getByRole('button', { name: 'Delete department Biology' }))
    expect(await screen.findByText('department Biology deleted.')).toBeInTheDocument()
    expect(screen.queryByText('Biology')).not.toBeInTheDocument()

    await user.type(screen.getByLabelText('Subject code'), 'CS102')
    await user.type(screen.getByLabelText('Subject name'), 'Data Structures')
    await user.selectOptions(screen.getByLabelText('Subject department'), 'department-1')
    await user.selectOptions(screen.getByLabelText('Subject semester'), 'semester-1')
    await user.clear(screen.getByLabelText('Subject credits'))
    await user.type(screen.getByLabelText('Subject credits'), '4')
    await user.click(screen.getByRole('button', { name: 'Add subject' }))
    expect(await screen.findByText('Subject added.')).toBeInTheDocument()
    expect(api.calls.find((call) => call.path === '/admin/subjects' && call.method === 'POST')?.body)
      .toEqual({
        code: 'CS102',
        name: 'Data Structures',
        department_id: 'department-1',
        semester_id: 'semester-1',
        credits: 4,
      })

    await user.click(screen.getByRole('button', { name: 'Edit subject CS102' }))
    const subjectName = screen.getByLabelText('Subject name')
    await user.clear(subjectName)
    await user.type(subjectName, 'Advanced Data Structures')
    await user.click(screen.getByRole('button', { name: 'Save subject' }))
    expect(await screen.findByText('Subject updated.')).toBeInTheDocument()
    expect(api.calls.find((call) => call.path === '/admin/subjects/subject-2' && call.method === 'PATCH')?.body)
      .toMatchObject({ name: 'Advanced Data Structures', department_id: 'department-1', semester_id: 'semester-1' })
  })

  it('reports server conflicts when academic records cannot be deleted', async () => {
    const api = installApi()
    api.blockSubjectDelete()
    vi.stubGlobal('fetch', api.fetchMock)
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true))
    const user = userEvent.setup()
    renderAdmin()
    await signIn(user)

    await user.click(screen.getByRole('button', { name: 'Delete subject CS101' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Subject has dependent academic records and cannot be deleted',
    )
    expect(within(screen.getByRole('region', { name: 'Subjects' })).getByText(/CS101.*Computing Fundamentals/)).toBeInTheDocument()
  })
})
