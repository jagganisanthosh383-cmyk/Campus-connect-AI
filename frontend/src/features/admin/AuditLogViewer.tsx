import { useCallback, useEffect, useState } from 'react'
import type { AuditLogPage } from '../../api/types'
import { useAuth } from '../auth/AuthContext'

export function AuditLogViewer() {
  const { request } = useAuth()
  const [page, setPage] = useState(1)
  const [action, setAction] = useState('')
  const [filter, setFilter] = useState('')
  const [data, setData] = useState<AuditLogPage | null>(null)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const load = useCallback(async () => {
    setData(null); setError('')
    const params = new URLSearchParams({ page: String(page), page_size: '25' })
    if (filter.trim()) params.set('action', filter.trim())
    try {
      const result = await request<AuditLogPage>(`/admin/audit-logs?${params}`)
      if (!result || !Array.isArray(result.items)) throw new Error('Audit history returned an invalid response.')
      setData(result)
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Audit history could not be loaded.') }
  }, [request, page, filter, retry])
  useEffect(() => { void load() }, [load])

  return <section className="dashboard-section audit-log-section" aria-labelledby="audit-heading">
    <div className="audit-heading-row"><div><h2 id="audit-heading">Audit history</h2><p>Account and academic changes recorded by CampusConnect.</p></div>
      <button className="button button-quiet" onClick={() => setRetry(value => value + 1)}>Refresh</button></div>
    <form className="audit-filter" onSubmit={event => { event.preventDefault(); setPage(1); setFilter(action.trim()) }}>
      <label htmlFor="audit-action">Filter by action</label><input id="audit-action" value={action} onChange={event => setAction(event.target.value)} maxLength={100} placeholder="e.g. auth.password_changed" />
      <button className="button button-secondary">Filter</button>
    </form>
    {error && <div role="alert" className="dashboard-message">Audit history could not be loaded: {error} <button className="button button-secondary" onClick={() => setRetry(value => value + 1)}>Retry</button></div>}
    {!error && !data && <p role="status" className="dashboard-message">Loading audit history…</p>}
    {!error && data && data.items.length === 0 && <p className="dashboard-message">No audit events match this filter.</p>}
    {!error && data && data.items.length > 0 && <>
      <ul className="audit-list">{data.items.map(entry => <li key={entry.id}>
        <div><strong>{entry.action}</strong><span>{entry.actor_email ?? 'System'} · {entry.entity_type}{entry.entity_id ? ` · ${entry.entity_id}` : ''}</span></div>
        <time dateTime={entry.created_at}>{new Date(entry.created_at).toLocaleString()}</time>
        {entry.changes && <pre>{JSON.stringify(entry.changes, null, 2)}</pre>}
      </li>)}</ul>
      <div className="audit-pagination"><span>{data.total} events · Page {data.page}</span>
        <button className="button button-quiet" disabled={page <= 1} onClick={() => setPage(value => value - 1)}>Previous</button>
        <button className="button button-quiet" disabled={page * data.page_size >= data.total} onClick={() => setPage(value => value + 1)}>Next</button>
      </div>
    </>}
  </section>
}
