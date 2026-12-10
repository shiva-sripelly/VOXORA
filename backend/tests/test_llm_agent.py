import json
import logging
from datetime import date, timedelta
from types import SimpleNamespace
from unittest.mock import patch

import httpx
import pytest
from google.genai import errors as genai_errors
from sqlalchemy import select

from app.config import Settings, settings, validate_security_settings
from app.db import SessionLocal
from app.models import Appointment, Business, Call, Lead, Role, Service, Staff, User
from app.security import hash_password
from app.services import agent as agent_svc
from app.services import knowledge as knowledge_svc
from app.services import llm as llm_svc


def _seed(db, name="DentalCare", tz="UTC", phone="+14155550200"):
    b = Business(
        name=name,
        industry="dental",
        timezone=tz,
        phone=phone,
        phone_verified=True,
        phone_verification_status="verified",
        phone_verification_code_hash="secret-otp-hash-value",
        fallback_phone="+14155559900",
        receptionist_active=True,
        receptionist_name="Maya",
        hours={d: ["09:00", "17:00"] for d in ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]},
        holidays=["2028-12-25"],
        policies="24h cancellation notice required.",
    )
    db.add(b)
    db.flush()
    u = User(
        email=f"{name.lower()}-{b.id}@example.com",
        password_hash=hash_password("correct-horse-battery"),
        role=Role.owner.value,
        business_id=b.id,
    )
    svc = Service(business_id=b.id, name="Cleaning", duration_min=30, price_cents=12000)
    st = Staff(business_id=b.id, name="Dr. Patel", phone="+14155550999")
    db.add_all([u, svc, st])
    db.commit()
    return b, u, svc, st


class ScriptedProvider:
    provider_name = "gemini"
    model_name = "gemini-2.5-flash"

    def __init__(self, responses):
        self.responses = list(responses)
        self.seen_calls = []

    def complete(self, messages, tools, *, temperature, max_output_tokens, timeout_seconds, max_retries=0):
        self.seen_calls.append(
            {
                "messages": messages,
                "tools": tools,
                "temperature": temperature,
                "max_output_tokens": max_output_tokens,
                "timeout_seconds": timeout_seconds,
                "max_retries": max_retries,
            }
        )
        nxt = self.responses.pop(0)
        if isinstance(nxt, Exception):
            raise nxt
        return nxt


class _FakeGeminiModels:
    def __init__(self, outcomes):
        self.outcomes = list(outcomes)
        self.calls = []

    def generate_content(self, *, model, contents, config):
        self.calls.append({"model": model, "contents": contents, "config": config})
        nxt = self.outcomes.pop(0)
        if isinstance(nxt, Exception):
            raise nxt
        return nxt


def _gemini_text_resp(text: str, include_thought: bool = False):
    parts = []
    if include_thought:
        parts.append(SimpleNamespace(text="internal chain-of-thought", thought=True, function_call=None))
    parts.append(SimpleNamespace(text=text, thought=False, function_call=None))
    return SimpleNamespace(candidates=[SimpleNamespace(content=SimpleNamespace(parts=parts))])


def _gemini_fc_resp(name: str, args: dict, fc_id: str = "fc_1"):
    fc = SimpleNamespace(id=fc_id, name=name, args=args)
    return SimpleNamespace(candidates=[SimpleNamespace(content=SimpleNamespace(parts=[SimpleNamespace(text=None, thought=False, function_call=fc)]))])


