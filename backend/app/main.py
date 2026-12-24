from contextlib import asynccontextmanager
import json
import logging
from time import perf_counter
from uuid import uuid4

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.orm import Session

from .config import settings, validate_security_settings
from .db import Base, engine, get_db
from .deps import check_redis_health
from .routers.admin_auth import router as admin_auth_router
from .routers.api import router, webhook_router
from .routers.escalations import router as escalations_router
from .routers.operations import router as operations_router
from .routers.records import router as records_router
from .routers.reporting import router as reporting_router
from .routers.voice import router as voice_router, worker as voice_worker_router


@asynccontextmanager
async def lifespan(_: FastAPI):
    validate_security_settings(settings)
    operational = logging.getLogger("voxora")
    operational.setLevel(logging.INFO)
    if not operational.hasHandlers():
        handler = logging.StreamHandler()
        handler.setFormatter(logging.Formatter("%(message)s"))
        operational.addHandler(handler)
    if (
        settings.app_env == "development"
        and settings.auto_create_tables
        and settings.database_url.startswith("sqlite")
    ):
        Base.metadata.create_all(engine)
    yield


app = FastAPI(title="AI Voice Receptionist API", version="0.1.0", lifespan=lifespan)
app.include_router(router, prefix="/api")
app.include_router(admin_auth_router, prefix="/api")
app.include_router(webhook_router, prefix="/api")
app.include_router(voice_router, prefix="/api")
app.include_router(voice_worker_router, prefix="/api")
app.include_router(escalations_router, prefix="/api")
app.include_router(operations_router, prefix="/api")
app.include_router(records_router, prefix="/api")
app.include_router(reporting_router, prefix="/api")


@app.exception_handler(RequestValidationError)
async def validation_error(request: Request, exc: RequestValidationError):
    if not request.url.path.startswith("/api/"):
        return await request_validation_exception_handler(request, exc)
    # Pydantic's raw input can be a password or the entire authentication body.
    detail = [{key: error[key] for key in ("type", "loc", "msg")} for error in exc.errors()]
    return JSONResponse(status_code=422, content={"detail": detail})

request_log = logging.getLogger("voxora.requests")


@app.middleware("http")
async def request_metrics(request: Request, call_next):
    correlation = uuid4().hex
    request.state.correlation_id = correlation
    started = perf_counter()
    status = 500
    try:
        response = await call_next(request)
        status = response.status_code
        response.headers["X-Request-ID"] = correlation
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        if request.url.path.startswith("/api"):
            response.headers.setdefault("Cache-Control", "no-store")
        return response
    finally:
        route = request.scope.get("route")
        path = getattr(route, "path", "unmatched")
        request_log.info(json.dumps({
            "event": "http_request", "request_id": correlation, "method": request.method,
            "route": path, "status": status, "latency_ms": round((perf_counter() - started) * 1000, 1),
        }))


@app.get("/health/live")
def liveness():
    return {"status": "alive"}


@app.get("/health")
def health(db: Session = Depends(get_db)):
    try:
        db.execute(text("SELECT 1"))
    except Exception:
        raise HTTPException(503, "Database unavailable")
    redis_status = check_redis_health()
    return {"status": "ok", "database": "ok", "redis": redis_status}


@app.get("/health/ready")
def health_ready(db: Session = Depends(get_db)):
    try:
        db.execute(text("SELECT 1"))
    except Exception:
        raise HTTPException(503, "Database unavailable")
    redis_status = check_redis_health()
    if (settings.redis_url or "").strip() and redis_status != "ok":
        raise HTTPException(503, f"Redis {redis_status}")
    return {"status": "ready", "database": "ok", "redis": redis_status}
