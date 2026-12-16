# CampusConnect AI

CampusConnect AI is a single-college management platform with a FastAPI and MySQL backend. The backend includes authentication and account management, subjects and faculty assignments, enrollment, attendance, marks and results, and weekly timetables.

## Implemented backend features

- FastAPI `GET /health` checks the configured database connection.
- SQLAlchemy 2 models and Alembic history for users, student and faculty profiles, departments, semesters, subjects, faculty assignments, enrollments, attendance, assessments, marks, examination timetables, study plans, and audit logs.
- Passwords are stored as salted PBKDF2-HMAC-SHA256 hashes (600,000 iterations); new passwords are 12–128 characters and use at least three character classes. Plaintext passwords are never stored or returned.
- Bearer JWT access tokens are signed with `AUTH_SECRET_KEY`, include issuer, audience, expiry, session ID, and auth-version claims, and expire after 30 minutes by default. Hashed session IDs support logout and password-change revocation. Protected requests reload the current account and role from MySQL.
- Public registration is student-only and creates an inactive account pending administrator approval. The public payload cannot choose a role.
- Administrators can list accounts, activate pending student/faculty accounts, and provision student/faculty accounts. Admin roles can only be bootstrapped from the trusted local CLI.
- Administrators can manage departments, semesters, and subjects through authenticated APIs and the admin dashboard. Subjects reference existing department and semester records.
- Students can read only their own profile. Faculty subject and roster endpoints are filtered by their database assignments and enrollments.
- Admin-created student and faculty accounts must change their initial password before using academic functions. Existing accounts retain their status and are not forced to change.
- Login success/failure, logout, password changes/resets, account creation, activation, and existing academic corrections write audit events without secrets. Admins can review filtered, paginated audit history.
- Password recovery uses single-use, 30-minute token digests. Mail delivery is optional and uses campus SMTP configured through backend environment variables; reset requests return a generic response.
- Failed-login limits apply per client IP and per normalized account identifier; public student registration and reset requests are also rate-limited. Request-size limits, restrictive CORS, and baseline security response headers are enabled. These limits are process-local and must be paired with gateway throttling in a multi-worker or public deployment.
- Mobile sign-in uses unique E.164 identities that become eligible only after the signed-in user confirms the number by SMS OTP. Existing student/faculty contact numbers are not copied or trusted for authentication. OTP challenges expire after five minutes, are single-use, and store keyed HMAC digests with atomic attempt limits. OTP request, resend, and verification limits use the application database, so they are shared across API workers. A mock SMS adapter is the default outside production; it performs no network delivery and does not expose codes through an API or logs.

## Requirements

- Windows 10/11
- Python 3.12 or newer
- MySQL Server 8.0.46 (or a compatible MySQL 8 release) and an existing `campusconnect` database
- Node.js and npm will be used when the frontend stage begins

## Windows setup

Run these commands in PowerShell from the project root. `py -3.12` requires the Python 3.12 launcher to be installed and available on PATH.

```powershell
cd C:\Users\Santhosh\Downloads\Campus-connect\backend
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -e ".[dev]"
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
notepad .env
```

In `.env`, set the MySQL account and URL-encoded password in `DATABASE_URL`. Keep the real connection string and `AUTH_SECRET_KEY` in `backend/.env` only; `.env` is excluded by `backend/.gitignore`. Do not paste credentials into source files or share them in chat.

### Local frontend CORS configuration

Set `CORS_ALLOWED_ORIGINS` in `backend/.env` to a JSON array containing only the browser origins that should call the API. The example configuration allows the standard local React development origins `http://localhost:5173` and `http://127.0.0.1:5173`. The API is started at `http://127.0.0.1:8000` by the Uvicorn command below. A frontend using bearer tokens sends them in the `Authorization` header; cross-origin cookies are disabled.

For deployment, replace the local entries with the exact HTTPS origin(s) serving the frontend. Do not use `*`; the backend rejects wildcard and non-origin entries. An empty list allows no cross-origin browser origins.

Generate a signing secret and set or replace `AUTH_SECRET_KEY` in `.env` without printing it:

