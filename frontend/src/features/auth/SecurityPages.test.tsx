import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom'
import { AuthProvider } from './AuthContext'
import { LoginPage } from './LoginPage'
import { MobileVerificationPage, PasswordChangePage, PasswordResetConfirmPage, PasswordResetRequestPage } from './SecurityPages'

function response(data: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => data } as Response
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/') })

describe('password security pages', () => {
  it('shows that mock verification delivery is simulated and sends the authenticated request', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname
      if (path === '/auth/login') return Promise.resolve(response({ access_token: 'session-token', token_type: 'bearer', expires_in: 1800 }))
      if (path === '/auth/me') return Promise.resolve(response({
        id: 'student-1', email: 'student@college.edu', role: 'student', is_active: true,
        must_change_password: false, created_at: '2026-01-01T00:00:00Z',
      }))
      if (path === '/auth/mobile/status') return Promise.resolve(response({ mobile_number: null, verified: false }))
      if (path === '/auth/mobile/verification/request') return Promise.resolve(response({
        detail: 'If the number is available, a verification code will be sent.', delivery_mode: 'mock',
      }, 202))
      return Promise.resolve(response({ detail: 'Unexpected request' }, 404))
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    render(<MemoryRouter initialEntries={['/login']}><AuthProvider><Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/student" element={<Link to="/verify-mobile">Verify mobile</Link>} />
      <Route path="/verify-mobile" element={<MobileVerificationPage />} />
    </Routes></AuthProvider></MemoryRouter>)

    await user.click(screen.getByRole('button', { name: 'Gmail + password' }))
    await user.type(screen.getByLabelText('Gmail or college email'), 'student@college.edu')
    await user.type(screen.getByLabelText('Password'), 'College-password-2026!')
    await user.click(screen.getByRole('button', { name: /Continue to campus/ }))
    await user.click(await screen.findByRole('link', { name: 'Verify mobile' }))
    await user.type(await screen.findByLabelText('Mobile number'), '+14155550123')
    await user.type(screen.getByLabelText('Current password'), 'College-password-2026!')
    await user.click(screen.getByRole('button', { name: 'Send verification OTP' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Mock SMS mode is active: no real text is sent')
    const requestCall = fetchMock.mock.calls.find(([url]) => new URL(String(url)).pathname === '/auth/mobile/verification/request')
    expect(JSON.parse(requestCall?.[1]?.body as string)).toEqual({
      mobile_number: '+14155550123', current_password: 'College-password-2026!',
    })
    expect(new Headers(requestCall?.[1]?.headers).get('Authorization')).toBe('Bearer session-token')
  })

  it('explains verification request cooldown instead of showing a generic failure', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname
      if (path === '/auth/login') return Promise.resolve(response({ access_token: 'session-token', token_type: 'bearer', expires_in: 1800 }))
      if (path === '/auth/me') return Promise.resolve(response({
        id: 'student-1', email: 'student@college.edu', role: 'student', is_active: true,
        must_change_password: false, created_at: '2026-01-01T00:00:00Z',
      }))
      if (path === '/auth/mobile/status') return Promise.resolve(response({ mobile_number: null, verified: false }))
      if (path === '/auth/mobile/verification/request') return Promise.resolve(response({ detail: 'Too many requests. Please try again shortly.' }, 429))
      return Promise.resolve(response({ detail: 'Unexpected request' }, 404))
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    render(<MemoryRouter initialEntries={['/login']}><AuthProvider><Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/student" element={<Link to="/verify-mobile">Verify mobile</Link>} />
      <Route path="/verify-mobile" element={<MobileVerificationPage />} />
    </Routes></AuthProvider></MemoryRouter>)

    await user.click(screen.getByRole('button', { name: 'Gmail + password' }))
    await user.type(screen.getByLabelText('Gmail or college email'), 'student@college.edu')
    await user.type(screen.getByLabelText('Password'), 'College-password-2026!')
    await user.click(screen.getByRole('button', { name: /Continue to campus/ }))
    await user.click(await screen.findByRole('link', { name: 'Verify mobile' }))
    await user.type(await screen.findByLabelText('Mobile number'), '+14155550123')
    await user.type(screen.getByLabelText('Current password'), 'College-password-2026!')
    await user.click(screen.getByRole('button', { name: 'Send verification OTP' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Too many verification requests. Please wait before requesting another code.')
  })

  it('routes first-login users through password change and accepts only the replacement session', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, _options?: RequestInit) => {
      const path = new URL(String(input)).pathname
      if (path === '/auth/login') return Promise.resolve(response({ access_token: 'temporary-token', token_type: 'bearer', expires_in: 1800 }))
      if (path === '/auth/change-password') return Promise.resolve(response({ access_token: 'replacement-token', token_type: 'bearer', expires_in: 1800 }))
      if (path === '/auth/me') {
        const changed = fetchMock.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/auth/change-password').length > 0
        return Promise.resolve(response({
          id: 'student-1', email: 'student@college.edu', role: 'student', is_active: true,
          must_change_password: !changed, created_at: '2026-01-01T00:00:00Z',
        }))
      }
      return Promise.resolve(response({ detail: 'Unexpected request' }, 404))
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    render(<MemoryRouter initialEntries={['/login']}><AuthProvider><Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/change-password" element={<PasswordChangePage />} />
      <Route path="/student" element={<h1>Student workspace ready</h1>} />
    </Routes></AuthProvider></MemoryRouter>)

    await user.click(screen.getByRole('button', { name: 'Gmail + password' }))
    await user.type(screen.getByLabelText('Gmail or college email'), 'student@college.edu')
    await user.type(screen.getByLabelText('Password'), 'Temporary-password-2026!')
    await user.click(screen.getByRole('button', { name: /Continue to campus/ }))
    expect(await screen.findByRole('heading', { name: /Choose your private password/ })).toBeInTheDocument()
    await user.type(screen.getByLabelText('Current password'), 'Temporary-password-2026!')
    await user.type(screen.getByLabelText('New password'), 'Changed-student-password-2027!')
    await user.type(screen.getByLabelText('Confirm new password'), 'Changed-student-password-2027!')
    await user.click(screen.getByRole('button', { name: 'Update password' }))
    expect(await screen.findByRole('heading', { name: 'Student workspace ready' })).toBeInTheDocument()
    const changeCall = fetchMock.mock.calls.find(([url]) => new URL(String(url)).pathname === '/auth/change-password')
    expect(JSON.parse(changeCall?.[1]?.body as string)).toEqual({
      current_password: 'Temporary-password-2026!',
      new_password: 'Changed-student-password-2027!',
    })
    expect(new Headers(changeCall?.[1]?.headers).get('Authorization')).toBe('Bearer temporary-token')
    const refreshedCall = fetchMock.mock.calls.at(-1)
    expect(new Headers(refreshedCall?.[1]?.headers).get('Authorization')).toBe('Bearer replacement-token')
    expect(window.localStorage.length).toBe(0)
  })

  it('shows a generic reset confirmation and a retryable error', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ detail: 'Service temporarily unavailable' }, 503))
      .mockResolvedValueOnce(response({ detail: 'If the account is eligible, password reset instructions will be sent.' }, 202))
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    render(<MemoryRouter><PasswordResetRequestPage /></MemoryRouter>)
    await user.type(screen.getByLabelText('Campus email'), 'person@college.edu')
    await user.click(screen.getByRole('button', { name: 'Request reset link' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Service temporarily unavailable')
    await user.click(screen.getByRole('button', { name: 'Request reset link' }))
    expect(await screen.findByRole('status')).toHaveTextContent('If the account is eligible')
    expect(JSON.parse(fetchMock.mock.calls[1][1].body as string)).toEqual({ email: 'person@college.edu' })
  })

  it('reads the reset token from the URL fragment and clears it before submitting', async () => {
    window.history.replaceState(null, '', '/reset-password/confirm#token=opaque-reset-token-for-test-123456')
    const fetchMock = vi.fn().mockResolvedValue(response({ detail: 'Password updated. Sign in with your new password.' }))
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    render(<MemoryRouter><PasswordResetConfirmPage /></MemoryRouter>)
    await user.type(await screen.findByLabelText('New password'), 'Updated-account-password-2027!')
    await user.type(screen.getByLabelText('Confirm new password'), 'Updated-account-password-2027!')
    expect(window.location.hash).toBe('')
    await user.click(screen.getByRole('button', { name: 'Update password' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Sign in with your new password')
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toMatchObject({ token: 'opaque-reset-token-for-test-123456' })
  })
})