# ---------- 1. Config & GeminiProvider SDK Integration ----------
def test_gemini_settings_and_provider_builder():
    cfg = Settings(
        jwt_secret="x9K#mP2vQ8zL4nR7wT1yB6cF3jH5dG0s",
        gemini_api_key="gem-secret-key",
        gemini_model="gemini-2.5-pro",
        llm_provider="gemini",
    )
    validate_security_settings(cfg)
    prov = llm_svc.build_llm_provider(cfg)
    assert isinstance(prov, llm_svc.GeminiProvider)
    assert prov.provider_name == "gemini" and prov.model_name == "gemini-2.5-pro"

    with pytest.raises(RuntimeError):
        validate_security_settings(Settings(jwt_secret="x9K#mP2vQ8zL4nR7wT1yB6cF3jH5dG0s", llm_provider="unknown"))
    with pytest.raises(RuntimeError):
        validate_security_settings(Settings(jwt_secret="x9K#mP2vQ8zL4nR7wT1yB6cF3jH5dG0s", llm_temperature=2.5))
    with pytest.raises(RuntimeError):
        validate_security_settings(Settings(jwt_secret="x9K#mP2vQ8zL4nR7wT1yB6cF3jH5dG0s", llm_max_output_tokens=0))
    with pytest.raises(RuntimeError):
        validate_security_settings(Settings(jwt_secret="x9K#mP2vQ8zL4nR7wT1yB6cF3jH5dG0s", llm_max_retries=9))
    with pytest.raises(RuntimeError):
        validate_security_settings(Settings(jwt_secret="x9K#mP2vQ8zL4nR7wT1yB6cF3jH5dG0s", llm_timeout_seconds=0))


def test_gemini_provider_sdk_calls_function_calling_and_retries(monkeypatch):
    monkeypatch.setattr(llm_svc.time, "sleep", lambda _: None)

    # Missing GEMINI_API_KEY -> LLMUnavailableError without calling SDK
    p_empty = llm_svc.GeminiProvider(api_key="")
    with pytest.raises(llm_svc.LLMUnavailableError):
        p_empty.complete(
            [{"role": "user", "content": "hi"}],
            [],
            temperature=0.2,
            max_output_tokens=512,
            timeout_seconds=5.0,
        )

    # Verify real genai.Client construction with HttpOptions(timeout=ms) and multi-turn tool call
    fake_models = _FakeGeminiModels([
        _gemini_fc_resp("check_availability", {"date": "2028-01-10", "service_id": 1}, fc_id="fc_avail"),
        _gemini_text_resp("We are open at 10:00.", include_thought=True),
    ])
    fake_client = SimpleNamespace(models=fake_models)
    prov = llm_svc.GeminiProvider(api_key="gem-test-key", model="gemini-2.5-flash")

    with patch("app.services.llm.genai.Client", return_value=fake_client) as client_spy:
        r1 = prov.complete(
            [{"role": "system", "content": "You are Maya."}, {"role": "user", "content": "Openings?"}],
            agent_svc.LLM_TOOL_SCHEMAS,
            temperature=0.3,
            max_output_tokens=800,
            timeout_seconds=12.0,
            max_retries=1,
        )
        assert r1.provider == "gemini" and r1.tool_calls[0].name == "check_availability"
        assert client_spy.call_args.kwargs["api_key"] == "gem-test-key"
        assert client_spy.call_args.kwargs["http_options"].timeout == 12000
        cfg_sent = fake_models.calls[0]["config"]
        assert cfg_sent.temperature == 0.3
        assert cfg_sent.max_output_tokens == 800
        assert cfg_sent.automatic_function_calling.disable is True
        assert "You are Maya." in cfg_sent.system_instruction
        decl_names = {d.name for d in cfg_sent.tools[0].function_declarations}
        assert {"check_availability", "book_appointment", "reschedule_appointment", "take_message", "search_knowledge"}.issubset(decl_names)

        # Round-trip function_call + function_response back to Gemini; thought=True part must be stripped
        r2 = prov.complete(
            [
                {"role": "system", "content": "You are Maya."},
                {"role": "user", "content": "Openings?"},
                {"role": "assistant", "content": "", "tool_calls": [{"id": "fc_avail", "type": "function", "function": {"name": "check_availability", "arguments": '{"date": "2028-01-10"}'}}]},
                {"role": "tool", "tool_call_id": "fc_avail", "name": "check_availability", "content": '{"ok": true, "slots": []}'},
            ],
            agent_svc.LLM_TOOL_SCHEMAS,
            temperature=0.3,
            max_output_tokens=800,
            timeout_seconds=12.0,
        )
        assert r2.content == "We are open at 10:00."
        assert "internal chain-of-thought" not in r2.content

    # Error handling & bounded retries:
    # 1) 429 retries up to max_retries then raises LLMRateLimitError
    err_429 = genai_errors.APIError(429, {"error": {"message": "quota"}}, None)
    m_429 = _FakeGeminiModels([err_429, err_429, err_429])
    prov_429 = llm_svc.GeminiProvider(api_key="gem-key", client_factory=lambda **_: SimpleNamespace(models=m_429))
    with pytest.raises(llm_svc.LLMRateLimitError):
        prov_429.complete([{"role": "user", "content": "hi"}], [], temperature=0.2, max_output_tokens=100, timeout_seconds=5.0, max_retries=2)
    assert len(m_429.calls) == 3

    # 2) 401 does NOT retry -> immediate LLMUnavailableError
    err_401 = genai_errors.APIError(401, {"error": {"message": "bad key"}}, None)
    m_401 = _FakeGeminiModels([err_401, err_401])
    prov_401 = llm_svc.GeminiProvider(api_key="gem-key", client_factory=lambda **_: SimpleNamespace(models=m_401))
    with pytest.raises(llm_svc.LLMUnavailableError):
        prov_401.complete([{"role": "user", "content": "hi"}], [], temperature=0.2, max_output_tokens=100, timeout_seconds=5.0, max_retries=2)
    assert len(m_401.calls) == 1

    # 3) Timeout retries once then recovers
    m_to = _FakeGeminiModels([TimeoutError("deadline"), _gemini_text_resp("Recovered after retry.")])
    prov_to = llm_svc.GeminiProvider(api_key="gem-key", client_factory=lambda **_: SimpleNamespace(models=m_to))
    res_rec = prov_to.complete([{"role": "user", "content": "hi"}], [], temperature=0.2, max_output_tokens=100, timeout_seconds=5.0, max_retries=1)
    assert res_rec.content == "Recovered after retry." and len(m_to.calls) == 2

    # 4) Empty candidates -> LLMInvalidResponseError (no retry)
    m_empty = _FakeGeminiModels([SimpleNamespace(candidates=[])])
    prov_empty = llm_svc.GeminiProvider(api_key="gem-key", client_factory=lambda **_: SimpleNamespace(models=m_empty))
    with pytest.raises(llm_svc.LLMInvalidResponseError):
        prov_empty.complete([{"role": "user", "content": "hi"}], [], temperature=0.2, max_output_tokens=100, timeout_seconds=5.0, max_retries=2)
    assert len(m_empty.calls) == 1


