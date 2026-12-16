import { useEffect, useState, type FormEvent } from 'react'
import { ArrowRight, Eye, EyeOff, KeyRound, Mail, MessageSquareText, ShieldCheck, Smartphone } from 'lucide-react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { ApiError, apiRequest } from '../../api/client'
import type { UserRole } from '../../api/types'
import { useAuth } from './AuthContext'
import { CampusMark } from '../../app/pages'

function signInMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return 'We could not sign you in. Check your credentials and make sure your account is active.'
    if (error.status === 422) return 'Review the details and try again.'
    if (error.status >= 500) return 'CampusConnect is temporarily unavailable. Please try again shortly.'
    return 'Sign in could not be completed. Please review your details and try again.'
  }
  if (error instanceof TypeError) return 'Unable to connect to CampusConnect. Check that the backend is running and try again.'
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.'
}

function destination(role: UserRole) { return '/' + role }

export function LoginPage() {
  const { login, loginWithMobileOtp } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [method, setMethod] = useState<'mobile' | 'email'>('mobile')
  const [mobileNumber, setMobileNumber] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [otp, setOtp] = useState('')
  const [otpRequested, setOtpRequested] = useState(false)
  const [resendSeconds, setResendSeconds] = useState(0)
  const [showPassword, setShowPassword] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    if (resendSeconds <= 0) return
    const timer = window.setTimeout(() => setResendSeconds((seconds) => Math.max(0, seconds - 1)), 1000)
    return () => window.clearTimeout(timer)
  }, [resendSeconds])

  function goToAccount(account: Awaited<ReturnType<typeof login>>) {
    if (account.must_change_password) {
      navigate('/change-password', { replace: true })
      return
    }
    const requestedPath = (location.state as { from?: string } | null)?.from
    const rolePath = destination(account.role)
    const nextPath = requestedPath && (requestedPath === rolePath || requestedPath.startsWith(rolePath + '/'))
      ? requestedPath
      : rolePath
    navigate(nextPath, { replace: true })
  }

  async function requestOtp() {
    setErrorMessage('')
    setNotice('')
    const normalizedMobile = mobileNumber.trim().replace(/[\s().-]/g, '')
    if (!/^\+[1-9]\d{7,14}$/.test(normalizedMobile)) {
      setErrorMessage('Enter your mobile number with country code, for example +919876543210.')
      return
    }
    setIsSubmitting(true)
    try {
      const result = await apiRequest<{ detail: string }>('/auth/mobile/request-otp', {
        method: 'POST',
        body: JSON.stringify({ mobile_number: normalizedMobile }),
      })
      setMobileNumber(normalizedMobile)
      setOtpRequested(true)
      setResendSeconds(62)
      setNotice(result.detail)
    } catch (error) {
      setErrorMessage(error instanceof ApiError && error.status === 429
        ? 'Too many code requests. Please wait before trying again.'
        : 'A sign-in code could not be requested. Check the number and try again.')
    } finally {
      setIsSubmitting(false)
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setErrorMessage('')
    if (method === 'mobile') {
      if (!otpRequested) {
        await requestOtp()
        return
      }
      if (!/^\d{6}$/.test(otp)) {
        setErrorMessage('Enter the six-digit code.')
        return
      }
      setIsSubmitting(true)
      try {
        goToAccount(await loginWithMobileOtp(mobileNumber.trim(), otp))
      } catch (error) {
        setErrorMessage(error instanceof ApiError && error.status === 429
          ? 'Too many verification attempts. Please wait and request a new code.'
          : error instanceof ApiError && error.status === 401
            ? 'That code is invalid or expired. Request a new code and try again.'
            : signInMessage(error))
      } finally {
        setIsSubmitting(false)
      }
      return
    }

    const normalizedEmail = email.trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      setErrorMessage('Enter a valid email address.')
      return
    }
    if (!password || password.length > 1024) {
      setErrorMessage('Enter your password to continue.')
      return
    }
    setIsSubmitting(true)
    try {
      goToAccount(await login({ email: normalizedEmail, password }))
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
        <div className="login-heading">
          <span className="login-overline">WELCOME BACK</span>
          <h2>Sign in to your<br /><span>campus.</span></h2>
          <p>Your academic space is just a sign in away.</p>
        </div>
        <div className="login-method-tabs" role="group" aria-label="Login method">
          <button type="button" aria-pressed={method === 'mobile'} className={method === 'mobile' ? 'is-selected' : ''} onClick={() => { setMethod('mobile'); setErrorMessage('') }}><Smartphone size={16} /> Mobile number</button>
          <button type="button" aria-pressed={method === 'email'} className={method === 'email' ? 'is-selected' : ''} onClick={() => { setMethod('email'); setErrorMessage('') }}><Mail size={16} /> Gmail + password</button>
        </div>
        <form className="login-form" onSubmit={handleSubmit} noValidate>
          {method === 'mobile' ? <>
            <div className="field-group">
              <label htmlFor="mobile-number">Mobile number</label>
              <div className="input-wrap"><Smartphone size={18} aria-hidden="true" />
                <input autoComplete="tel" id="mobile-number" name="mobile_number" type="tel" inputMode="tel" maxLength={16}
                  placeholder="+91 98765 43210" value={mobileNumber} disabled={otpRequested}
                  onChange={(event) => setMobileNumber(event.target.value)} aria-describedby={errorMessage ? 'login-error' : undefined} required />
              </div>
            </div>
            {otpRequested && <>
              <div className="field-group">
                <label htmlFor="login-otp">Verification code</label>
                <div className="input-wrap"><MessageSquareText size={18} aria-hidden="true" />
                  <input autoComplete="one-time-code" id="login-otp" name="otp" type="text" inputMode="numeric" pattern="[0-9]{6}" maxLength={6}
                    placeholder="Enter 6-digit code" value={otp} onChange={(event) => setOtp(event.target.value.replace(/\D/g, '').slice(0, 6))}
                    aria-describedby={errorMessage ? 'login-error' : 'login-otp-help'} required />
                </div>
                <small id="login-otp-help">The code expires in 5 minutes.</small>
              </div>
              <div className="login-otp-actions">
                <button type="button" className="login-text-button" disabled={resendSeconds > 0 || isSubmitting} onClick={() => void requestOtp()}>
                  {resendSeconds > 0 ? 'Resend code in ' + resendSeconds + 's' : 'Resend code'}
                </button>
                <button type="button" className="login-text-button" onClick={() => { setOtpRequested(false); setOtp(''); setNotice(''); setResendSeconds(0) }}>Change number</button>
              </div>
            </>}
          </> : <>
            <div className="field-group"><label htmlFor="email">Gmail or college email</label>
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
          </>}
          {errorMessage && <div className="form-error" id="login-error" role="alert"><span className="error-mark">!</span><span>{errorMessage}</span></div>}
          {notice && <p className="login-otp-notice" role="status">{notice}</p>}
          <button className="button button-primary sign-in-button" type="submit" disabled={isSubmitting}>
            {isSubmitting ? <><span className="spinner" aria-hidden="true" /> {method === 'mobile' && otpRequested ? 'Verifying code…' : method === 'mobile' ? 'Sending code…' : 'Verifying your account…'}</>
              : method === 'mobile' && otpRequested ? <>Verify OTP and Login <ArrowRight size={18} aria-hidden="true" /></>
                : method === 'mobile' ? <>Send OTP <ArrowRight size={18} aria-hidden="true" /></>
                  : <>Continue to campus <ArrowRight size={18} aria-hidden="true" /></>}
          </button>
        </form>
        <p className="security-back"><Link to="/reset-password">Forgot your password?</Link></p>
        <div className="login-assurance"><ShieldCheck size={17} aria-hidden="true" /><span>Your account is protected with secure sign in.</span></div>
      </div>
      <div className="login-bottomline"><span>CampusConnect AI</span><span>Need access? Contact your college administrator.</span></div>
    </section>
  </main>
}
