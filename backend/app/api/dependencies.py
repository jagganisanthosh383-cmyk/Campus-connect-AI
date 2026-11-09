from collections.abc import Callable
from datetime import datetime, timezone
from uuid import UUID

import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.auth_support import token_digest
from app.core.security import decode_access_claims
from app.db.session import get_db
from app.models.entities import AuthToken, User, UserRole

bearer_scheme = HTTPBearer(auto_error=False)


def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    db: Session = Depends(get_db),
) -> User:
    unauthorized = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Invalid or expired access token",
        headers={"WWW-Authenticate": "Bearer"},
    )
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise unauthorized
    try:
        claims = decode_access_claims(credentials.credentials, get_settings())
        user_id: UUID = UUID(claims["sub"])
        token_id = UUID(claims["jti"])
    except (jwt.InvalidTokenError, ValueError, KeyError, TypeError):
        raise unauthorized from None

    user = db.get(User, user_id)
    now = datetime.now(timezone.utc)
    session = db.scalar(
        select(AuthToken).where(
            AuthToken.user_id == user_id,
            AuthToken.token_hash == token_digest(str(token_id)),
            AuthToken.purpose == "access",
            AuthToken.used_at.is_(None),
            AuthToken.revoked_at.is_(None),
            AuthToken.expires_at > now,
        )
    )
    if (
        user is None
        or not user.is_active
        or session is None
        or claims.get("ver", 0) != user.auth_version
    ):
        raise unauthorized
    return user


def require_roles(*roles: UserRole) -> Callable[..., User]:
    def role_dependency(user: User = Depends(get_current_user)) -> User:
        if user.role not in roles:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Insufficient permissions")
        if user.must_change_password:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Change your initial password to continue",
            )
        return user

    return role_dependency
