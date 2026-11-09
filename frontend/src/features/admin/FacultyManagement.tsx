import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { ChevronLeft, ChevronRight, Pencil, Plus, Search, UserRound, X } from 'lucide-react'
import type { AdminFaculty, AdminFacultyPage, AdminSubject, DepartmentRecord } from '../../api/types'
import { useAuth } from '../auth/AuthContext'

interface FacultyDraft {
  name: string
  email: string
  password: string
  employee_number: string
  phone_number: string
  department_id: string
  subject_ids: string[]
}

function newFacultyDraft(): FacultyDraft {
  return {
    name: '',
    email: '',
    password: '',
    employee_number: '',
    phone_number: '',
    department_id: '',
    subject_ids: [],
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'The request could not be completed.'
}

export function FacultyManagement() {
  const { request } = useAuth()
  const [facultyPage, setFacultyPage] = useState<AdminFacultyPage | null>(null)
  const [departments, setDepartments] = useState<DepartmentRecord[]>([])
  const [subjects, setSubjects] = useState<AdminSubject[]>([])
  const [searchText, setSearchText] = useState('')
  const [appliedSearch, setAppliedSearch] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)
  const [reloadKey, setReloadKey] = useState(0)
  const [isLoading, setIsLoading] = useState(true)
  const [isOptionsLoading, setIsOptionsLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [statusChangeId, setStatusChangeId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [optionsError, setOptionsError] = useState('')
  const [notice, setNotice] = useState('')
  const [isFormOpen, setIsFormOpen] = useState(false)
  const [editingFaculty, setEditingFaculty] = useState<AdminFaculty | null>(null)
  const [draft, setDraft] = useState<FacultyDraft>(newFacultyDraft)

  const readPage = useCallback(async (pageNumber: number, limit: number, search: string) => {
    const parameters = new URLSearchParams({ page: String(pageNumber), page_size: String(limit) })
    if (search) parameters.set('search', search)
    return request<AdminFacultyPage>(`/admin/faculty?${parameters.toString()}`)
  }, [request])

  useEffect(() => {
    let isCurrent = true
    setIsLoading(true)
    setError('')
    void readPage(page, pageSize, appliedSearch).then((loadedPage) => {
      if (isCurrent) setFacultyPage(loadedPage)
    }).catch((loadError: unknown) => {
      if (isCurrent) setError(errorMessage(loadError))
    }).finally(() => {
      if (isCurrent) setIsLoading(false)
    })
    return () => { isCurrent = false }
  }, [readPage, page, pageSize, appliedSearch, reloadKey])

  useEffect(() => {
    let isCurrent = true
    void Promise.all([
      request<DepartmentRecord[]>('/admin/departments'),
      request<AdminSubject[]>('/admin/subjects'),
    ]).then(([loadedDepartments, loadedSubjects]) => {
      if (isCurrent) {
        setDepartments(loadedDepartments)
        setSubjects(loadedSubjects)
      }
    }).catch((loadError: unknown) => {
      if (isCurrent) setOptionsError(errorMessage(loadError))
    }).finally(() => {
      if (isCurrent) setIsOptionsLoading(false)
    })
    return () => { isCurrent = false }
  }, [request])

  const subjectById = useMemo(
    () => new Map(subjects.map((subject) => [subject.id, subject])),
    [subjects],
  )
  const departmentById = useMemo(
    () => new Map(departments.map((department) => [department.id, department])),
    [departments],
  )

  const startCreate = () => {
    setEditingFaculty(null)
    setDraft(newFacultyDraft())
    setError('')
    setNotice('')
    setIsFormOpen(true)
  }

  const startEdit = (faculty: AdminFaculty) => {
    setEditingFaculty(faculty)
    setDraft({
      name: faculty.name || '',
      email: faculty.email,
      password: '',
      employee_number: faculty.employee_number,
      phone_number: faculty.phone_number || '',
      department_id: faculty.department_id,
      subject_ids: [...faculty.subject_ids],
    })
    setError('')
    setNotice('')
    setIsFormOpen(true)
  }

  const closeForm = () => {
    setIsFormOpen(false)
    setEditingFaculty(null)
    setDraft(newFacultyDraft())
  }

  const handleSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setPage(1)
    setAppliedSearch(searchText.trim())
  }

  const clearSearch = () => {
    setSearchText('')
    setAppliedSearch('')
    setPage(1)
  }

  const toggleSubject = (subjectId: string) => {
    setDraft((current) => ({
      ...current,
      subject_ids: current.subject_ids.includes(subjectId)
        ? current.subject_ids.filter((id) => id !== subjectId)
        : [...current.subject_ids, subjectId],
    }))
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const passwordClasses = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/]
      .filter((pattern) => pattern.test(draft.password)).length
    if (!editingFaculty && (draft.password.length < 12 || draft.password.length > 128 || passwordClasses < 3)) {
      setError('Use 12–128 characters and at least three of lowercase, uppercase, numbers, and symbols.')
      return
    }
    if (draft.phone_number && !/^\+?[0-9][0-9\s().-]{6,31}$/.test(draft.phone_number.trim())) {
      setError('Enter a valid phone number using digits and standard phone punctuation.')
      return
    }

    const profile = {
      name: draft.name.trim(),
      email: draft.email.trim(),
      employee_number: draft.employee_number.trim(),
      phone_number: draft.phone_number.trim() || null,
      department_id: draft.department_id,
      subject_ids: draft.subject_ids,
    }
    const payload = editingFaculty ? profile : { ...profile, password: draft.password }
    const path = editingFaculty ? `/admin/faculty/${editingFaculty.user_id}` : '/admin/faculty'
    const method = editingFaculty ? 'PATCH' : 'POST'
    setIsSaving(true)
    setError('')
    setNotice('')
    void request<AdminFaculty>(path, { method, body: JSON.stringify(payload) }).then(() => {
      setNotice(editingFaculty ? 'Faculty profile updated.' : 'Faculty account created.')
      setIsFormOpen(false)
      setEditingFaculty(null)
      setDraft(newFacultyDraft())
      if (!editingFaculty) {
        setSearchText('')
        setAppliedSearch('')
      }
      if (page !== 1) setPage(1)
      else setReloadKey((value) => value + 1)
    }).catch((saveError: unknown) => {
      setError(errorMessage(saveError))
    }).finally(() => {
      setIsSaving(false)
    })
  }

  const changeStatus = (faculty: AdminFaculty) => {
    const nextActiveState = !faculty.is_active
    if (faculty.is_active && !window.confirm(
      `Deactivate ${faculty.name || faculty.email}? They will not be able to sign in.`,
    )) {
      return
    }
    setStatusChangeId(faculty.user_id)
    setError('')
    setNotice('')
    void request<AdminFaculty>(`/admin/faculty/${faculty.user_id}`, {
      method: 'PATCH',
      body: JSON.stringify({ is_active: nextActiveState }),
    }).then(() => {
      setNotice(nextActiveState ? 'Faculty account activated.' : 'Faculty account deactivated.')
      setReloadKey((value) => value + 1)
    }).catch((statusError: unknown) => {
      setError(errorMessage(statusError))
    }).finally(() => {
      setStatusChangeId(null)
    })
  }

  const total = facultyPage?.total ?? 0
  const pageCount = Math.max(1, Math.ceil(total / pageSize))
  const firstResult = total === 0 ? 0 : (page - 1) * pageSize + 1
  const lastResult = Math.min(page * pageSize, total)

  return <section className="faculty-management" aria-labelledby="faculty-management-heading">
    <div className="faculty-management-heading">
      <div>
        <p className="faculty-management-kicker">TEACHING DIRECTORY</p>
        <h2 id="faculty-management-heading">Faculty Management</h2>
        <p>Manage faculty accounts, department assignments, and teaching subjects.</p>
      </div>
      <button className="button button-primary faculty-add-button" type="button" onClick={startCreate}>
        <Plus size={16} aria-hidden="true" /> Add faculty
      </button>
    </div>

    {error && <p className="faculty-message faculty-error" role="alert">{error}</p>}
    {notice && <p className="faculty-message faculty-success" role="status">{notice}</p>}
    {optionsError && <p className="faculty-message faculty-error" role="alert">
      Department and subject options could not be loaded: {optionsError}
    </p>}

    {isFormOpen && <section className="faculty-form-panel" aria-labelledby="faculty-form-heading">
      <div className="faculty-form-heading">
        <div>
          <h3 id="faculty-form-heading">{editingFaculty ? 'Edit faculty profile' : 'Create faculty account'}</h3>
          <p>{editingFaculty
            ? 'Update the faculty profile and assigned subjects.'
            : 'This temporary password is hashed, never returned, and must be changed on first sign in. Use 12–128 characters across at least three character classes.'}</p>
        </div>
        <button className="faculty-icon-button" type="button" aria-label="Close faculty form" onClick={closeForm}>
          <X size={17} aria-hidden="true" />
        </button>
      </div>
      <form className="faculty-form" onSubmit={handleSubmit}>
        <label>
          Faculty name
          <input
            autoComplete="name"
            maxLength={160}
            required
            value={draft.name}
            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
          />
        </label>
        <label>
          Email address
          <input
            autoComplete="email"
            type="email"
            maxLength={320}
            required
            value={draft.email}
            onChange={(event) => setDraft({ ...draft, email: event.target.value })}
          />
        </label>
        {!editingFaculty && <label>
          Initial password
          <input
            autoComplete="new-password"
            type="password"
            minLength={12}
            maxLength={128}
            required
            value={draft.password}
            onChange={(event) => setDraft({ ...draft, password: event.target.value })}
          />
        </label>}
        <label>
          Employee ID
          <input
            autoComplete="off"
            maxLength={40}
            required
            value={draft.employee_number}
            onChange={(event) => setDraft({ ...draft, employee_number: event.target.value })}
          />
        </label>
        <label>
          Phone number <span className="faculty-optional">Optional</span>
          <input
            autoComplete="tel"
            type="tel"
            maxLength={32}
            value={draft.phone_number}
            onChange={(event) => setDraft({ ...draft, phone_number: event.target.value })}
          />
        </label>
        <label>
          Department
          <select
            required
            value={draft.department_id}
            disabled={isOptionsLoading || departments.length === 0}
            onChange={(event) => setDraft({ ...draft, department_id: event.target.value })}
          >
            <option value="">Choose a department</option>
            {departments.map((department) => <option key={department.id} value={department.id}>
              {department.code} · {department.name}
            </option>)}
          </select>
        </label>
        <fieldset className="faculty-subject-fieldset" disabled={isOptionsLoading}>
          <legend>Assigned subjects</legend>
          <p>Select any existing subjects this faculty member teaches.</p>
          {subjects.length > 0 ? <div className="faculty-subject-options">
            {subjects.map((subject) => {
              const department = departmentById.get(subject.department_id)
              return <label key={subject.id}>
                <input
                  type="checkbox"
                  checked={draft.subject_ids.includes(subject.id)}
                  onChange={() => toggleSubject(subject.id)}
                />
                <span><strong>{subject.code}</strong> · {subject.name}
                  {department && <small>{department.code}</small>}
                </span>
              </label>
            })}
          </div> : <div className="faculty-subject-empty">
            {isOptionsLoading ? 'Loading subjects…' : 'No subjects are available yet.'}
          </div>}
        </fieldset>
        <div className="faculty-form-actions">
          <button className="button button-primary" type="submit" disabled={isSaving || isOptionsLoading || departments.length === 0}>
            {isSaving ? 'Saving…' : editingFaculty ? 'Save changes' : 'Create faculty'}
          </button>
          <button className="button button-quiet" type="button" onClick={closeForm} disabled={isSaving}>
            Cancel
          </button>
        </div>
      </form>
    </section>}

    <form className="faculty-search" onSubmit={handleSearch}>
      <label htmlFor="faculty-search-input">Search faculty</label>
      <div className="faculty-search-controls">
        <div className="faculty-search-input-wrap">
          <Search size={16} aria-hidden="true" />
          <input
            id="faculty-search-input"
            type="search"
            maxLength={120}
            placeholder="Name, email, employee ID, phone, or department"
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
          />
        </div>
        <button className="button button-quiet" type="submit">Search</button>
        {appliedSearch && <button className="button button-quiet" type="button" onClick={clearSearch}>Clear</button>}
      </div>
    </form>

    {isLoading && <p className="faculty-load-message" role="status">Loading faculty…</p>}
    <div className="faculty-table-wrap">
      <table className="faculty-table">
        <thead><tr>
          <th scope="col">Faculty member</th>
          <th scope="col">Employee ID</th>
          <th scope="col">Department</th>
          <th scope="col">Assigned subjects</th>
          <th scope="col">Phone</th>
          <th scope="col">Account</th>
          <th scope="col"><span className="visually-hidden">Actions</span></th>
        </tr></thead>
        <tbody>
          {facultyPage?.items.map((faculty) => {
            const assignedSubjects = faculty.subject_ids
              .map((subjectId) => subjectById.get(subjectId))
              .filter((subject): subject is AdminSubject => Boolean(subject))
            return <tr key={faculty.user_id}>
              <td>
                <div className="faculty-cell-primary">{faculty.name || 'Name not provided'}</div>
                <div className="faculty-cell-secondary">{faculty.email}</div>
              </td>
              <td>{faculty.employee_number}</td>
              <td><span className="faculty-cell-primary">{faculty.department_code}</span>
                <span className="faculty-cell-secondary">{faculty.department_name}</span></td>
              <td>
                {assignedSubjects.length > 0
                  ? <div className="faculty-subject-chips">
                    {assignedSubjects.slice(0, 3).map((subject) => <span key={subject.id}>{subject.code}</span>)}
                    {assignedSubjects.length > 3 && <span>+{assignedSubjects.length - 3}</span>}
                  </div>
                  : faculty.subject_ids.length > 0
                    ? `${faculty.subject_ids.length} assigned`
                    : <span className="faculty-cell-secondary">None</span>}
              </td>
              <td>{faculty.phone_number || '—'}</td>
              <td><span className={`faculty-status${faculty.is_active ? ' faculty-status-active' : ' faculty-status-inactive'}`}>
                {faculty.is_active ? 'Active' : 'Inactive'}
              </span></td>
              <td>
                <div className="faculty-row-actions">
                  <button
                    className="faculty-icon-button"
                    type="button"
                    aria-label={`Edit faculty ${faculty.name || faculty.email}`}
                    onClick={() => startEdit(faculty)}
                  >
                    <Pencil size={15} aria-hidden="true" />
                  </button>
                  <button
                    className={`faculty-status-action${faculty.is_active ? ' faculty-status-action-disable' : ''}`}
                    type="button"
                    disabled={statusChangeId === faculty.user_id}
                    onClick={() => changeStatus(faculty)}
                  >
                    {statusChangeId === faculty.user_id ? 'Saving…' : faculty.is_active ? 'Deactivate' : 'Activate'}
                  </button>
                </div>
              </td>
            </tr>
          })}
          {!isLoading && facultyPage?.items.length === 0 && <tr>
            <td className="faculty-empty-cell" colSpan={7}>
              <UserRound size={19} aria-hidden="true" />
              <span>{appliedSearch ? 'No faculty match this search.' : 'No faculty records found.'}</span>
            </td>
          </tr>}
        </tbody>
      </table>
    </div>

    <div className="faculty-pagination">
      <p>{facultyPage ? `Showing ${firstResult}–${lastResult} of ${total} faculty` : 'Faculty records are unavailable.'}</p>
      <div className="faculty-pagination-controls">
        <label>
          Rows
          <select
            aria-label="Faculty rows per page"
            value={pageSize}
            onChange={(event) => { setPageSize(Number(event.target.value)); setPage(1) }}
          >
            {[10, 25, 50].map((size) => <option key={size} value={size}>{size}</option>)}
          </select>
        </label>
        <span>Page {page} of {pageCount}</span>
        <button className="faculty-icon-button" type="button" aria-label="Previous faculty page" disabled={page <= 1 || isLoading} onClick={() => setPage((value) => value - 1)}>
          <ChevronLeft size={17} aria-hidden="true" />
        </button>
        <button className="faculty-icon-button" type="button" aria-label="Next faculty page" disabled={page >= pageCount || isLoading} onClick={() => setPage((value) => value + 1)}>
          <ChevronRight size={17} aria-hidden="true" />
        </button>
      </div>
    </div>
  </section>
}
