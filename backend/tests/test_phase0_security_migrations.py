import asyncio
import base64
import hashlib
import hmac
import json
import os
import pathlib
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from unittest.mock import patch
from zoneinfo import ZoneInfo

import jwt
import pytest
from alembic import command
from alembic.config import Config
from fastapi import HTTPException
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import ValidationError
from sqlalchemy import create_engine, inspect, select, text
from starlette.requests import Request

from app import deps, schemas
import app as app_pkg
from app.config import Settings, settings, validate_security_settings
from app.db import Base, SessionLocal, engine
from app.models import Appointment, Business, Call, Customer, KnowledgeChunk, KnowledgeDoc, Role, Service, Staff, User
from app.routers import api as api_router
from app.security import decode_token, hash_password, make_token, verify_twilio_signature
from app.services import phone as phone_svc, scheduling


def _make_request(
    path: str = "/api/test",
    query: str = "",
    client_host: str = "198.51.100.10",
    headers: dict[str, str] | None = None,
    body_bytes: bytes = b"",
) -> Request:
    raw_headers = [(k.lower().encode("latin-1"), v.encode("latin-1")) for k, v in (headers or {}).items()]
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": path,
        "raw_path": path.encode("ascii"),
        "query_string": query.encode("ascii"),
        "headers": raw_headers,
        "client": (client_host, 12345),
        "server": ("internal-api", 8000),
    }

    async def receive():
        return {"type": "http.request", "body": body_bytes, "more_body": False}

    return Request(scope, receive)


def _seed_business(db, name="Biz", tz="UTC", phone="+14155550100", verified=True, active=True):
    b = Business(
        name=name,
        timezone=tz,
        phone=phone,
        phone_verified=verified,
        phone_verification_status="verified" if verified else "unverified",
        receptionist_active=active,
        hours={d: ["09:00", "17:00"] for d in ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]},
        policies="24h notice.",
    )
    db.add(b)
    db.flush()
    u = User(email=f"{name.lower().replace(' ', '')}-{b.id}@example.com", password_hash=hash_password("correct-horse-battery"), role=Role.owner.value, business_id=b.id)
    svc = Service(business_id=b.id, name="Consult", duration_min=30, price_cents=5000)
    st = Staff(business_id=b.id, name="Dr. Kim")
    db.add_all([u, svc, st])
    db.commit()
    return b, u, svc, st


# ---------- 1. JWT & Auth Security ----------
def test_weak_jwt_secret_rejected():
    for bad in (
        "CHANGE_ME_IN_PRODUCTION",
        "0rnKeqPRNFnq63qugXuFoeYzaKoDRTTio9xY8T1ct5h30wcxj5es3qhPvc5j7nvh",
        "too-short",
        "a" * 40,
        "",
    ):
        with pytest.raises(RuntimeError):
            validate_security_settings(Settings(app_env="production", jwt_secret=bad))
    validate_security_settings(Settings(app_env="production", jwt_secret="x9K#mP2vQ8zL4nR7wT1yB6cF3jH5dG0s"))


def test_jwt_claims_and_malformed_tokens_return_401():
    with SessionLocal() as db:
        _, u, _, _ = _seed_business(db, phone="+14155550101")
        tok = make_token(u.id, u.token_version)
        claims = decode_token(tok)
        for req_claim in ("sub", "tv", "iat", "exp", "iss", "aud", "jti"):
            assert req_claim in claims

        # Malformed sub (non-numeric, bool, missing iss/aud/jti) must raise 401, never 500
        bad_tokens = [
            jwt.encode({"sub": "not-an-int", "tv": 0, "iat": 1, "exp": 9999999999, "iss": settings.jwt_issuer, "aud": settings.jwt_audience, "jti": "1"}, settings.jwt_secret, algorithm="HS256"),
            jwt.encode({"sub": "-5", "tv": 0, "iat": 1, "exp": 9999999999, "iss": settings.jwt_issuer, "aud": settings.jwt_audience, "jti": "1"}, settings.jwt_secret, algorithm="HS256"),
            jwt.encode({"sub": str(u.id), "tv": 0, "exp": 9999999999}, settings.jwt_secret, algorithm="HS256"),
            jwt.encode({"sub": str(u.id), "tv": 0, "iat": 1, "exp": 9999999999, "iss": "wrong", "aud": settings.jwt_audience, "jti": "1"}, settings.jwt_secret, algorithm="HS256"),
        ]
        for bad_tok in bad_tokens:
            with pytest.raises(HTTPException) as exc:
                deps.current_user(HTTPAuthorizationCredentials(scheme="Bearer", credentials=bad_tok), db)
            assert exc.value.status_code == 401


def test_login_timing_equalization_and_password_length():
    with pytest.raises(ValidationError):
        schemas.LoginIn(email="a@example.com", password="x" * 129)

    with SessionLocal() as db:
        _, u, _, _ = _seed_business(db, phone="+14155550102")
        req = _make_request("/api/auth/login")
        with patch("app.routers.api.verify_password", wraps=api_router.verify_password) as spy:
            with pytest.raises(HTTPException) as exc1:
                api_router.login(schemas.LoginIn(email="missing@example.com", password="wrong-password"), req, db)
            assert exc1.value.status_code == 401
            assert spy.call_count == 1  # dummy scrypt executed for unknown email

            with pytest.raises(HTTPException) as exc2:
                api_router.login(schemas.LoginIn(email=u.email, password="wrong-password"), req, db)
            assert exc2.value.status_code == 401
            assert spy.call_count == 2


