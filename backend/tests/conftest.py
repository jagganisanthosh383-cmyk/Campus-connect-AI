import os

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

# Tests use an isolated in-memory database and a non-production signing key.
os.environ["DATABASE_URL"] = "sqlite+pysqlite:///:memory:"
os.environ["AUTH_SECRET_KEY"] = "test-only-secret-key-that-is-not-used-outside-tests"
os.environ["CORS_ALLOWED_ORIGINS"] = (
    '["http://localhost:5173","http://127.0.0.1:5173","https://portal.example.edu"]'
)

from app.db.base import Base  # noqa: E402
from app.db.session import get_db  # noqa: E402
from app.core.auth_support import auth_limiter  # noqa: E402
from app.main import app  # noqa: E402

test_engine = create_engine(
    "sqlite+pysqlite://",
    connect_args={"check_same_thread": False},
    poolclass=StaticPool,
)
TestSessionLocal = sessionmaker(bind=test_engine, autoflush=False, expire_on_commit=False)


def override_get_db():
    with TestSessionLocal() as db:
        yield db


@pytest.fixture
def db_session():
    with TestSessionLocal() as db:
        yield db


@pytest.fixture(autouse=True)
def isolated_database():
    Base.metadata.drop_all(test_engine)
    Base.metadata.create_all(test_engine)
    app.dependency_overrides[get_db] = override_get_db
    yield
    app.dependency_overrides.clear()
    Base.metadata.drop_all(test_engine)


@pytest.fixture(autouse=True)
def isolated_auth_rate_limits():
    auth_limiter.reset()
    yield
    auth_limiter.reset()
