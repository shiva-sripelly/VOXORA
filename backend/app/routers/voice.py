"""Authenticated studio sessions and private voice worker callbacks."""
import hmac
import json
import logging
from time import perf_counter
from typing import Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from ..config import settings
from ..db import engine, get_db
from ..deps import rate_limit, tenant_user
from ..models import Call, User
from ..services import handoff, voice

router = APIRouter(prefix="/voice", dependencies=[Depends(rate_limit)])
worker = APIRouter(prefix="/internal/voice")
logger = logging.getLogger("voxora.voice")


class BrowserStart(BaseModel):
    model_config = ConfigDict(extra="forbid")
    acknowledged: Literal[True]


class Claim(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ticket: str = Field(min_length=32, max_length=90)
    room: str = Field(min_length=1, max_length=160)
    participant: str = Field(min_length=1, max_length=160)
    job: str = Field(min_length=1, max_length=160)


class WorkerTurn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    job: str = Field(min_length=1, max_length=160)
    sequence: int = Field(ge=1, le=300)
    text: str = Field(min_length=1, max_length=1000)


class WorkerEnd(BaseModel):
    model_config = ConfigDict(extra="forbid")
    job: str = Field(min_length=1, max_length=160)
    reason: Literal["provider_failure", "worker_failure", "timeout"] | None = None


class Heard(BaseModel):
    model_config = ConfigDict(extra="forbid")
    job: str = Field(min_length=1, max_length=160)
    sequence: int = Field(ge=1, le=300)


class HandoffJob(BaseModel):
    model_config = ConfigDict(extra="forbid")
    job: str = Field(min_length=1, max_length=160)


class HandoffResult(HandoffJob):
    status: Literal["connected", "failed"]
    reason: Literal["no_answer", "not_accepted", "provider_failure", "caller_left"] | None = None


def authenticate_worker(authorization: str = Header(default="")) -> None:
    expected = f"Bearer {settings.voice_worker_secret}".encode()
    if not voice.configured() or not hmac.compare_digest(authorization.encode(), expected):
        raise HTTPException(403, "Worker authentication failed")


@router.get("/capabilities")
def capabilities(user: User = Depends(tenant_user)):
    return {"browser_configured": voice.configured(), "sip_configured": voice.sip_configured()
            and user.business_id in settings.voice_inbound_numbers.values()}


@router.post("/sessions", status_code=201)
def start_session(_: BrowserStart, response: Response, user: User = Depends(tenant_user), db: Session = Depends(get_db)):
    response.headers["Cache-Control"] = "no-store"
    return voice.browser_call(db, user.business_id, user.id)


@router.delete("/sessions/{call_id}", status_code=204)
def end_session(call_id: int, user: User = Depends(tenant_user), db: Session = Depends(get_db)):
    call = db.get(Call, call_id)
    if not call or call.business_id != user.business_id or call.voice_user_id != user.id or call.voice_source != "browser":
        raise HTTPException(404, "Voice session unavailable")
    voice.finish(db, call, "ended_before_connection" if call.status == "connecting" else None)


@worker.post("/claim", dependencies=[Depends(authenticate_worker)])
def claim(body: Claim, db: Session = Depends(get_db)):
    return voice.claim(db, **body.model_dump())


@worker.post("/{call_id}/turn", dependencies=[Depends(authenticate_worker)])
def turn(call_id: int, body: WorkerTurn, request: Request):
    started = perf_counter()
    try:
        return voice.turn(engine, call_id, **body.model_dump())
    finally:
        logger.info(json.dumps({"event": "voice_turn", "call_id": call_id, "sequence": body.sequence,
                                "request_id": request.state.correlation_id,
                                "latency_ms": round((perf_counter() - started) * 1000, 1)}))


@worker.post("/{call_id}/heard", status_code=204, dependencies=[Depends(authenticate_worker)])
def heard(call_id: int, body: Heard, db: Session = Depends(get_db)):
    voice.mark_heard(db, call_id, **body.model_dump())


@worker.post("/{call_id}/end", status_code=204, dependencies=[Depends(authenticate_worker)])
def end(call_id: int, body: WorkerEnd, db: Session = Depends(get_db)):
    call = db.get(Call, call_id)
    if not call or call.voice_job != body.job:
        raise HTTPException(404, "Voice session unavailable")
    voice.finish(db, call, body.reason)


@worker.post("/{call_id}/handoff/claim", dependencies=[Depends(authenticate_worker)])
def claim_handoff(call_id: int, body: HandoffJob, response: Response, db: Session = Depends(get_db)):
    response.headers["Cache-Control"] = "no-store"
    call = db.get(Call, call_id)
    return handoff.claim(db, call, body.job) if call else None


@worker.post("/{call_id}/handoff/result", dependencies=[Depends(authenticate_worker)])
def handoff_result(call_id: int, body: HandoffResult, db: Session = Depends(get_db)):
    call = db.get(Call, call_id)
    if not call or call.voice_job != body.job:
        raise HTTPException(404, "Voice session unavailable")
    recorded = handoff.finish(db, call_id, body.status, body.reason)
    if recorded:
        logger.info(json.dumps({"event": "handoff_result", "call_id": call_id, "status": body.status, "reason": body.reason}))
    return {"recorded": recorded}
