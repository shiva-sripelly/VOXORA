"""Tenant operational queue for human assistance and caller messages."""
from datetime import timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select, delete
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import audit, rate_limit, require_roles, tenant_user
from ..models import Business, Call, Escalation, Handoff, Lead, Role, Staff, User, VoiceTurn
from ..services.sessions import now, utc

router = APIRouter(dependencies=[Depends(rate_limit)])
owner_only = require_roles(Role.owner)


class Resolution(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["open", "resolved"] | None = None
    staff_id: int | None = Field(default=None, gt=0)


class MessageStatus(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["new", "resolved"] | None = None
    staff_id: int | None = Field(default=None, gt=0)
    notes: str | None = Field(default=None, max_length=4000)


def tenant_record(db, model, identity, user, lock=False):
    query = select(model).where(model.id == identity, model.business_id == user.business_id)
    row = db.scalar(query.with_for_update() if lock else query)
    if row is None:
        raise HTTPException(404, "Not found")
    return row


def public_record(row, transfer=None, *, context=None):
    return {"id": row.id, "call_id": row.call_id, "reason": row.reason, "created_at": row.created_at,
            "status": row.status, "staff_id": row.staff_id, "resolved_at": row.resolved_at,
            "context": context, "handoff_status": transfer.status if transfer else None}


@router.get("/escalations")
def escalations(user: User = Depends(tenant_user), db: Session = Depends(get_db)):
    rows = db.execute(select(Escalation, Handoff).outerjoin(
        Handoff, Handoff.escalation_id == Escalation.id,
    ).where(Escalation.business_id == user.business_id).order_by(Escalation.id.desc()))
    return [public_record(item, transfer) for item, transfer in rows]


@router.get("/escalations/{item_id}")
def detail(item_id: int, user: User = Depends(tenant_user), db: Session = Depends(get_db)):
    item = tenant_record(db, Escalation, item_id, user)
    transfer = db.scalar(select(Handoff).where(Handoff.escalation_id == item.id))
    b = db.get(Business, user.business_id)
    cutoff = now() - timedelta(days=b.transcript_retention_days)
    context = item.context if utc(item.created_at) > cutoff else None
    messages = []
    if item.call_id:
        messages = [
            {"id": msg.id, "summary": msg.summary, "status": msg.status, "created_at": msg.created_at}
            for msg in db.scalars(select(Lead).where(Lead.call_id == item.call_id, Lead.business_id == user.business_id))
        ]
    return {**public_record(item, transfer, context=context), "messages": messages}


@router.patch("/escalations/{item_id}")
def resolve(item_id: int, body: Resolution, user: User = Depends(owner_only), db: Session = Depends(get_db)):
    item = tenant_record(db, Escalation, item_id, user, lock=True)
    changes = body.model_dump(exclude_unset=True)
    if "staff_id" in changes:
        if body.staff_id is not None:
            if not tenant_record(db, Staff, body.staff_id, user).active:
                raise HTTPException(409, "Staff member is inactive")
        item.staff_id = body.staff_id
    if body.status and body.status != item.status:
        item.status = body.status
        item.resolved_at = now() if body.status == "resolved" else None
    audit(db, user, "escalation.update", item_id=item.id, status=item.status, staff_id=item.staff_id)
    db.commit()
    return {"ok": True}


@router.patch("/leads/{item_id}")
def resolve_message(item_id: int, body: MessageStatus, user: User = Depends(owner_only), db: Session = Depends(get_db)):
    item = tenant_record(db, Lead, item_id, user, lock=True)
    if body.staff_id and not tenant_record(db, Staff, body.staff_id, user).active:
        raise HTTPException(409, "Staff member is inactive")
    for field, value in body.model_dump(exclude_unset=True).items():
        if field != "status" or value:
            setattr(item, field, value)
    audit(db, user, "message.update", item_id=item.id, status=item.status)
    db.commit()
    return {"ok": True}


@router.delete("/calls/{call_id}/transcript", status_code=204)
def delete_transcript(call_id: int, user: User = Depends(owner_only), db: Session = Depends(get_db)):
    call = tenant_record(db, Call, call_id, user, lock=True)
    if call.voice_expires_at and utc(call.voice_expires_at) > now() and call.status in {"connecting", "in_progress"}:
        raise HTTPException(409, "End the active voice session before deleting its transcript")
    call.transcript, call.session_state, call.summary, call.voice_reply = [], {}, "", None
    call.transcript_deleted = True
    db.execute(delete(VoiceTurn).where(VoiceTurn.call_id == call.id))
    for item in db.scalars(select(Escalation).where(
        Escalation.call_id == call.id, Escalation.business_id == user.business_id,
    )):
        item.context = ""
    audit(db, user, "transcript.delete", call_id=call.id)
    db.commit()
