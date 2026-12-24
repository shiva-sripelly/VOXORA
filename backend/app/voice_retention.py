"""Scheduled maintenance for sessions, transcripts and call metadata."""
import argparse
from datetime import timedelta

from sqlalchemy import delete, or_, select, update

from .config import settings
from .db import SessionLocal
from .models import AdminRefreshSession, Business, Call, Escalation, Handoff, Lead, RefreshSession, VoiceTurn
from .services.voice import now


def prune(apply: bool) -> int:
    timestamp = now()
    total = 0
    with SessionLocal() as db:
        retentions = db.execute(select(Business.id, Business.transcript_retention_days)).all()
        for business_id, days in retentions:
            expired = select(Call.id).where(
                Call.business_id == business_id, Call.started_at < timestamp - timedelta(days=days),
                or_(Call.voice_expires_at.is_(None), Call.voice_expires_at <= timestamp),
            )
            if not apply:
                total += len(db.scalars(expired).all())
                continue
            db.execute(delete(VoiceTurn).where(VoiceTurn.call_id.in_(expired)))
            db.execute(update(Escalation).where(
                Escalation.business_id == business_id,
                Escalation.created_at < timestamp - timedelta(days=days),
            ).values(context=""))
            result = db.execute(update(Call).where(Call.id.in_(expired)).values(
                transcript=[], session_state={}, voice_reply=None, summary="", transcript_deleted=True,
            ).execution_options(synchronize_session=False))
            total += result.rowcount
        if apply:
            db.commit()
    return total


def expire_sessions_and_metadata() -> dict:
    timestamp = now()
    cutoff = timestamp - timedelta(days=settings.call_metadata_retention_days)
    with SessionLocal() as db:
        stale = db.execute(update(Call).where(
            Call.voice_expires_at <= timestamp, Call.status.in_(("connecting", "in_progress")),
        ).values(status="failed", voice_failure="timeout", voice_ended_at=timestamp, voice_reply=None,
                 session_state={}).execution_options(synchronize_session=False))
        expired_calls = select(Call.id).where(Call.voice_expires_at <= timestamp)
        db.execute(update(Handoff).where(
            Handoff.call_id.in_(expired_calls), Handoff.status.in_(("queued", "dialing")),
        ).values(status="failed", reason="timeout", ended_at=timestamp))
        old = select(Call.id).where(Call.started_at <= cutoff,
                                    or_(Call.voice_expires_at.is_(None), Call.voice_expires_at <= timestamp))
        db.execute(update(Escalation).where(Escalation.call_id.in_(old)).values(call_id=None, context=""))
        db.execute(update(Lead).where(Lead.call_id.in_(old)).values(call_id=None))
        removed = db.execute(delete(Call).where(Call.id.in_(old)))
        families = db.execute(delete(RefreshSession).where(RefreshSession.expires_at <= timestamp))
        admin_families = db.execute(delete(AdminRefreshSession).where(AdminRefreshSession.expires_at <= timestamp))
        db.commit()
        return {"expired_voice_sessions": stale.rowcount, "removed_call_metadata": removed.rowcount,
                "removed_refresh_families": families.rowcount + admin_families.rowcount}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    print(f"Call transcripts matching retention: {prune(args.apply)}")
    if args.apply:
        print(expire_sessions_and_metadata())
