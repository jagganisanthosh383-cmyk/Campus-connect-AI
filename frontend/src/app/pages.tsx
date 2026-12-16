import { useEffect, useState } from 'react'
import { ArrowLeft, BookOpen, CalendarDays, ChartNoAxesColumnIncreasing, ClipboardCheck, GraduationCap, LayoutDashboard, LogOut, Menu, ShieldCheck, Smartphone, Users, X } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import type { UserAccount, UserRole } from '../api/types'
import { AcademicManagement } from '../features/admin/AcademicManagement'
import { FacultyManagement } from '../features/admin/FacultyManagement'
import { StudentManagement } from '../features/admin/StudentManagement'
import { EnrollmentManagement } from '../features/admin/EnrollmentManagement'
import { TimetableManagement } from '../features/admin/TimetableManagement'
import { AttendanceManagement } from '../features/admin/AttendanceManagement'
import { AssessmentManagement as AdminAssessmentManagement } from '../features/admin/AssessmentManagement'
import { StudentAnalytics } from '../features/admin/StudentAnalytics'
import { AuditLogViewer } from '../features/admin/AuditLogViewer'
import { FacultyDashboard } from '../features/faculty/FacultyDashboard'
import { StudentDashboard } from '../features/student/StudentDashboard'
import { useAuth } from '../features/auth/AuthContext'

const copy: Record<UserRole, { name: string; title: string; description: string }> = {
  admin: { name: 'Administrator', title: 'Your administrator workspace is ready.', description: 'Manage academic records and review your campus accounts and enrollments.' },
  faculty: { name: 'Faculty', title: 'Your faculty workspace is ready.', description: 'View your teaching subjects, timetable, attendance, and assessments.' },
  student: { name: 'Student', title: 'Your student workspace is ready.', description: 'Your account is verified. Your academic workspace will grow here next.' },
}

export function CampusMark({ light = false }: { light?: boolean }) {
  return <span className={`campus-mark${light ? ' campus-mark-light' : ''}`} aria-hidden="true">
    <svg viewBox="0 0 36 36" fill="none">
      <path d="M18 3.5 31 11v14L18 32.5 5 25V11L18 3.5Z" stroke="currentColor" strokeWidth="1.6" />
      <path d="m11 15 7-4 7 4v7l-7 4-7-4v-7Z" fill="currentColor" fillOpacity=".2" stroke="currentColor" strokeWidth="1.6" />
      <path d="m15 18 2 2 4-5" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" />
    </svg>
  </span>
}

function Brand({ light = false }: { light?: boolean }) {
  return <div className={`brand-lockup${light ? ' brand-lockup-light' : ''}`}>
    <CampusMark light={light} /><span>CampusConnect<span className="brand-ai"> AI</span></span>
  </div>
}

