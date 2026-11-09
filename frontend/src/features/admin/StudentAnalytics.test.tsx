import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'

const { request } = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ request }) }))

import { StudentAnalytics } from './StudentAnalytics'

function rules() {
  return { attendance_threshold: 75, assessment_threshold: 60, minimum_attendance_sessions: 3, minimum_assessments: 2, trend_minimum_assessments: 4, trend_minimum_dates: 3, trend_change_threshold: 10, attendance_risk_points: 30, assessment_risk_points: 30, decline_risk_points: 20, medium_risk_score: 30, high_risk_score: 60, provisional: true, formula: 'Risk uses configured evidence points.', assumptions: ['Missing records are not zero.'] }
}

function analytics(overrides: Record<string, unknown> = {}) {
  return {
    rules: rules(), active_student_count: 1,
    risk_counts: { low: 0, medium: 0, high: 1, insufficient: 0 },
    attendance_distribution: [{ label: '<50%', count: 1 }, { label: 'Insufficient data', count: 0 }],
    assessment_distribution: [{ label: '<40%', count: 1 }, { label: 'Insufficient data', count: 0 }],
    department_performance: [], semester_performance: [], subject_performance: [],
    attention_student_count: 1, students_requiring_attention_offset: 0, students_requiring_attention_limit: 100,
    students_requiring_attention: [{
      student_user_id: 'student-user', name: 'Sam Example', roll_number: 'HT-001',
      department_id: 'dept-1', department_code: 'CSE', department_name: 'Computer Science',
      semester_id: 'sem-1', semester_number: 2, academic_year: '2026-2027',
      analytics: {
        attendance: { session_count: 5, recorded_count: 4, missing_record_count: 1, present_count: 1, absent_count: 2, excused_count: 1, countable_session_count: 3, percentage: 33.33, data_status: 'incomplete' },
        assessment: { published_assessment_count: 2, graded_assessment_count: 2, pending_assessment_count: 0, average_score: 10, average_percentage: 25, data_status: 'available' },
        trend: null,
        risk: { category: 'high', score: 60, data_status: 'partial', reasons: [{ code: 'low_attendance', points: 30, reason: 'Attendance is 33.33%, below 75%.' }] },
        subjects: [], subjects_requiring_improvement: [], recommendations: [],
      },
    }],
    ...overrides,
  }
}

function setupRequest() {
  request.mockImplementation(async (path: string) => {
    if (path === '/admin/departments') return [{ id: 'dept-1', code: 'CSE', name: 'Computer Science' }]
    if (path === '/admin/semesters') return [{ id: 'sem-1', academic_year: '2026-2027', number: 2, starts_on: null, ends_on: null }]
    if (path.startsWith('/admin/analytics')) return analytics()
    throw new Error(`Unexpected request ${path}`)
  })
}

function renderComponent() {
  return render(<MemoryRouter><StudentAnalytics /></MemoryRouter>)
}

afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('administrator student analytics', () => {
  it('loads filtered college analytics with explanations and performance distributions', async () => {
    setupRequest()
    const user = userEvent.setup()
    renderComponent()
    await user.click(screen.getByRole('button', { name: 'Open analytics' }))

    expect(await screen.findByText('Active students')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Students requiring attention' })).toBeInTheDocument()
    expect(screen.getByText('Sam Example')).toBeInTheDocument()
    expect(screen.getByText('Attendance is 33.33%, below 75%.')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Attendance distribution' })).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Department'), 'dept-1')
    expect(await screen.findByText('Sam Example')).toBeInTheDocument()
    expect(request).toHaveBeenCalledWith('/admin/analytics?department_id=dept-1')
    expect(screen.getByText(/provisional rules-based support flags/i)).toBeInTheDocument()
  })

  it('shows an explicit empty state when no students or subject enrollments match', async () => {
    request.mockImplementation(async (path: string) => {
      if (path === '/admin/departments') return []
      if (path === '/admin/semesters') return []
      if (path.startsWith('/admin/analytics')) return analytics({
        active_student_count: 0,
        risk_counts: { low: 0, medium: 0, high: 0, insufficient: 0 },
        attention_student_count: 0, students_requiring_attention: [],
        attendance_distribution: [{ label: 'Insufficient data', count: 0 }],
        assessment_distribution: [{ label: 'Insufficient data', count: 0 }],
      })
      throw new Error(`Unexpected request ${path}`)
    })
    renderComponent()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Open analytics' }))
    expect(await screen.findByText('No students meet the current medium or high support rules.')).toBeInTheDocument()
    expect(screen.getByText('No active subject enrollments are available for this filter.')).toBeInTheDocument()
  })

  it('keeps loading visible, then exposes a retry state after an analytics failure', async () => {
    let fail = true
    let complete!: (data: unknown) => void
    request.mockImplementation((path: string) => {
      if (path === '/admin/departments') return Promise.resolve([])
      if (path === '/admin/semesters') return Promise.resolve([])
      if (path.startsWith('/admin/analytics')) {
        if (fail) { fail = false; return Promise.reject(new Error('Analytics service unavailable')) }
        return new Promise((resolve) => { complete = resolve })
      }
      return Promise.reject(new Error(`Unexpected request ${path}`))
    })
    const user = userEvent.setup()
    renderComponent()
    await user.click(screen.getByRole('button', { name: 'Open analytics' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Analytics service unavailable')
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Loading student analytics')
    complete(analytics())
    expect(await screen.findByText('Sam Example')).toBeInTheDocument()
  })
})
