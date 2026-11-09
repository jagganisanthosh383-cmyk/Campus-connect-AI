import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AuditLogViewer } from './AuditLogViewer'

const auth = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ request: auth.request }) }))

afterEach(() => { cleanup(); auth.request.mockReset() })

describe('admin audit history', () => {
  it('covers loading, retryable errors, empty results, and an audit record', async () => {
    let resolveFirst: ((value: unknown) => void) | undefined
    auth.request.mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve }))
      .mockRejectedValueOnce(new Error('Audit store is unavailable'))
      .mockResolvedValueOnce({ items: [], page: 1, page_size: 25, total: 0 })
      .mockResolvedValueOnce({
        items: [{
          id: 'event-1', actor_user_id: 'admin-1', actor_email: 'admin@college.edu',
          action: 'student.updated', entity_type: 'user', entity_id: 'student-1',
          changes: { fields: ['name'] }, created_at: '2026-01-01T00:00:00Z',
        }], page: 1, page_size: 25, total: 1,
      })
    render(<AuditLogViewer />)
    expect(screen.getByRole('status')).toHaveTextContent('Loading audit history')
    resolveFirst?.({ items: [], page: 1, page_size: 25, total: 0 })
    expect(await screen.findByText('No audit events match this filter.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Audit store is unavailable')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('No audit events match this filter.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(await screen.findByText('student.updated')).toBeInTheDocument()
    expect(screen.getByText('admin@college.edu · user · student-1')).toBeInTheDocument()
  })
})