export function PortalPage({ role }: { role: UserRole }) {
  const { user, logout } = useAuth()
  const navigate = useNavigate()
  const [navOpen, setNavOpen] = useState(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const data = copy[role]
  const adminLinks = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'analytics', label: 'Academic analytics', icon: ChartNoAxesColumnIncreasing },
    { id: 'students', label: 'Students', icon: GraduationCap },
    { id: 'enrollments', label: 'Enrollments', icon: BookOpen },
    { id: 'academics', label: 'Academic setup', icon: ClipboardCheck },
    { id: 'faculty', label: 'Faculty', icon: Users },
    { id: 'timetable', label: 'Timetable', icon: CalendarDays },
    { id: 'attendance', label: 'Attendance', icon: ClipboardCheck },
    { id: 'assessments', label: 'Assessments', icon: BookOpen },
    { id: 'audit', label: 'Audit history', icon: ShieldCheck },
  ]
  const studentLinks = [
    { id: 'student-subjects', label: 'My subjects', icon: BookOpen },
    { id: 'student-attendance', label: 'Attendance', icon: ClipboardCheck },
    { id: 'student-results', label: 'Results', icon: ChartNoAxesColumnIncreasing },
    { id: 'student-insights', label: 'Academic insights', icon: ChartNoAxesColumnIncreasing },
    { id: 'student-timetable', label: 'Timetable', icon: CalendarDays },
    { id: 'student-profile', label: 'My profile', icon: Users },
  ]
  const facultyLinks = [
    { id: 'faculty-subjects-heading', label: 'Assigned subjects', icon: BookOpen },
    { id: 'faculty-timetable-heading', label: 'Weekly timetable', icon: CalendarDays },
  ]
  const links = role === 'admin' ? adminLinks : role === 'student' ? studentLinks : facultyLinks
  const signOut = () => { logout(); navigate('/login', { replace: true }) }

  return <div className={`workspace-app workspace-${role}${sidebarCollapsed ? ' workspace-sidebar-collapsed' : ''}`}>
    <aside className={`workspace-sidebar${navOpen ? ' is-open' : ''}`}>
      <Link to="/" className="workspace-brand" aria-label="CampusConnect home"><Brand /></Link>
      <div className="workspace-campus"><span className="workspace-campus-mark"><GraduationCap size={17} /></span><span><strong>Campus workspace</strong><small>Academic services</small></span></div>
      <p className="workspace-nav-label">WORKSPACE</p>
      <nav className="workspace-nav" aria-label={`${data.name} navigation`}>
        {links.map(({ id, label, icon: Icon }) => <a key={id} href={`#${id}`} title={sidebarCollapsed ? label : undefined} onClick={() => setNavOpen(false)}><Icon size={17} aria-hidden="true" /><span>{label}</span></a>)}
      </nav>
      <div className="workspace-sidebar-footer"><span className="workspace-status-dot" /> College services <span>•</span> Connected</div>
    </aside>
    {navOpen && <button className="workspace-scrim" aria-label="Close navigation" onClick={() => setNavOpen(false)} />}
    <div className="workspace-main">
      <header className="workspace-topbar">
        <button className="workspace-menu-toggle" type="button" aria-label={navOpen ? 'Close navigation' : 'Open navigation'} onClick={() => setNavOpen((open) => !open)}>{navOpen ? <X size={20} /> : <Menu size={20} />}</button>
        <button className="workspace-collapse-toggle" type="button" aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-pressed={sidebarCollapsed} onClick={() => setSidebarCollapsed((collapsed) => !collapsed)}><Menu size={18} /></button>
        <div className="workspace-breadcrumb"><span>CampusConnect</span><span>/</span><strong>{data.name} workspace</strong></div>
        <details className="workspace-profile-menu">
          <summary><span className="workspace-avatar">{user?.email.slice(0, 1).toUpperCase()}</span><span className="workspace-profile-copy"><strong>{user?.email}</strong><small>{data.name}</small></span><span className="workspace-caret">⌄</span></summary>
          <div className="workspace-profile-dropdown"><span>{user?.email}</span><Link to="/verify-mobile"><Smartphone size={16} /> Verify mobile number</Link><button type="button" onClick={signOut}><LogOut size={16} /> Sign out</button></div>
        </details>
      </header>
      <div className="workspace-content">
        {role === 'admin' && <>
          <section className="workspace-page-heading" id="overview"><div><p className="workspace-overline">Administrator access</p><h1>Campus overview</h1><p>Manage the people, academic structure and day-to-day operations of your college.</p></div><span className="workspace-date"><CalendarDays size={16} /> Academic workspace</span></section>
          <AdminDashboardData />
          <section id="analytics" className="workspace-module"><StudentAnalytics /></section>
          <section id="students" className="workspace-module"><StudentManagement /></section>
          <section id="enrollments" className="workspace-module"><EnrollmentManagement /></section>
          <section id="academics" className="workspace-module"><AcademicManagement /></section>
          <section id="faculty" className="workspace-module"><FacultyManagement /></section>
          <section id="timetable" className="workspace-module"><TimetableManagement /></section>
          <section id="attendance" className="workspace-module"><AttendanceManagement /></section>
          <section id="assessments" className="workspace-module"><AdminAssessmentManagement /></section>
          <section id="audit" className="workspace-module"><AuditLogViewer /></section>
        </>}
        {role === 'faculty' && <FacultyDashboard />}
        {role === 'student' && <StudentDashboard />}
        <footer className="workspace-footer"><span>CampusConnect AI</span><span>College academic services</span></footer>
      </div>
    </div>
  </div>
}