# ---------- 2. Business Phone Ownership & OTP Verification ----------
def test_e164_normalization_and_duplicate_cross_tenant_phone():
    assert phone_svc.normalize_e164("+1 (415) 555-0199") == "+14155550199"
    with pytest.raises(ValidationError):
        schemas.BusinessUpdate(phone="555-1234")

    with SessionLocal() as db:
        b1, u1, _, _ = _seed_business(db, name="BizOne", phone="+14155550111")
        b2, u2, _, _ = _seed_business(db, name="BizTwo", phone="+14155550112")
        with pytest.raises(HTTPException) as exc:
            api_router.update_business(schemas.BusinessUpdate(phone="+1 (415) 555-0111"), u2, db)
        assert exc.value.status_code == 409

        # Changing phone resets verification and deactivates receptionist
        api_router.update_business(schemas.BusinessUpdate(phone="+14155550119"), u1, db)
        db.refresh(b1)
        assert b1.phone == "+14155550119"
        assert b1.phone_verified is False
        assert b1.receptionist_active is False


def test_otp_verification_lifecycle_and_no_auto_verify(monkeypatch):
    with SessionLocal() as db:
        b, u, _, _ = _seed_business(db, phone="+14155550120", verified=False, active=False)
        # Missing SMS credentials must fail 503 rather than auto-verifying
        monkeypatch.setattr(settings, "twilio_account_sid", "")
        monkeypatch.setattr(settings, "twilio_auth_token", "")
        monkeypatch.setattr(settings, "twilio_from_number", "")
        with pytest.raises(HTTPException) as exc_unconf:
            api_router.request_phone_verification(u, db)
        assert exc_unconf.value.status_code == 503
        assert "verified business phone" in api_router.readiness(db, b)

        sent = {}
        with patch("app.services.phone.send_verification_sms", side_effect=lambda p, c: sent.update(phone=p, code=c)):
            res = api_router.request_phone_verification(u, db)
        assert res["status"] == "pending"

        # Wrong OTP attempts exhaust after limit and invalidate challenge
        monkeypatch.setattr(settings, "phone_otp_max_attempts", 2)
        with pytest.raises(HTTPException) as e1:
            api_router.confirm_phone_verification(schemas.PhoneVerifyConfirmIn(code="000000"), u, db)
        assert e1.value.status_code == 400
        with pytest.raises(HTTPException) as e2:
            api_router.confirm_phone_verification(schemas.PhoneVerifyConfirmIn(code="000000"), u, db)
        assert e2.value.status_code == 429
        db.refresh(b)
        assert b.phone_verification_status == "unverified"
        assert b.phone_verification_code_hash is None

        # Fresh code, expired check
        with patch("app.services.phone.send_verification_sms", side_effect=lambda p, c: sent.update(phone=p, code=c)):
            api_router.request_phone_verification(u, db)
        b.phone_verification_expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
        db.commit()
        with pytest.raises(HTTPException) as e_exp:
            api_router.confirm_phone_verification(schemas.PhoneVerifyConfirmIn(code=sent["code"]), u, db)
        assert e_exp.value.status_code == 400

        # Valid code succeeds and cannot be replayed
        with patch("app.services.phone.send_verification_sms", side_effect=lambda p, c: sent.update(phone=p, code=c)):
            api_router.request_phone_verification(u, db)
        ok = api_router.confirm_phone_verification(schemas.PhoneVerifyConfirmIn(code=sent["code"]), u, db)
        assert ok["verified"] is True
        db.refresh(b)
        assert b.phone_verified is True
        assert b.phone_verification_code_hash is None
        with pytest.raises(HTTPException) as e_replay:
            api_router.confirm_phone_verification(schemas.PhoneVerifyConfirmIn(code=sent["code"]), u, db)
        assert e_replay.value.status_code == 409


# ---------- 3. Twilio Proxy Signature & CallSid Validation ----------
def _sign(tok: str, url: str, params: dict) -> str:
    d = url + "".join(f"{k}{params[k]}" for k in sorted(params))
    return base64.b64encode(hmac.new(tok.encode(), d.encode(), hashlib.sha1).digest()).decode()


def test_twilio_proxy_signature_with_query_and_missing_callsid(monkeypatch):
    monkeypatch.setattr(settings, "twilio_auth_token", "super-secret-twilio-token")
    monkeypatch.setattr(settings, "public_base_url", "https://voice.voxora.example")

    with SessionLocal() as db:
        b, _, _, _ = _seed_business(db, phone="+14155550130", verified=True, active=True)
        canonical_url = "https://voice.voxora.example/api/webhooks/twilio/voice?env=prod"

        # Valid signed request with untrusted X-Forwarded-* headers still verifies against canonical URL
        params = {"CallSid": "CA_PROXY_1", "To": b.phone, "From": "+14155559999"}
        sig = _sign("super-secret-twilio-token", canonical_url, params)
        body = b"CallSid=CA_PROXY_1&To=%2B14155550130&From=%2B14155559999"
        req = _make_request(
            path="/api/webhooks/twilio/voice",
            query="env=prod",
            headers={
                "content-type": "application/x-www-form-urlencoded",
                "x-twilio-signature": sig,
                "x-forwarded-host": "evil.attacker.example",
                "x-forwarded-proto": "http",
            },
            body_bytes=body,
        )
        resp = asyncio.run(api_router.twilio_voice(req, db))
        assert resp.status_code == 200

        # Missing CallSid (signed) -> 422
        bad_params = {"To": b.phone, "From": "+14155559999"}
        bad_sig = _sign("super-secret-twilio-token", canonical_url, bad_params)
        req_missing = _make_request(
            path="/api/webhooks/twilio/voice",
            query="env=prod",
            headers={"content-type": "application/x-www-form-urlencoded", "x-twilio-signature": bad_sig},
            body_bytes=b"To=%2B14155550130&From=%2B14155559999",
        )
        with pytest.raises(HTTPException) as exc_sid:
            asyncio.run(api_router.twilio_voice(req_missing, db))
        assert exc_sid.value.status_code == 422

        # Unverified business phone cannot route calls -> 404
        b.phone_verified = False
        db.commit()
        p2 = {"CallSid": "CA_UNVERIFIED", "To": b.phone, "From": "+14155559999"}
        sig2 = _sign("super-secret-twilio-token", canonical_url, p2)
        req_unver = _make_request(
            path="/api/webhooks/twilio/voice",
            query="env=prod",
            headers={"content-type": "application/x-www-form-urlencoded", "x-twilio-signature": sig2},
            body_bytes=b"CallSid=CA_UNVERIFIED&To=%2B14155550130&From=%2B14155559999",
        )
        with pytest.raises(HTTPException) as exc_unver:
            asyncio.run(api_router.twilio_voice(req_unver, db))
        assert exc_unver.value.status_code == 404


