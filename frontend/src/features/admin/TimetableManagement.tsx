import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, Clock3, Pencil, Plus, Search, Trash2, X } from 'lucide-react'
import type { AdminFaculty, AdminFacultyPage, AdminSubject, AdminTimetableEntry, DepartmentRecord, SemesterRecord } from '../../api/types'
import { useAuth } from '../auth/AuthContext'

type Weekday = AdminTimetableEntry['weekday']
type ViewMode = 'table' | 'week'
const weekdays: Weekday[] = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
const pageLimit = 10
const facultyPageSize = 100

interface TimetableOptions {
  departments: DepartmentRecord[]
  semesters: SemesterRecord[]
  subjects: AdminSubject[]
  faculty: AdminFaculty[]
}

interface EntryDraft {
  department_id: string
  semester_id: string
  subject_id: string
  faculty_user_id: string
  weekday: Weekday | ''
  starts_at: string
  ends_at: string
}

const blankDraft: EntryDraft = {
  department_id: '', semester_id: '', subject_id: '', faculty_user_id: '', weekday: '', starts_at: '', ends_at: '',
}
const titleCase = (value: string) => value.charAt(0).toUpperCase() + value.slice(1)
const formatTime = (value: string) => value.slice(0, 5)
const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'The timetable request could not be completed.'

