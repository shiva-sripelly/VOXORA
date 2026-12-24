from datetime import UTC, datetime, timedelta
import json
import os
import secrets
from types import SimpleNamespace
from xml.etree import ElementTree

import jwt
import pytest
from sqlalchemy import create_engine, select, func
from sqlalchemy.orm import Session
from twilio.request_validator import RequestValidator

from app.config import settings
from app.db import SessionLocal
from app.models import Appointment, Business, Call, Service, Staff, VoiceTurn
from app.services import agent, voice
from app.services.phone import voice_caller_hash
from app.services.llm import LLMResponse, ToolCall
from app.voice_retention import prune
from tests.conftest import make_tenant


@pytest.fixture
def configured(monkeypatch):
    for name, value in {
        "livekit_url": "wss://rtc.example.com", "livekit_api_key": "rtc-fixture",
        "livekit_api_secret": "isolated-signing-key-for-tests-only",
        "voice_worker_secret": "isolated-worker-key-for-tests-only",
        "voice_session_seconds": 180, "voice_inbound_numbers": {},
    }.items():
        monkeypatch.setattr(settings, name, value)
    return {"Authorization": f"Bearer {settings.voice_worker_secret}"}


def _start(client, tenant):
    result = client.post("/api/voice/sessions", headers=tenant["h"], json={"acknowledged": True})
    assert result.status_code == 201
    data = result.json()
    claims = jwt.decode(data["token"], settings.livekit_api_secret, algorithms=["HS256"])
    room_config = claims["roomConfig"]
    ticket = json.loads(room_config["agents"][0]["metadata"])["ticket"]
    bind = {"ticket": ticket, "room": claims["video"]["room"], "participant": claims["sub"], "job": "worker-a"}
    return data["call_id"], claims, bind, result.headers


def test_browser_session_is_tenant_bound_and_tokens_only_allow_microphone(client, tenant, configured):
    other = make_tenant(client)
    path = "/api/voice/sessions"
    assert client.post(path, json={"acknowledged": True}).status_code in {401, 403}
    assert client.post(path, headers=tenant["h"], json={"acknowledged": False}).status_code == 422
    assert client.post(path, headers=tenant["h"], json={"acknowledged": True, "business_id": other["biz"]}).status_code == 422
    call_id, claims, bind, headers = _start(client, tenant)
    assert headers["cache-control"] == "no-store"
    assert claims["video"]["canPublishSources"] == ["microphone"]
    assert not claims["video"]["canPublishData"]
    assert not claims["video"].get("roomAdmin")
    assert 0 < claims["exp"] - claims["nbf"] <= 90
    assert client.get(f"/api/calls/{call_id}", headers=other["h"]).status_code == 404
    assert client.delete(f"{path}/{call_id}", headers=other["h"]).status_code == 404
    assert client.post("/api/internal/voice/claim", json=bind).status_code == 403
    assert client.post("/api/internal/voice/claim", headers=configured, json={**bind, "room": "wrong"}).status_code == 404
    claim = client.post("/api/internal/voice/claim", headers=configured, json=bind)
    assert claim.status_code == 200 and claim.json()["call_id"] == call_id
    assert client.post("/api/internal/voice/claim", headers=configured, json={**bind, "job": "other"}).status_code == 409
    assert client.post("/api/agent/turn", headers=tenant["h"], json={"text": "hello", "call_id": call_id}).status_code == 409
    assert client.delete(f"{path}/{call_id}", headers=tenant["h"]).status_code == 204
    assert client.delete(f"{path}/{call_id}", headers=tenant["h"]).status_code == 204
    assert client.get(f"/api/calls/{call_id}", headers=tenant["h"]).json()["status"] == "completed"