def test_twilio_concurrent_duplicate_callsid(monkeypatch):
    monkeypatch.setattr(settings, "twilio_auth_token", "super-secret-twilio-token")
    monkeypatch.setattr(settings, "public_base_url", "https://voice.voxora.example")
    with SessionLocal() as db:
        b, _, _, _ = _seed_business(db, phone="+14155550131", verified=True, active=True)

    canonical_url = "https://voice.voxora.example/api/webhooks/twilio/voice"
    params = {"CallSid": "CA_RACE_99", "To": "+14155550131", "From": "+14155558888"}
    sig = _sign("super-secret-twilio-token", canonical_url, params)
    barrier = threading.Barrier(4)

    def hit(_):
        barrier.wait()
        for attempt in range(5):
            with SessionLocal() as db:
                req = _make_request(
                    path="/api/webhooks/twilio/voice",
                    headers={"content-type": "application/x-www-form-urlencoded", "x-twilio-signature": sig},
                    body_bytes=b"CallSid=CA_RACE_99&To=%2B14155550131&From=%2B14155558888",
                )
                try:
                    return asyncio.run(api_router.twilio_voice(req, db)).status_code
                except Exception as exc:
                    if "database is locked" in str(exc) and attempt < 4:
                        time.sleep(0.02 * (attempt + 1))
                        continue
                    raise
        raise AssertionError("exhausted retries")

    with ThreadPoolExecutor(4) as ex:
        codes = list(ex.map(hit, range(4)))
    assert all(c == 200 for c in codes)
    with SessionLocal() as db:
        assert len(db.scalars(select(Call).where(Call.provider_call_id == "CA_RACE_99")).all()) == 1


# ---------- 4. Scheduling Atomicity, Customer Upsert & DST ----------
def test_atomic_reschedule_self_overlap_and_rollback():
    day = date.today() + timedelta(days=4)
    with SessionLocal() as db:
        b, _, svc, st = _seed_business(db, phone="+14155550140")
        c = Customer(business_id=b.id, name="Alice", phone="5550001")
        db.add(c)
        db.commit()
        a1 = scheduling.book(db, b, c, svc, st.id, datetime.combine(day, datetime.min.time()).replace(hour=10))
        a2 = scheduling.book(db, b, c, svc, st.id, datetime.combine(day, datetime.min.time()).replace(hour=14))

        # Self-overlapping reschedule (10:00 -> 10:15 for 30-min service) must succeed atomically
        moved = scheduling.reschedule(db, b, a1.id, datetime.combine(day, datetime.min.time()).replace(hour=10, minute=15))
        assert moved.id != a1.id
        old_row = db.get(Appointment, a1.id)
        assert old_row.status == "cancelled" and old_row.slot_key is None

        # Failed reschedule into occupied 14:00 slot must preserve moved appointment untouched
        with pytest.raises(scheduling.BookingError):
            scheduling.reschedule(db, b, moved.id, datetime.combine(day, datetime.min.time()).replace(hour=14))
        db.expire_all()
        preserved = db.get(Appointment, moved.id)
        assert preserved.status == "booked" and preserved.slot_key is not None
        assert db.get(Appointment, a2.id).status == "booked"


