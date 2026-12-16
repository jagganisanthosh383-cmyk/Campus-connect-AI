import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { ApiError, apiRequest } from '../../api/client'
import type { LoginRequest, TokenResponse, UserAccount, UserRole } from '../../api/types'

interface AuthContextValue {
  user: UserAccount | null
  accessToken: string | null
  isAuthenticated: boolean
  login: (credentials: LoginRequest) => Promise<UserAccount>
  loginWithMobileOtp: (mobileNumber: string, otp: string) => Promise<UserAccount>
  changePassword: (currentPassword: string, newPassword: string) => Promise<UserAccount>
  logout: () => void
  request: <T>(path: string, options?: RequestInit) => Promise<T>
}

const AuthContext = createContext<AuthContextValue | null>(null)
const roles: UserRole[] = ['admin', 'faculty', 'student']

function isUserAccount(value: unknown): value is UserAccount {
  if (!value || typeof value !== 'object') return false
  const account = value as Partial<UserAccount>
  return typeof account.id === 'string' && typeof account.email === 'string' &&
    typeof account.is_active === 'boolean' && typeof account.created_at === 'string' &&
    typeof account.role === 'string' && roles.includes(account.role as UserRole)
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [accessToken, setAccessToken] = useState<string | null>(null)
  const [user, setUser] = useState<UserAccount | null>(null)
  const [expiresAt, setExpiresAt] = useState<number | null>(null)
  const logout = useCallback(() => {
    if (accessToken) void apiRequest<undefined>('/auth/logout', { method: 'POST' }, accessToken).catch(() => undefined)
    setAccessToken(null)
    setUser(null)
    setExpiresAt(null)
  }, [accessToken])

  useEffect(() => {
    if (expiresAt === null) return
    const remaining = expiresAt - Date.now()
    if (remaining <= 0) { logout(); return }
    const timeout = window.setTimeout(logout, remaining)
    return () => window.clearTimeout(timeout)
  }, [expiresAt, logout])

  const acceptToken = useCallback(async (tokenResponse: TokenResponse) => {
    if (tokenResponse.token_type !== 'bearer' || typeof tokenResponse.access_token !== 'string' ||
      !tokenResponse.access_token || !Number.isFinite(tokenResponse.expires_in) || tokenResponse.expires_in <= 0) {
      throw new Error('The sign-in response was not valid. Please try again.')
    }
    const account = await apiRequest<unknown>('/auth/me', { method: 'GET' }, tokenResponse.access_token)
    if (!isUserAccount(account) || !account.is_active) {
      throw new Error('We could not verify this account. Please try signing in again.')
    }
    // The access token intentionally remains in React memory only.
    setAccessToken(tokenResponse.access_token)
    setUser(account)
    setExpiresAt(Date.now() + tokenResponse.expires_in * 1000)
    return account
  }, [])

  const login = useCallback(async (credentials: LoginRequest) => {
    const tokenResponse = await apiRequest<TokenResponse>('/auth/login', {
      method: 'POST', body: JSON.stringify(credentials),
    })
    return acceptToken(tokenResponse)
  }, [acceptToken])

  const loginWithMobileOtp = useCallback(async (mobileNumber: string, otp: string) => {
    const tokenResponse = await apiRequest<TokenResponse>('/auth/mobile/verify-otp', {
      method: 'POST', body: JSON.stringify({ mobile_number: mobileNumber, otp }),
    })
    return acceptToken(tokenResponse)
  }, [acceptToken])

  const changePassword = useCallback(async (currentPassword: string, newPassword: string) => {
    if (!accessToken) throw new ApiError('Your session has ended. Sign in again.', 401)
    const tokenResponse = await apiRequest<TokenResponse>('/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
    }, accessToken)
    const account = await apiRequest<unknown>('/auth/me', { method: 'GET' }, tokenResponse.access_token)
    if (!isUserAccount(account) || !account.is_active) {
      logout()
      throw new Error('We could not verify this account. Please sign in again.')
    }
    setAccessToken(tokenResponse.access_token)
    setUser(account)
    setExpiresAt(Date.now() + tokenResponse.expires_in * 1000)
    return account
  }, [accessToken, logout])

  const request = useCallback(async <T,>(path: string, options: RequestInit = {}) => {
    if (!accessToken) throw new ApiError('Your session has ended. Sign in again.', 401)
    try {
      return await apiRequest<T>(path, options, accessToken)
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) logout()
      throw error
    }
  }, [accessToken, logout])

  const value = useMemo<AuthContextValue>(() => ({
    user, accessToken, isAuthenticated: Boolean(user && accessToken), login, loginWithMobileOtp, changePassword, logout, request,
  }), [user, accessToken, login, loginWithMobileOtp, changePassword, logout, request])
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext)
  if (!context) throw new Error('useAuth must be used inside AuthProvider')
  return context
}
