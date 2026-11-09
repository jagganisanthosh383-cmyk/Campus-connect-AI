import { useState, type FormEvent } from 'react'
import { ArrowRight, Eye, EyeOff, KeyRound, Mail, ShieldCheck } from 'lucide-react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { ApiError } from '../../api/client'
import type { UserRole } from '../../api/types'
import { useAuth } from './AuthContext'
import { CampusMark } from '../../app/pages'

function signInMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return 'We couldn’t sign you in. Check your email and password, and make sure your account is active.'
    if (error.status === 422) return 'Enter a valid email address and password.'
    if (error.status >= 500) return 'CampusConnect is temporarily unavailable. Please try again shortly.'
    return 'Sign in could not be completed. Please review your details and try again.'
  }
  if (error instanceof TypeError) return 'Unable to connect to CampusConnect. Check that the backend is running and try again.'
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.'
}

function destination(role: UserRole) { return `/${role}` }

export function LoginPage() {
  const { login } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setErrorMessage('')
    const normalizedEmail = email.trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      setErrorMessage('Enter a valid campus email address.')
      return
    }
    if (!password || password.length > 1024) {
      setErrorMessage('Enter your password to continue.')
      return
    }
    setIsSubmitting(true)
    try {
      const account = await login({ email: normalizedEmail, password })
      if (account.must_change_password) {
        navigate('/change-password', { replace: true })
        return
      }
      const requestedPath = (location.state as { from?: string } | null)?.from
      const rolePath = destination(account.role)
      // Only restore a saved route within the role confirmed by /auth/me.
      const nextPath = requestedPath && (requestedPath === rolePath || requestedPath.startsWith(`${rolePath}/`))
        ? requestedPath
        : rolePath
      navigate(nextPath, { replace: true })
    } catch (error) {
      setErrorMessage(signInMessage(error))
    } finally {
      setIsSubmitting(false)
    }
  }

  return <main className="login-layout">
    <section className="welcome-panel" aria-label="CampusConnect introduction">
      <div className="welcome-grid" aria-hidden="true" />
      <div className="welcome-topline">
        <div className="brand-lockup brand-lockup-light"><CampusMark light /><span>CampusConnect<span className="brand-ai"> AI</span></span></div>
        <span className="secure-label"><span className="secure-dot" /> Secure campus access</span>
      </div>
      <div className="welcome-copy">
        <p className="welcome-kicker"><span /> A connected campus starts here</p>
        <h1>Everything that moves your campus, <em>in sync.</em></h1>
        <p className="welcome-description">One considered space for the people, teaching and everyday moments that make college life work.</p>
        <div className="welcome-graphic" aria-hidden="true">
          <span className="orbit orbit-one" /><span className="orbit orbit-two" /><span className="orbit orbit-three" />
          <span className="orbit-core"><CampusMark light /></span>
          <span className="graphic-label graphic-label-one"><i /> People</span>
          <span className="graphic-label graphic-label-two"><i /> Learning</span>
          <span className="graphic-label graphic-label-three"><i /> Campus life</span>
        </div>
      </div>
      <div className="welcome-footer"><span>Thoughtfully connected. Built for campus.</span><span className="footer-signal"><i /><i /><i /><i /></span></div>
    </section>

    <section className="login-panel" aria-label="Sign in">
      <div className="mobile-brand brand-lockup"><CampusMark /><span>CampusConnect<span className="brand-ai"> AI</span></span></div>
      <div className="login-content">
        <div className="login-heading"><span className="login-overline">WELCOME BACK</span>
          <h2>Sign in to your<br /><span>campus.</span></h2>
          <p>Your academic space is just a sign in away.</p>
        </div>
        <form className="login-form" onSubmit={handleSubmit} noValidate>
          <div className="field-group"><label htmlFor="email">Campus email</label>
            <div className="input-wrap"><Mail size={18} aria-hidden="true" />
              <input autoComplete="username" autoCapitalize="none" id="email" name="email" type="email" inputMode="email" maxLength={320}
                placeholder="you@college.edu" value={email} onChange={(event) => setEmail(event.target.value)}
                aria-describedby={errorMessage ? 'login-error' : undefined} required />
            </div>
          </div>
          <div className="field-group"><div className="label-row"><label htmlFor="password">Password</label><span className="password-note"><KeyRound size={13} aria-hidden="true" /> Private to you</span></div>
            <div className="input-wrap"><KeyRound size={18} aria-hidden="true" />
              <input autoComplete="current-password" id="password" name="password" type={showPassword ? 'text' : 'password'} maxLength={1024}
                placeholder="Enter your password" value={password} onChange={(event) => setPassword(event.target.value)}
                aria-describedby={errorMessage ? 'login-error' : undefined} required />
              <button className="visibility-button" type="button" aria-label={showPassword ? 'Hide password' : 'Show password'} onClick={() => setShowPassword(!showPassword)}>
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </div>
          {errorMessage && <div className="form-error" id="login-error" role="alert"><span className="error-mark">!</span><span>{errorMessage}</span></div>}
          <button className="button button-primary sign-in-button" type="submit" disabled={isSubmitting}>
            {isSubmitting ? <><span className="spinner" aria-hidden="true" /> Verifying your account…</> : <>Continue to campus <ArrowRight size={18} aria-hidden="true" /></>}
          </button>
        </form>
        <p className="security-back"><Link to="/reset-password">Forgot your password?</Link></p>
        <div className="login-assurance"><ShieldCheck size={17} aria-hidden="true" /><span>Your account is protected with secure sign in.</span></div>
      </div>
      <div className="login-bottomline"><span>CampusConnect AI</span><span>Need access? Contact your college administrator.</span></div>
    </section>
  </main>
}