def test_concurrent_customer_creation_and_no_orphans():
    day = date.today() + timedelta(days=4)
    with SessionLocal() as db:
        b, _, svc, st = _seed_business(db, phone="+14155550141")
        bid, svcid, stid = b.id, svc.id, st.id

    # 1) Failed booking must NOT orphan customer
    with SessionLocal() as db:
        b, svc = db.get(Business, bid), db.get(Service, svcid)
        with pytest.raises(scheduling.BookingError):
            scheduling.book_for_customer(
                db, b, "Orphan", "555-ORPHAN", svc, stid, datetime.combine(day, datetime.min.time()).replace(hour=3)
            )
        assert db.scalars(select(Customer).where(Customer.business_id == bid, Customer.phone == "555-ORPHAN")).first() is None

    # 2) 6 concurrent threads creating the same new customer on non-overlapping slots
    # On SQLite, write-lock contention can raise SQLITE_BUSY; test both clean serialization & Postgres MVCC.
    barrier = threading.Barrier(6)

    def book_slot(i):
        import random
        barrier.wait()
        for attempt in range(12):
            with SessionLocal() as db:
                b, svc = db.get(Business, bid), db.get(Service, svcid)
                dt = datetime.combine(day, datetime.min.time()).replace(hour=9 + i)
                try:
                    scheduling.book_for_customer(db, b, "Race User", "+15557770000", svc, stid, dt)
                    return "ok"
                except Exception as exc:
                    if "database is locked" in str(exc) and attempt < 11:
                        time.sleep(0.01 * (attempt + 1) + random.uniform(0, 0.03))
                        continue
                    return f"err:{exc}"
        return "err:exhausted"

    with ThreadPoolExecutor(6) as ex:
        res = list(ex.map(book_slot, range(6)))
    assert all(r == "ok" for r in res), res
    with SessionLocal() as db:
        assert len(db.scalars(select(Customer).where(Customer.business_id == bid, Customer.phone == "+15557770000")).all()) == 1
        assert len(db.scalars(select(Appointment).where(Appointment.business_id == bid, Appointment.status == "booked")).all()) == 6


def test_dst_nonexistent_and_ambiguous_times():
    with SessionLocal() as db:
        b, _, svc, st = _seed_business(db, tz="America/New_York", phone="+14155550142")
        b.hours = {d: ["00:00", "05:00"] for d in ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]}
        db.commit()
        c = Customer(business_id=b.id, name="DST", phone="5550142")
        db.add(c)
        db.commit()

        # Future spring-forward: 2027-03-14 02:30 does not exist in America/New_York
        spring = date(2027, 3, 14)
        slots_spring = scheduling.available_slots(db, b, svc, spring)
        local_hhmm = [s["start"][11:16] for s in slots_spring]
        assert "01:45" not in local_hhmm or "03:00" in local_hhmm  # 01:45 + 30m wraps to 03:15 EDT
        assert "02:00" not in local_hhmm and "02:30" not in local_hhmm
        with pytest.raises(scheduling.BookingError, match="Nonexistent"):
            scheduling.book(db, b, c, svc, st.id, datetime(2027, 3, 14, 2, 30))

        # Future fall-back: 2027-11-07 01:30 occurs twice (-04:00 and -05:00)
        fall = date(2027, 11, 7)
        slots_fall = scheduling.available_slots(db, b, svc, fall)
        one_thirty = [s["start"] for s in slots_fall if "T01:30:00" in s["start"]]
        assert len(one_thirty) == 2
        assert any(s.endswith("-04:00") for s in one_thirty) and any(s.endswith("-05:00") for s in one_thirty)

        # Naive 01:30 deterministically picks fold=0 (-04:00); explicit -05:00 targets second occurrence
        a_edt = scheduling.book(db, b, c, svc, st.id, datetime(2027, 11, 7, 1, 30))
        assert a_edt.start_utc.astimezone(ZoneInfo("America/New_York")).utcoffset() == timedelta(hours=-4)
        assert (a_edt.end_utc - a_edt.start_utc) == timedelta(minutes=30)

        a_est = scheduling.book(db, b, c, svc, st.id, datetime(2027, 11, 7, 1, 30, tzinfo=timezone(timedelta(hours=-5))))
        assert a_est.start_utc.astimezone(ZoneInfo("America/New_York")).utcoffset() == timedelta(hours=-5)
        assert (a_est.end_utc - a_est.start_utc) == timedelta(minutes=30)


def test_invalid_business_hours_and_holidays_rejected():
    for bad_hours in (
        {"monday": ["09:00", "17:00"]},
        {"mon": ["09:00"]},
        {"mon": ["17:00", "09:00"]},
        {"mon": ["9am", "5pm"]},
    ):
        with pytest.raises(ValidationError):
            schemas.BusinessUpdate(hours=bad_hours)
    with pytest.raises(ValidationError):
        schemas.BusinessUpdate(holidays=["2026-99-99"])


def _alembic_cfg(url: str) -> Config:
    backend_root = pathlib.Path(app_pkg.__file__).resolve().parents[1]
    cfg = Config(str(backend_root / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend_root / "alembic"))
    cfg.set_main_option("sqlalchemy.url", url)
    return cfg