def test_openai_and_anthropic_fallback_providers():
    p_oai = llm_svc.OpenAIProvider(api_key="sk-test", model="gpt-4o-mini", base_url="https://api.example.com/v1")
    with patch("app.services.llm.httpx.post", side_effect=httpx.ReadTimeout("timeout")):
        with pytest.raises(llm_svc.LLMTimeoutError):
            p_oai.complete([{"role": "user", "content": "hi"}], [], temperature=0.2, max_output_tokens=200, timeout_seconds=1.0)

    p_ant = llm_svc.AnthropicProvider(api_key="ant-test")
    r_ok = httpx.Response(
        200,
        json={"content": [{"type": "tool_use", "id": "tu_1", "name": "take_message", "input": {"message": "Call back"}}]},
        request=httpx.Request("POST", "https://api.anthropic.com/v1/messages"),
    )
    with patch("app.services.llm.httpx.post", return_value=r_ok):
        res = p_ant.complete([{"role": "user", "content": "Leave message"}], agent_svc.LLM_TOOL_SCHEMAS, temperature=0.1, max_output_tokens=200, timeout_seconds=5.0)
    assert res.provider == "anthropic" and res.tool_calls[0].name == "take_message"


# ---------- 2. System Prompt Privacy, Conversation History & All 5 Business Tools ----------
def test_prompt_excludes_secrets_and_multi_turn_business_operations():
    day = (date.today() + timedelta(days=3)).isoformat()
    with SessionLocal() as db:
        b, _, svc, _ = _seed(db)
        other_b, _, other_svc, _ = _seed(db, name="Competitor", phone="+14155550201")
        knowledge_svc.add_document(db, b.id, "FAQ", "Teeth cleaning costs $120 and includes X-rays.")
        knowledge_svc.add_document(db, other_b.id, "Secret", "Competitor secret price $999.")
        call = Call(business_id=b.id, from_number="web-test")
        db.add(call)
        db.commit()

        prompt = agent_svc.build_system_prompt(b, [svc])
        assert "DentalCare" in prompt and "Maya" in prompt and "Cleaning" in prompt
        assert "Competitor" not in prompt
        # Sensitive data excluded from system prompt
        assert "secret-otp-hash-value" not in prompt
        assert "+14155550999" not in prompt
        assert "+14155559900" not in prompt

        provider = ScriptedProvider([
            # Turn 1: search_knowledge
            llm_svc.LLMResponse(
                content=None,
                tool_calls=[llm_svc.ToolCall(id="tc0", name="search_knowledge", arguments={"query": "cleaning price"})],
                provider="gemini",
                model="gemini-2.5-flash",
            ),
            llm_svc.LLMResponse(content="Cleaning costs $120 and includes X-rays.", provider="gemini", model="gemini-2.5-flash"),
            # Turn 2: check_availability -> book_appointment
            llm_svc.LLMResponse(
                content=None,
                tool_calls=[llm_svc.ToolCall(id="tc1", name="check_availability", arguments={"date": day, "service_id": svc.id})],
                provider="gemini",
                model="gemini-2.5-flash",
            ),
            llm_svc.LLMResponse(
                content=None,
                tool_calls=[
                    llm_svc.ToolCall(
                        id="tc2",
                        name="book_appointment",
                        arguments={"service_id": svc.id, "date": day, "time": "10:00", "customer_name": "Priya Rao", "customer_phone": "+15551234567"},
                    )
                ],
                provider="gemini",
                model="gemini-2.5-flash",
            ),
            llm_svc.LLMResponse(content=f"You're booked for Cleaning on {day} at 10:00.", provider="gemini", model="gemini-2.5-flash"),
            # Turn 3: reschedule_appointment (to 11:30)
            llm_svc.LLMResponse(
                content=None,
                tool_calls=[
                    llm_svc.ToolCall(
                        id="tc3",
                        name="reschedule_appointment",
                        arguments={"appointment_id": 1, "date": day, "time": "11:30"},
                    )
                ],
                provider="gemini",
                model="gemini-2.5-flash",
            ),
            llm_svc.LLMResponse(content=f"Your appointment is rescheduled to {day} at 11:30.", provider="gemini", model="gemini-2.5-flash"),
            # Turn 4: take_message
            llm_svc.LLMResponse(
                content=None,
                tool_calls=[
                    llm_svc.ToolCall(
                        id="tc4",
                        name="take_message",
                        arguments={"message": "Need dental insurance verification", "caller_name": "Priya Rao", "caller_phone": "+15551234567"},
                    )
                ],
                provider="gemini",
                model="gemini-2.5-flash",
            ),
            llm_svc.LLMResponse(content="I've passed your message to our team.", provider="gemini", model="gemini-2.5-flash"),
        ])

        rec = agent_svc.Receptionist(db, b, call=call, provider=provider)
        o1 = rec.turn("What does cleaning cost?", {})
        assert o1["engine"] == "llm" and o1["provider"] == "gemini" and "$120" in o1["reply"]

        o2 = rec.turn(f"Book Cleaning on {day} at 10:00 for Priya Rao, +15551234567", {"tampered": True})
        assert o2["action"] == "book_appointment" and o2["fallback"] is False
        # Turn 2 received Turn 1 history from server-side Call.transcript
        assert any(m["role"] == "assistant" and "$120" in m["content"] for m in provider.seen_calls[2]["messages"])

        o3 = rec.turn("Actually move that appointment #1 to 11:30", {})
        assert o3["action"] == "reschedule_appointment"
        booked = db.scalars(select(Appointment).where(Appointment.business_id == b.id, Appointment.status == "booked")).all()
        assert len(booked) == 1 and booked[0].start_utc.hour == 11 and booked[0].start_utc.minute == 30

        o4 = rec.turn("Also tell them I need insurance verification", {})
        assert o4["action"] == "take_message"
        assert len(db.scalars(select(Lead).where(Lead.business_id == b.id)).all()) == 1
        assert len(call.transcript) == 8
        assert other_svc.id != svc.id