export function TimetableManagement() {
  const { request } = useAuth()
  const [options, setOptions] = useState<TimetableOptions | null>(null)
  const [entries, setEntries] = useState<AdminTimetableEntry[]>([])
  const [optionsLoading, setOptionsLoading] = useState(true)
  const [entriesLoading, setEntriesLoading] = useState(true)
  const [optionsError, setOptionsError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const [departmentFilter, setDepartmentFilter] = useState('')
  const [semesterFilter, setSemesterFilter] = useState('')
  const [facultyFilter, setFacultyFilter] = useState('')
  const [subjectFilter, setSubjectFilter] = useState('')
  const [weekdayFilter, setWeekdayFilter] = useState<Weekday | ''>('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(pageLimit)
  const [viewMode, setViewMode] = useState<ViewMode>('table')
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<AdminTimetableEntry | null>(null)
  const [draft, setDraft] = useState<EntryDraft>(blankDraft)
  const [saving, setSaving] = useState(false)
  const [cancellingId, setCancellingId] = useState<string | null>(null)

  const loadOptions = useCallback(async () => {
    const [departments, semesters, subjects, firstFacultyPage] = await Promise.all([
      request<DepartmentRecord[]>('/admin/departments'),
      request<SemesterRecord[]>('/admin/semesters'),
      request<AdminSubject[]>('/admin/subjects'),
      request<AdminFacultyPage>(`/admin/faculty?page=1&page_size=${facultyPageSize}`),
    ])
    const pageCount = Math.ceil(firstFacultyPage.total / facultyPageSize)
    const rest = await Promise.all(Array.from({ length: Math.max(0, pageCount - 1) }, (_, index) =>
      request<AdminFacultyPage>(`/admin/faculty?page=${index + 2}&page_size=${facultyPageSize}`),
    ))
    return { departments, semesters, subjects, faculty: [...firstFacultyPage.items, ...rest.flatMap((row) => row.items)] }
  }, [request])

  useEffect(() => {
    let current = true
    setOptionsLoading(true)
    setOptionsError('')
    void loadOptions().then((loaded) => { if (current) setOptions(loaded) })
      .catch((error: unknown) => { if (current) setOptionsError(errorMessage(error)) })
      .finally(() => { if (current) setOptionsLoading(false) })
    return () => { current = false }
  }, [loadOptions, refreshKey])

  const loadEntries = useCallback(async () => {
    const params = new URLSearchParams({ include_cancelled: 'true' })
    if (departmentFilter) params.set('department_id', departmentFilter)
    if (semesterFilter) params.set('semester_id', semesterFilter)
    if (facultyFilter) params.set('faculty_user_id', facultyFilter)
    if (subjectFilter) params.set('subject_id', subjectFilter)
    if (weekdayFilter) params.set('weekday', weekdayFilter)
    return request<AdminTimetableEntry[]>(`/admin/timetable?${params.toString()}`)
  }, [request, departmentFilter, semesterFilter, facultyFilter, subjectFilter, weekdayFilter])

  useEffect(() => {
    let current = true
    setEntriesLoading(true)
    setLoadError('')
    void loadEntries().then((loaded) => { if (current) setEntries(loaded) })
      .catch((error: unknown) => { if (current) setLoadError(errorMessage(error)) })
      .finally(() => { if (current) setEntriesLoading(false) })
    return () => { current = false }
  }, [loadEntries, refreshKey])

  const subjectsById = useMemo(() => new Map((options?.subjects ?? []).map((subject) => [subject.id, subject])), [options])
  const facultyById = useMemo(() => new Map((options?.faculty ?? []).map((faculty) => [faculty.user_id, faculty])), [options])
  const departmentsById = useMemo(() => new Map((options?.departments ?? []).map((department) => [department.id, department])), [options])
  const semestersById = useMemo(() => new Map((options?.semesters ?? []).map((semester) => [semester.id, semester])), [options])
  const chosenSubject = subjectsById.get(draft.subject_id)
  const subjectChoices = (options?.subjects ?? []).filter((subject) =>
    (!draft.department_id || subject.department_id === draft.department_id) &&
    (!draft.semester_id || subject.semester_id === draft.semester_id))
  const facultyChoices = (options?.faculty ?? []).filter((faculty) => faculty.is_active &&
    (!draft.subject_id || faculty.subject_ids.includes(draft.subject_id)))
  const selectedDepartmentName = (departmentId: string) => departmentsById.get(departmentId)?.name ?? 'Unknown department'
  const selectedSemesterLabel = (semesterId: string) => {
    const semester = semestersById.get(semesterId)
    return semester ? `Semester ${semester.number} · ${semester.academic_year}` : 'Unknown semester'
  }

  const filteredEntries = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase()
    if (!needle) return entries
    return entries.filter((entry) => {
      const faculty = facultyById.get(entry.faculty_user_id)
      const subject = subjectsById.get(entry.subject_id)
      const department = departmentsById.get(entry.department_id)
      const semester = semestersById.get(entry.semester_id)
      return [faculty?.name, faculty?.email, faculty?.employee_number, subject?.code, subject?.name,
        department?.code, department?.name, semester?.number, semester?.academic_year,
        entry.weekday, entry.starts_at, entry.ends_at, entry.cancelled_at ? 'cancelled' : 'scheduled']
        .some((value) => String(value ?? '').toLocaleLowerCase().includes(needle))
    })
  }, [entries, search, facultyById, subjectsById, departmentsById, semestersById])
  const pageCount = Math.max(1, Math.ceil(filteredEntries.length / pageSize))
  const currentPage = Math.min(page, pageCount)
  const pageEntries = filteredEntries.slice((currentPage - 1) * pageSize, currentPage * pageSize)
  const firstRow = filteredEntries.length ? (currentPage - 1) * pageSize + 1 : 0
  const lastRow = Math.min(currentPage * pageSize, filteredEntries.length)
  const orderedSchedule = weekdays.map((weekday) => ({
    weekday,
    entries: filteredEntries.filter((entry) => entry.weekday === weekday)
      .sort((first, second) => first.starts_at.localeCompare(second.starts_at)),
  }))

  const resetForm = () => {
    setDraft(blankDraft)
    setEditing(null)
    setFormOpen(false)
  }
  const openCreate = () => {
    setDraft(blankDraft)
    setEditing(null)
    setActionError('')
    setNotice('')
    setFormOpen(true)
  }
  const openEdit = (entry: AdminTimetableEntry) => {
    const subject = subjectsById.get(entry.subject_id)
    setEditing(entry)
    setDraft({
      department_id: subject?.department_id ?? entry.department_id,
      semester_id: subject?.semester_id ?? entry.semester_id,
      subject_id: entry.subject_id,
      faculty_user_id: entry.faculty_user_id,
      weekday: entry.weekday,
      starts_at: formatTime(entry.starts_at),
      ends_at: formatTime(entry.ends_at),
    })
    setActionError('')
    setNotice('')
    setFormOpen(true)
  }
  const handleSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!draft.subject_id || !draft.faculty_user_id || !draft.weekday || !draft.starts_at || !draft.ends_at) {
      setActionError('Complete all required timetable fields.')
      return
    }
    if (draft.ends_at <= draft.starts_at) {
      setActionError('End time must be later than start time.')
      return
    }
    setSaving(true)
    setActionError('')
    setNotice('')
    const payload = {
      subject_id: draft.subject_id,
      faculty_user_id: draft.faculty_user_id,
      weekday: draft.weekday,
      starts_at: draft.starts_at,
      ends_at: draft.ends_at,
    }
    try {
      await request<AdminTimetableEntry>(editing ? `/admin/timetable/${encodeURIComponent(editing.id)}` : '/admin/timetable', {
        method: editing ? 'PATCH' : 'POST',
        body: JSON.stringify(payload),
      })
      setNotice(editing ? 'Timetable entry updated.' : 'Timetable entry created.')
      resetForm()
      setPage(1)
      setRefreshKey((key) => key + 1)
    } catch (error) {
      setActionError(errorMessage(error))
    } finally {
      setSaving(false)
    }
  }
  const cancelEntry = async (entry: AdminTimetableEntry) => {
    const subject = subjectsById.get(entry.subject_id)
    const label = `${subject?.code ?? entry.subject_code} on ${titleCase(entry.weekday)} at ${formatTime(entry.starts_at)}`
    if (!window.confirm(`Cancel ${label}? This schedule entry will remain in the timetable history.`)) return
    setCancellingId(entry.id)
    setActionError('')
    setNotice('')
    try {
      await request<AdminTimetableEntry>(`/admin/timetable/${encodeURIComponent(entry.id)}`, { method: 'DELETE' })
      setNotice('Timetable entry cancelled. The schedule history was retained.')
      setRefreshKey((key) => key + 1)
    } catch (error) {
      setActionError(errorMessage(error))
    } finally {
      setCancellingId(null)
    }
  }

  const retry = () => setRefreshKey((key) => key + 1)
  const filtersActive = Boolean(departmentFilter || semesterFilter || facultyFilter || subjectFilter || weekdayFilter)

  return <section className="timetable-management" aria-labelledby="timetable-management-heading">
    <div className="timetable-management-heading">
      <div><p className="timetable-management-kicker">CAMPUS SCHEDULING</p><h2 id="timetable-management-heading">Timetable Management</h2><p>Schedule assigned faculty and subjects, with conflicts checked by the campus API.</p></div>
      <button className="button button-primary timetable-add-button" type="button" onClick={openCreate}><Plus size={16} aria-hidden="true" /> Add timetable entry</button>
    </div>
    {optionsError && <div className="timetable-message timetable-error" role="alert"><span>Schedule options could not be loaded: {optionsError}</span><button className="timetable-retry" type="button" onClick={retry}>Retry</button></div>}
    {loadError && <div className="timetable-message timetable-error" role="alert"><span>Timetable could not be loaded: {loadError}</span><button className="timetable-retry" type="button" onClick={retry}>Retry</button></div>}
    {actionError && <p className="timetable-message timetable-error" role="alert">{actionError}</p>}
    {notice && <p className="timetable-message timetable-success" role="status">{notice}</p>}

    {formOpen && <section className="timetable-form-panel" aria-labelledby="timetable-form-heading">
      <div className="timetable-form-heading"><div><h3 id="timetable-form-heading">{editing ? 'Edit timetable entry' : 'Create timetable entry'}</h3><p>Choose a subject and one of its active assigned faculty members.</p></div><button className="timetable-icon-button" type="button" aria-label="Close timetable form" onClick={resetForm}><X size={16} /></button></div>
      <form className="timetable-form" onSubmit={(event) => void handleSave(event)}>
        <label>Department<select aria-label="Department" value={draft.department_id} onChange={(event) => setDraft({ ...draft, department_id: event.target.value, subject_id: '', faculty_user_id: '' })}><option value="">All departments</option>{(options?.departments ?? []).map((department) => <option value={department.id} key={department.id}>{department.code} · {department.name}</option>)}</select></label>
        <label>Semester<select aria-label="Semester" value={draft.semester_id} onChange={(event) => setDraft({ ...draft, semester_id: event.target.value, subject_id: '', faculty_user_id: '' })}><option value="">All semesters</option>{(options?.semesters ?? []).map((semester) => <option value={semester.id} key={semester.id}>Semester {semester.number} · {semester.academic_year}</option>)}</select></label>
        <label>Subject<select aria-label="Subject" required value={draft.subject_id} onChange={(event) => setDraft({ ...draft, subject_id: event.target.value, faculty_user_id: '' })}><option value="">Choose a subject</option>{subjectChoices.map((subject) => <option value={subject.id} key={subject.id}>{subject.code} · {subject.name}</option>)}</select></label>
        <label>Assigned faculty<select aria-label="Assigned faculty" required value={draft.faculty_user_id} disabled={!draft.subject_id} onChange={(event) => setDraft({ ...draft, faculty_user_id: event.target.value })}><option value="">{draft.subject_id ? 'Choose assigned faculty' : 'Choose a subject first'}</option>{facultyChoices.map((faculty) => <option value={faculty.user_id} key={faculty.user_id}>{faculty.name || faculty.email} · {faculty.employee_number}</option>)}</select></label>
        <label>Day<select aria-label="Day" required value={draft.weekday} onChange={(event) => setDraft({ ...draft, weekday: event.target.value as Weekday | '' })}><option value="">Choose a day</option>{weekdays.map((weekday) => <option value={weekday} key={weekday}>{titleCase(weekday)}</option>)}</select></label>
        <label>Start time<input aria-label="Start time" type="time" required value={draft.starts_at} onChange={(event) => setDraft({ ...draft, starts_at: event.target.value })} /></label>
        <label>End time<input aria-label="End time" type="time" required value={draft.ends_at} onChange={(event) => setDraft({ ...draft, ends_at: event.target.value })} /></label>
        {chosenSubject && <div className="timetable-subject-details"><strong>{chosenSubject.code} · {chosenSubject.name}</strong><span>{selectedDepartmentName(chosenSubject.department_id)} · {selectedSemesterLabel(chosenSubject.semester_id)}</span></div>}
        <div className="timetable-form-actions"><button className="button button-primary" type="submit" disabled={saving || optionsLoading}>{saving ? 'Saving…' : editing ? 'Save changes' : 'Create entry'}</button><button className="button button-quiet" type="button" onClick={resetForm} disabled={saving}>Cancel</button></div>
      </form>
    </section>}

    <div className="timetable-filters" aria-label="Timetable filters">
      <label>Department<select aria-label="Filter by department" value={departmentFilter} onChange={(event) => { setDepartmentFilter(event.target.value); setPage(1) }}><option value="">All departments</option>{(options?.departments ?? []).map((department) => <option key={department.id} value={department.id}>{department.code}</option>)}</select></label>
      <label>Semester<select aria-label="Filter by semester" value={semesterFilter} onChange={(event) => { setSemesterFilter(event.target.value); setPage(1) }}><option value="">All semesters</option>{(options?.semesters ?? []).map((semester) => <option key={semester.id} value={semester.id}>Sem {semester.number} · {semester.academic_year}</option>)}</select></label>
      <label>Faculty<select aria-label="Filter by faculty" value={facultyFilter} onChange={(event) => { setFacultyFilter(event.target.value); setPage(1) }}><option value="">All faculty</option>{(options?.faculty ?? []).map((faculty) => <option key={faculty.user_id} value={faculty.user_id}>{faculty.name || faculty.email}</option>)}</select></label>
      <label>Subject<select aria-label="Filter by subject" value={subjectFilter} onChange={(event) => { setSubjectFilter(event.target.value); setPage(1) }}><option value="">All subjects</option>{(options?.subjects ?? []).map((subject) => <option key={subject.id} value={subject.id}>{subject.code} · {subject.name}</option>)}</select></label>
      <label>Day<select aria-label="Filter by day" value={weekdayFilter} onChange={(event) => { setWeekdayFilter(event.target.value as Weekday | ''); setPage(1) }}><option value="">All days</option>{weekdays.map((weekday) => <option key={weekday} value={weekday}>{titleCase(weekday)}</option>)}</select></label>
    </div>
    <form className="timetable-search" onSubmit={(event) => { event.preventDefault(); setPage(1) }}><label className="visually-hidden" htmlFor="timetable-search">Search timetable</label><div className="timetable-search-input"><Search size={15} aria-hidden="true" /><input id="timetable-search" value={search} onChange={(event) => { setSearch(event.target.value); setPage(1) }} placeholder="Search subject, faculty, day, or time…" /></div><div className="timetable-view-toggle" role="group" aria-label="Timetable view"><button type="button" aria-pressed={viewMode === 'table'} onClick={() => setViewMode('table')}>List</button><button type="button" aria-pressed={viewMode === 'week'} onClick={() => setViewMode('week')}><CalendarDays size={14} /> Week</button></div></form>

    {(entriesLoading || optionsLoading) && <p className="timetable-load-message" role="status">Loading timetable records…</p>}
    {!entriesLoading && !loadError && !filteredEntries.length && <p className="timetable-empty" role="status">{entries.length || filtersActive || search ? 'No timetable entries match the selected filters.' : 'No timetable entries have been scheduled yet.'}</p>}
    {!entriesLoading && !loadError && filteredEntries.length > 0 && viewMode === 'week' && <div className="timetable-week-wrap" aria-label="Weekly timetable">{orderedSchedule.map(({ weekday, entries: dayEntries }) => <section className="timetable-day-column" key={weekday} aria-labelledby={`timetable-day-${weekday}`}><h3 id={`timetable-day-${weekday}`}>{titleCase(weekday)}</h3>{dayEntries.length ? <ol>{dayEntries.map((entry) => { const faculty = facultyById.get(entry.faculty_user_id); return <li className={entry.cancelled_at ? 'is-cancelled' : ''} key={entry.id}><span className="timetable-week-time"><Clock3 size={12} />{formatTime(entry.starts_at)}–{formatTime(entry.ends_at)}</span><strong>{entry.subject_code}</strong><span>{entry.subject_name}</span><small>{faculty?.name || faculty?.email || 'Faculty unavailable'}</small>{entry.cancelled_at && <em>Cancelled</em>}</li> })}</ol> : <p>No classes</p>}</section>)}</div>}
    {!entriesLoading && !loadError && filteredEntries.length > 0 && viewMode === 'table' && <div className="timetable-table-wrap"><table className="timetable-table"><thead><tr><th scope="col">Day and time</th><th scope="col">Subject</th><th scope="col">Department</th><th scope="col">Semester</th><th scope="col">Faculty</th><th scope="col">Status</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead><tbody>{pageEntries.map((entry) => { const faculty = facultyById.get(entry.faculty_user_id); return <tr key={entry.id}><td><strong>{titleCase(entry.weekday)}</strong><span className="timetable-cell-secondary">{formatTime(entry.starts_at)}–{formatTime(entry.ends_at)}</span></td><td><strong className="timetable-cell-primary">{entry.subject_code}</strong><span className="timetable-cell-secondary">{entry.subject_name}</span></td><td>{departmentsById.get(entry.department_id)?.code ?? '—'} · {departmentsById.get(entry.department_id)?.name ?? 'Unknown'}</td><td>{selectedSemesterLabel(entry.semester_id)}</td><td><strong className="timetable-cell-primary">{faculty?.name || 'Name not provided'}</strong><span className="timetable-cell-secondary">{faculty?.employee_number || faculty?.email || 'Faculty unavailable'}</span></td><td><span className={`timetable-status${entry.cancelled_at ? ' is-cancelled' : ''}`}>{entry.cancelled_at ? 'Cancelled' : 'Scheduled'}</span></td><td className="timetable-actions">{!entry.cancelled_at && <><button type="button" className="timetable-icon-button" aria-label={`Edit ${entry.subject_code} ${entry.weekday}`} onClick={() => openEdit(entry)}><Pencil size={14} /></button><button type="button" className="timetable-icon-button timetable-cancel-button" aria-label={`Cancel ${entry.subject_code} ${entry.weekday}`} onClick={() => void cancelEntry(entry)} disabled={cancellingId === entry.id}><Trash2 size={14} /></button></>}</td></tr> })}</tbody></table></div>}
    {!entriesLoading && !loadError && filteredEntries.length > 0 && <div className="timetable-pagination"><p>Showing {firstRow}–{lastRow} of {filteredEntries.length} entries</p><div className="timetable-pagination-controls"><label>Rows<select aria-label="Timetable rows per page" value={pageSize} onChange={(event) => { setPageSize(Number(event.target.value)); setPage(1) }}><option value={10}>10</option><option value={25}>25</option><option value={50}>50</option></select></label><button type="button" aria-label="Previous timetable page" disabled={currentPage <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}><ChevronLeft size={15} /></button><span>Page {currentPage} of {pageCount}</span><button type="button" aria-label="Next timetable page" disabled={currentPage >= pageCount} onClick={() => setPage((value) => Math.min(pageCount, value + 1))}><ChevronRight size={15} /></button></div></div>}
  </section>
}
