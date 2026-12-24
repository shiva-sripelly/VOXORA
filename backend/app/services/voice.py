"""Voice call binding and transactional, replay-safe receptionist turns."""
from datetime import UTC, datetime, timedelta
import hashlib
import hmac
import json
import re
import secrets
from urllib.parse import urlsplit

from fastapi import HTTPException
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from ..config import settings
from ..models import Business, Call, Handoff, User, VoiceTurn
from .agent import Receptionist

AGENT_NAME = "voxora-receptionist"
SIP_ROOM_PREFIX = "voxora-sip-"
SAFE_REPLY = "I'm having trouble answering right now. Please try again in a moment."


def configured() -> bool:
    raw_url = settings.livekit_url.strip()
    try:
        url = urlsplit(raw_url)
        secure = url.scheme == "wss" or (
            settings.app_env == "development" and url.scheme == "ws"
            and url.hostname in {"localhost", "127.0.0.1", "::1"}
        )
        valid_url = secure and bool(url.hostname) and not (url.username or url.password or url.query or url.fragment)
    except ValueError:
        return False
    return bool(valid_url and settings.livekit_api_key and settings.livekit_api_secret
                and len(settings.voice_worker_secret.encode()) >= 32
                and settings.voice_worker_secret != settings.jwt_secret
                and 60 <= settings.voice_session_seconds <= 1800)


def sip_configured() -> bool:
    host = settings.voice_sip_host
    try:
        base = urlsplit(settings.public_base_url)
        public_url = base.scheme == "https" and base.hostname and not (
            base.username or base.password or base.query or base.fragment or base.path.rstrip("/")
        )
    except ValueError:
        return False
    return bool(configured() and public_url and settings.twilio_account_sid and settings.twilio_auth_token
                and re.fullmatch(r"[A-Za-z0-9.-]{1,150}", host) and settings.voice_sip_username
                and settings.voice_sip_password and settings.voice_inbound_numbers)


def digest(value: str) -> str:
    return hmac.new(settings.voice_worker_secret.encode(), value.encode(), hashlib.sha256).hexdigest()


def sip_ticket(provider_id: str) -> str:
    return digest("sip:" + provider_id)


def now() -> datetime:
    return datetime.now(UTC)


