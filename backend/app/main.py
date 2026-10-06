import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api import analytics, auth, budgets, csv_upload, feedback, predictions, transactions
from app.core.config import get_settings
from app.core.database import init_db, readiness_checks
from app.core.errors import register_error_handlers
from app.core.http_security import BodySizeLimitMiddleware, SecurityHeadersMiddleware
from app.services.classification_service import current_classifier, load_classifier
from app.services.prediction_service import current_predictor, load_predictor

log = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    # Database and migrations are critical: any failure here stops startup with a clear error.
    init_db()
    load_classifier()  # models stay in memory; a failure only disables that feature (503)
    load_predictor()
    missing = [n for n, m in (("expense_classifier", current_classifier()), ("budget_predictor", current_predictor()))
               if m is None]
    if missing:
        if settings.REQUIRE_MODELS_AT_STARTUP:
            raise RuntimeError(f"Production model(s) unavailable: {missing}")
        log.error("Production model(s) unavailable: %s. Those features return 503; the rest of the app works.", missing)
    yield


settings = get_settings()
production = settings.ENVIRONMENT == "production"
app = FastAPI(
    title="FinMonitor API",
    version="1.0.0",
    lifespan=lifespan,
    # The interactive docs AND the schema are development aids only.
    docs_url=None if production else "/docs",
    redoc_url=None,
    openapi_url=None if production else "/openapi.json",
)
# Bearer tokens travel in the Authorization header (no cookies), so credentials are not allowed
# and only the methods/headers the frontend actually uses are permitted.
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "DELETE"],
    expose_headers=["X-Total-Count"],   # lets the browser read the page count of a list
    allow_headers=["Authorization", "Content-Type"],
    max_age=600,
)
app.add_middleware(SecurityHeadersMiddleware, hsts=settings.HSTS_ENABLED)
# Every request is capped at MAX_REQUEST_BYTES (64 KB) except the CSV uploads (transactions and
# budgets), which have their own explicit cap: CSV_MAX_FILE_SIZE_MB plus room for the multipart envelope.
_csv_body_limit = settings.CSV_MAX_FILE_SIZE_MB * 1024 * 1024 + 64 * 1024
app.add_middleware(BodySizeLimitMiddleware, max_bytes=settings.MAX_REQUEST_BYTES,
                   path_limits=dict.fromkeys(csv_upload.UPLOAD_PATHS, _csv_body_limit)
                   | {auth.AVATAR_PATH: settings.AVATAR_MAX_BYTES + 64 * 1024})
register_error_handlers(app)

for module in (auth, transactions, budgets, analytics, predictions, feedback):
    app.include_router(module.router)


@app.get("/api/health", tags=["health"])
def health() -> dict[str, str]:
    """Liveness: the process is up. No dependency checks, no details."""
    return {"status": "ok"}


@app.get("/api/ready", tags=["health"])
def ready() -> JSONResponse:
    """Readiness: database reachable and schema at the latest migration (503 otherwise). ML models
    are reported as available/unavailable but don't make the app unready, because the rest of the
    app works without them. Never returns paths, URLs, versions of internals or error text."""
    checks = readiness_checks()
    checks["classifier"] = "available" if current_classifier() else "unavailable"
    checks["budget_predictor"] = "available" if current_predictor() else "unavailable"
    ok = checks["database"] == "ok" and checks["schema"] == "ok"
    degraded = "unavailable" in (checks["classifier"], checks["budget_predictor"])
    status = "not_ready" if not ok else "degraded" if degraded else "ready"
    return JSONResponse({"status": status, "checks": checks}, status_code=200 if ok else 503)
