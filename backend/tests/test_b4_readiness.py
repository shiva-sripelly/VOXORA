"""B4 production readiness, security hardening, and PostgreSQL B2/B3 integration checks."""
import importlib.util
import os
from pathlib import Path
import secrets
from unittest.mock import patch

from fastapi.testclient import TestClient
import httpx
import pytest
from sqlalchemy import create_engine, inspect, select, text
from sqlalchemy.orm import Session

from app.config import Settings, settings, validate_security_settings
from app.main import app
from app.models import Business, Call, Escalation, Handoff, Lead, RefreshReceipt, RefreshSession, Staff, User, VoiceTurn
from app.services import agent, handoff, llm, sessions, voice
from app.services.embeddings import EmbeddingError, GeminiEmbeddingProvider
from app.voice_retention import expire_sessions_and_metadata, prune
from tests.conftest import make_tenant


def test_api_security_headers_and_no_store(client, tenant):
    res = client.get("/api/business", headers=tenant["h"])
    assert res.status_code == 200
    assert res.headers.get("x-request-id")
    assert res.headers.get("x-content-type-options") == "nosniff"
    assert res.headers.get("cache-control") == "no-store"


def test_voice_worker_secret_cannot_equal_jwt_secret():
    secret = "x9K#mP2vQ8zL4nR7wT1yB6cF3jH5dG0s"
    with pytest.raises(RuntimeError, match="VOICE_WORKER_SECRET"):
        validate_security_settings(Settings(jwt_secret=secret, voice_worker_secret=secret))


def test_otp_endpoints_enforce_auth_rate_limit(client, tenant, monkeypatch):
    from app.deps import _local_limiter

    _local_limiter.clear()
    monkeypatch.setattr(settings, "auth_rate_limit_per_minute", 2)
    monkeypatch.setattr(settings, "twilio_account_sid", "AC" + "a" * 32)
    monkeypatch.setattr(settings, "twilio_auth_token", "fixture-token")
    monkeypatch.setattr(settings, "twilio_from_number", "+15550009999")
    from app.routers import api
    from datetime import datetime, timedelta, timezone

    class Clock(datetime):
        offset = 0
        @classmethod
        def now(cls, tz=timezone.utc):
            return datetime.now(tz) + timedelta(seconds=cls.offset)

    monkeypatch.setattr(api, "datetime", Clock)
    with patch("app.services.phone.send_verification_sms", return_value=None):
        assert client.post("/api/business/phone/verification/request", headers=tenant["h"]).status_code == 200
        Clock.offset = 61
        assert client.post("/api/business/phone/verification/request", headers=tenant["h"]).status_code == 200
        Clock.offset = 122
        assert client.post("/api/business/phone/verification/request", headers=tenant["h"]).status_code == 429


def test_worker_config_internal_http_policy(monkeypatch):
    pytest.importorskip("livekit.agents")
    worker_file = Path(__file__).resolve().parents[2] / "voice_agent" / "agent.py"
    spec = importlib.util.spec_from_file_location("voxora_voice_worker_b4", worker_file)
    worker = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(worker)

    secret = "a" * 32
    monkeypatch.setenv("VOICE_WORKER_SECRET", secret)
    monkeypatch.delenv("VOICE_ALLOW_PRIVATE_HTTP", raising=False)

    monkeypatch.setenv("VOXORA_VOICE_API_URL", "https://api.example.com")
    assert worker.worker_config() == ("https://api.example.com", secret)

    monkeypatch.setenv("VOXORA_VOICE_API_URL", "http://127.0.0.1:8012")
    assert worker.worker_config() == ("http://127.0.0.1:8012", secret)

    monkeypatch.setenv("VOXORA_VOICE_API_URL", "http://api:8000")
    with pytest.raises(ValueError):
        worker.worker_config()

    monkeypatch.setenv("VOICE_ALLOW_PRIVATE_HTTP", "true")
    assert worker.worker_config() == ("http://api:8000", secret)

    monkeypatch.setenv("VOXORA_VOICE_API_URL", "http://evil.example.com:8000")
    with pytest.raises(ValueError):
        worker.worker_config()