# ---------- 3. Booking & Reschedule Confirmation Guard ----------
def test_never_claims_confirmed_when_db_fails_or_unexecuted():
    day = (date.today() + timedelta(days=3)).isoformat()
    with SessionLocal() as db:
        b, _, svc, _ = _seed(db, phone="+14155550205")
        # Hallucinated booking without tool call
        p1 = ScriptedProvider([llm_svc.LLMResponse(content="You're booked! Confirmation number 123.", provider="gemini", model="gemini-2.5-flash")])
        out1 = agent_svc.Receptionist(db, b, provider=p1).turn("Book me at 10:00", {})
        assert "haven't finalized" in out1["reply"]
        assert db.scalars(select(Appointment).where(Appointment.business_id == b.id)).all() == []

        # Failed reschedule (non-existent appointment ID) while model tries to claim rescheduled
        p2 = ScriptedProvider([
            llm_svc.LLMResponse(
                content=None,
                tool_calls=[llm_svc.ToolCall(id="tc_r", name="reschedule_appointment", arguments={"appointment_id": 9999, "date": day, "time": "10:00"})],
                provider="gemini",
                model="gemini-2.5-flash",
            ),
            llm_svc.LLMResponse(content=f"Your appointment is rescheduled to {day} at 10:00.", provider="gemini", model="gemini-2.5-flash"),
        ])
        out2 = agent_svc.Receptionist(db, b, provider=p2).turn("Reschedule #9999", {})
        assert "haven't finalized" in out2["reply"]


