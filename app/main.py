import contextvars
import json
import logging
import os
import time
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone

import httpx
import sentry_sdk
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from postgrest.exceptions import APIError
from slowapi.errors import RateLimitExceeded
from slowapi.middleware import SlowAPIMiddleware
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.base import BaseHTTPMiddleware

from app.admin.router import router as admin_router
from app.analytics.router import router as analytics_router
from app.auth.dependencies import prime_jwks_cache
from app.auth.router import router as auth_router
from app.chat.router import router as chat_router
from app.config import settings
from app.core.exceptions import (
    create_error_response,
    global_exception_handler,
    postgrest_exception_handler,
    timeout_exception_handler,
)
from app.core.rate_limit import limiter
from app.core.responses import SuccessResponse
from app.db.supabase import supabase
from app.doses.router import router as doses_router
from app.feedback.router import router as feedback_router
from app.medicines.router import router as medicines_router
from app.profile.router import router as profile_router
from app.provider.router import router as provider_router
from app.reminders.router import router as reminders_router
from app.routers.assignments import router as assignments_router
from app.services.adherence_intelligence.intelligence_router import (
    router as intelligence_router,
)
from app.wellness.router import router as wellness_router

_sentry_dsn = os.environ.get("SENTRY_DSN", "").strip()
_env = os.environ.get("ENVIRONMENT", "development").lower()
# ponytail: only enable Sentry when explicitly configured; keep PII off for health data
if _sentry_dsn:
    sentry_sdk.init(
        dsn=_sentry_dsn,
        send_default_pii=False,
        enable_logs=True,  # pyrefly: ignore[unexpected-keyword]
        traces_sample_rate=float(os.environ.get("SENTRY_TRACES_SAMPLE_RATE", "0.1" if _env == "production" else "1.0")),
        environment=_env,
    )

request_id_ctx = contextvars.ContextVar("request_id", default="-")


class JsonFormatter(logging.Formatter):
    def format(self, record):
        payload = {
            "ts": datetime.now(timezone.utc).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "request_id": request_id_ctx.get(),
            "message": record.getMessage(),
        }
        if record.exc_info:
            payload["exc"] = self.formatException(record.exc_info)
        return json.dumps(payload)


handler = logging.StreamHandler()
handler.setFormatter(JsonFormatter())

root_logger = logging.getLogger()
root_logger.setLevel(logging.INFO)
root_logger.handlers = [handler]

logger = logging.getLogger("adhera.main")

_SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
}


class RequestIDMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        request_id = request.headers.get("X-Request-ID", str(uuid.uuid4()))
        token = request_id_ctx.set(request_id)
        start = time.perf_counter()
        try:
            response = await call_next(request)
            duration_ms = round((time.perf_counter() - start) * 1000, 1)
            response.headers["X-Request-ID"] = request_id
            for k, v in _SECURITY_HEADERS.items():
                response.headers.setdefault(k, v)
            log_fn = logger.warning if duration_ms >= 3000 else logger.info
            log_fn("%s %s %d %.1fms", request.method, request.url.path, response.status_code, duration_ms)
            return response
        finally:
            request_id_ctx.reset(token)

_DEV_LOCALHOST_ORIGINS = [
    "http://localhost:3000",
    "http://localhost:8080",
    "http://127.0.0.1:3000",
    "http://127.0.0.1:8080",
]


def _get_cors_origins() -> list[str]:
    """Validate CORS_ORIGIN on startup; raise RuntimeError in production for unsafe values."""
    origin = (settings.CORS_ORIGIN or "").strip()
    env = settings.ENVIRONMENT.lower()

    if env == "production":
        if not origin or origin == "*":
            raise RuntimeError(
                "CORS_ORIGIN must be explicitly set to your frontend domain in production"
            )
        origins = [o.strip() for o in origin.split(",") if o.strip()]
        for o in origins:
            if o in ("*", "http://localhost:8080", "http://localhost:3000", "http://127.0.0.1:8080", "http://127.0.0.1:3000"):
                raise RuntimeError(
                    f"CORS_ORIGIN cannot contain unsafe origin '{o}' in production"
                )
        logger.info("CORS [production] allow_origins=%s", origins)
        return origins

    # Development: merge configured origin with localhost defaults
    configured = [o.strip() for o in origin.split(",") if o.strip()] if origin else []
    origins = list(dict.fromkeys(configured + _DEV_LOCALHOST_ORIGINS))  # deduplicated
    logger.info("CORS [%s] allow_origins=%s", env, origins)
    return origins


@asynccontextmanager
async def lifespan(app):
    _get_cors_origins()  # fail fast on bad config before accepting traffic
    await prime_jwks_cache()  # pre-warm JWT signing key cache
    yield


