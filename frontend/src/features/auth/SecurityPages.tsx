import { useEffect, useState, type FormEvent } from 'react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { ApiError, apiRequest } from '../../api/client'
import { useAuth } from './AuthContext'

const passwordGuidance = 'Use 12–128 characters and at least three of lowercase, uppercase, numbers, and symbols.'

export function PasswordChangePage() {
  const { user, changePassword } = useAuth()
  const navigate = useNavigate()
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  if (!user) return <Navigate to="/login" replace />
  if (!user.must_change_password) return <Navigate to={`/${user.role}`} replace />

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    if (newPassword !== confirmation) { setError('The new passwords do not match.'); return }
    setBusy(true)
    try {
      const account = await changePassword(currentPassword, newPassword)
      navigate(`/${account.role}`, { replace: true })
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Password could not be changed. Please try again.')
    } finally { setBusy(false) }
  }

  return <main className="login-layout security-layout"><section className="login-panel security-panel">
    <div className="login-content"><div className="login-heading"><span className="login-overline">ACCOUNT SECURITY</span>
      <h2>Choose your<br /><span>private password.</span></h2>
      <p>Your administrator provided a temporary password. Change it before continuing.</p>
    </div>
    <form className="login-form" onSubmit={submit}>
      <div className="field-group"><label htmlFor="current-password">Current password</label><input id="current-password" type="password" autoComplete="current-password" minLength={1} maxLength={1024} required value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} /></div>
      <div className="field-group"><label htmlFor="new-password">New password</label><input id="new-password" type="password" autoComplete="new-password" minLength={12} maxLength={128} aria-describedby="password-guidance" required value={newPassword} onChange={event => setNewPassword(event.target.value)} /><small id="password-guidance">{passwordGuidance}</small></div>
      <div className="field-group"><label htmlFor="confirm-password">Confirm new password</label><input id="confirm-password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required value={confirmation} onChange={event => setConfirmation(event.target.value)} /></div>
      {error && <div className="form-error" role="alert">{error}</div>}
      <button className="button button-primary sign-in-button" disabled={busy}>{busy ? 'Updating password…' : 'Update password'}</button>
    </form></div>
  </section></main>
}

export function MobileVerificationPage() {
  const { request } = useAuth()
  const [mobileNumber, setMobileNumber] = useState('')
  const [currentPassword, setCurrentPassword] = useState('')
  const [otp, setOtp] = useState('')
  const [requested, setRequested] = useState(false)
  const [resendSeconds, setResendSeconds] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [verified, setVerified] = useState(false)

  useEffect(() => {
    let current = true
    request<{ mobile_number: string | null; verified: boolean }>('/auth/mobile/status')
      .then((status) => {
        if (!current) return
        setMobileNumber(status.mobile_number ?? '')
        setVerified(status.verified)
      })
      .catch(() => { if (current) setError('Mobile verification status could not be loaded.') })
    return () => { current = false }
  }, [request])

  useEffect(() => {
    if (resendSeconds <= 0) return
    const timer = window.setTimeout(() => setResendSeconds((seconds) => Math.max(0, seconds - 1)), 1000)
    return () => window.clearTimeout(timer)
  }, [resendSeconds])

  async function sendCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setMessage('')
    const normalized = mobileNumber.trim().replace(/[\s().-]/g, '')
    if (!/^\+[1-9]\d{7,14}$/.test(normalized)) {
      setError('Enter a mobile number with country code, such as +919876543210.')
      return
    }
    setBusy(true)
    try {
      const response = await request<{ detail: string; delivery_mode?: 'mock' | 'sms' }>('/auth/mobile/verification/request', {
        method: 'POST', body: JSON.stringify({ mobile_number: normalized, current_password: currentPassword }),
      })
      setMobileNumber(normalized)
      setRequested(true)
      setResendSeconds(62)
      setMessage(response.delivery_mode === 'mock'
        ? `${response.detail} Mock SMS mode is active: no real text is sent. Eligible requests are captured only in this backend development/test process.`
        : response.detail)
    } catch (cause) {
      setError(cause instanceof ApiError && cause.status === 409
        ? 'That mobile number is already linked to another account.'
        : cause instanceof ApiError && cause.status === 400
          ? 'The current password is incorrect.'
          : cause instanceof ApiError && cause.status === 429
            ? 'Too many verification requests. Please wait before requesting another code.'
            : cause instanceof ApiError && cause.status === 401
              ? 'Your session has expired. Sign in again and retry.'
              : cause instanceof ApiError && cause.status === 403
                ? 'Change your initial password before verifying a mobile number.'
          : 'A verification code could not be requested. Check the details and try again.')
    } finally { setBusy(false) }
  }

  async function verifyCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setMessage('')
    if (!/^\d{6}$/.test(otp)) { setError('Enter the six-digit code.'); return }
    setBusy(true)
    try {
      const response = await request<{ detail: string }>('/auth/mobile/verification/confirm', {
        method: 'POST', body: JSON.stringify({ mobile_number: mobileNumber, otp }),
      })
      setVerified(true)
      setRequested(false)
      setOtp('')
      setMessage(response.detail)
    } catch (cause) {
      setError(cause instanceof ApiError && cause.status === 409
        ? 'That mobile number is already linked to another account.'
        : cause instanceof ApiError && cause.status === 429
          ? 'Too many verification attempts. Please wait before trying again.'
          : 'That code is invalid or expired. Request a new code and try again.')
    } finally { setBusy(false) }
  }

  return <main className="login-layout security-layout"><section className="login-panel security-panel"><div className="login-content">
    <div className="login-heading"><span className="login-overline">ACCOUNT SECURITY</span><h2>Verify your<br /><span>mobile number.</span></h2>
      <p>Verify a number you control before using it to sign in. Your existing profile contact number is not automatically trusted.</p></div>
    {verified && !requested && <p className="mobile-verified-note" role="status">Your mobile number is verified for sign in.</p>}
    {!requested ? <form className="login-form" onSubmit={(event) => void sendCode(event)}>
      <div className="field-group"><label htmlFor="verify-mobile">Mobile number</label><input id="verify-mobile" autoComplete="tel" type="tel" inputMode="tel" maxLength={16} placeholder="+91 98765 43210" required value={mobileNumber} onChange={(event) => setMobileNumber(event.target.value)} /></div>
      <div className="field-group"><label htmlFor="mobile-current-password">Current password</label><input id="mobile-current-password" type="password" autoComplete="current-password" maxLength={1024} required value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} /><small>Confirm your password before adding or changing a mobile sign-in number.</small></div>
      {error && <p className="form-error" role="alert">{error}</p>}{message && <p role="status">{message}</p>}
      <button className="button button-primary sign-in-button" disabled={busy}>{busy ? 'Sending code…' : 'Send verification OTP'}</button>
    </form> : <form className="login-form" onSubmit={(event) => void verifyCode(event)}>
      <p className="mobile-otp-destination">Code sent to {mobileNumber}</p>
      <div className="field-group"><label htmlFor="mobile-verification-code">Verification code</label><input id="mobile-verification-code" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required value={otp} onChange={(event) => setOtp(event.target.value.replace(/\D/g, '').slice(0, 6))} /></div>
      {error && <p className="form-error" role="alert">{error}</p>}{message && <p role="status">{message}</p>}
      <button className="button button-primary sign-in-button" disabled={busy}>{busy ? 'Verifying…' : 'Verify mobile number'}</button>
      <button className="login-text-button mobile-resend" type="button" disabled={busy || resendSeconds > 0} onClick={(event) => event.currentTarget.form?.requestSubmit()}>
        {resendSeconds > 0 ? 'Resend code in ' + resendSeconds + 's' : 'Resend code'}
      </button>
      <button className="login-text-button mobile-resend" type="button" disabled={busy} onClick={() => { setRequested(false); setOtp(''); setResendSeconds(0); setError(''); setMessage('') }}>Change number</button>
    </form>}
    <p className="security-back"><Link to="/">Return to your workspace</Link></p>
  </div></section></main>
}

