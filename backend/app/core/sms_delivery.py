"""SMS delivery adapters. The default adapter is a non-networked mock."""

from dataclasses import dataclass, field
import base64
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from app.core.config import Settings, get_settings


class SmsDeliveryError(RuntimeError):
    """A provider could not accept a message; contains no destination or OTP."""


class SmsProvider:
    def send(self, destination: str, message: str) -> None:
        raise NotImplementedError


@dataclass
class MockSmsProvider(SmsProvider):
    """Capture mock deliveries in memory for tests without sending network traffic."""

    deliveries: list[tuple[str, str]] = field(default_factory=list)

    def send(self, destination: str, message: str) -> None:
        self.deliveries.append((destination, message))

    def clear(self) -> None:
        self.deliveries.clear()


class TwilioSmsProvider(SmsProvider):
    def __init__(self, settings: Settings) -> None:
        self.settings = settings

    def send(self, destination: str, message: str) -> None:
        settings = self.settings
        url = (
            "https://api.twilio.com/2010-04-01/Accounts/"
            f"{settings.twilio_account_sid}/Messages.json"
        )
        form = {"To": destination, "Body": message}
        if settings.twilio_messaging_service_sid:
            form["MessagingServiceSid"] = settings.twilio_messaging_service_sid
        else:
            form["From"] = settings.twilio_from_number or ""
        credentials = f"{settings.twilio_api_key}:{settings.twilio_api_secret.get_secret_value()}"
        authorization = base64.b64encode(credentials.encode("utf-8")).decode("ascii")
        request = Request(
            url,
            data=urlencode(form).encode("utf-8"),
            headers={
                "Authorization": f"Basic {authorization}",
                "Content-Type": "application/x-www-form-urlencoded",
                "Accept": "application/json",
            },
            method="POST",
        )
        try:
            with urlopen(request, timeout=10) as response:
                if response.status < 200 or response.status >= 300:
                    raise SmsDeliveryError("SMS provider rejected the message")
        except (HTTPError, URLError, TimeoutError, OSError):
            raise SmsDeliveryError("SMS delivery failed") from None


_mock_provider = MockSmsProvider()


def get_mock_sms_provider() -> MockSmsProvider:
    """Return the in-memory mock instance for development and automated tests."""
    return _mock_provider


def get_sms_provider(settings: Settings | None = None) -> SmsProvider:
    settings = settings or get_settings()
    if settings.sms_provider == "mock":
        return _mock_provider
    if settings.sms_provider == "twilio":
        return TwilioSmsProvider(settings)
    raise RuntimeError("SMS provider is not configured")