def aware(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def new_call(business_id: int, source: str, ticket: str, **values) -> Call:
    return Call(
        business_id=business_id, voice_source=source, voice_ticket_hash=digest(ticket),
        voice_expires_at=now() + timedelta(seconds=settings.voice_session_seconds),
        status="connecting", **values,
    )


def active(call: Call) -> bool:
    return bool(call.voice_expires_at and aware(call.voice_expires_at) > now()
                and call.status in {"connecting", "in_progress"})


def browser_credentials(call: Call, ticket: str) -> str:
    from livekit import api

    token = (
        api.AccessToken(settings.livekit_api_key, settings.livekit_api_secret)
        .with_identity(call.voice_participant)
        .with_ttl(timedelta(seconds=min(90, settings.voice_session_seconds)))
        .with_grants(api.VideoGrants(
            room_join=True, room=call.voice_room, can_subscribe=True, can_publish=True,
            can_publish_data=False, can_publish_sources=["microphone"], can_update_own_metadata=False,
        ))
        .with_room_config(api.RoomConfiguration(
            empty_timeout=30, departure_timeout=15, max_participants=2,
            agents=[api.RoomAgentDispatch(agent_name=AGENT_NAME, metadata=json.dumps({"ticket": ticket}))],
        ))
    )
    return token.to_jwt()


def browser_call(db: Session, business_id: int, user_id: int) -> dict:
    if not configured():
        raise HTTPException(503, "Voice testing is not configured")
    db.scalar(select(User.id).where(User.id == user_id, User.business_id == business_id).with_for_update())
    existing = db.scalar(select(Call.id).where(
        Call.business_id == business_id, Call.voice_user_id == user_id, Call.voice_source == "browser",
        Call.status.in_(("in_progress", "connecting")), Call.voice_expires_at > now(),
    ).limit(1))
    if existing:
        raise HTTPException(409, "End the existing voice session before starting another")
    ticket = secrets.token_urlsafe(32)
    call = new_call(
        business_id, "browser", ticket, voice_user_id=user_id, from_number="web-voice",
        voice_room=f"voxora-browser-{secrets.token_hex(20)}",
        voice_participant=f"voxora-caller-{secrets.token_hex(16)}",
    )
    token = browser_credentials(call, ticket)
    db.add(call)
    db.commit()
    return {"call_id": call.id, "url": settings.livekit_url, "token": token,
            "expires_at": call.voice_expires_at}


def claim(db: Session, ticket: str, room: str, participant: str, job: str) -> dict:
    call = db.scalar(select(Call).where(Call.voice_ticket_hash == digest(ticket)))
    if not call or not active(call):
        raise HTTPException(404, "Voice session unavailable")
    business = db.get(Business, call.business_id)
    if not business:
        raise HTTPException(404, "Voice session unavailable")
    if call.voice_source == "sip":
        if not room.startswith(SIP_ROOM_PREFIX) or not business.phone_verified or not business.receptionist_active:
            raise HTTPException(404, "Voice session unavailable")
    elif call.voice_room != room or call.voice_participant != participant:
        raise HTTPException(404, "Voice session unavailable")
    match = db.execute(update(Call).where(
        Call.id == call.id, Call.status.in_(("connecting", "in_progress")),
        (Call.voice_job.is_(None)) | (
            (Call.voice_job == job) & (Call.voice_room == room) & (Call.voice_participant == participant)
        ),
        Call.voice_expires_at > now(),
    ).values(voice_room=room, voice_participant=participant, voice_job=job, status="in_progress")
      .execution_options(synchronize_session=False))
    if match.rowcount != 1:
        raise HTTPException(409, "Voice session is already connected")
    db.commit()
    return {"call_id": call.id, "greeting": business.greeting, "expires_at": call.voice_expires_at,
            "last_sequence": call.voice_utterance or 0}


def speakable(text: str) -> str:
    text = re.sub(r"https?://\S+|\b(?:appointment\s*)?#\d+", "", text, flags=re.I)
    text = re.sub(r"[*_`#<>]", "", text)
    return " ".join(text.split())[:1000] or SAFE_REPLY


def turn(engine, call_id: int, job: str, sequence: int, text: str) -> dict:
    # The outer transaction holds the call lock through the tool, transcript and receipt.
    # Internal service commits release savepoints. The outer transaction decides durability.
    with engine.begin() as connection, Session(
        bind=connection, expire_on_commit=False, join_transaction_mode="create_savepoint",
    ) as db:
        locked = db.execute(update(Call).where(
            Call.id == call_id, Call.voice_job == job, Call.status == "in_progress",
            Call.voice_expires_at > now(),
            Call.outcome.is_(None) | (Call.outcome != "handoff_connected"),
        ).values(voice_job=job).execution_options(synchronize_session=False))
        if locked.rowcount != 1:
            raise HTTPException(404, "Voice session unavailable")
        call = db.get(Call, call_id)
        last = call.voice_utterance or 0
        normalized = re.sub(r"[^\w]+", " ", text.lower()).strip()
        if not normalized:
            raise HTTPException(422, "No speech to process")
        utterance_hash = digest(normalized)
        end_call = normalized in {"goodbye", "end this call", "end the call", "hang up"}
        previous = db.get(VoiceTurn, (call_id, last)) if last else None
        if sequence <= last:
            if sequence == last and previous and previous.utterance_hash == utterance_hash:
                db.commit()
                return _turn_reply(db, call, True, end_call)
            raise HTTPException(409, "This utterance was already processed")
        if sequence != last + 1:
            raise HTTPException(409, "Unexpected voice turn sequence")
        business = db.get(Business, call.business_id)
        if not business or (call.voice_source == "sip" and not (
            business.phone_verified and business.receptionist_active
        )):
            raise HTTPException(404, "Voice session unavailable")
        pending = (call.session_state or {}).get("voice_pending", {})
        fresh_confirmation = pending.get("heard") and normalized in {
            "yes", "yes please", "yes confirm", "confirm", "that is correct",
        }
        repeated = bool(previous and previous.utterance_hash == utterance_hash and call.voice_reply and not fresh_confirmation)
        if not repeated:
            result = Receptionist(db, business, call, allow_fallback=False, voice=True).voice_turn(text)
            call.voice_reply = speakable(result["reply"])
            if result.get("succeeded"):
                call.outcome = {
                    "book_appointment": "booked", "reschedule_appointment": "rescheduled",
                    "cancel_appointment": "cancelled",
                }[result["action"]]
        call.voice_utterance = sequence
        db.add(VoiceTurn(call_id=call_id, sequence=sequence, utterance_hash=utterance_hash))
        db.commit()
        return _turn_reply(db, call, repeated, end_call)


def _turn_reply(db: Session, call: Call, replayed: bool, end_call: bool) -> dict:
    pending = (call.session_state or {}).get("voice_pending", {})
    handoff = db.get(Handoff, call.id) if call.voice_source == "sip" else None
    return {"reply": call.voice_reply, "replayed": replayed,
            "confirmation": bool(pending and not pending.get("heard")), "end_call": end_call,
            "handoff": bool(handoff and handoff.status == "queued")}


def mark_heard(db: Session, call_id: int, job: str, sequence: int) -> None:
    locked = db.execute(update(Call).where(
        Call.id == call_id, Call.voice_job == job, Call.voice_utterance == sequence,
        Call.status == "in_progress", Call.voice_expires_at > now(),
    ).values(voice_job=job).execution_options(synchronize_session=False))
    if locked.rowcount != 1:
        raise HTTPException(409, "Voice confirmation has expired")
    call = db.get(Call, call_id)
    state = dict(call.session_state or {})
    pending = state.get("voice_pending")
    if pending:
        state["voice_pending"] = {**pending, "heard": True}
        call.session_state = state
    db.commit()


def finish(db: Session, call: Call, reason: str | None = None) -> None:
    ended = now()
    db.execute(update(Call).where(
        Call.id == call.id, Call.voice_ended_at.is_(None),
    ).values(
        voice_ended_at=ended, status="failed" if reason else "completed", voice_failure=reason,
        duration_s=max(0, int((ended - aware(call.started_at)).total_seconds())),
        session_state={}, voice_reply=None,
    ))
    db.execute(update(Handoff).where(Handoff.call_id == call.id, Handoff.status.in_(("queued", "dialing")))
               .values(status="failed", reason="call_ended", ended_at=ended))
    db.commit()
