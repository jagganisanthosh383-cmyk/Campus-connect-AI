import pytest
from fastapi.testclient import TestClient
from fastapi.middleware.cors import CORSMiddleware
from pydantic import ValidationError

from app.core.config import Settings, get_settings
from app.main import app


client = TestClient(app)


@pytest.mark.parametrize(
    "origin",
    ["http://localhost:5173", "http://127.0.0.1:5173", "https://portal.example.edu"],
)
def test_configured_frontend_origin_is_allowed(origin):
    response = client.get("/docs", headers={"Origin": origin})

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == origin
    assert "access-control-allow-credentials" not in response.headers


def test_unconfigured_origin_is_not_allowed():
    response = client.get("/docs", headers={"Origin": "https://untrusted.example"})

    assert response.status_code == 200
    assert "access-control-allow-origin" not in response.headers


def test_application_uses_the_configured_cors_origin_list():
    cors = next(middleware for middleware in app.user_middleware if middleware.cls is CORSMiddleware)

    assert cors.kwargs["allow_origins"] == get_settings().cors_allowed_origins


def test_preflight_allows_api_method_authorization_and_json_headers():
    response = client.options(
        "/auth/login",
        headers={
            "Origin": "http://localhost:5173",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "authorization,content-type",
        },
    )

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == "http://localhost:5173"
    assert "POST" in response.headers["access-control-allow-methods"]
    allowed_headers = response.headers["access-control-allow-headers"].lower()
    assert "authorization" in allowed_headers
    assert "content-type" in allowed_headers
    assert "access-control-allow-credentials" not in response.headers


@pytest.mark.parametrize(
    "origin",
    ["*", "https://example.com/path", "file://local-app", "null"],
)
def test_cors_configuration_rejects_wildcards_and_non_origins(origin):
    with pytest.raises(ValidationError):
        Settings(
            database_url="sqlite+pysqlite:///:memory:",
            auth_secret_key="test-only-secret-key-that-is-not-used-outside-tests",
            cors_allowed_origins=[origin],
        )