def test_gemini_generation_and_embedding_bounded_retries_for_429_and_503(monkeypatch):
    monkeypatch.setattr("app.services.llm.time.sleep", lambda *_: None)
    monkeypatch.setattr("app.services.embeddings.time.sleep", lambda *_: None)

    attempts = {"llm": 0, "emb": 0}

    def flaky_llm():
        attempts["llm"] += 1
        if attempts["llm"] == 1:
            raise llm.LLMRateLimitError("429 rate limited")
        if attempts["llm"] == 2:
            raise llm.LLMUnavailableError("503 unavailable")
        return llm.LLMResponse(content="Grounded answer", provider="gemini", model="gemini-2.5-flash")

    out = llm._run_with_retries(flaky_llm, max_retries=2)
    assert out.content == "Grounded answer" and attempts["llm"] == 3

    def always_429():
        attempts["llm"] += 1
        raise llm.LLMRateLimitError("429 persistent")

    with pytest.raises(llm.LLMRateLimitError):
        llm._run_with_retries(always_429, max_retries=1)
    assert attempts["llm"] == 5

    def emb_handler(request: httpx.Request) -> httpx.Response:
        attempts["emb"] += 1
        if attempts["emb"] == 1:
            return httpx.Response(429, json={"error": "rate limit"})
        if attempts["emb"] == 2:
            return httpx.Response(503, json={"error": "unavailable"})
        return httpx.Response(200, json={"embeddings": [{"values": [1.0] + [0.0] * 767}]})

    provider = GeminiEmbeddingProvider(
        Settings(
            jwt_secret="x9K#mP2vQ8zL4nR7wT1yB6cF3jH5dG0s",
            gemini_api_key="fixture-key",
            embedding_max_retries=2,
        ),
        transport=httpx.MockTransport(emb_handler),
    )
    vec = provider.embed_query("hours")
    assert len(vec) == 768 and attempts["emb"] == 3

    with pytest.raises(EmbeddingError):
        GeminiEmbeddingProvider(
            Settings(
                jwt_secret="x9K#mP2vQ8zL4nR7wT1yB6cF3jH5dG0s",
                gemini_api_key="fixture-key",
                embedding_max_retries=1,
            ),
            transport=httpx.MockTransport(lambda _: httpx.Response(503)),
        ).embed_query("hours")


def test_postgres_b3_sessions_handoff_and_retention_if_available(monkeypatch):
    admin_url = os.environ.get("TEST_POSTGRES_ADMIN_URL")
    if not admin_url:
        pytest.skip("Set TEST_POSTGRES_ADMIN_URL to an isolated disposable PostgreSQL server")

    import psycopg
    from alembic import command
    from app import db as app_db, voice_retention
    from tests.test_phase0_security_migrations import _alembic_cfg

    db_name = "voxora_b4_pg_" + secrets.token_hex(6)
    with psycopg.connect(admin_url, autocommit=True) as admin:
        admin.execute(f"CREATE DATABASE {db_name}")
    sqla_url = admin_url.replace("postgresql://", "postgresql+psycopg://").rsplit("/", 1)[0] + "/" + db_name
    pg_eng = create_engine(sqla_url)
    try:
        command.upgrade(_alembic_cfg(sqla_url), "head")
        tables = set(inspect(pg_eng).get_table_names())
        assert {
            "businesses", "users", "refresh_sessions", "refresh_receipts",
            "appointments", "knowledge_docs", "knowledge_chunks",
            "calls", "voice_turns", "escalations", "handoffs", "leads", "audit_logs",
        }.issubset(tables)

        monkeypatch.setattr(app_db, "engine", pg_eng)
        monkeypatch.setattr(app_db, "SessionLocal", Session.__class__ if False else app_db.SessionLocal)
        PgSession = lambda: Session(pg_eng, expire_on_commit=False)

        with PgSession() as db:
            biz = Business(
                name="B4 PG Studio",
                industry="dental",
                timezone="UTC",
                phone="+12025550191",
                phone_verified=True,
                phone_verification_status="verified",
                receptionist_active=True,
                hours={d: ["09:00", "17:00"] for d in ("mon", "tue", "wed", "thu", "fri", "sat", "sun")},
                policies="24h notice.",
                transcript_retention_days=30,
            )
            db.add(biz)
            db.flush()
            user = User(email="b4-pg@example.com", password_hash="fixture", role="owner", business_id=biz.id)
            staff = Staff(business_id=biz.id, name="Dr. PG", phone="+12025550192", available_for_transfer=True)
            db.add_all([user, staff])
            db.flush()

            monkeypatch.setattr(settings, "handoff_trunk_id", "trunk-pg")
            monkeypatch.setattr(settings, "handoff_destinations", {str(biz.id): ["+12025550192"]})
            monkeypatch.setattr(settings, "handoff_allowed_prefixes", ["+1202"])

            call = voice.new_call(biz.id, "sip", "pg-handoff-ticket", voice_job="pg-job", voice_room="voxora-sip-pg")
            call.status = "in_progress"
            db.add(call)
            db.flush()
            esc = handoff.record(db, biz, call, "Caller requested help", "Transfer me", explicit=True)
            db.flush()
            assert db.get(Handoff, call.id).status == "queued"
            claimed = handoff.claim(db, call, "pg-job")
            assert claimed is not None and claimed["destination"] == "+12025550192"
            assert handoff.finish(db, call.id, "connected", None)
            db.refresh(call)
            assert call.outcome == "handoff_connected"

            # Create expired refresh session + expired old call for retention cleanup
            expired_family = RefreshSession(
                id="a" * 32,
                user_id=user.id,
                token_version=0,
                proof_hash="b" * 64,
                active_hash="c" * 64,
                expires_at=sessions.now() - voice.timedelta(days=1),
            )
            db.add(expired_family)
            old_call = Call(
                business_id=biz.id,
                from_number="web-test",
                transcript=[{"role": "caller", "text": "hello"}],
                summary="old summary",
                started_at=sessions.now() - voice.timedelta(days=60),
            )
            db.add(old_call)
            db.flush()
            db.add(VoiceTurn(call_id=old_call.id, sequence=1, utterance_hash="d" * 64))
            db.add(Lead(business_id=biz.id, call_id=old_call.id, summary="Follow up"))
            db.commit()
            old_call_id = old_call.id
            esc_id = esc.id

        # Run retention against the isolated PostgreSQL engine
        from sqlalchemy.orm import sessionmaker
        PgLocal = sessionmaker(bind=pg_eng, autoflush=False, expire_on_commit=False)
        monkeypatch.setattr(voice_retention, "SessionLocal", PgLocal)
        assert prune(apply=False) == 1
        assert prune(apply=True) == 1
        cleanup = expire_sessions_and_metadata()
        assert cleanup["removed_refresh_families"] >= 1
        with PgSession() as db:
            assert db.get(Call, old_call_id).transcript == []
            assert db.scalar(select(VoiceTurn).where(VoiceTurn.call_id == old_call_id)) is None
            assert db.get(Escalation, esc_id) is not None
    finally:
        pg_eng.dispose()
        with psycopg.connect(admin_url, autocommit=True) as admin:
            admin.execute(f"DROP DATABASE IF EXISTS {db_name} WITH (FORCE)")