# ---------- 5. Alembic Migrations (SQLite fresh & legacy + PostgreSQL if available) ----------
def test_alembic_upgrade_downgrade_sqlite_and_legacy_cleanup():
    with tempfile.TemporaryDirectory() as td:
        # Fresh DB cycle
        fresh_path = pathlib.Path(td) / "fresh.db"
        cfg = _alembic_cfg(f"sqlite:///{fresh_path}")
        command.upgrade(cfg, "0006_sessions_and_handoff")
        eng = create_engine(f"sqlite:///{fresh_path}")
        assert "businesses" in inspect(eng).get_table_names()
        assert any(idx["name"] == "ix_businesses_phone" and idx["unique"] for idx in inspect(eng).get_indexes("businesses"))
        eng.dispose()
        command.downgrade(cfg, "base")
        eng = create_engine(f"sqlite:///{fresh_path}")
        assert set(inspect(eng).get_table_names()) == {"alembic_version"}
        eng.dispose()
        command.upgrade(cfg, "head")

        # Existing legacy create_all() DB with duplicate and invalid phones
        legacy_path = pathlib.Path(td) / "legacy.db"
        leg_eng = create_engine(f"sqlite:///{legacy_path}")
        with leg_eng.begin() as conn:
            conn.execute(text(
                "CREATE TABLE businesses (id INTEGER PRIMARY KEY, name VARCHAR(200) NOT NULL, "
                "industry VARCHAR(100) NOT NULL, timezone VARCHAR(64) NOT NULL, phone VARCHAR(40), "
                "hours JSON NOT NULL, holidays JSON NOT NULL, policies TEXT NOT NULL, greeting TEXT NOT NULL, "
                "receptionist_name VARCHAR(80) NOT NULL, receptionist_active BOOLEAN NOT NULL, "
                "fallback_phone VARCHAR(40), recording_consent_required BOOLEAN NOT NULL, "
                "transcript_retention_days INTEGER NOT NULL, created_at DATETIME NOT NULL)"
            ))
            for i, ph in enumerate(["+1 (415) 555-0001", "+14155550001", "bad-phone"], start=1):
                conn.execute(
                    text(
                        "INSERT INTO businesses (id, name, industry, timezone, phone, hours, holidays, policies, greeting, "
                        "receptionist_name, receptionist_active, recording_consent_required, transcript_retention_days, created_at) "
                        "VALUES (:id, :name, 'gen', 'UTC', :ph, '{}', '[]', '', 'hi', 'Alex', 1, 1, 90, '2026-01-01T00:00:00Z')"
                    ),
                    {"id": i, "name": f"B{i}", "ph": ph},
                )
        leg_eng.dispose()

        cfg_leg = _alembic_cfg(f"sqlite:///{legacy_path}")
        command.upgrade(cfg_leg, "head")

        leg_eng = create_engine(f"sqlite:///{legacy_path}")
        with leg_eng.connect() as conn:
            rows = conn.execute(text("SELECT id, phone, phone_verified, receptionist_active FROM businesses ORDER BY id")).fetchall()
        leg_eng.dispose()
        assert rows[0] == (1, "+14155550001", 0, 0)
        assert rows[1] == (2, None, 0, 0)
        assert rows[2] == (3, None, 0, 0)


def test_postgres_migrations_and_overlapping_intervals_if_available():
    pg_admin = os.environ.get("TEST_POSTGRES_ADMIN_URL")
    if not pg_admin:
        pytest.skip("Set TEST_POSTGRES_ADMIN_URL to an isolated disposable PostgreSQL server")
    try:
        import psycopg
        with psycopg.connect(pg_admin, connect_timeout=2, autocommit=True) as con:
            con.execute("SELECT 1")
    except Exception as exc:
        pytest.skip(f"PostgreSQL not reachable for integration test: {exc}")

    test_db = "voxora_phase0_pg_test"
    with psycopg.connect(pg_admin, autocommit=True) as con:
        con.execute(f"DROP DATABASE IF EXISTS {test_db} WITH (FORCE)")
        con.execute(f"CREATE DATABASE {test_db}")

    pg_eng = None
    try:
        base_url = pg_admin.rsplit("/", 1)[0]
        sqla_url = base_url.replace("postgresql://", "postgresql+psycopg://") + f"/{test_db}"
        cfg = _alembic_cfg(sqla_url)
        command.upgrade(cfg, "head")

        pg_eng = create_engine(sqla_url)
        with SessionLocal.__class__(bind=pg_eng, expire_on_commit=False)() as db:
            b, _, svc, st = _seed_business(db, phone="+14155550188")
            c1 = Customer(business_id=b.id, name="P1", phone="1001")
            c2 = Customer(business_id=b.id, name="P2", phone="1002")
            db.add_all([c1, c2])
            db.commit()
            day = date.today() + timedelta(days=5)
            t1 = datetime.combine(day, datetime.min.time()).replace(hour=10, tzinfo=timezone.utc)
            t2 = datetime.combine(day, datetime.min.time()).replace(hour=10, minute=15, tzinfo=timezone.utc)

            # Verify DB EXCLUDE constraint rejects staggered overlap even if Python check is bypassed
            db.add(Appointment(business_id=b.id, customer_id=c1.id, service_id=svc.id, staff_id=st.id, start_utc=t1, end_utc=t1 + timedelta(minutes=30), slot_key=f"{st.id}:{t1.isoformat()}"))
            db.commit()
            db.add(Appointment(business_id=b.id, customer_id=c2.id, service_id=svc.id, staff_id=st.id, start_utc=t2, end_utc=t2 + timedelta(minutes=30), slot_key=f"{st.id}:{t2.isoformat()}"))
            with pytest.raises(Exception):
                db.commit()
            db.rollback()

            # Verify 8-thread concurrent staggered interval race allows exactly 1 winner on Postgres
            barrier = threading.Barrier(8)
            Sess = SessionLocal.__class__(bind=pg_eng, expire_on_commit=False)

            def attempt(i):
                with Sess() as sdb:
                    bb, ss = sdb.get(Business, b.id), sdb.get(Service, svc.id)
                    start_dt = datetime.combine(day, datetime.min.time()).replace(hour=13, minute=15 if i % 2 else 0)
                    barrier.wait()
                    try:
                        scheduling.book_for_customer(sdb, bb, f"C{i}", f"55590{i}", ss, st.id, start_dt)
                        return "ok"
                    except scheduling.BookingError:
                        return "rejected"

            with ThreadPoolExecutor(8) as ex:
                results = list(ex.map(attempt, range(8)))
            assert results.count("ok") == 1, results

            # Verify 6-thread concurrent customer creation for the SAME phone on Postgres (MVCC + savepoint)
            barrier6 = threading.Barrier(6)

            def attempt_same_cust(i):
                with Sess() as sdb:
                    bb, ss = sdb.get(Business, b.id), sdb.get(Service, svc.id)
                    start_dt = datetime.combine(day + timedelta(days=1), datetime.min.time()).replace(hour=9 + i)
                    barrier6.wait()
                    scheduling.book_for_customer(sdb, bb, "PG Same", "+15558881111", ss, st.id, start_dt)
                    return "ok"

            with ThreadPoolExecutor(6) as ex:
                pg_cust_res = list(ex.map(attempt_same_cust, range(6)))
            assert all(r == "ok" for r in pg_cust_res)
            assert len(db.scalars(select(Customer).where(Customer.business_id == b.id, Customer.phone == "+15558881111")).all()) == 1

            # Verify concurrent PostgreSQL reschedule: exactly 1 wins target slot; loser preserves original booking
            r_day = day + timedelta(days=2)
            ap_a = scheduling.book_for_customer(
                db, b, "RA", "+15558882001", svc, st.id, datetime.combine(r_day, datetime.min.time()).replace(hour=9)
            )
            ap_b = scheduling.book_for_customer(
                db, b, "RB", "+15558882002", svc, st.id, datetime.combine(r_day, datetime.min.time()).replace(hour=10)
            )
            target_dt = datetime.combine(r_day, datetime.min.time()).replace(hour=12)
            r_barrier = threading.Barrier(2)

            def race_resched(appt_id):
                with Sess() as sdb:
                    bb = sdb.get(Business, b.id)
                    r_barrier.wait()
                    try:
                        scheduling.reschedule(sdb, bb, appt_id, target_dt)
                        return ("ok", appt_id)
                    except scheduling.BookingError:
                        return ("rejected", appt_id)

            with ThreadPoolExecutor(2) as ex:
                r_outcomes = list(ex.map(race_resched, [ap_a.id, ap_b.id]))
            winners = [aid for status, aid in r_outcomes if status == "ok"]
            losers = [aid for status, aid in r_outcomes if status == "rejected"]
            assert len(winners) == 1 and len(losers) == 1, r_outcomes
            db.expire_all()
            loser_row = db.get(Appointment, losers[0])
            assert loser_row.status == "booked" and loser_row.slot_key is not None
        pg_eng.dispose()
        pg_eng = None
        with pytest.raises(RuntimeError, match="cannot be losslessly downgraded"):
            command.downgrade(cfg, "base")
    finally:
        if pg_eng is not None:
            pg_eng.dispose()
        with psycopg.connect(pg_admin, autocommit=True) as con:
            con.execute(f"DROP DATABASE IF EXISTS {test_db} WITH (FORCE)")


