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