def test_postgres_refresh_rotation_and_reuse_if_available(monkeypatch):
    admin_url = os.environ.get("TEST_POSTGRES_ADMIN_URL")
    if not admin_url:
        pytest.skip("Set TEST_POSTGRES_ADMIN_URL to an isolated disposable PostgreSQL server")

    from concurrent.futures import ThreadPoolExecutor
    from datetime import timedelta
    import psycopg
    from alembic import command
    from sqlalchemy.orm import sessionmaker
    from app import db as app_db
    from app.security import decode_token
    from tests.test_phase0_security_migrations import _alembic_cfg

    db_name = "voxora_b4_sess_" + secrets.token_hex(6)
    with psycopg.connect(admin_url, autocommit=True) as admin:
        admin.execute(f"CREATE DATABASE {db_name}")
    sqla_url = admin_url.replace("postgresql://", "postgresql+psycopg://").rsplit("/", 1)[0] + "/" + db_name
    pg_eng = create_engine(sqla_url)
    try:
        command.upgrade(_alembic_cfg(sqla_url), "head")
        PgLocal = sessionmaker(bind=pg_eng, autoflush=False, expire_on_commit=False)

        def override_db():
            db = PgLocal()
            try:
                yield db
            finally:
                db.close()

        monkeypatch.setattr(settings, "app_env", "production")
        monkeypatch.setattr(settings, "session_public_origin", "https://studio.example.com")
        app.dependency_overrides[app_db.get_db] = override_db
        hdrs = {"Origin": "https://studio.example.com", "Sec-Fetch-Site": "same-origin", "X-Voxora-Session": "1"}
        with TestClient(app) as c:
            reg = c.post("/api/auth/register", headers=hdrs, json={
                "email": "pg-sess@example.com",
                "password": "correct-horse-battery",
                "business_name": "PG Sess",
                "timezone": "UTC",
            })
            assert reg.status_code == 201
            cookies = dict(reg.cookies.items())
            sid = decode_token(reg.json()["token"])["sid"]
            cookie_hdr = {**hdrs, "Cookie": "; ".join(f"{k}={v}" for k, v in cookies.items())}

            def do_refresh(_):
                with TestClient(app) as parallel:
                    return parallel.post("/api/auth/refresh", headers=cookie_hdr)

            with ThreadPoolExecutor(2) as pool:
                r1, r2 = list(pool.map(do_refresh, range(2)))
            assert r1.status_code == r2.status_code == 200
            key = sessions.cookie_name(sessions.REFRESH)
            assert r1.cookies[key] == r2.cookies[key] != cookies[key]

            orig_now = sessions.now()
            monkeypatch.setattr(sessions, "now", lambda: orig_now + timedelta(seconds=30))
            assert c.post("/api/auth/refresh", headers=cookie_hdr).status_code == 401
            with PgLocal() as db:
                fam = db.get(RefreshSession, sid)
                assert fam is not None and fam.revoked_at is not None
                assert db.scalar(select(RefreshReceipt).where(RefreshReceipt.session_id == sid)) is not None
    finally:
        app.dependency_overrides.pop(app_db.get_db, None)
        pg_eng.dispose()
        with psycopg.connect(admin_url, autocommit=True) as admin:
            admin.execute(f"DROP DATABASE IF EXISTS {db_name} WITH (FORCE)")
