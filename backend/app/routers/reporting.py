"""Tenant reporting using stored event times, with no synthetic data or provider calls."""
from datetime import date, datetime, time, timedelta, timezone
from typing import Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from ..config import settings
from ..db import get_db
from ..deps import check_redis_health, rate_limit, tenant_user
from ..models import Appointment, Business, Call, Escalation, Lead, UnansweredQuestion, User
from ..services import voice
from ..services.sessions import utc

router = APIRouter(dependencies=[Depends(rate_limit)])


@router.get("/integrations/readiness")
def providers(user: User = Depends(tenant_user), db: Session = Depends(get_db)):
    cfg = settings
    selected = cfg.llm_provider.lower()
    keys = {"Gemini": cfg.gemini_api_key, "OpenAI": cfg.openai_api_key, "Anthropic": ""}
    result = {}

    def configured(label, condition, guidance):
        result[label] = {"status": "configured_unverified" if condition else "not_configured", "guidance": guidance}

    for label, key in keys.items():
        configured(label, bool(key.strip() or selected == label.lower() and cfg.llm_api_key.strip()),
                   "Selected model provider" if selected == label.lower() else "Optional model provider")
    configured("Embeddings", cfg.knowledge_retrieval_mode == "semantic" and
               bool(cfg.embedding_api_key or cfg.gemini_api_key), "Semantic search requires Gemini embeddings. Lexical search works locally.")
    configured("Twilio SMS", all((cfg.twilio_account_sid, cfg.twilio_auth_token, cfg.twilio_from_number)),
               "Verify the sender and destination with an approved test number.")
    configured("LiveKit", voice.configured(), "Configure the room service and shared worker authentication.")
    configured("SIP/PSTN", voice.sip_configured() and user.business_id in cfg.voice_inbound_numbers.values(),
               "Map an inbound number to this business and verify the signed webhook and trunk.")
    configured("Voice worker", voice.configured(), "Confirm worker health and agent dispatch on the worker host.")
    result["Deepgram"] = {"status": "requires_action", "guidance": "Verify speech recognition and synthesis on the worker. Its credentials are private to that process."}
    try:
        db.execute(text("SELECT 1"))
        result["Database"] = {"status": "available", "guidance": "PostgreSQL" if db.get_bind().dialect.name == "postgresql" else "SQLite development database"}
    except Exception:
        db.rollback()
        result["Database"] = {"status": "unavailable", "guidance": "Check database connectivity."}
    redis = check_redis_health()
    result["Redis"] = {"status": "available" if redis == "ok" else "not_configured" if redis == "not_configured" else "unavailable",
                       "guidance": "Distributed rate limiting requires Redis."}
    return result


@router.get("/analytics/trends")
def trends(start: date, end: date, group: Literal["day", "week", "month"] = "day",
           source: Literal["sip", "browser", "simulation", "all"] = "sip",
           user: User = Depends(tenant_user), db: Session = Depends(get_db)):
    if end < start or (end - start).days > 365 or start.year < 1900 or end.year > 9998:
        raise HTTPException(422, "Choose a range of up to 366 days")
    zone = ZoneInfo(db.get(Business, user.business_id).timezone)
    lower = datetime.combine(start, time.min, zone).astimezone(timezone.utc)
    upper = datetime.combine(end + timedelta(days=1), time.min, zone).astimezone(timezone.utc)

    def bucket(day):
        if group == "week":
            return day - timedelta(days=day.weekday())
        return day.replace(day=1) if group == "month" else day

    rows = {bucket(start + timedelta(days=i)): dict(calls=0, answered=0, missed=0, failed=0,
            bookings=0, cancellations=0, leads=0, escalations=0, gaps=0) for i in range((end-start).days+1)}
    def event(timestamp):
        return rows[bucket(utc(timestamp).astimezone(zone).date())]

    def events(model, field, *columns):
        return db.execute(select(field, *columns).where(
            model.business_id == user.business_id, field >= lower, field < upper))

    def linked(model):
        return select(model.id).where(model.business_id == user.business_id,
                                      model.call_id == Call.id).exists()

    duration = count = booked_calls = escalated_calls = 0
    outcomes = {}
    for stamp, kind, caller, status, failure, seconds, outcome, job, booked, escalated in events(
        Call, Call.started_at, Call.voice_source, Call.from_number, Call.status, Call.voice_failure,
        Call.duration_s, Call.outcome, Call.voice_job, linked(Appointment), linked(Escalation),
    ):
        channel = kind or ("simulation" if caller == "web-test" else "greeting")
        if source != "all" and channel != source:
            continue
        row = event(stamp)
        row["calls"] += 1
        booked_calls += int(booked)
        escalated_calls += int(escalated)
        if status == "failed":
            row["failed"] += 1
        if kind == "sip" and status == "failed" and not job:
            row["missed"] += 1
        if kind and job:
            row["answered"] += 1
            if status == "completed":
                duration += seconds
                count += 1
        label = outcome or status
        outcomes[label] = outcomes.get(label, 0) + 1
    for (stamp,) in events(Appointment, Appointment.created_at):
        event(stamp)["bookings"] += 1
    for (stamp,) in events(Appointment, Appointment.cancelled_at):
        event(stamp)["cancellations"] += 1
    for model, label in [(Lead, "leads"), (Escalation, "escalations"), (UnansweredQuestion, "gaps")]:
        for (stamp,) in events(model, model.created_at):
            event(stamp)[label] += 1
    return {"timezone": str(zone), "rows": [{"date": day, **values} for day, values in rows.items()],
            "booked_calls": booked_calls, "escalated_calls": escalated_calls,
            "outcomes": outcomes, "average_duration": round(duration/count, 1) if count else None}
