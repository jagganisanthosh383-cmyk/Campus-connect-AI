from fastapi.testclient import TestClient

from app.db.session import get_db
from app.main import app


class HealthyDatabase:
    def execute(self, _statement):
        return 1

    def close(self):
        pass


def test_health_returns_ok_when_database_query_succeeds():
    app.dependency_overrides[get_db] = lambda: HealthyDatabase()
    try:
        response = TestClient(app).get("/health")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    assert response.json() == {"status": "ok", "database": "ok"}


def test_health_returns_unavailable_when_database_query_fails():
    class BrokenDatabase(HealthyDatabase):
        def execute(self, _statement):
            raise RuntimeError("private connection detail")

    app.dependency_overrides[get_db] = lambda: BrokenDatabase()
    try:
        response = TestClient(app).get("/health")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 503
    assert response.json() == {"detail": "Database unavailable"}
    assert "private connection detail" not in response.text
