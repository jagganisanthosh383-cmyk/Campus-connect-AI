import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { ChevronLeft, ChevronRight, Pencil, Plus, Search, UserRound, X } from 'lucide-react'
import type { AdminStudent, AdminStudentPage, DepartmentRecord, SemesterRecord } from '../../api/types'
import { useAuth } from '../auth/AuthContext'

interface StudentDraft {
  name: string
  email: string
  password: string
  hall_ticket_number: string
  phone_number: string
  department_id: string
  semester_id: string
  admission_year: string
}

function newStudentDraft(): StudentDraft {
  return {
    name: '',
    email: '',
    password: '',
    hall_ticket_number: '',
    phone_number: '',
    department_id: '',
    semester_id: '',
    admission_year: String(new Date().getFullYear()),
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'The request could not be completed.'
}

function semesterLabel(semester: SemesterRecord): string {
  return `Semester ${semester.number} · ${semester.academic_year}`
}

export function StudentManagement() {
  const { request } = useAuth()
  const [studentPage, setStudentPage] = useState<AdminStudentPage | null>(null)
  const [departments, setDepartments] = useState<DepartmentRecord[]>([])
  const [semesters, setSemesters] = useState<SemesterRecord[]>([])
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
  const [editingStudent, setEditingStudent] = useState<AdminStudent | null>(null)
  const [draft, setDraft] = useState<StudentDraft>(newStudentDraft)

  const readPage = useCallback(async (pageNumber: number, limit: number, search: string) => {
    const parameters = new URLSearchParams({ page: String(pageNumber), page_size: String(limit) })
    if (search) parameters.set('search', search)
    return request<AdminStudentPage>(`/admin/students?${parameters.toString()}`)
  }, [request])

  useEffect(() => {
    let isCurrent = true
    setIsLoading(true)
    setError('')
    void readPage(page, pageSize, appliedSearch).then((loadedPage) => {
      if (isCurrent) setStudentPage(loadedPage)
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
      request<SemesterRecord[]>('/admin/semesters'),
    ]).then(([loadedDepartments, loadedSemesters]) => {
      if (isCurrent) {
        setDepartments(loadedDepartments)
        setSemesters(loadedSemesters)
      }
    }).catch((loadError: unknown) => {
      if (isCurrent) setOptionsError(errorMessage(loadError))
    }).finally(() => {
      if (isCurrent) setIsOptionsLoading(false)
    })
    return () => { isCurrent = false }
  }, [request])

  const startCreate = () => {
    setEditingStudent(null)
    setDraft(newStudentDraft())
    setError('')
    setNotice('')
    setIsFormOpen(true)
  }

  const startEdit = (student: AdminStudent) => {
    setEditingStudent(student)
    setDraft({
      name: student.name || '',
      email: student.email,
      password: '',
      hall_ticket_number: student.hall_ticket_number,
      phone_number: student.phone_number || '',
      department_id: student.department_id,
      semester_id: student.semester_id,
      admission_year: String(student.admission_year),
    })
    setError('')
    setNotice('')
    setIsFormOpen(true)
  }

  const closeForm = () => {
    setIsFormOpen(false)
    setEditingStudent(null)
    setDraft(newStudentDraft())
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

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const passwordClasses = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/]
      .filter((pattern) => pattern.test(draft.password)).length
    if (!editingStudent && (draft.password.length < 12 || draft.password.length > 128 || passwordClasses < 3)) {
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
      hall_ticket_number: draft.hall_ticket_number.trim(),
      phone_number: draft.phone_number.trim() || null,
      department_id: draft.department_id,
      semester_id: draft.semester_id,
      admission_year: Number(draft.admission_year),
    }
    const payload = editingStudent ? profile : { ...profile, password: draft.password }
    const path = editingStudent ? `/admin/students/${editingStudent.user_id}` : '/admin/students'
    const method = editingStudent ? 'PATCH' : 'POST'
    setIsSaving(true)
    setError('')
    setNotice('')
    void request<AdminStudent>(path, { method, body: JSON.stringify(payload) }).then(() => {
      setNotice(editingStudent ? 'Student profile updated.' : 'Student account created.')
      setIsFormOpen(false)
      setEditingStudent(null)
      setDraft(newStudentDraft())
      if (!editingStudent && page !== 1) setPage(1)
      else setReloadKey((value) => value + 1)
    }).catch((saveError: unknown) => {
      setError(errorMessage(saveError))
    }).finally(() => {
      setIsSaving(false)
    })
  }

  const changeStatus = (student: AdminStudent) => {
    const nextActiveState = !student.is_active
    if (student.is_active && !window.confirm(`Deactivate ${student.name || student.email}? They will not be able to sign in.`)) {
      return
    }
    setStatusChangeId(student.user_id)
    setError('')
    setNotice('')
    void request<AdminStudent>(`/admin/students/${student.user_id}`, {
      method: 'PATCH',
      body: JSON.stringify({ is_active: nextActiveState }),
    }).then(() => {
      setNotice(nextActiveState ? 'Student account activated.' : 'Student account deactivated.')
      setReloadKey((value) => value + 1)
    }).catch((statusError: unknown) => {
      setError(errorMessage(statusError))
    }).finally(() => {
      setStatusChangeId(null)
    })
  }

  const total = studentPage?.total ?? 0
  const pageCount = Math.max(1, Math.ceil(total / pageSize))
  const firstResult = total === 0 ? 0 : (page - 1) * pageSize + 1
  const lastResult = Math.min(page * pageSize, total)

  return <section className="student-management" aria-labelledby="student-management-heading">
    <div className="student-management-heading">
      <div>
        <p className="student-management-kicker">CAMPUS DIRECTORY</p>
        <h2 id="student-management-heading">Student Management</h2>
        <p>Manage student profiles, academic placement, and account access.</p>
      </div>
      <button className="button button-primary student-add-button" type="button" onClick={startCreate}>
        <Plus size={16} aria-hidden="true" /> Add student
      </button>
    </div>

    {error && <p className="student-message student-error" role="alert">{error}</p>}
    {notice && <p className="student-message student-success" role="status">{notice}</p>}
    {optionsError && <p className="student-message student-error" role="alert">Department and semester options could not be loaded: {optionsError}</p>}

    {isFormOpen && <section className="student-form-panel" aria-labelledby="student-form-heading">
      <div className="student-form-heading">
        <div>
          <h3 id="student-form-heading">{editingStudent ? 'Edit student profile' : 'Create student account'}</h3>
          <p>{editingStudent ? 'Update the student profile and campus placement.' : 'This temporary password is hashed, never returned, and must be changed on first sign in. Use 12–128 characters across at least three character classes.'}</p>
        </div>
        <button className="student-icon-button" type="button" aria-label="Close student form" onClick={closeForm}>
          <X size={17} aria-hidden="true" />
        </button>
      </div>
      <form className="student-form" onSubmit={handleSubmit}>
        <label>
          Student name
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
        {!editingStudent && <label>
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
          Hall ticket number
          <input
            autoComplete="off"
            maxLength={40}
            required
            value={draft.hall_ticket_number}
            onChange={(event) => setDraft({ ...draft, hall_ticket_number: event.target.value })}
          />
        </label>
        <label>
          Phone number <span className="student-optional">Optional</span>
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
            disabled={isOptionsLoading}
            onChange={(event) => setDraft({ ...draft, department_id: event.target.value })}
          >
            <option value="">Choose a department</option>
            {departments.map((department) => <option key={department.id} value={department.id}>
              {department.code} · {department.name}
            </option>)}
          </select>
        </label>
        <label>
          Semester
          <select
            required
            value={draft.semester_id}
            disabled={isOptionsLoading}
            onChange={(event) => setDraft({ ...draft, semester_id: event.target.value })}
          >
            <option value="">Choose a semester</option>
            {semesters.map((semester) => <option key={semester.id} value={semester.id}>
              {semesterLabel(semester)}
            </option>)}
          </select>
        </label>
        <label>
          Admission year
          <input
            type="number"
            min={2000}
            max={2100}
            step={1}
            required
            value={draft.admission_year}
            onChange={(event) => setDraft({ ...draft, admission_year: event.target.value })}
          />
        </label>
        <div className="student-form-actions">
          <button className="button button-primary" type="submit" disabled={isSaving || isOptionsLoading}>
            {editingStudent ? 'Save changes' : 'Create student'}
          </button>
          <button className="button button-quiet" type="button" onClick={closeForm} disabled={isSaving}>Cancel</button>
        </div>
      </form>
    </section>}

    <form className="student-search" onSubmit={handleSearch}>
      <label htmlFor="student-search-input">Search students</label>
      <div className="student-search-controls">
        <div className="student-search-input-wrap">
          <Search size={16} aria-hidden="true" />
          <input
            id="student-search-input"
            type="search"
            maxLength={120}
            placeholder="Name, email, hall ticket, or phone"
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
          />
        </div>
        <button className="button button-quiet" type="submit">Search</button>
        {appliedSearch && <button className="button button-quiet" type="button" onClick={clearSearch}>Clear</button>}
      </div>
    </form>

    {isLoading && <p className="student-load-message" role="status">Loading students…</p>}
    <div className="student-table-wrap">
      <table className="student-table">
        <thead><tr>
          <th scope="col">Student</th>
          <th scope="col">Hall ticket</th>
          <th scope="col">Department</th>
          <th scope="col">Semester</th>
          <th scope="col">Admission</th>
          <th scope="col">Phone</th>
          <th scope="col">Account</th>
          <th scope="col"><span className="visually-hidden">Actions</span></th>
        </tr></thead>
        <tbody>
          {studentPage?.items.map((student) => <tr key={student.user_id}>
            <td>
              <div className="student-cell-primary">{student.name || '—'}</div>
              <div className="student-cell-secondary">{student.email}</div>
            </td>
            <td>{student.hall_ticket_number}</td>
            <td><span className="student-cell-primary">{student.department_code}</span><span className="student-cell-secondary">{student.department_name}</span></td>
            <td>Semester {student.semester_number}<span className="student-cell-secondary">{student.academic_year}</span></td>
            <td>{student.admission_year}</td>
            <td>{student.phone_number || '—'}</td>
            <td><span className={`student-status${student.is_active ? ' student-status-active' : ' student-status-inactive'}`}>
              {student.is_active ? 'Active' : 'Inactive'}
            </span></td>
            <td>
              <div className="student-row-actions">
                <button className="student-icon-button" type="button" aria-label={`Edit student ${student.name || student.email}`} onClick={() => startEdit(student)}>
                  <Pencil size={15} aria-hidden="true" />
                </button>
                <button
                  className={`student-status-action${student.is_active ? ' student-status-action-disable' : ''}`}
                  type="button"
                  disabled={statusChangeId === student.user_id}
                  onClick={() => changeStatus(student)}
                >
                  {statusChangeId === student.user_id ? 'Saving…' : student.is_active ? 'Deactivate' : 'Activate'}
                </button>
              </div>
            </td>
          </tr>)}
          {!isLoading && studentPage?.items.length === 0 && <tr>
            <td className="student-empty-cell" colSpan={8}>
              <UserRound size={19} aria-hidden="true" />
              <span>{appliedSearch ? 'No students match this search.' : 'No student records found.'}</span>
            </td>
          </tr>}
        </tbody>
      </table>
    </div>

    <div className="student-pagination">
      <p>{studentPage ? `Showing ${firstResult}–${lastResult} of ${total} students` : 'Student records are unavailable.'}</p>
      <div className="student-pagination-controls">
        <label>
          Rows
          <select
            aria-label="Rows per page"
            value={pageSize}
            onChange={(event) => { setPageSize(Number(event.target.value)); setPage(1) }}
          >
            {[10, 25, 50].map((size) => <option key={size} value={size}>{size}</option>)}
          </select>
        </label>
        <span>Page {page} of {pageCount}</span>
        <button className="student-icon-button" type="button" aria-label="Previous page" disabled={page <= 1 || isLoading} onClick={() => setPage((value) => value - 1)}>
          <ChevronLeft size={17} aria-hidden="true" />
        </button>
        <button className="student-icon-button" type="button" aria-label="Next page" disabled={page >= pageCount || isLoading} onClick={() => setPage((value) => value + 1)}>
          <ChevronRight size={17} aria-hidden="true" />
        </button>
      </div>
    </div>
  </section>
}
