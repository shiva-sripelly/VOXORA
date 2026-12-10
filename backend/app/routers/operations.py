"""Restricted aggregate indicators for operators."""
from datetime import timedelta

from fastapi import APIRouter, Depends
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import require_admin
from ..models import Call, Handoff
from ..services.sessions import now
from ..services.voice import configured

router = APIRouter(prefix="/admin/operations", dependencies=[Depends(require_admin)])


@router.get("/voice")
def voice_overview(db: Session = Depends(get_db)):
    timestamp = now()
    cutoff = timestamp - timedelta(hours=24)
    active = db.scalar(select(func.count()).select_from(Call).where(
        Call.voice_job.is_not(None), Call.status == "in_progress", Call.voice_expires_at > timestamp,
    ))
    failed = db.scalar(select(func.count()).select_from(Call).where(
        Call.voice_source.is_not(None), Call.started_at >= cutoff,
        (Call.status == "failed") | (
            Call.status.in_(("connecting", "in_progress")) & (Call.voice_expires_at <= timestamp)
        ),
    ))
    last_worker_call = db.scalar(select(func.max(Call.started_at)).where(Call.voice_job.is_not(None)))
    handoffs = dict(db.execute(select(Handoff.status, func.count()).where(
        Handoff.created_at >= cutoff,
    ).group_by(Handoff.status)).all())
    return {"configured": configured(), "active_sessions": active, "failed_calls_24h": failed,
            "last_claimed_call_started_at": last_worker_call, "handoffs_24h": handoffs}
