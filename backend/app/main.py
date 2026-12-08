from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, HTTPException
from sqlalchemy import text
from sqlalchemy.orm import Session

from .config import settings, validate_security_settings
from .db import Base, engine, get_db
from .deps import check_redis_health
from .routers.api import router, webhook_router


@asynccontextmanager
async def lifespan(_: FastAPI):
    validate_security_settings(settings)
    if (
        settings.app_env == "development"
        and settings.auto_create_tables
        and settings.database_url.startswith("sqlite")
    ):
        Base.metadata.create_all(engine)
    yield


app = FastAPI(title="AI Voice Receptionist API", version="0.1.0", lifespan=lifespan)
app.include_router(router, prefix="/api")
app.include_router(webhook_router, prefix="/api")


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
