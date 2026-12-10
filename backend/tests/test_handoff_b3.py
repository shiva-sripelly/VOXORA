from datetime import timedelta

from fastapi import HTTPException
import pytest
from sqlalchemy import select

from app.config import settings
from app.db import SessionLocal, engine
from app.models import Business, Call, Escalation, Handoff, Staff, User
from app.security import make_token
from app.services import handoff, voice
from app.voice_retention import expire_sessions_and_metadata
from tests.conftest import make_tenant
from tests.test_voice import configured


def test_scoped_handoff_is_claimed_once_then_failure_is_terminal(client, tenant, configured, monkeypatch):
    other = make_tenant(client)
    exact = "+12025550148"
    monkeypatch.setattr(settings, "handoff_trunk_id", "trunk-fixture")
    monkeypatch.setattr(settings, "handoff_destinations", {str(tenant["biz"]): [exact]})
    monkeypatch.setattr(settings, "handoff_allowed_prefixes", ["+1202"])
    assert not handoff.requested("Are you a human?")
    assert not handoff.requested("Don't transfer me")
    assert handoff.requested("I want to speak to a person. Transfer me.")
    with SessionLocal() as db:
        org = db.get(Business, tenant["biz"])
        org.receptionist_active = True
        org.fallback_phone = "+19005550123"
        staff = db.get(Staff, tenant["staff"])
        staff.available_for_transfer, staff.phone = True, "+19005550123"
        assert handoff.destination(db, org) is None
        staff.phone = exact
        assert handoff.destination(db, org) == (exact, staff.id)
        call = voice.new_call(org.id, "sip", "fixture-b3", voice_job="job-fixture", voice_room="voxora-sip-fixture")
        call.status = "in_progress"
        employee = User(email="employee-b3@example.com", role="employee", business_id=org.id, password_hash="fixture")
        db.add_all([call, employee])
        db.commit()
        call_id = call.id
        employee_headers = {"Authorization": "Bearer " + make_token(employee.id, 0)}
    base = f"/api/internal/voice/{call_id}"
    payload = {"job": "job-fixture", "sequence": 1, "text": "Please transfer me"}
    result = client.post(base + "/turn", headers=configured, json=payload)
    assert result.json()["handoff"]
    assert client.post(base + "/turn", headers=configured, json=payload).json()["replayed"]
    assert client.post(base + "/handoff/claim", headers=configured, json={"job": "other"}).json() is None
    claim = client.post(base + "/handoff/claim", headers=configured, json={"job": "job-fixture"})
    assert claim.json()["destination"] == exact
    assert client.post(base + "/handoff/claim", headers=configured, json={"job": "job-fixture"}).json() is None
    result = {"job": "job-fixture", "status": "failed", "reason": "not_accepted"}
    assert client.post(base + "/handoff/result", headers=configured, json=result).json()["recorded"]
    assert not client.post(base + "/handoff/result", headers=configured,
                           json={"job": "job-fixture", "status": "connected"}).json()["recorded"]
    queue = client.get("/api/escalations", headers=tenant["h"]).json()
    assert len(queue) == 1 and queue[0]["handoff_status"] == "failed"
    item = f"/api/escalations/{queue[0]['id']}"
    assert client.get(item, headers=other["h"]).status_code == 404
    assert client.patch(item, headers=employee_headers, json={"status": "resolved"}).status_code == 403
    assert client.patch(item, headers=tenant["h"], json={"staff_id": other["staff"]}).status_code == 404
    assert client.patch(item, headers=tenant["h"], json={"status": "resolved", "staff_id": tenant["staff"]}).status_code == 200
    assert client.get(item, headers=employee_headers).json()["resolved_at"]


def test_expired_worker_and_handoff_are_cleaned_without_dialing(tenant):
    with SessionLocal() as db:
        call = voice.new_call(tenant["biz"], "sip", "expired-voice")
        call.voice_expires_at = voice.now() - timedelta(minutes=1)
        item = Escalation(business_id=tenant["biz"], reason="Assistance")
        db.add_all([call, item])
        db.flush()
        db.add(Handoff(call_id=call.id, escalation_id=item.id, status="dialing"))
        db.commit()
        call_id = call.id
    assert expire_sessions_and_metadata()["expired_voice_sessions"] == 1
    with SessionLocal() as db:
        assert db.get(Call, call_id).voice_failure == "timeout"
        assert db.scalar(select(Handoff.status).where(Handoff.call_id == call_id)) == "failed"


def test_confirmed_handoff_stops_ai_turns_and_keeps_pstn_call_open(tenant):
    with SessionLocal() as db:
        call = voice.new_call(tenant["biz"], "sip", "connected-voice", voice_job="fixture-job")
        call.status = "in_progress"
        item = Escalation(business_id=tenant["biz"], reason="Assistance")
        db.add_all([call, item])
        db.flush()
        db.add(Handoff(call_id=call.id, escalation_id=item.id, status="dialing"))
        db.commit()
        call_id = call.id
        assert handoff.finish(db, call_id, "connected", None)
        db.refresh(call)
        assert call.status == "in_progress" and call.voice_ended_at is None
    with pytest.raises(HTTPException) as blocked:
        voice.turn(engine, call_id, "fixture-job", 1, "A late transcript")
    assert blocked.value.status_code == 404
    with SessionLocal() as db:
        call = db.get(Call, call_id)
        voice.finish(db, call)
        assert not handoff.finish(db, call_id, "failed", "call_ended")
        db.refresh(call)
        assert call.status == "completed" and call.outcome == "handoff_connected"