def test_postgres_legacy_create_all_migration_if_available():
    pg_admin = os.environ.get("TEST_POSTGRES_ADMIN_URL")
    if not pg_admin:
        pytest.skip("Set TEST_POSTGRES_ADMIN_URL to an isolated disposable PostgreSQL server")
    try:
        import psycopg
        with psycopg.connect(pg_admin, connect_timeout=2, autocommit=True) as con:
            con.execute("SELECT 1")
    except Exception as exc:
        pytest.skip(f"PostgreSQL not reachable: {exc}")

    test_db = "voxora_phase0_pg_legacy"
    with psycopg.connect(pg_admin, autocommit=True) as con:
        con.execute(f"DROP DATABASE IF EXISTS {test_db} WITH (FORCE)")
        con.execute(f"CREATE DATABASE {test_db}")

    pg_eng = None
    try:
        base_url = pg_admin.rsplit("/", 1)[0]
        sqla_url = base_url.replace("postgresql://", "postgresql+psycopg://") + f"/{test_db}"
        pg_eng = create_engine(sqla_url)
        with pg_eng.begin() as conn:
            conn.execute(text(
                "CREATE TABLE businesses (id SERIAL PRIMARY KEY, name VARCHAR(200) NOT NULL, "
                "industry VARCHAR(100) NOT NULL, timezone VARCHAR(64) NOT NULL, phone VARCHAR(40), "
                "hours JSON NOT NULL, holidays JSON NOT NULL, policies TEXT NOT NULL, greeting TEXT NOT NULL, "
                "receptionist_name VARCHAR(80) NOT NULL, receptionist_active BOOLEAN NOT NULL, "
                "fallback_phone VARCHAR(40), recording_consent_required BOOLEAN NOT NULL, "
                "transcript_retention_days INTEGER NOT NULL, created_at TIMESTAMPTZ NOT NULL)"
            ))
            conn.execute(text(
                "CREATE TABLE knowledge_docs (id SERIAL PRIMARY KEY, business_id INTEGER NOT NULL REFERENCES businesses(id), "
                "title VARCHAR(255) NOT NULL, source VARCHAR(255) NOT NULL, version INTEGER NOT NULL)"
            ))
            conn.execute(text(
                "CREATE TABLE knowledge_chunks (id SERIAL PRIMARY KEY, business_id INTEGER NOT NULL REFERENCES businesses(id), "
                "doc_id INTEGER NOT NULL REFERENCES knowledge_docs(id), text TEXT NOT NULL, embedding JSON NOT NULL)"
            ))
            conn.execute(text(
                "CREATE TABLE appointments (id SERIAL PRIMARY KEY, business_id INTEGER NOT NULL REFERENCES businesses(id), "
                "customer_id INTEGER NOT NULL, service_id INTEGER NOT NULL, staff_id INTEGER NOT NULL, "
                "start_utc TIMESTAMPTZ NOT NULL, end_utc TIMESTAMPTZ NOT NULL, status VARCHAR(20) NOT NULL, "
                "slot_key VARCHAR(100) UNIQUE, created_at TIMESTAMPTZ NOT NULL)"
            ))
            conn.execute(text(
                "CREATE TABLE calls (id SERIAL PRIMARY KEY, business_id INTEGER NOT NULL REFERENCES businesses(id), "
                "provider_call_id VARCHAR(100) UNIQUE, from_number VARCHAR(40), status VARCHAR(30) NOT NULL, "
                "outcome VARCHAR(40), duration_s INTEGER NOT NULL, transcript JSON NOT NULL, summary TEXT NOT NULL, "
                "started_at TIMESTAMPTZ NOT NULL)"
            ))
            for i, ph in enumerate(["+1 (415) 555-7001", "+14155557001", "invalid"], start=1):
                conn.execute(
                    text(
                        "INSERT INTO businesses (id, name, industry, timezone, phone, hours, holidays, policies, greeting, "
                        "receptionist_name, receptionist_active, recording_consent_required, transcript_retention_days, created_at) "
                        "VALUES (:id, :name, 'gen', 'UTC', :ph, '{}', '[]', '', 'hi', 'Alex', true, true, 90, NOW())"
                    ),
                    {"id": i, "name": f"Legacy{i}", "ph": ph},
                )
        pg_eng.dispose()
        pg_eng = None

        cfg = _alembic_cfg(sqla_url)
        command.upgrade(cfg, "head")

        pg_eng = create_engine(sqla_url)
        with pg_eng.connect() as conn:
            rows = conn.execute(text("SELECT id, phone, phone_verified, receptionist_active FROM businesses ORDER BY id")).fetchall()
            cons = conn.execute(text("SELECT conname FROM pg_constraint WHERE conrelid = to_regclass('appointments') AND contype = 'x'")).fetchall()
        assert rows == [(1, "+14155557001", False, False), (2, None, False, False), (3, None, False, False)]
        assert [c[0] for c in cons] == ["uq_appointments_no_overlap"]
    finally:
        if pg_eng is not None:
            pg_eng.dispose()
        with psycopg.connect(pg_admin, autocommit=True) as con:
            con.execute(f"DROP DATABASE IF EXISTS {test_db} WITH (FORCE)")


