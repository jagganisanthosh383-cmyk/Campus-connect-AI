import argparse
from getpass import getpass
from datetime import datetime, timezone

from pydantic import EmailStr, TypeAdapter, ValidationError
from sqlalchemy import select

from app.core.security import hash_password, validate_new_password, verify_password
from app.db.session import SessionLocal
from app.models.entities import AuditLog, AuthToken, User, UserRole


def create_first_admin() -> int:
    with SessionLocal.begin() as db:
        if db.scalar(select(User.id).where(User.role == UserRole.ADMIN).limit(1)) is not None:
            print("An administrator already exists; no account was created.")
            return 1

    try:
        email = str(TypeAdapter(EmailStr).validate_python(input("Administrator email: "))).lower()
    except ValidationError:
        print("A valid email address is required.")
        return 2

    password = getpass("New administrator password (12-128 characters, 3 character classes): ")
    confirmation = getpass("Confirm administrator password: ")
    try:
        validate_new_password(password)
    except ValueError as exc:
        print(str(exc))
        return 2
    if password != confirmation:
        print("Passwords did not match.")
        return 2

    with SessionLocal.begin() as db:
        if db.scalar(select(User.id).where(User.role == UserRole.ADMIN).limit(1)) is not None:
            print("An administrator already exists; no account was created.")
            return 1
        if db.scalar(select(User.id).where(User.email == email)) is not None:
            print("That email address is already registered.")
            return 1
        user = User(email=email, password_hash=hash_password(password), role=UserRole.ADMIN)
        db.add(user)
        db.flush()
        db.add(
            AuditLog(
                action="admin.bootstrap",
                entity_type="user",
                entity_id=user.id,
                changes={"role": UserRole.ADMIN.value},
            )
        )
    print("Administrator account created.")
    return 0


def change_admin_password() -> int:
    try:
        email = str(TypeAdapter(EmailStr).validate_python(input("Administrator email: "))).lower()
    except ValidationError:
        print("A valid email address is required.")
        return 2

    with SessionLocal() as db:
        user = db.scalar(select(User).where(User.email == email))
        if user is None:
            print("No account exists for that email address.")
            return 1
        if user.role != UserRole.ADMIN:
            print("That account is not an administrator.")
            return 1
        user_id = user.id

    current_password = getpass("Current administrator password: ")
    new_password = getpass("New administrator password (12-128 characters, 3 character classes): ")
    confirmation = getpass("Confirm new administrator password: ")
    try:
        validate_new_password(new_password)
    except ValueError as exc:
        print(str(exc))
        return 2
    if new_password != confirmation:
        print("Passwords did not match.")
        return 2

    with SessionLocal.begin() as db:
        user = db.scalar(select(User).where(User.id == user_id))
        if user is None or user.role != UserRole.ADMIN:
            print("Administrator account could not be verified.")
            return 1
        if not verify_password(current_password, user.password_hash):
            print("Current password is incorrect.")
            return 1
        user.password_hash = hash_password(new_password)
        user.must_change_password = False
        user.auth_version += 1
        now = datetime.now(timezone.utc)
        db.query(AuthToken).filter(
            AuthToken.user_id == user.id,
            AuthToken.revoked_at.is_(None),
        ).update({AuthToken.revoked_at: now}, synchronize_session=False)
        db.add(
            AuditLog(
                actor_user_id=user.id,
                action="auth.password_changed_cli",
                entity_type="user",
                entity_id=user.id,
                changes={"result": "success"},
            )
        )

    print("Administrator password changed.")
    return 0


def purge_expired_auth_tokens() -> int:
    now = datetime.now(timezone.utc)
    with SessionLocal.begin() as db:
        removed = db.query(AuthToken).filter(AuthToken.expires_at <= now).delete(synchronize_session=False)
    print(f"Removed {removed} expired authentication tokens.")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Trusted local CampusConnect administration tasks")
    subparsers = parser.add_subparsers(dest="command", required=True)
    subparsers.add_parser("create-admin", help="create the first administrator if none exists")
    subparsers.add_parser("change-password", help="change an administrator password")
    subparsers.add_parser("purge-expired-auth-tokens", help="remove expired session and reset-token digests")
    arguments = parser.parse_args()
    if arguments.command == "create-admin":
        return create_first_admin()
    if arguments.command == "change-password":
        return change_admin_password()
    if arguments.command == "purge-expired-auth-tokens":
        return purge_expired_auth_tokens()
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