```powershell
@'
from pathlib import Path
import secrets

env_file = Path(".env")
lines = env_file.read_text(encoding="utf-8").splitlines()
secret = secrets.token_urlsafe(48)
for index, line in enumerate(lines):
    if line.startswith("AUTH_SECRET_KEY="):
        lines[index] = f"AUTH_SECRET_KEY={secret}"
        break
else:
    lines.append(f"AUTH_SECRET_KEY={secret}")
env_file.write_text("\n".join(lines) + "\n", encoding="utf-8")
print("AUTH_SECRET_KEY set in backend/.env; its value was not displayed.")
'@ | .\.venv\Scripts\python.exe -
```

Run backend tests and start the API:

```powershell
.\.venv\Scripts\python.exe -m pytest
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload
```

The tests use an isolated in-memory SQLite database. If applying migrations to an existing MySQL database, inspect its current schema and Alembic revision first. Never drop or recreate the database as part of routine development.

## First administrator setup

Create the first administrator from a trusted local PowerShell session after `.env` contains `DATABASE_URL` and `AUTH_SECRET_KEY`:

```powershell
cd C:\Users\Santhosh\Downloads\Campus-connect\backend
.\.venv\Scripts\python.exe -m app.cli create-admin
```

The CLI prompts for an email address and password twice with a hidden password prompt. Choose a unique password of 12–128 characters. It creates an administrator only if none exists and writes an audit event. Do not expose this command through HTTP, run it on an untrusted machine, or pass the password as a command argument. If an administrator already exists, the command refuses to create another.

## Authentication API

- `POST /auth/register`: public student-only registration. Send email, a 12–128 character password, roll number, department UUID, semester UUID, and admission year. The account stays inactive until an administrator verifies the enrollment claim and activates it.
- `POST /auth/login`: JSON email/password; returns a short-lived bearer token. Incorrect credentials return the same HTTP 401 response. Missing or malformed fields return HTTP 422.
- `POST /auth/mobile/request-otp` and `POST /auth/mobile/verify-otp`: request and verify a code for an already verified, active mobile login identity. Requests return a generic response; successful verification issues the same bearer session as email/password login.
- Authenticated mobile setup uses `GET /auth/mobile/status`, `POST /auth/mobile/verification/request` (requires the current password), and `POST /auth/mobile/verification/confirm`. Existing profile contact numbers do not enable mobile authentication.
- `GET /auth/me`: returns the signed-in account.
- `POST /auth/logout` revokes the active session. `POST /auth/change-password` verifies the current password, changes it, and revokes previous sessions.
- `POST /auth/password-reset/request` returns a generic 202 response. When SMTP is configured and the account is active, it sends a single-use reset link. `POST /auth/password-reset/confirm` consumes the link and revokes active sessions.
- `GET /admin/audit-logs?page=1&page_size=50&action=...`: administrator-only audit history.
- `GET /students/me`: returns only the signed-in student's profile.
- `GET /faculty/subjects` and `GET /faculty/subjects/{subject_id}/students`: faculty-only data scoped to assigned subjects.
- `GET /admin/users`, `POST /admin/users`, and `POST /admin/users/{user_id}/activate`: administrator-only account management. Managed account creation accepts only student or faculty roles.
- `GET`, `POST`, `PATCH`, and `DELETE /admin/departments`: administrator-only department management; item updates and deletes use `/admin/departments/{department_id}`.
- `GET`, `POST`, `PATCH`, and `DELETE /admin/semesters`: administrator-only semester management; item updates and deletes use `/admin/semesters/{semester_id}`.
- `GET`, `POST`, `PATCH`, and `DELETE /admin/subjects`: administrator-only subject management; item updates and deletes use `/admin/subjects/{subject_id}`. Subject writes validate their department and semester references.
- Academic deletes return HTTP 409 when dependent records exist.
- `GET /admin/students?page=1&page_size=25&search=...`: administrator-only searchable, paginated student directory. `POST /admin/students` creates a student login and profile; `PATCH /admin/students/{user_id}` edits the profile or changes account activation state.
- Student creation requires a name, email, initial 12–128 character password, hall ticket number, department, semester, and admission year. The API stores only the existing password hash and never returns it. Student deletion is handled by deactivating the account so academic history remains intact.

