import type { ReactNode } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import type { UserRole } from '../api/types'
import { useAuth } from '../features/auth/AuthContext'
import { LoginPage } from '../features/auth/LoginPage'
import { MobileVerificationPage, PasswordChangePage, PasswordResetConfirmPage, PasswordResetRequestPage } from '../features/auth/SecurityPages'
import { ForbiddenPage, PortalPage } from './pages'

export function RequireRole({ role, children }: { role: UserRole; children: ReactNode }) {
  const { user } = useAuth()
  if (!user) return <Navigate to="/login" replace />
  if (user.must_change_password) return <Navigate to="/change-password" replace />
  if (user.role !== role) return <Navigate to="/forbidden" replace />
  return children
}

function HomeRedirect() {
  const { user } = useAuth()
  if (!user) return <Navigate to="/login" replace />
  if (user.must_change_password) return <Navigate to="/change-password" replace />
  return <Navigate to={`/${user.role}`} replace />
}

function LoginRoute() {
  const { user } = useAuth()
  return user ? <HomeRedirect /> : <LoginPage />
}

function MobileVerificationRoute() {
  const { user } = useAuth()
  if (!user) return <Navigate to="/login" replace />
  if (user.must_change_password) return <Navigate to="/change-password" replace />
  return <MobileVerificationPage />
}

export function AppRoutes() {
  return <Routes>
    <Route path="/" element={<HomeRedirect />} />
    <Route path="/login" element={<LoginRoute />} />
    <Route path="/change-password" element={<PasswordChangePage />} />
    <Route path="/verify-mobile" element={<MobileVerificationRoute />} />
    <Route path="/reset-password" element={<PasswordResetRequestPage />} />
    <Route path="/reset-password/confirm" element={<PasswordResetConfirmPage />} />
    <Route path="/forbidden" element={<ForbiddenPage />} />
    <Route path="/admin/*" element={<RequireRole role="admin"><PortalPage role="admin" /></RequireRole>} />
    <Route path="/faculty/*" element={<RequireRole role="faculty"><PortalPage role="faculty" /></RequireRole>} />
    <Route path="/student/*" element={<RequireRole role="student"><PortalPage role="student" /></RequireRole>} />
    <Route path="*" element={<HomeRedirect />} />
  </Routes>
}