# ---------- 6. Redis Rate Limiting, Proxy IP & Outage Policy ----------
class _FakeRedis:
    def __init__(self, fail: bool = False):
        self.fail = fail
        self.zsets: dict[str, list[tuple[float, str]]] = {}

    def ping(self):
        if self.fail:
            raise ConnectionError("redis down")
        return True

    def eval(self, script, numkeys, key, now, window, limit, member):
        if self.fail:
            raise ConnectionError("redis down")
        now_f, win_f, lim_i = float(now), float(window), int(limit)
        entries = [(ts, m) for ts, m in self.zsets.get(key, []) if ts > now_f - win_f]
        if len(entries) >= lim_i:
            self.zsets[key] = entries
            return 0
        entries.append((now_f, member))
        self.zsets[key] = entries
        return 1


def test_trusted_proxy_ip_extraction(monkeypatch):
    monkeypatch.setattr(settings, "trusted_proxies", "10.0.0.0/8,127.0.0.1")
    trusted_req = _make_request(
        client_host="10.1.2.3",
        headers={"x-forwarded-for": "203.0.113.9, 10.1.2.4"},
    )
    assert deps.client_ip(trusted_req) == "203.0.113.9"

    untrusted_req = _make_request(
        client_host="198.51.100.55",
        headers={"x-forwarded-for": "1.2.3.4"},
    )
    assert deps.client_ip(untrusted_req) == "198.51.100.55"


def test_redis_rate_limiting_and_outage_policies(monkeypatch):
    fake = _FakeRedis(fail=False)
    monkeypatch.setattr(deps, "get_redis_client", lambda: fake)
    monkeypatch.setattr(settings, "auth_rate_limit_per_minute", 2)
    monkeypatch.setattr(settings, "rate_limit_per_minute", 3)
    monkeypatch.setattr(settings, "webhook_rate_limit_per_minute", 2)

    req = _make_request(client_host="203.0.113.50")
    deps.rate_limit_auth(req)
    deps.rate_limit_auth(req)
    with pytest.raises(HTTPException) as exc:
        deps.rate_limit_auth(req)
    assert exc.value.status_code == 429

    # Simulate Redis outage
    fake.fail = True
    deps._local_limiter.clear()

    # Auth tier (local_strict): still enforces limit even when Redis is down
    monkeypatch.setattr(settings, "auth_rate_limit_fail_closed", False)
    deps.rate_limit_auth(req)
    deps.rate_limit_auth(req)
    with pytest.raises(HTTPException) as exc_local:
        deps.rate_limit_auth(req)
    assert exc_local.value.status_code == 429

    # Auth tier (fail_closed=True): returns 503 on Redis outage
    monkeypatch.setattr(settings, "auth_rate_limit_fail_closed", True)
    with pytest.raises(HTTPException) as exc_closed:
        deps.rate_limit_auth(req)
    assert exc_closed.value.status_code == 503

    # General API tier: fails open when general_rate_limit_fail_open=True
    monkeypatch.setattr(settings, "general_rate_limit_fail_open", True)
    for _ in range(5):
        deps.rate_limit(req)

    # Webhook tier: fails open on Redis outage so live calls aren't dropped
    for _ in range(5):
        deps.rate_limit_webhook(req, "+14155550100:203.0.113.50")


