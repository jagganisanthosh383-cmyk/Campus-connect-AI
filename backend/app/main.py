from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.routes import router
from app.core.config import get_settings

app = FastAPI(title="CampusConnect AI API", version="0.1.0")
settings = get_settings()
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_allowed_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Accept", "Authorization", "Content-Type"],
)


class RequestSafetyMiddleware:
    def __init__(self, app, max_body_bytes: int) -> None:
        self.app = app
        self.max_body_bytes = max_body_bytes

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        headers = {key.lower(): value for key, value in scope.get("headers", [])}
        try:
            declared_size = int(headers.get(b"content-length", b"0"))
        except ValueError:
            declared_size = self.max_body_bytes + 1
        if declared_size > self.max_body_bytes:
            await self._too_large(send)
            return

        messages = []
        size = 0
        while True:
            message = await receive()
            messages.append(message)
            size += len(message.get("body", b""))
            if size > self.max_body_bytes:
                await self._too_large(send)
                return
            if not message.get("more_body", False):
                break

        message_index = 0

        async def replay_receive():
            nonlocal message_index
            if message_index < len(messages):
                message = messages[message_index]
                message_index += 1
                return message
            return {"type": "http.request", "body": b"", "more_body": False}

        async def secure_send(message):
            if message["type"] == "http.response.start":
                response_headers = list(message.get("headers", []))
                present = {key.lower() for key, _ in response_headers}
                additions = {
                    b"x-content-type-options": b"nosniff",
                    b"x-frame-options": b"DENY",
                    b"referrer-policy": b"no-referrer",
                    b"permissions-policy": b"camera=(), microphone=(), geolocation=()",
                    b"cache-control": b"no-store",
                }
                if settings.app_env.lower() in {"production", "prod"}:
                    additions[b"strict-transport-security"] = b"max-age=31536000; includeSubDomains"
                response_headers.extend((key, value) for key, value in additions.items() if key not in present)
                message["headers"] = response_headers
            await send(message)

        await self.app(scope, replay_receive, secure_send)

    async def _too_large(self, send) -> None:
        body = b'{"detail":"Request body is too large"}'
        headers = [
            (b"content-type", b"application/json"),
            (b"content-length", str(len(body)).encode()),
            (b"x-content-type-options", b"nosniff"),
            (b"x-frame-options", b"DENY"),
            (b"referrer-policy", b"no-referrer"),
            (b"permissions-policy", b"camera=(), microphone=(), geolocation=()"),
            (b"cache-control", b"no-store"),
        ]
        if settings.app_env.lower() in {"production", "prod"}:
            headers.append((b"strict-transport-security", b"max-age=31536000; includeSubDomains"))
        await send({
            "type": "http.response.start",
            "status": 413,
            "headers": headers,
        })
        await send({"type": "http.response.body", "body": body})


app.add_middleware(RequestSafetyMiddleware, max_body_bytes=settings.max_request_body_bytes)
app.include_router(router)