interface AdminDashboardDataState {
  users: UserAccount[]
}

function AdminDashboardData() {
  const { request } = useAuth()
  const [data, setData] = useState<AdminDashboardDataState | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let isCurrent = true
    setData(null)
    setError('')

    request<UserAccount[]>('/admin/users').then((users) => {
      if (isCurrent) setData({ users })
    }).catch((requestError: unknown) => {
      if (isCurrent) {
        setError(requestError instanceof Error ? requestError.message : 'Dashboard data could not be loaded.')
      }
    })

    return () => { isCurrent = false }
  }, [request])

  if (error) return <p className="dashboard-message" role="alert">Dashboard data could not be loaded: {error}</p>
  if (!data) return <p className="dashboard-message" role="status">Loading administrator data…</p>

  const students = data.users.filter((account) => account.role === 'student')
  const faculty = data.users.filter((account) => account.role === 'faculty')
  const inactive = data.users.filter((account) => !account.is_active)
  return <div className="dashboard-data workspace-overview-data" aria-label="Administrator data">
    <section className="workspace-stat-grid" aria-label="Campus account statistics">
      <article><span className="workspace-stat-icon"><Users size={18} /></span><span><small>Total accounts</small><strong>{data.users.length}</strong></span></article>
      <article><span className="workspace-stat-icon"><GraduationCap size={18} /></span><span><small>Students</small><strong>{students.length}</strong></span></article>
      <article><span className="workspace-stat-icon"><BookOpen size={18} /></span><span><small>Faculty</small><strong>{faculty.length}</strong></span></article>
      <article><span className="workspace-stat-icon"><ShieldCheck size={18} /></span><span><small>Inactive accounts</small><strong>{inactive.length}</strong></span></article>
    </section>
    <section className="dashboard-section workspace-account-section" aria-labelledby="users-heading">
      <div className="workspace-section-heading"><div><p className="workspace-overline">ACCESS MANAGEMENT</p><h2 id="users-heading">Campus accounts</h2></div><span className="workspace-total-pill">{data.users.length} accounts</span></div>
      {data.users.length ? <div className="workspace-table-wrap"><table className="workspace-account-table"><thead><tr><th>Account</th><th>Role</th><th>Status</th><th>Sign-in security</th></tr></thead><tbody>{data.users.map((account) => <tr key={account.id}>
        <td><span className="workspace-account-cell"><span className="workspace-avatar is-small">{account.email.slice(0, 1).toUpperCase()}</span>{account.email}</span></td>
        <td><span className="workspace-role-tag">{account.role}</span></td>
        <td><span className={`workspace-status-tag${account.is_active ? ' is-active' : ''}`}>{account.is_active ? 'Active' : 'Inactive'}</span></td>
        <td className="workspace-security-cell">{account.must_change_password ? 'Password change required' : 'Protected'}</td>
      </tr>)}</tbody></table></div> : <p>No accounts found.</p>}
    </section>
  </div>
}

export function ForbiddenPage() {
  const { user } = useAuth()
  return <main className="forbidden-shell"><section className="forbidden-card">
    <div className="portal-icon"><ShieldCheck size={24} aria-hidden="true" /></div>
    <p className="eyebrow">Access boundary</p><h1>This space isn’t available to this account.</h1>
    <p className="portal-description">Your access is based on the role confirmed by CampusConnect.</p>
    <Link to={user ? `/${user.role}` : '/login'} className="button button-primary"><ArrowLeft size={17} aria-hidden="true" /> Return to your workspace</Link>
  </section></main>
}
