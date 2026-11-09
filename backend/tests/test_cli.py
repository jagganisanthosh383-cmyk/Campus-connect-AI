import pytest

from app import cli
from app.core.security import hash_password, verify_password
from app.models.entities import AuditLog, User, UserRole
from conftest import TestSessionLocal

CURRENT_PASSWORD = "current-admin-password"
NEW_PASSWORD = "Replacement-admin-password-2026!"


@pytest.fixture
def cli_accounts(monkeypatch):
    monkeypatch.setattr(cli, "SessionLocal", TestSessionLocal)
    with TestSessionLocal.begin() as db:
        admin = User(
            email="admin-cli@example.com",
            password_hash=hash_password(CURRENT_PASSWORD),
            role=UserRole.ADMIN,
        )
        student = User(
            email="student-cli@example.com",
            password_hash=hash_password(CURRENT_PASSWORD),
            role=UserRole.STUDENT,
        )
        db.add_all([admin, student])
        db.flush()
        admin_id, student_id = admin.id, student.id
    return admin_id, student_id


def mock_cli_inputs(monkeypatch, email, passwords):
    monkeypatch.setattr("builtins.input", lambda _prompt: email)
    answers = iter(passwords)
    monkeypatch.setattr(cli, "getpass", lambda _prompt: next(answers))


def test_change_password_updates_admin_password_hash_version_and_audit(cli_accounts, monkeypatch, capsys):
    admin_id, _ = cli_accounts
    mock_cli_inputs(monkeypatch, "admin-cli@example.com", [CURRENT_PASSWORD, NEW_PASSWORD, NEW_PASSWORD])

    assert cli.change_admin_password() == 0
    with TestSessionLocal() as db:
        admin = db.get(User, admin_id)
        assert verify_password(NEW_PASSWORD, admin.password_hash)
        assert not verify_password(CURRENT_PASSWORD, admin.password_hash)
        assert admin.auth_version == 1
        assert db.query(AuditLog).filter_by(action="auth.password_changed_cli", entity_id=admin_id).count() == 1
    output = capsys.readouterr().out
    assert "password changed" in output
    assert CURRENT_PASSWORD not in output
    assert NEW_PASSWORD not in output


def test_change_password_rejects_incorrect_current_password(cli_accounts, monkeypatch):
    admin_id, _ = cli_accounts
    mock_cli_inputs(monkeypatch, "admin-cli@example.com", ["wrong-current-password", NEW_PASSWORD, NEW_PASSWORD])

    assert cli.change_admin_password() == 1
    with TestSessionLocal() as db:
        assert verify_password(CURRENT_PASSWORD, db.get(User, admin_id).password_hash)


def test_change_password_rejects_mismatched_confirmation(cli_accounts, monkeypatch):
    admin_id, _ = cli_accounts
    mock_cli_inputs(monkeypatch, "admin-cli@example.com", [CURRENT_PASSWORD, NEW_PASSWORD, "different-new-password"])

    assert cli.change_admin_password() == 2
    with TestSessionLocal() as db:
        assert verify_password(CURRENT_PASSWORD, db.get(User, admin_id).password_hash)


def test_change_password_rejects_non_admin_account(cli_accounts, monkeypatch):
    _, student_id = cli_accounts
    mock_cli_inputs(monkeypatch, "student-cli@example.com", [])

    assert cli.change_admin_password() == 1
    with TestSessionLocal() as db:
        student = db.get(User, student_id)
        assert verify_password(CURRENT_PASSWORD, student.password_hash)