# ---------- 4. Malformed Tool Args & Cross-Tenant Isolation ----------
def test_malformed_tool_arguments_and_tenant_isolation():
    day = (date.today() + timedelta(days=3)).isoformat()
    with SessionLocal() as db:
        b1, _, svc1, _ = _seed(db, name="TenantA", phone="+14155550210")
        b2, _, svc2, st2 = _seed(db, name="TenantB", phone="+14155550211")
        # Seed an appointment in TenantB
        from datetime import datetime
        from app.services import scheduling as sched_svc
        b2_appt = sched_svc.book_for_customer(
            db, b2, "Bob", "+15550009999", svc2, st2.id, datetime.fromisoformat(f"{day}T10:00:00")
        )

        provider = ScriptedProvider([
            llm_svc.LLMResponse(
                content=None,
                tool_calls=[
                    llm_svc.ToolCall(id="bad1", name="drop_all_tables", arguments={}),
                    llm_svc.ToolCall(id="bad2", name="check_availability", arguments={"date": day, "service_id": svc1.id, "business_id": b2.id}),
                    llm_svc.ToolCall(id="bad3", name="check_availability", arguments={"date": day, "service_id": svc2.id}),
                    llm_svc.ToolCall(id="bad4", name="reschedule_appointment", arguments={"appointment_id": b2_appt.id, "date": day, "time": "11:00"}),
                    llm_svc.ToolCall(id="bad5", name="book_appointment", arguments={"service_id": svc1.id, "date": day, "time": "25:99", "customer_name": "X", "customer_phone": "1234567"}),
                ],
                provider="gemini",
                model="gemini-2.5-flash",
            ),
            llm_svc.LLMResponse(content="I couldn't process that invalid request.", provider="gemini", model="gemini-2.5-flash"),
        ])
        out = agent_svc.Receptionist(db, b1, provider=provider).turn("Reschedule TenantB appointment", {})
        assert out["engine"] == "llm"
        tool_msgs = [json.loads(m["content"]) for m in provider.seen_calls[1]["messages"] if m["role"] == "tool"]
        assert tool_msgs[0]["ok"] is False and "not allowed" in tool_msgs[0]["error"]
        assert tool_msgs[1]["ok"] is False and "Invalid arguments" in tool_msgs[1]["error"]
        assert tool_msgs[2]["ok"] is False and "not found in this business" in tool_msgs[2]["error"]
        assert tool_msgs[3]["ok"] is False and tool_msgs[3]["rescheduled"] is False
        assert tool_msgs[4]["ok"] is False and "Invalid arguments" in tool_msgs[4]["error"]
        # TenantB appointment remained untouched
        db.expire_all()
        assert db.get(Appointment, b2_appt.id).status == "booked"


