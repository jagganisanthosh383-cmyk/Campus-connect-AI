import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'

const { request } = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ request }) }))

import { SubjectAnalytics } from './SubjectAnalytics'

const subject = { id: 'subject-1', code: 'CS101', name: 'Programming', semester_id: 'semester-1' }
const rules = { attendance_threshold: 75, assessment_threshold: 60, minimum_attendance_sessions: 3, minimum_assessments: 2, trend_minimum_assessments: 4, trend_minimum_dates: 3, trend_change_threshold: 10, attendance_risk_points: 30, assessment_risk_points: 30, decline_risk_points: 20, medium_risk_score: 30, high_risk_score: 60, provisional: true, formula: 'Rules-based.', assumptions: ['Only this subject.'] }
function response(students = [
  {
    student_user_id: 'student-1', name: 'Avery Student', roll_number: 'HT-001', department_id: 'dept-1', department_code: 'CSE', department_name: 'Computer Science', semester_id: 'semester-1', semester_number: 1, academic_year: '2026-2027',
    analytics: {
      attendance: { session_count: 4, recorded_count: 3, missing_record_count: 1, present_count: 1, absent_count: 2, excused_count: 0, countable_session_count: 3, percentage: 33.33, data_status: 'incomplete' },
      assessment: { published_assessment_count: 2, graded_assessment_count: 2, pending_assessment_count: 0, average_score: 10, average_percentage: 25, data_status: 'available' },
      trend: null,
      risk: { category: 'high', score: 60, data_status: 'partial', reasons: [{ code: 'low_attendance', points: 30, reason: 'Attendance is 33.33%, below 75%.' }] },
      subjects: [], subjects_requiring_improvement: [], recommendations: [],
    },
  },
]) {
  return { rules, subject_id: 'subject-1', enrolled_student_count: students.length, risk_counts: { low: 0, medium: 0, high: students.length, insufficient: 0 }, students }
}

function renderComponent() {
  return render(<MemoryRouter><SubjectAnalytics subject={subject} /></MemoryRouter>)
}

afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('faculty subject analytics', () => {
  it('shows scoped subject performance and exact reasons for attention flags', async () => {
    request.mockResolvedValue(response())
    renderComponent()
    expect(await screen.findByText('Avery Student')).toBeInTheDocument()
    expect(screen.getByText('Attendance is 33.33%, below 75%.')).toBeInTheDocument()
    expect(screen.getByText('33.33%')).toBeInTheDocument()
    expect(request).toHaveBeenCalledWith('/faculty/analytics?subject_id=subject-1')
  })

  it('offers a retry when the assigned-subject analytics request fails', async () => {
    request.mockRejectedValueOnce(new Error('Faculty analytics unavailable')).mockResolvedValueOnce(response())
    const user = userEvent.setup()
    renderComponent()
    expect(await screen.findByRole('alert')).toHaveTextContent('Faculty analytics unavailable')
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Avery Student')).toBeInTheDocument()
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('shows an explicit empty roster state', async () => {
    request.mockResolvedValue(response([]))
    renderComponent()
    expect(await screen.findByText('No active students are enrolled in this assigned subject.')).toBeInTheDocument()
    expect(screen.getByText(/0 low · 0 medium · 0 high/)).toBeInTheDocument()
  })
})