def test_confirmed_voice_booking_and_replay_are_atomic(client, tenant, day, configured, monkeypatch):
    call_id, _, binding, _ = _start(client, tenant)
    assert client.post("/api/internal/voice/claim", headers=configured, json=binding).status_code == 200
    tool = ToolCall("fixture", "book_appointment", {
        "service_id": tenant["svc"], "date": day, "time": "10:00",
        "customer_name": "Synthetic Caller", "customer_phone": "+12025550123",
    })
    monkeypatch.setattr(agent, "build_llm_provider", lambda config: SimpleNamespace(
        complete=lambda *args, **kwargs: LLMResponse(None, [tool]), provider_name="fixture", model_name="fixture",
    ))
    base = f"/api/internal/voice/{call_id}"
    job = {"job": binding["job"]}

    def turn(sequence, text):
        return client.post(base + "/turn", headers=configured, json={**job, "sequence": sequence, "text": text})

    def appointments():
        return client.get("/api/appointments", headers=tenant["h"]).json()

    proposal = turn(1, "Book for ten")
    assert proposal.status_code == 200 and proposal.json()["confirmation"]
    assert appointments() == []
    # The caller interrupts the first confirmation. Their first yes must not book anything.
    before_playout = turn(2, "Yes")
    assert before_playout.json()["confirmation"] and appointments() == []
    assert client.post(base + "/heard", headers=configured, json={**job, "sequence": 1}).status_code == 409
    assert client.post(base + "/heard", headers=configured, json={**job, "sequence": 2}).status_code == 204

    # A failure after a scheduling-tool commit rolls back the booking and the receipt together.
    original = agent.Receptionist._persist_turn
    with monkeypatch.context() as scenario:
        def fail(*args):
            raise RuntimeError("synthetic persistence failure")
        scenario.setattr(agent.Receptionist, "_persist_turn", fail)
        with pytest.raises(RuntimeError, match="synthetic persistence failure"):
            turn(3, "Yes")
    assert agent.Receptionist._persist_turn is original
    assert appointments() == []
    success = turn(3, "Yes")
    assert "is booked" in success.json()["reply"]
    assert turn(3, "Yes.").json()["replayed"]
    assert turn(3, "No").status_code == 409
    assert turn(4, "Yes").json()["replayed"]
    assert len(appointments()) == 1
    assert client.post(base + "/end", headers=configured, json=job).status_code == 204
    saved = client.get(f"/api/calls/{call_id}", headers=tenant["h"]).json()
    assert saved["source"] == "browser" and saved["status"] == "completed"
    assert len(saved["transcript"]) == 6
    with SessionLocal() as db:
        call = db.get(Call, call_id)
        call.started_at = datetime.now(UTC) - timedelta(days=180)
        call.voice_expires_at = datetime.now(UTC) - timedelta(days=180)
        db.commit()
    assert client.get(f"/api/calls/{call_id}", headers=tenant["h"]).json()["transcript"] == []
    assert prune(apply=False) == 1
    assert prune(apply=True) == 1
    with SessionLocal() as db:
        assert db.get(Call, call_id).transcript == []
        assert db.scalar(select(func.count()).select_from(VoiceTurn)) == 0


def test_twilio_sip_mapping_signature_consent_idempotence_and_termination(client, tenant, configured, monkeypatch):
    other = make_tenant(client)
    dialed, other_number = "+12025550101", "+12025550102"
    config = {
        "public_base_url": "https://voice.example.com", "twilio_account_sid": "AC" + "a" * 32,
        "twilio_auth_token": "twilio-fixture", "voice_sip_host": "test.sip.livekit.example",
        "voice_sip_username": "fixture-inbound", "voice_sip_password": "fixture-digest-secret",
        "voice_inbound_numbers": {dialed: tenant["biz"], other_number: other["biz"]},
    }
    for name, value in config.items():
        monkeypatch.setattr(settings, name, value)
    sid = "CA" + "a" * 32
    validator = RequestValidator(settings.twilio_auth_token)
    base = "/api/webhooks/twilio/voice"

    def request(suffix="", **values):
        form = {"AccountSid": settings.twilio_account_sid, "CallSid": sid, "To": dialed, **values}
        signature = validator.compute_signature(settings.public_base_url + base + suffix, form)
        return client.post(base + suffix, data=form, headers={"X-Twilio-Signature": signature})

    assert client.post(base, data={"CallSid": sid}).status_code == 403
    assert request().status_code == 404
    for account in (tenant, other):
        assert client.post("/api/knowledge/docs", headers=account["h"],
                           json={"title": "Office", "text": "We are open on weekdays."}).status_code == 201
        assert client.post("/api/business/activate", headers=account["h"]).status_code == 200
    assert ElementTree.fromstring(request().text).find("Gather") is not None
    assert ElementTree.fromstring(request("/consent", Digits="2").text).find("Dial") is None
    first = request("/consent", Digits="1")
    second = request("/consent", Digits="1")
    assert first.status_code == second.status_code == 200 and first.text == second.text
    assert request("/consent", Digits="1", To=other_number).status_code == 404
    dial = ElementTree.fromstring(first.text).find("Dial")
    assert dial.attrib["record"] == "do-not-record"
    assert dial.find("Sip").text.startswith(f"sip:{dialed}@")
    assert request("/status", DialCallStatus="completed").status_code == 200
    assert request("/status", DialCallStatus="failed").status_code == 200
    with SessionLocal() as db:
        [call] = db.query(Call).filter_by(provider_call_id=sid).all()
        assert call.business_id == tenant["biz"] and call.status == "completed"
        assert call.voice_ticket_hash == voice.digest(voice.sip_ticket(sid))


