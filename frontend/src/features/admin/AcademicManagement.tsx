import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { BookOpen, Building2, CalendarDays, Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react'
import type { AdminSubject, DepartmentRecord, SemesterRecord } from '../../api/types'
import { useAuth } from '../auth/AuthContext'

interface AcademicRecords {
  departments: DepartmentRecord[]
  semesters: SemesterRecord[]
  subjects: AdminSubject[]
}

interface DepartmentDraft {
  code: string
  name: string
}

interface SemesterDraft {
  academic_year: string
  number: string
  starts_on: string
  ends_on: string
}

interface SubjectDraft {
  code: string
  name: string
  department_id: string
  semester_id: string
  credits: string
}

const emptyDepartment: DepartmentDraft = { code: '', name: '' }
const emptySemester: SemesterDraft = { academic_year: '', number: '', starts_on: '', ends_on: '' }
const emptySubject: SubjectDraft = {
  code: '', name: '', department_id: '', semester_id: '', credits: '3',
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'The request could not be completed.'
}

function semesterLabel(semester: SemesterRecord): string {
  return `Semester ${semester.number} · ${semester.academic_year}`
}

export function AcademicManagement() {
  const { request } = useAuth()
  const [records, setRecords] = useState<AcademicRecords | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [departmentDraft, setDepartmentDraft] = useState(emptyDepartment)
  const [semesterDraft, setSemesterDraft] = useState(emptySemester)
  const [subjectDraft, setSubjectDraft] = useState(emptySubject)
  const [editingDepartmentId, setEditingDepartmentId] = useState<string | null>(null)
  const [editingSemesterId, setEditingSemesterId] = useState<string | null>(null)
  const [editingSubjectId, setEditingSubjectId] = useState<string | null>(null)

  const loadRecords = useCallback(async () => {
    const [departments, semesters, subjects] = await Promise.all([
      request<DepartmentRecord[]>('/admin/departments'),
      request<SemesterRecord[]>('/admin/semesters'),
      request<AdminSubject[]>('/admin/subjects'),
    ])
    return { departments, semesters, subjects }
  }, [request])

  useEffect(() => {
    let isCurrent = true
    void loadRecords().then((loadedRecords) => {
      if (isCurrent) setRecords(loadedRecords)
    }).catch((loadError: unknown) => {
      if (isCurrent) setError(errorMessage(loadError))
    }).finally(() => {
      if (isCurrent) setIsLoading(false)
    })
    return () => { isCurrent = false }
  }, [loadRecords])

  const refreshRecords = async () => {
    setIsRefreshing(true)
    setError('')
    try {
      setRecords(await loadRecords())
    } catch (loadError) {
      setError(errorMessage(loadError))
    } finally {
      setIsRefreshing(false)
      setIsLoading(false)
    }
  }

  const performMutation = async (
    operation: () => Promise<unknown>,
    successMessage: string,
    resetForm: () => void,
  ) => {
    setIsSaving(true)
    setError('')
    setNotice('')
    try {
      await operation()
      setRecords(await loadRecords())
      setNotice(successMessage)
      resetForm()
    } catch (mutationError) {
      setError(errorMessage(mutationError))
    } finally {
      setIsSaving(false)
    }
  }

  const handleDepartmentSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const payload = {
      code: departmentDraft.code.trim(),
      name: departmentDraft.name.trim(),
    }
    const path = editingDepartmentId
      ? `/admin/departments/${editingDepartmentId}`
      : '/admin/departments'
    const method = editingDepartmentId ? 'PATCH' : 'POST'
    void performMutation(
      () => request(path, { method, body: JSON.stringify(payload) }),
      editingDepartmentId ? 'Department updated.' : 'Department added.',
      () => { setDepartmentDraft(emptyDepartment); setEditingDepartmentId(null) },
    )
  }

  const handleSemesterSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (semesterDraft.starts_on && semesterDraft.ends_on && semesterDraft.ends_on < semesterDraft.starts_on) {
      setError('Semester end date must not be before its start date.')
      return
    }
    const payload = {
      academic_year: semesterDraft.academic_year.trim(),
      number: Number(semesterDraft.number),
      starts_on: semesterDraft.starts_on || null,
      ends_on: semesterDraft.ends_on || null,
    }
    const path = editingSemesterId ? `/admin/semesters/${editingSemesterId}` : '/admin/semesters'
    const method = editingSemesterId ? 'PATCH' : 'POST'
    void performMutation(
      () => request(path, { method, body: JSON.stringify(payload) }),
      editingSemesterId ? 'Semester updated.' : 'Semester added.',
      () => { setSemesterDraft(emptySemester); setEditingSemesterId(null) },
    )
  }

  const handleSubjectSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const payload = {
      code: subjectDraft.code.trim(),
      name: subjectDraft.name.trim(),
      department_id: subjectDraft.department_id,
      semester_id: subjectDraft.semester_id,
      credits: Number(subjectDraft.credits),
    }
    const path = editingSubjectId ? `/admin/subjects/${editingSubjectId}` : '/admin/subjects'
    const method = editingSubjectId ? 'PATCH' : 'POST'
    void performMutation(
      () => request(path, { method, body: JSON.stringify(payload) }),
      editingSubjectId ? 'Subject updated.' : 'Subject added.',
      () => { setSubjectDraft(emptySubject); setEditingSubjectId(null) },
    )
  }

  const deleteRecord = (
    path: string,
    label: string,
    resetForm: () => void,
  ) => {
    if (!window.confirm(`Delete ${label}? This action cannot be undone.`)) return
    void performMutation(
      () => request<void>(path, { method: 'DELETE' }),
      `${label} deleted.`,
      resetForm,
    )
  }

  const cancelDepartmentEdit = () => {
    setDepartmentDraft(emptyDepartment)
    setEditingDepartmentId(null)
  }
  const cancelSemesterEdit = () => {
    setSemesterDraft(emptySemester)
    setEditingSemesterId(null)
  }
  const cancelSubjectEdit = () => {
    setSubjectDraft(emptySubject)
    setEditingSubjectId(null)
  }

  if (isLoading && !records) {
    return <p className="dashboard-message" role="status">Loading academic records…</p>
  }
  if (!records) {
    return <div className="academic-management">
      <p className="academic-error" role="alert">Academic records could not be loaded: {error}</p>
      <button className="button button-quiet" type="button" onClick={() => { void refreshRecords() }}>
        <RefreshCw size={15} aria-hidden="true" /> Try again
      </button>
    </div>
  }

  const departmentsById = new Map(records.departments.map((department) => [department.id, department]))
  const semestersById = new Map(records.semesters.map((semester) => [semester.id, semester]))

  return <section className="academic-management" aria-labelledby="academic-management-heading">
    <div className="academic-title-row">
      <div>
        <p className="academic-kicker">ACADEMIC SETUP</p>
        <h2 id="academic-management-heading">Academic Management</h2>
        <p>Manage departments, semesters, and the subjects assigned to each.</p>
      </div>
      <button
        className="button button-quiet"
        type="button"
        onClick={() => { void refreshRecords() }}
        disabled={isRefreshing || isSaving}
      >
        <RefreshCw size={15} aria-hidden="true" /> {isRefreshing ? 'Refreshing…' : 'Refresh'}
      </button>
    </div>

    {error && <p className="academic-error" role="alert">{error}</p>}
    {notice && <p className="academic-notice" role="status">{notice}</p>}

    <div className="academic-grid">
      <section className="academic-panel" aria-labelledby="departments-heading">
        <div className="academic-panel-heading">
          <Building2 size={18} aria-hidden="true" />
          <h3 id="departments-heading">Departments</h3>
          <span className="academic-count">{records.departments.length}</span>
        </div>
        <form className="academic-form" onSubmit={handleDepartmentSubmit}>
          <label>
            Department code
            <input
              aria-label="Department code"
              autoComplete="off"
              maxLength={20}
              minLength={2}
              pattern="[A-Za-z0-9][A-Za-z0-9._-]*"
              required
              value={departmentDraft.code}
              onChange={(event) => setDepartmentDraft({ ...departmentDraft, code: event.target.value })}
            />
          </label>
          <label>
            Department name
            <input
              aria-label="Department name"
              maxLength={120}
              required
              value={departmentDraft.name}
              onChange={(event) => setDepartmentDraft({ ...departmentDraft, name: event.target.value })}
            />
          </label>
          <div className="academic-form-actions">
            <button className="button button-primary academic-submit" type="submit" disabled={isSaving}>
              {editingDepartmentId ? <Pencil size={15} aria-hidden="true" /> : <Plus size={15} aria-hidden="true" />}
              {editingDepartmentId ? 'Save department' : 'Add department'}
            </button>
            {editingDepartmentId && <button className="button button-quiet" type="button" onClick={cancelDepartmentEdit}>
              <X size={15} aria-hidden="true" /> Cancel
            </button>}
          </div>
        </form>
        <ul className="academic-record-list">
          {records.departments.map((department) => <li className="academic-record" key={department.id}>
            <div className="academic-record-copy"><strong>{department.code}</strong><span>{department.name}</span></div>
            <div className="academic-record-actions">
              <button
                className="academic-action"
                type="button"
                aria-label={`Edit department ${department.name}`}
                onClick={() => {
                  setDepartmentDraft({ code: department.code, name: department.name })
                  setEditingDepartmentId(department.id)
                }}
              ><Pencil size={15} aria-hidden="true" /></button>
              <button
                className="academic-action academic-action-danger"
                type="button"
                aria-label={`Delete department ${department.name}`}
                disabled={isSaving}
                onClick={() => deleteRecord(
                  `/admin/departments/${department.id}`,
                  `department ${department.name}`,
                  () => { if (editingDepartmentId === department.id) cancelDepartmentEdit() },
                )}
              ><Trash2 size={15} aria-hidden="true" /></button>
            </div>
          </li>)}
          {!records.departments.length && <li className="academic-empty">No departments found.</li>}
        </ul>
      </section>

      <section className="academic-panel" aria-labelledby="semesters-heading">
        <div className="academic-panel-heading">
          <CalendarDays size={18} aria-hidden="true" />
          <h3 id="semesters-heading">Semesters</h3>
          <span className="academic-count">{records.semesters.length}</span>
        </div>
        <form className="academic-form" onSubmit={handleSemesterSubmit}>
          <label>
            Academic year
            <input
              aria-label="Academic year"
              inputMode="numeric"
              maxLength={9}
              pattern="[0-9]{4}-[0-9]{4}"
              placeholder="2026-2027"
              required
              value={semesterDraft.academic_year}
              onChange={(event) => setSemesterDraft({ ...semesterDraft, academic_year: event.target.value })}
            />
          </label>
          <label>
            Semester number
            <input
              aria-label="Semester number"
              type="number"
              min={1}
              step={1}
              required
              value={semesterDraft.number}
              onChange={(event) => setSemesterDraft({ ...semesterDraft, number: event.target.value })}
            />
          </label>
          <div className="academic-form-pair">
            <label>
              Starts on
              <input
                aria-label="Semester starts on"
                type="date"
                value={semesterDraft.starts_on}
                onChange={(event) => setSemesterDraft({ ...semesterDraft, starts_on: event.target.value })}
              />
            </label>
            <label>
              Ends on
              <input
                aria-label="Semester ends on"
                type="date"
                value={semesterDraft.ends_on}
                onChange={(event) => setSemesterDraft({ ...semesterDraft, ends_on: event.target.value })}
              />
            </label>
          </div>
          <div className="academic-form-actions">
            <button className="button button-primary academic-submit" type="submit" disabled={isSaving}>
              {editingSemesterId ? <Pencil size={15} aria-hidden="true" /> : <Plus size={15} aria-hidden="true" />}
              {editingSemesterId ? 'Save semester' : 'Add semester'}
            </button>
            {editingSemesterId && <button className="button button-quiet" type="button" onClick={cancelSemesterEdit}>
              <X size={15} aria-hidden="true" /> Cancel
            </button>}
          </div>
        </form>
        <ul className="academic-record-list">
          {records.semesters.map((semester) => <li className="academic-record" key={semester.id}>
            <div className="academic-record-copy">
              <strong>{semesterLabel(semester)}</strong>
              <span>{semester.starts_on || semester.ends_on
                ? `${semester.starts_on || 'Start date not set'} – ${semester.ends_on || 'End date not set'}`
                : 'Dates not set'}</span>
            </div>
            <div className="academic-record-actions">
              <button
                className="academic-action"
                type="button"
                aria-label={`Edit ${semesterLabel(semester)}`}
                onClick={() => {
                  setSemesterDraft({
                    academic_year: semester.academic_year,
                    number: String(semester.number),
                    starts_on: semester.starts_on || '',
                    ends_on: semester.ends_on || '',
                  })
                  setEditingSemesterId(semester.id)
                }}
              ><Pencil size={15} aria-hidden="true" /></button>
              <button
                className="academic-action academic-action-danger"
                type="button"
                aria-label={`Delete ${semesterLabel(semester)}`}
                disabled={isSaving}
                onClick={() => deleteRecord(
                  `/admin/semesters/${semester.id}`,
                  semesterLabel(semester),
                  () => { if (editingSemesterId === semester.id) cancelSemesterEdit() },
                )}
              ><Trash2 size={15} aria-hidden="true" /></button>
            </div>
          </li>)}
          {!records.semesters.length && <li className="academic-empty">No semesters found.</li>}
        </ul>
      </section>

      <section className="academic-panel academic-panel-wide" aria-labelledby="subjects-heading">
        <div className="academic-panel-heading">
          <BookOpen size={18} aria-hidden="true" />
          <h3 id="subjects-heading">Subjects</h3>
          <span className="academic-count">{records.subjects.length}</span>
        </div>
        <form className="academic-form academic-subject-form" onSubmit={handleSubjectSubmit}>
          <label>
            Subject code
            <input
              aria-label="Subject code"
              autoComplete="off"
              maxLength={30}
              minLength={2}
              pattern="[A-Za-z0-9][A-Za-z0-9._-]*"
              required
              value={subjectDraft.code}
              onChange={(event) => setSubjectDraft({ ...subjectDraft, code: event.target.value })}
            />
          </label>
          <label>
            Subject name
            <input
              aria-label="Subject name"
              maxLength={160}
              required
              value={subjectDraft.name}
              onChange={(event) => setSubjectDraft({ ...subjectDraft, name: event.target.value })}
            />
          </label>
          <label>
            Department
            <select
              aria-label="Subject department"
              required
              value={subjectDraft.department_id}
              onChange={(event) => setSubjectDraft({ ...subjectDraft, department_id: event.target.value })}
            >
              <option value="">Choose a department</option>
              {records.departments.map((department) => <option key={department.id} value={department.id}>
                {department.code} · {department.name}
              </option>)}
            </select>
          </label>
          <label>
            Semester
            <select
              aria-label="Subject semester"
              required
              value={subjectDraft.semester_id}
              onChange={(event) => setSubjectDraft({ ...subjectDraft, semester_id: event.target.value })}
            >
              <option value="">Choose a semester</option>
              {records.semesters.map((semester) => <option key={semester.id} value={semester.id}>
                {semesterLabel(semester)}
              </option>)}
            </select>
          </label>
          <label>
            Credits
            <input
              aria-label="Subject credits"
              type="number"
              min={1}
              max={30}
              step={1}
              required
              value={subjectDraft.credits}
              onChange={(event) => setSubjectDraft({ ...subjectDraft, credits: event.target.value })}
            />
          </label>
          <div className="academic-form-actions">
            <button className="button button-primary academic-submit" type="submit" disabled={isSaving}>
              {editingSubjectId ? <Pencil size={15} aria-hidden="true" /> : <Plus size={15} aria-hidden="true" />}
              {editingSubjectId ? 'Save subject' : 'Add subject'}
            </button>
            {editingSubjectId && <button className="button button-quiet" type="button" onClick={cancelSubjectEdit}>
              <X size={15} aria-hidden="true" /> Cancel
            </button>}
          </div>
        </form>
        <ul className="academic-record-list">
          {records.subjects.map((subject) => <li className="academic-record" key={subject.id}>
            <div className="academic-record-copy">
              <strong>{subject.code} · {subject.name}</strong>
              <span>{departmentsById.get(subject.department_id)?.name || 'Department unavailable'} · {
                semestersById.has(subject.semester_id)
                  ? semesterLabel(semestersById.get(subject.semester_id)!)
                  : 'Semester unavailable'
              } · {subject.credits} credits</span>
            </div>
            <div className="academic-record-actions">
              <button
                className="academic-action"
                type="button"
                aria-label={`Edit subject ${subject.code}`}
                onClick={() => {
                  setSubjectDraft({
                    code: subject.code,
                    name: subject.name,
                    department_id: subject.department_id,
                    semester_id: subject.semester_id,
                    credits: String(subject.credits),
                  })
                  setEditingSubjectId(subject.id)
                }}
              ><Pencil size={15} aria-hidden="true" /></button>
              <button
                className="academic-action academic-action-danger"
                type="button"
                aria-label={`Delete subject ${subject.code}`}
                disabled={isSaving}
                onClick={() => deleteRecord(
                  `/admin/subjects/${subject.id}`,
                  `subject ${subject.code}`,
                  () => { if (editingSubjectId === subject.id) cancelSubjectEdit() },
                )}
              ><Trash2 size={15} aria-hidden="true" /></button>
            </div>
          </li>)}
          {!records.subjects.length && <li className="academic-empty">No subjects found.</li>}
        </ul>
      </section>
    </div>
  </section>
}