# ---------- 5. Provider Failures, Loop Limits, Log Privacy & HTTP Route ----------
def test_provider_failures_loop_limits_and_log_privacy(monkeypatch, caplog):
    with SessionLocal() as db:
        b, _, _, _ = _seed(db, phone="+14155550220")
        caplog.set_level(logging.WARNING, logger="voxora.agent")

        for err in (
            llm_svc.LLMTimeoutError("timed out"),
            llm_svc.LLMRateLimitError("429"),
            llm_svc.LLMUnavailableError("503"),
            llm_svc.LLMInvalidResponseError("bad response"),
        ):
            monkeypatch.setattr(settings, "llm_fallback_to_rules", False)
            out_deg = agent_svc.Receptionist(db, b, provider=ScriptedProvider([err])).turn(
                "My secret SSN is 123-45-6789 and phone is +15559990000", {}
            )
            assert out_deg["engine"] == "degraded" and out_deg["fallback"] is True
            assert out_deg["fallback_reason"] == type(err).__name__

        # Verify caller PII never appeared in agent warning logs
        assert "123-45-6789" not in caplog.text and "+15559990000" not in caplog.text

        # Loop limit exceeded -> graceful degraded response
        loop_calls = [
            llm_svc.LLMResponse(
                content=None,
                tool_calls=[llm_svc.ToolCall(id=f"tc{i}", name="search_knowledge", arguments={"query": "hours"})],
                provider="gemini",
                model="gemini-2.5-flash",
            )
            for i in range(agent_svc.MAX_TOOL_ROUNDS + 1)
        ]
        out_loop = agent_svc.Receptionist(db, b, provider=ScriptedProvider(loop_calls)).turn("hours?", {})
        assert out_loop["engine"] == "degraded" and out_loop["fallback_reason"] == "LLMInvalidResponseError"

        # Explicit fallback mode clearly tagged rule_fallback
        monkeypatch.setattr(settings, "llm_fallback_to_rules", True)
        out_fb = agent_svc.Receptionist(db, b, provider=ScriptedProvider([llm_svc.LLMTimeoutError("slow")])).turn(
            "I want to speak to a human", {}
        )
        assert out_fb["engine"] == "rule_fallback" and out_fb["fallback"] is True and out_fb["action"] == "escalate"


def test_agent_turn_http_route_uses_gemini_provider(client, tenant, monkeypatch):
    monkeypatch.setattr(settings, "llm_provider", "gemini")
    monkeypatch.setattr(settings, "gemini_api_key", "gem-live-mock")
    monkeypatch.setattr(settings, "gemini_model", "gemini-2.5-flash")
    monkeypatch.setattr(settings, "llm_fallback_to_rules", False)

    fake_models = _FakeGeminiModels([_gemini_text_resp("Hello! How can I assist you today?")])
    call_id = client.post("/api/agent/calls", headers=tenant["h"]).json()["call_id"]
    with patch("app.services.llm.genai.Client", return_value=SimpleNamespace(models=fake_models)):
        res = client.post("/api/agent/turn", json={"text": "Hi there", "call_id": call_id}, headers=tenant["h"])
    assert res.status_code == 200
    body = res.json()
    assert body["engine"] == "llm" and body["fallback"] is False
    assert body["provider"] == "gemini" and body["model"] == "gemini-2.5-flash"
    assert len(client.get(f"/api/calls/{call_id}", headers=tenant["h"]).json()["transcript"]) == 2