Send tokens in `Authorization: Bearer <token>`. Role mismatches return HTTP 403. Invalid, expired, or deactivated-account tokens return HTTP 401. Faculty requests for subjects they do not manage return HTTP 404 to avoid disclosing whether a subject exists.

## MySQL notes

- The SQLAlchemy URL uses the pure-Python `PyMySQL` driver.
- MySQL `DATETIME` does not preserve timezone information; application timestamps must be normalized consistently.
- No demo college records are inserted.
- Academic management uses the existing department, semester, and subject tables; no schema migration is required. Deletes are rejected when dependent academic records exist.
- Student management reuses the existing users and student profile tables. Migration `0005_student_profile_details` adds nullable profile name and phone fields so existing student records remain intact; hall ticket numbers reuse the unique `roll_number` field.
- Migration `0008_auth_security_state` adds safe-default password-change and auth-version fields plus an auth-token digest table for revocable sessions and reset tokens. It does not change or remove academic records.
- `backend/.env.example` documents optional campus SMTP, authentication throttling, and `TRUSTED_PROXY_CIDRS`. Forwarded client IP headers are honored only when the direct socket peer belongs to an explicitly trusted CIDR; without that setting, only the peer address is used. SMTP values belong only in the private backend environment.
- Production SMS uses Twilio. Configure `SMS_PROVIDER=twilio`, `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY`, `TWILIO_API_SECRET`, and exactly one of `TWILIO_FROM_NUMBER` or `TWILIO_MESSAGING_SERVICE_SID` in the private backend environment. Use a restricted API key that can create Messaging messages. Development and tests default to `SMS_PROVIDER=mock`.
- Migration `0009_mobile_otp_auth` additively adds nullable unique mobile identity and verification fields to `users`, plus an indexed OTP challenge table. Migration `0010_shared_auth_rate_limits` adds only a shared fixed-window counter table. Existing users and authentication records are not rewritten. Apply migrations through the approved database change process before enabling these features; neither migration was run as part of this implementation.
- Do not expose MySQL publicly. Use a dedicated application database account.

## Remaining production work

- Keep `.env` private. Changing `AUTH_SECRET_KEY` invalidates all existing access tokens.
- Serve over HTTPS outside local development.
- Email delivery requires college SMTP settings and must be tested by campus IT. MFA and email verification are not implemented.
- Non-OTP rate limiting remains per backend process; configure an upstream gateway/WAF limit before multi-worker/public operation. OTP-specific limits are shared using the configured SQL database. Add operational monitoring and validate college SMTP, HTTPS termination, and backup retention/recovery before production use.
- The [MySQL backup and recovery procedure](docs/mysql-backup-recovery.md) documents safe dump, verification, isolated restore testing, and recovery steps. No restore has been run against the college database.
- The administrator workspace manages academic and account records; the faculty workspace displays assigned subjects, timetable, attendance records, and assessments. The student dashboard remains future work.

## React frontend foundation

The React + TypeScript frontend lives in `frontend/`. It integrates the existing bearer-token login flow and role-protected routes. The administrator workspace manages academic records, and the faculty workspace reads its profile, assigned subjects, timetable, attendance, and assessments through authenticated backend APIs. The student route remains a placeholder.

Requirements: Node.js 20.19+ and npm. In PowerShell, start the backend in one terminal:

```powershell
cd C:\Users\Santhosh\Downloads\Campus-connect\backend
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload
```

In a second terminal, install and start the frontend:

```powershell
cd C:\Users\Santhosh\Downloads\Campus-connect\frontend
npm.cmd install
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
npm.cmd run dev
```

The frontend uses `VITE_API_BASE_URL` for the API URL and defaults to `http://127.0.0.1:8000`. Its local Vite origin is `http://127.0.0.1:5173`; ensure `backend/.env` has that origin (or `http://localhost:5173`) in the JSON array `CORS_ALLOWED_ORIGINS`. Set the production API URL at frontend build time and configure the backend with the exact deployed frontend origin. Never put backend credentials or signing keys in frontend environment variables; Vite variables are bundled for browser access.

Run frontend checks with `npm.cmd test` and `npm.cmd run build`. The access token is held in memory only, and sign out revokes the session before clearing it locally. Reloading the page requires signing in again. Client-side role guards are only navigation controls; backend authorization remains authoritative.