export function PasswordResetRequestPage() {
  const [email, setEmail] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(''); setMessage('')
    try {
      const result = await apiRequest<{ detail: string }>('/auth/password-reset/request', {
        method: 'POST', body: JSON.stringify({ email: email.trim() }),
      })
      setMessage(result.detail)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Request could not be completed. Please try again.')
    } finally { setBusy(false) }
  }

  return <main className="login-layout security-layout"><section className="login-panel security-panel"><div className="login-content">
    <div className="login-heading"><span className="login-overline">ACCOUNT RECOVERY</span><h2>Reset your<br /><span>password.</span></h2><p>We’ll send a single-use reset link when the account is eligible.</p></div>
    <form className="login-form" onSubmit={submit}>
      <div className="field-group"><label htmlFor="reset-email">Campus email</label><input id="reset-email" type="email" autoComplete="username" maxLength={320} required value={email} onChange={event => setEmail(event.target.value)} /></div>
      {message && <p role="status">{message}</p>}{error && <p className="form-error" role="alert">{error}</p>}
      <button className="button button-primary sign-in-button" disabled={busy}>{busy ? 'Sending…' : 'Request reset link'}</button>
    </form><p className="security-back"><Link to="/login">Return to sign in</Link></p>
  </div></section></main>
}

export function PasswordResetConfirmPage() {
  const [token, setToken] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const fragment = new URLSearchParams(window.location.hash.slice(1))
    const resetToken = fragment.get('token') ?? ''
    setToken(resetToken)
    if (resetToken) window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`)
    else setError('This reset link is missing its token. Request a new link.')
  }, [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(''); setMessage('')
    if (newPassword !== confirmation) { setError('The passwords do not match.'); setBusy(false); return }
    try {
      const result = await apiRequest<{ detail: string }>('/auth/password-reset/confirm', {
        method: 'POST', body: JSON.stringify({ token, new_password: newPassword }),
      })
      setMessage(result.detail); setToken('')
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Password reset could not be completed. Request a new link if needed.')
    } finally { setBusy(false) }
  }

  return <main className="login-layout security-layout"><section className="login-panel security-panel"><div className="login-content">
    <div className="login-heading"><span className="login-overline">ACCOUNT RECOVERY</span><h2>Set a new<br /><span>password.</span></h2><p>{passwordGuidance}</p></div>
    {token && <form className="login-form" onSubmit={submit}>
      <div className="field-group"><label htmlFor="reset-new-password">New password</label><input id="reset-new-password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required value={newPassword} onChange={event => setNewPassword(event.target.value)} /></div>
      <div className="field-group"><label htmlFor="reset-confirm-password">Confirm new password</label><input id="reset-confirm-password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required value={confirmation} onChange={event => setConfirmation(event.target.value)} /></div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button className="button button-primary sign-in-button" disabled={busy}>{busy ? 'Updating…' : 'Update password'}</button>
    </form>}
    {message && <p role="status">{message}</p>}
    {!token && error && <p className="form-error" role="alert">{error}</p>}
    <p className="security-back"><Link to="/login">Return to sign in</Link></p>
  </div></section></main>
}