app = FastAPI(title="Adhera API", version="1.0", lifespan=lifespan)

app.add_middleware(RequestIDMiddleware)
app.state.limiter = limiter

async def _rate_limit_handler(request: Request, exc: RateLimitExceeded):
    """Return ADHERA-shaped 429 instead of slowapi's default plain-text response."""
    return create_error_response(429, "RATE_LIMITED", "Too many requests")

app.add_exception_handler(RateLimitExceeded, _rate_limit_handler)
app.add_middleware(SlowAPIMiddleware)

app.add_middleware(
    CORSMiddleware,
    allow_origins=_get_cors_origins(),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.exception_handler(StarletteHTTPException)
async def http_exception_handler(request: Request, exc: StarletteHTTPException):
    code_map = {
        400: "VALIDATION_ERROR",
        401: "UNAUTHORIZED",
        403: "FORBIDDEN",
        404: "NOT_FOUND",
        409: "CONFLICT",
        422: "VALIDATION_ERROR",
        429: "RATE_LIMITED",
        503: "SERVICE_UNAVAILABLE",
        504: "GATEWAY_TIMEOUT",
    }
    code = code_map.get(exc.status_code, "SERVICE_UNAVAILABLE")
    if isinstance(exc.detail, dict):
        custom_code = exc.detail.get("code", code)
        custom_msg = exc.detail.get("message", str(exc.detail))
        return create_error_response(exc.status_code, custom_code, custom_msg)
    return create_error_response(exc.status_code, code, str(exc.detail))

@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
    errors = exc.errors()
    details = []
    first_field = None
    first_msg = "Validation failed"
    if errors:
        first_err = errors[0]
        loc = first_err.get("loc", ())
        first_field = str(loc[-1]) if loc else None
        msg = first_err.get("msg", "Validation failed")
        first_msg = f"{first_field}: {msg}" if first_field else msg
        for err in errors:
            err_loc = err.get("loc", ())
            f_name = str(err_loc[-1]) if err_loc else ""
            details.append({
                "field": f_name,
                "message": err.get("msg", "Invalid value"),
                "type": err.get("type", "value_error"),
            })
    return create_error_response(
        status_code=422,
        code="VALIDATION_ERROR",
        message=first_msg,
        field=first_field,
        details=details,
    )

app.add_exception_handler(APIError, postgrest_exception_handler)
app.add_exception_handler(httpx.TimeoutException, timeout_exception_handler)
app.add_exception_handler(Exception, global_exception_handler)

@app.get("/v1/health", response_model=SuccessResponse[dict])
async def health_check():
    db_status = "ok"
    try:
        supabase.table("profiles").select("id").limit(1).execute()
    except Exception:
        db_status = "error"
    return SuccessResponse(data={
        "status": "ok",
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "db": db_status
    })

# NOTE: SUPABASE_ANON_KEY and VAPID_PUBLIC_KEY are client-safe credentials by design.
# Row-Level Security (RLS) protects access server-side. Do not remove or swap in service role key.
@app.get("/v1/config", response_model=SuccessResponse[dict])
@limiter.limit("30/minute")
async def get_config(request: Request):
    # Return configuration details dynamically from env
    # Set headers to prevent caching sensitive configurations
    from fastapi.responses import JSONResponse
    return JSONResponse(
        content={
            "success": True,
            "data": {
                "SUPABASE_URL": settings.SUPABASE_URL,
                "SUPABASE_ANON_KEY": settings.SUPABASE_ANON_KEY,
                "VAPID_PUBLIC_KEY": os.environ.get("VAPID_PUBLIC_KEY") or ""
            }
        },
        headers={
            "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
            "Pragma": "no-cache",
            "Expires": "0"
        }
    )

app.include_router(auth_router, prefix="/v1/auth", tags=["auth"])
app.include_router(profile_router, prefix="/v1/profile", tags=["profile"])
app.include_router(medicines_router, prefix="/v1/medicines", tags=["medicines"])
app.include_router(doses_router, prefix="/v1/doses", tags=["doses"])
app.include_router(feedback_router, prefix="/v1/feedback", tags=["feedback"])
app.include_router(analytics_router, prefix="/v1/analytics", tags=["analytics"])
app.include_router(provider_router, prefix="/v1/provider", tags=["provider"])
app.include_router(admin_router, prefix="/v1/admin", tags=["admin"])
app.include_router(reminders_router, prefix="/v1/reminders", tags=["reminders"])
app.include_router(assignments_router, prefix="/v1")
app.include_router(wellness_router, prefix="/v1/wellness", tags=["wellness"])
app.include_router(chat_router, prefix="/v1/chat", tags=["chat"])
app.include_router(intelligence_router, prefix="/v1", tags=["intelligence"])

