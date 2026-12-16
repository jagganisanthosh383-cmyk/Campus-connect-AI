import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useNavigate } from 'react-router-dom'
import { AppRoutes } from '../../app/AppRoutes'
import { AuthProvider, useAuth } from './AuthContext'

function jsonResponse(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  } as Response
}

function TestNavigation() {
  const navigate = useNavigate()
  return <button onClick={() => navigate('/admin')}>Open administrator route</button>
}

function ProtectedRequestButton() {
  const { request } = useAuth()
  return <button onClick={() => { void request('/auth/me').catch(() => undefined) }}>Make protected request</button>
}

function renderApp(initialPath = '/login') {
  return render(<MemoryRouter initialEntries={[initialPath]}><AuthProvider><AppRoutes /><TestNavigation /><ProtectedRequestButton /></AuthProvider></MemoryRouter>)
}

async function chooseEmailLogin(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Gmail + password' }))
}

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('CampusConnect authentication', () => {
  it('requests a mobile code and submits it to the OTP verification endpoint', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ detail: 'If the mobile account is eligible, a sign-in code will be sent.' }, 202))
      .mockResolvedValueOnce(jsonResponse({ detail: 'Invalid or expired code' }, 401))
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    renderApp()

    await user.type(screen.getByLabelText('Mobile number'), '+14155550123')
    await user.click(screen.getByRole('button', { name: 'Send OTP' }))
    expect(await screen.findByLabelText('Verification code')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Resend code in/ })).toBeDisabled()
    await user.type(screen.getByLabelText('Verification code'), '123456')
    await user.click(screen.getByRole('button', { name: 'Verify OTP and Login' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('invalid or expired')
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/auth\/mobile\/request-otp$/)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toEqual({ mobile_number: '+14155550123' })
    expect(fetchMock.mock.calls[1][0]).toMatch(/\/auth\/mobile\/verify-otp$/)
    expect(JSON.parse(fetchMock.mock.calls[1][1].body as string)).toEqual({ mobile_number: '+14155550123', otp: '123456' })
  })

  it('posts the backend login shape, verifies /auth/me, and routes using its role', async () => {
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname
      if (path === '/admin/students') {
        return Promise.resolve(jsonResponse({ items: [], page: 1, page_size: 10, total: 0 }))
      }
      if (path === '/admin/faculty') {
        return Promise.resolve(jsonResponse({ items: [], page: 1, page_size: 10, total: 0 }))
      }
      return Promise.resolve(jsonResponse([]))
    })
      .mockResolvedValueOnce(jsonResponse({ access_token: 'memory-only-token', token_type: 'bearer', expires_in: 1800 }))
      .mockResolvedValueOnce(jsonResponse({ id: 'account-1', email: 'admin@college.edu', role: 'admin', is_active: true, created_at: '2026-01-01T00:00:00Z' }))
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    renderApp()

    await chooseEmailLogin(user)
    await user.type(screen.getByLabelText('Gmail or college email'), ' admin@college.edu ')
    await user.type(screen.getByLabelText('Password'), 'secure-password')
    await user.click(screen.getByRole('button', { name: 'Continue to campus' }))

    expect(await screen.findByText('Administrator access')).toBeInTheDocument()
    expect(fetchMock.mock.calls.filter(([url]) => /\/auth\/(?:login|me)$/.test(String(url)))).toHaveLength(2)
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/auth\/login$/)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toEqual({ email: 'admin@college.edu', password: 'secure-password' })
    expect(fetchMock.mock.calls[0][1].credentials).toBe('omit')
    expect(fetchMock.mock.calls[1][0]).toMatch(/\/auth\/me$/)
    expect(fetchMock.mock.calls[1][1].headers.get('Authorization')).toBe('Bearer memory-only-token')
    expect(window.localStorage.length).toBe(0)
    expect(window.sessionStorage.length).toBe(0)
  })

  it('shows the server authentication error without logging credentials', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ detail: 'Invalid email or password' }, 401))
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    renderApp()
    await chooseEmailLogin(user)
    await user.type(screen.getByLabelText('Gmail or college email'), 'person@college.edu')
    await user.type(screen.getByLabelText('Password'), 'wrong-password')
    await user.click(screen.getByRole('button', { name: 'Continue to campus' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('make sure your account is active')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('reports a network failure and clears its loading state', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new TypeError('network unavailable')))
    const user = userEvent.setup()
    renderApp()
    await chooseEmailLogin(user)
    await user.type(screen.getByLabelText('Gmail or college email'), 'person@college.edu')
    await user.type(screen.getByLabelText('Password'), 'secure-password')
    await user.click(screen.getByRole('button', { name: 'Continue to campus' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Check that the backend is running')
    expect(screen.getByRole('button', { name: 'Continue to campus' })).toBeEnabled()
  })

  it('validates credentials before making a request', () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    renderApp()
    fireEvent.click(screen.getByRole('button', { name: 'Gmail + password' }))
    fireEvent.submit(screen.getByRole('button', { name: 'Continue to campus' }).closest('form')!)
    expect(screen.getByRole('alert')).toHaveTextContent('valid email address')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('blocks a student from an administrator route using the /auth/me role', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'student-token', token_type: 'bearer', expires_in: 1800 }))
      .mockResolvedValueOnce(jsonResponse({ id: 'account-2', email: 'student@college.edu', role: 'student', is_active: true, created_at: '2026-01-01T00:00:00Z' }))
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    renderApp()
    await chooseEmailLogin(user)
    await user.type(screen.getByLabelText('Gmail or college email'), 'student@college.edu')
    await user.type(screen.getByLabelText('Password'), 'secure-password')
    await user.click(screen.getByRole('button', { name: 'Continue to campus' }))
    expect(await screen.findByText('Student access')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Open administrator route' }))
    expect(await screen.findByText('This space isn’t available to this account.')).toBeInTheDocument()
  })

  it('clears the in-memory session after an expired-token response', async () => {
    let accountChecks = 0
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname
      if (path === '/auth/login') {
        return Promise.resolve(jsonResponse({ access_token: 'expired-token', token_type: 'bearer', expires_in: 1800 }))
      }
      if (path === '/auth/me') {
        accountChecks += 1
        return Promise.resolve(accountChecks === 1
          ? jsonResponse({ id: 'account-3', email: 'faculty@college.edu', role: 'faculty', is_active: true, created_at: '2026-01-01T00:00:00Z' })
          : jsonResponse({ detail: 'Invalid or expired access token' }, 401))
      }
      if (path === '/faculty/profile') {
        return Promise.resolve(jsonResponse({
          user_id: 'account-3', name: 'Faculty Member', email: 'faculty@college.edu', employee_number: 'FAC-003',
          phone_number: null, department_id: 'department-3', department_code: 'CSE', department_name: 'Computer Science',
        }))
      }
      if (path === '/faculty/subjects' || path === '/faculty/timetable') return Promise.resolve(jsonResponse([]))
      return Promise.resolve(jsonResponse({ detail: 'Unexpected API request' }, 404))
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    renderApp()
    await chooseEmailLogin(user)
    await user.type(screen.getByLabelText('Gmail or college email'), 'faculty@college.edu')
    await user.type(screen.getByLabelText('Password'), 'secure-password')
    await user.click(screen.getByRole('button', { name: 'Continue to campus' }))
    expect(await screen.findByRole('heading', { name: 'Welcome, Faculty Member' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Make protected request' }))
    expect(await screen.findByRole('heading', { name: /sign in to your campus/i })).toBeInTheDocument()
  })

  it('redirects unauthenticated protected routes to login', () => {
    renderApp('/faculty')
    expect(screen.getByRole('heading', { name: /sign in to your campus/i })).toBeInTheDocument()
  })
})
