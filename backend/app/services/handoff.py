"""Tenant handoff eligibility and one-way state transitions."""
from datetime import timedelta
from zoneinfo import ZoneInfo
import re

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from ..config import settings
from ..models import Business, Call, Escalation, Handoff, Staff
from .phone import PhoneValidationError, normalize_e164
from .sessions import now, utc
from .scheduling import staff_window

EXPLICIT = re.compile(
    r"(?:^\s*(?:human|representative|operator)\s*[.!]?\s*$|\b(?:"
    r"(?:need|want|request|speak to|speak with|talk to|talk with|connect me to) (?:a |the )?"
    r"(?:human|real person|person|representative|manager|operator|team|someone)|transfer me)\b)", re.I,
)
DECLINED = re.compile(r"\b(?:don['’]?t|do not|no need to|not asking to|never|without)\b", re.I)


def requested(text: str) -> bool:
    return bool(EXPLICIT.search(text) and not DECLINED.search(text))


def destination(db: Session, business: Business):
    if not (settings.handoff_trunk_id and 5 <= settings.handoff_ring_seconds <= 45
            and 1 <= settings.handoff_hourly_limit <= 30
            and business.phone_verified and business.receptionist_active):
        return None
    allowed = settings.handoff_destinations.get(str(business.id), [])
    prefixes = [p for p in settings.handoff_allowed_prefixes if re.fullmatch(r"\+[1-9]\d{1,7}", p)]

    def permitted(value):
        try:
            number = normalize_e164(value or "")
        except PhoneValidationError:
            return None
        if (number.startswith(("+1900", "+1976", "+979"))
                or number not in allowed or not any(number.startswith(prefix) for prefix in prefixes)):
            return None
        return number if number not in settings.voice_inbound_numbers else None

    staff = db.scalars(select(Staff).where(
        Staff.business_id == business.id, Staff.active.is_(True), Staff.available_for_transfer.is_(True),
    ).order_by(Staff.id))
    current = now()
    zone = ZoneInfo(business.timezone)
    day = current.astimezone(zone).date()
    for member in staff:
        if day.isoformat() in (member.leave or []):
            continue
        if member.hours is not None:
            window = staff_window(business, member, day, zone)
            if not window or not window[0] <= current < window[1]:
                continue
        if number := permitted(member.phone):
            return number, member.id
    if number := permitted(business.fallback_phone):
        return number, None
    return None


def record(db: Session, business: Business, call: Call | None, reason: str, context: str, explicit=False):
    existing = db.scalar(select(Escalation).where(
        Escalation.business_id == business.id, Escalation.call_id == call.id, Escalation.status == "open",
    ).order_by(Escalation.id.desc()).limit(1)) if call else None
    item = existing or Escalation(business_id=business.id, call_id=call.id if call else None,
                                  reason=reason[:300], context=context[:500])
    if not existing:
        db.add(item)
        db.flush()
    if call and call.voice_source == "sip" and explicit and db.get(Handoff, call.id) is None:
        if selected := destination(db, business):
            _, staff_id = selected
            db.add(Handoff(call_id=call.id, escalation_id=item.id, staff_id=staff_id, status="queued"))
    db.commit()
    return item


def claim(db: Session, call: Call, job: str) -> dict | None:
    if call.voice_job != job or call.voice_source != "sip" or call.status != "in_progress":
        return None
    if not call.voice_expires_at or (utc(call.voice_expires_at) - now()).total_seconds() <= settings.handoff_ring_seconds + 10:
        return None
    locked = db.execute(update(Call).where(
        Call.id == call.id, Call.status == "in_progress", Call.voice_job == job,
    ).values(voice_job=job).execution_options(synchronize_session=False))
    if locked.rowcount != 1:
        return None
    owner = db.execute(update(Business).where(
        Business.id == call.business_id, Business.receptionist_active.is_(True), Business.phone_verified.is_(True),
    ).values(receptionist_active=True).execution_options(synchronize_session=False))
    if owner.rowcount != 1:
        return None
    at = now()
    attempts = db.scalar(select(func.count()).select_from(Handoff).join(Call, Call.id == Handoff.call_id).where(
        Call.business_id == call.business_id, Handoff.created_at >= at - timedelta(hours=1),
        Handoff.status.in_(("dialing", "connected", "failed")),
    ))
    if attempts >= settings.handoff_hourly_limit:
        db.execute(update(Handoff).where(Handoff.call_id == call.id, Handoff.status == "queued")
                   .values(status="failed", reason="rate_limited", ended_at=at))
        db.commit()
        return None
    match = db.execute(update(Handoff).where(
        Handoff.call_id == call.id, Handoff.status == "queued",
    ).values(status="dialing", created_at=at).execution_options(synchronize_session=False))
    if match.rowcount != 1:
        return None
    row = db.get(Handoff, call.id)
    selected = destination(db, db.get(Business, call.business_id))
    if not selected or selected[1] != row.staff_id:
        row.status, row.reason, row.ended_at = "failed", "destination_unavailable", now()
        db.commit()
        return None
    db.commit()
    return {"trunk_id": settings.handoff_trunk_id, "destination": selected[0],
            "ring_seconds": settings.handoff_ring_seconds, "room": call.voice_room}


def finish(db: Session, call_id: int, status: str, reason: str | None) -> bool:
    locked = db.execute(update(Call).where(Call.id == call_id, Call.status == "in_progress")
                        .values(status="in_progress").execution_options(synchronize_session=False))
    if locked.rowcount != 1:
        return False
    updated = db.execute(update(Handoff).where(
        Handoff.call_id == call_id, Handoff.status == "dialing",
    ).values(status=status, reason=reason, ended_at=now()).execution_options(synchronize_session=False))
    if updated.rowcount == 1:
        if status == "connected":
            db.execute(update(Call).where(Call.id == call_id).values(outcome="handoff_connected"))
        db.commit()
        return True
    return False