def test_health_and_redis_health_check(monkeypatch):
    from app import main as app_main

    with SessionLocal() as db:
        monkeypatch.setattr(settings, "redis_url", "")
        res = app_main.health(db)
        assert res == {"status": "ok", "database": "ok", "redis": "not_configured"}

        monkeypatch.setattr(settings, "redis_url", "redis://localhost:6379/0")
        monkeypatch.setattr(deps, "redis", object())
        monkeypatch.setattr(deps, "get_redis_client", lambda: _FakeRedis(fail=True))
        assert app_main.health(db)["redis"] == "unavailable"
        with pytest.raises(HTTPException) as exc:
            app_main.health_ready(db)
        assert exc.value.status_code == 503

        monkeypatch.setattr(deps, "get_redis_client", lambda: _FakeRedis(fail=False))
        assert app_main.health_ready(db) == {"status": "ready", "database": "ok", "redis": "ok"}


def test_router_booking_reschedule_and_agent_end_to_end():
    from app.services.agent import Receptionist

    day = date.today() + timedelta(days=4)
    with SessionLocal() as db:
        reg = api_router.register(
            schemas.RegisterIn(email="rt@example.com", password="correct-horse-battery", business_name="RouteBiz", timezone="UTC"),
            db,
        )
        claims = decode_token(reg["token"])
        user = db.get(User, int(claims["sub"]))
        api_router.update_business(
            schemas.BusinessUpdate(
                hours={d: ["09:00", "17:00"] for d in ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]},
                phone="+14155550195",
                policies="24h cancellation.",
            ),
            user,
            db,
        )
        svc_id = api_router.add_service(schemas.ServiceIn(name="Exam", duration_min=30, price_cents=8000), user, db)["id"]
        st_id = api_router.add_staff(schemas.StaffIn(name="Dr. Ng", phone="+14155550196", available_for_transfer=True), user, db)["id"]

        # Activation blocked before phone verification
        with pytest.raises(HTTPException) as exc_act:
            api_router.activate(user, db)
        assert exc_act.value.status_code == 409

        # Book via router -> atomic customer + appointment
        b1 = api_router.book_appt(
            schemas.BookIn(
                service_id=svc_id,
                staff_id=st_id,
                start=datetime.combine(day, datetime.min.time()).replace(hour=10),
                customer_name="Sam",
                customer_phone="+15550001122",
            ),
            user,
            db,
        )
        # Reschedule into self-overlapping 10:15 slot via router
        r1 = api_router.resched(b1["id"], datetime.combine(day, datetime.min.time()).replace(hour=10, minute=15), user, db)
        assert r1["id"] != b1["id"]

        # Agent turn handles malformed state cleanly without 500
        biz = db.get(Business, reg["business_id"])
        out = Receptionist(db, biz).turn("ok", {"flow": "book", "booking": {"service_id": svc_id, "date": "bad", "time": "bad", "name": "A", "phone": "1234567"}})
        assert "didn't look right" in out["reply"]


def test_twilio_official_request_validator_parity():
    from twilio.request_validator import RequestValidator

    token = "twilio-official-parity-token"
    url = "https://voice.voxora.example/api/webhooks/twilio/voice?env=prod&region=us1"
    params = {"CallSid": "CA_PARITY_1", "To": "+14155550100", "From": "+14155559999", "CallerName": "Jane Doe"}
    sig = RequestValidator(token).compute_signature(url, params)
    assert verify_twilio_signature(token, url, params, sig) is True
    assert verify_twilio_signature(token, url + "&tamper=1", params, sig) is False


def test_production_lifespan_never_creates_tables(monkeypatch):
    from app import main as app_main

    with tempfile.TemporaryDirectory() as td:
        dbp = pathlib.Path(td) / "prod_no_create.db"
        test_eng = create_engine(f"sqlite:///{dbp}")
        monkeypatch.setattr(app_main, "engine", test_eng)
        monkeypatch.setattr(settings, "app_env", "production")
        monkeypatch.setattr(settings, "auto_create_tables", True)
        monkeypatch.setattr(settings, "database_url", f"sqlite:///{dbp}")

        async def _run_lifespan():
            async with app_main.lifespan(app_main.app):
                pass

        asyncio.run(_run_lifespan())
        assert inspect(test_eng).get_table_names() == []
        test_eng.dispose()


def test_real_redis_rate_limiting_if_available(monkeypatch):
    import redis as redis_lib

    redis_url = os.environ.get("TEST_REDIS_URL", "redis://localhost:6379/0")
    try:
        client = redis_lib.Redis.from_url(redis_url, decode_responses=True, socket_connect_timeout=1.0, socket_timeout=1.0)
        client.ping()
    except Exception as exc:
        pytest.skip(f"Live Redis server not reachable at {redis_url}: {exc}")

    monkeypatch.setattr(settings, "redis_url", redis_url)
    monkeypatch.setattr(deps, "_redis_client", None)
    monkeypatch.setattr(deps, "_redis_url_cached", None)
    monkeypatch.setattr(settings, "auth_rate_limit_per_minute", 2)

    key_ip = "198.51.100.77"
    client.delete(f"rl:auth_ip:{key_ip}")
    req = _make_request(client_host=key_ip)
    deps.rate_limit_auth(req)
    deps.rate_limit_auth(req)
    with pytest.raises(HTTPException) as exc:
        deps.rate_limit_auth(req)
    assert exc.value.status_code == 429
    assert deps.check_redis_health() == "ok"
    client.delete(f"rl:auth_ip:{key_ip}")
