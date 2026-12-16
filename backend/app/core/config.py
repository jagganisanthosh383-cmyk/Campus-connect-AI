from functools import lru_cache
import ipaddress
from urllib.parse import urlsplit

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    database_url: str
    auth_secret_key: SecretStr = Field(min_length=32)
    access_token_expire_minutes: int = Field(default=30, ge=5, le=120)
    app_env: str = "development"
    log_level: str = "INFO"
    cors_allowed_origins: list[str] = Field(default_factory=list)
    max_request_body_bytes: int = Field(default=1_048_576, ge=1024, le=10_485_760)
    auth_login_failures_per_window: int = Field(default=12, ge=3, le=100)
    auth_login_window_seconds: int = Field(default=60, ge=10, le=3600)
    auth_registration_requests_per_window: int = Field(default=20, ge=1, le=100)
    auth_registration_window_seconds: int = Field(default=300, ge=30, le=3600)
    auth_password_reset_requests_per_window: int = Field(default=5, ge=1, le=50)
    auth_password_reset_window_seconds: int = Field(default=300, ge=30, le=3600)
    auth_mobile_otp_requests_per_window: int = Field(default=5, ge=1, le=20)
    auth_mobile_otp_request_window_seconds: int = Field(default=900, ge=60, le=3600)
    auth_mobile_otp_verifications_per_window: int = Field(default=10, ge=3, le=50)
    auth_mobile_otp_verification_window_seconds: int = Field(default=900, ge=60, le=3600)
    auth_mobile_otp_resend_cooldown_seconds: int = Field(default=60, ge=30, le=300)
    auth_mobile_otp_max_attempts: int = Field(default=5, ge=3, le=10)
    trusted_proxy_cidrs: list[str] = Field(default_factory=list)
    sms_provider: str = "mock"
    twilio_account_sid: str | None = None
    twilio_api_key: str | None = None
    twilio_api_secret: SecretStr = SecretStr("")
    twilio_from_number: str | None = None
    twilio_messaging_service_sid: str | None = None
    smtp_host: str | None = None
    smtp_port: int = Field(default=587, ge=1, le=65535)
    smtp_username: str | None = None
    smtp_password: SecretStr = SecretStr("")
    smtp_from_email: str | None = None
    smtp_starttls: bool = True
    smtp_timeout_seconds: int = Field(default=10, ge=3, le=30)
    frontend_reset_url: str = "http://127.0.0.1:5173/reset-password/confirm"
    analytics_attendance_threshold: float = Field(default=75, ge=0, le=100)
    analytics_assessment_threshold: float = Field(default=60, ge=0, le=100)
    analytics_min_attendance_sessions: int = Field(default=3, ge=1, le=100)
    analytics_min_assessments: int = Field(default=2, ge=1, le=100)
    analytics_trend_min_assessments: int = Field(default=4, ge=3, le=100)
    analytics_trend_min_dates: int = Field(default=3, ge=2, le=100)
    analytics_trend_change_threshold: float = Field(default=10, ge=1, le=100)
    analytics_attendance_risk_points: int = Field(default=30, ge=0, le=100)
    analytics_assessment_risk_points: int = Field(default=30, ge=0, le=100)
    analytics_decline_risk_points: int = Field(default=20, ge=0, le=100)
    analytics_medium_risk_score: int = Field(default=30, ge=1, le=100)
    analytics_high_risk_score: int = Field(default=60, ge=1, le=100)

    @model_validator(mode="after")
    def validate_analytics_risk_thresholds(self):
        if self.analytics_high_risk_score <= self.analytics_medium_risk_score:
            raise ValueError("High analytics risk score must exceed the medium risk score")
        return self

    @model_validator(mode="after")
    def validate_auth_delivery_settings(self):
        if bool(self.smtp_host) != bool(self.smtp_from_email):
            raise ValueError("SMTP_HOST and SMTP_FROM_EMAIL must be configured together")
        if (self.smtp_username is None) != (not self.smtp_password.get_secret_value()):
            raise ValueError("SMTP_USERNAME and SMTP_PASSWORD must be configured together")
        self.sms_provider = self.sms_provider.strip().lower()
        if self.sms_provider not in {"mock", "twilio"}:
            raise ValueError("SMS_PROVIDER must be either 'mock' or 'twilio'")
        if self.app_env.lower() in {"production", "prod"} and self.sms_provider != "twilio":
            raise ValueError("SMS_PROVIDER must be 'twilio' in production")
        if self.sms_provider == "twilio":
            if not self.twilio_account_sid or not self.twilio_api_key or not self.twilio_api_secret.get_secret_value():
                raise ValueError("Twilio Account SID, API key, and API secret must be configured")
            if bool(self.twilio_from_number) == bool(self.twilio_messaging_service_sid):
                raise ValueError("Configure exactly one Twilio sender number or messaging service SID")
        elif any((self.twilio_account_sid, self.twilio_api_key, self.twilio_api_secret.get_secret_value(), self.twilio_from_number, self.twilio_messaging_service_sid)):
            raise ValueError("Twilio credentials require SMS_PROVIDER='twilio'")
        self.trusted_proxy_cidrs = [str(ipaddress.ip_network(value, strict=False)) for value in self.trusted_proxy_cidrs]
        try:
            parsed = urlsplit(self.frontend_reset_url)
            parsed.port
        except ValueError as exc:
            raise ValueError("FRONTEND_RESET_URL must be a valid HTTP(S) URL") from exc
        if (
            parsed.scheme not in {"http", "https"}
            or not parsed.hostname
            or parsed.username is not None
            or parsed.password is not None
            or parsed.query
            or parsed.fragment
        ):
            raise ValueError("FRONTEND_RESET_URL must be an explicit HTTP(S) URL without credentials or query")
        if self.app_env.lower() in {"production", "prod"} and parsed.scheme != "https":
            raise ValueError("FRONTEND_RESET_URL must use HTTPS in production")
        return self

    @field_validator("cors_allowed_origins")
    @classmethod
    def validate_cors_allowed_origins(cls, origins: list[str]) -> list[str]:
        validated: list[str] = []
        for configured_origin in origins:
            origin = configured_origin.strip()
            try:
                parsed = urlsplit(origin)
                # Accessing .port also validates malformed/out-of-range ports.
                parsed.port
            except ValueError as exc:
                raise ValueError("CORS origins must be valid HTTP(S) origins") from exc
            expected_origin = f"{parsed.scheme}://{parsed.netloc}"
            if (
                parsed.scheme not in {"http", "https"}
                or not parsed.hostname
                or parsed.username is not None
                or parsed.password is not None
                or parsed.path not in {"", "/"}
                or parsed.query
                or parsed.fragment
                or origin.rstrip("/") != expected_origin
                or "*" in origin
            ):
                raise ValueError(
                    "CORS entries must be explicit HTTP(S) origins without paths or wildcards"
                )
            normalized = origin.rstrip("/")
            if normalized in validated:
                raise ValueError("CORS origins must not contain duplicates")
            validated.append(normalized)
        return validated

    model_config = SettingsConfigDict(
        env_file=".env", env_file_encoding="utf-8", extra="ignore", env_ignore_empty=True
    )


@lru_cache
def get_settings() -> Settings:
    return Settings()
