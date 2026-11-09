import base64
import hashlib
import hmac
import secrets
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import jwt

from app.core.config import Settings

ALGORITHM = "HS256"
TOKEN_ISSUER = "campusconnect-api"
TOKEN_AUDIENCE = "campusconnect-client"
PASSWORD_HASH_ITERATIONS = 600_000
PASSWORD_HASH_ALGORITHM = "pbkdf2_sha256"
COMMON_PASSWORDS = {
    "password123456",
    "password123!",
    "qwerty123456",
    "letmein12345",
    "welcome12345",
    "campusconnect123",
}


def validate_new_password(password: str) -> str:
    """Enforce a long password with at least three character classes."""
    if not isinstance(password, str) or not 12 <= len(password) <= 128:
        raise ValueError("Password must be between 12 and 128 characters")
    normalized = password.casefold()
    if normalized in COMMON_PASSWORDS or len(set(password)) < 5:
        raise ValueError("Choose a less common password")
    categories = (
        any(char.islower() for char in password),
        any(char.isupper() for char in password),
        any(char.isdigit() for char in password),
        any(not char.isalnum() for char in password),
    )
    if sum(categories) < 3:
        raise ValueError("Use at least three of lowercase, uppercase, numbers, and symbols")
    return password


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt, PASSWORD_HASH_ITERATIONS, dklen=32
    )
    salt_text = base64.urlsafe_b64encode(salt).decode("ascii").rstrip("=")
    digest_text = base64.urlsafe_b64encode(digest).decode("ascii").rstrip("=")
    return f"{PASSWORD_HASH_ALGORITHM}${PASSWORD_HASH_ITERATIONS}${salt_text}${digest_text}"


def verify_password(password: str, password_hash: str) -> bool:
    try:
        algorithm, iterations_text, salt_text, expected_text = password_hash.split("$", 3)
        iterations = int(iterations_text)
        if algorithm != PASSWORD_HASH_ALGORITHM or not 100_000 <= iterations <= 2_000_000:
            return False
        salt = _decode_base64(salt_text)
        expected = _decode_base64(expected_text)
        if len(salt) != 16 or len(expected) != 32:
            return False
    except (AttributeError, TypeError, ValueError):
        return False

    actual = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt, iterations, dklen=len(expected)
    )
    return hmac.compare_digest(actual, expected)


def _decode_base64(value: str) -> bytes:
    padded = value + "=" * (-len(value) % 4)
    return base64.b64decode(padded, altchars=b"-_", validate=True)


DUMMY_PASSWORD_HASH = hash_password(secrets.token_urlsafe(32))


def create_access_token(
    user_id: UUID,
    settings: Settings,
    *,
    token_id: UUID | None = None,
    auth_version: int = 0,
) -> tuple[str, int]:
    lifetime = timedelta(minutes=settings.access_token_expire_minutes)
    now = datetime.now(timezone.utc)
    claims = {
        "sub": str(user_id),
        "iss": TOKEN_ISSUER,
        "aud": TOKEN_AUDIENCE,
        "iat": now,
        "nbf": now,
        "exp": now + lifetime,
        "jti": str(token_id or uuid4()),
        "ver": auth_version,
        "typ": "access",
    }
    token = jwt.encode(claims, settings.auth_secret_key.get_secret_value(), algorithm=ALGORITHM)
    return token, int(lifetime.total_seconds())


def decode_access_token(token: str, settings: Settings) -> UUID:
    return UUID(decode_access_claims(token, settings)["sub"])


def decode_access_claims(token: str, settings: Settings) -> dict:
    claims = jwt.decode(
        token,
        settings.auth_secret_key.get_secret_value(),
        algorithms=[ALGORITHM],
        issuer=TOKEN_ISSUER,
        audience=TOKEN_AUDIENCE,
        options={"require": ["sub", "iss", "aud", "iat", "nbf", "exp", "jti", "typ"]},
    )
    if claims["typ"] != "access":
        raise jwt.InvalidTokenError("Invalid token type")
    # Tokens issued before auth-version tracking are accepted only when the user still
    # has the migration default version 0 and a matching stored session is present.
    if not isinstance(claims.get("ver", 0), int) or claims.get("ver", 0) < 0:
        raise jwt.InvalidTokenError("Invalid authentication version")
    UUID(claims["sub"])
    UUID(claims["jti"])
    return claims