def test_sip_caller_can_only_change_their_own_existing_booking(client, tenant, day, configured):
    created = client.post("/api/appointments", headers=tenant["h"], json={
        "service_id": tenant["svc"], "staff_id": tenant["staff"], "start": f"{day}T10:00:00+00:00",
        "customer_name": "Fixture Customer", "customer_phone": "+12025550123",
    })
    assert created.status_code == 201
    identifier = created.json()["id"]
    with SessionLocal() as db:
        business = db.get(Business, tenant["biz"])
        call = voice.new_call(business.id, "sip", "isolated-ticket")
        receptionist = agent.Receptionist(db, business, call, voice=True)
        data = {"appointment_id": identifier}
        for state in ({}, {"voice_caller": voice_caller_hash(business.id, "+12025550199")}):
            result, confirmed = receptionist._execute_llm_tool("cancel_appointment", data, state, "Cancel the booking")
            assert not confirmed and result["error"] == "Caller verification required"
        state = {"voice_caller": voice_caller_hash(business.id, "+12025550123")}
        result, confirmed = receptionist._execute_llm_tool("cancel_appointment", data, state, "Cancel the booking")
        assert not confirmed and result["confirmation_required"]
        assert "voice_pending" in state


def test_postgres_rolls_back_booking_if_voice_receipt_fails(day, configured, monkeypatch):
    admin_url = os.environ.get("TEST_POSTGRES_ADMIN_URL")
    if not admin_url:
        pytest.skip("Requires isolated PostgreSQL")
    import psycopg
    from alembic import command
    from tests.test_phase0_security_migrations import _alembic_cfg

    db_name = "voxora_b2_fixture_" + secrets.token_hex(6)
    with psycopg.connect(admin_url, autocommit=True) as admin:
        admin.execute(f"CREATE DATABASE {db_name}")
    url = admin_url.replace("postgresql://", "postgresql+psycopg://").rsplit("/", 1)[0] + "/" + db_name
    pg = create_engine(url)
    try:
        command.upgrade(_alembic_cfg(url), "head")
        with Session(pg, expire_on_commit=False) as db:
            business = Business(
                name="Synthetic Voice Studio", industry="general", timezone="UTC",
                hours={d: ["09:00", "17:00"] for d in ("mon", "tue", "wed", "thu", "fri", "sat", "sun")},
            )
            db.add(business)
            db.flush()
            service = Service(business_id=business.id, name="Synthetic Consultation", duration_min=30)
            db.add_all([service, Staff(business_id=business.id, name="Fixture Staff")])
            db.flush()
            call = voice.new_call(business.id, "browser", "synthetic-pg-ticket", voice_job="pg-job")
            call.status = "in_progress"
            call.session_state = {"voice_pending": {
                "tool": "book_appointment", "heard": True, "prompt": "Please confirm.",
                "args": {"service_id": service.id, "date": day, "time": "10:00",
                         "customer_name": "Synthetic Caller", "customer_phone": "+12025550123"},
            }}
            db.add(call)
            db.commit()
            call_id = call.id

        def simulate_failure(*args):
            raise RuntimeError("synthetic postgres persistence failure")

        with monkeypatch.context() as scenario:
            scenario.setattr(agent.Receptionist, "_persist_turn", simulate_failure)
            with pytest.raises(RuntimeError, match="synthetic postgres persistence failure"):
                voice.turn(pg, call_id, "pg-job", 1, "Yes")
        with Session(pg) as db:
            assert db.scalar(select(func.count()).select_from(Appointment)) == 0
            assert db.scalar(select(func.count()).select_from(VoiceTurn)) == 0
        assert "is booked" in voice.turn(pg, call_id, "pg-job", 1, "Yes")["reply"]
        assert voice.turn(pg, call_id, "pg-job", 1, "Yes")["replayed"]
    finally:
        pg.dispose()
        with psycopg.connect(admin_url, autocommit=True) as admin:
            admin.execute(f"DROP DATABASE {db_name} WITH (FORCE)")
    assert client.post(path, headers=tenant["h"], json={"acknowledged": True}).status_code == 409
