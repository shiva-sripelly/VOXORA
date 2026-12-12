import os
import secrets
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta

import jwt
import pytest
from alembic import command
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, inspect, select, text
from sqlalchemy.orm import Session

from app.config import settings
from app.db import SessionLocal, get_db
from app.main import app
from app.models import (
    Admin, AdminRefreshReceipt, AdminRefreshSession, AuditLog, Business, Call, KnowledgeChunk, KnowledgeDoc, User,
)
from app.security import decode_token, hash_password, make_token
from app.services import sessions
from scripts.create_admin import create_admin
from tests.test_phase0_security_migrations import _alembic_cfg
from tests.test_sessions_b3 import bearer, browser, cookie_line, headers

EMAIL = "separate-admin@example.com"
PASSWORD = "synthetic admin credential"
ADMIN = "/api/admin/auth"


def login(client, password=PASSWORD, **kwargs):
    return client.post(f"{ADMIN}/login", json={"email": EMAIL, "password": password}, **kwargs)


def test_admin_lockout_and_disable(client):
    with SessionLocal.begin() as db:
        assert create_admin(db, EMAIL, PASSWORD)
    token = login(client)
    assert token.status_code == 200
    for _ in range(5):
        result = login(client, "wrong fixture password")
        assert result.status_code == 401 and result.json() == {"detail": "Invalid credentials"}
    assert login(client).status_code == 401

    with SessionLocal.begin() as db:
        admin = db.scalar(select(Admin).where(Admin.email == EMAIL))
        assert admin.last_login_at is not None and sessions.utc(admin.locked_until) > sessions.now()
        admin.locked_until = sessions.now() - timedelta(seconds=1)
    assert login(client).status_code == 200
    with SessionLocal.begin() as db:
        admin = db.scalar(select(Admin).where(Admin.email == EMAIL))
        assert admin.failed_logins == 0 and admin.locked_until is None
        admin.is_active = False
    assert login(client).json() == {"detail": "Invalid credentials"}
    assert client.get(f"{ADMIN}/me", headers=bearer(token)).status_code == 401


def test_admin_sessions_are_isolated_rotate_and_revoke(client, browser, tenant, monkeypatch):
    with SessionLocal.begin() as db:
        assert create_admin(db, EMAIL, PASSWORD)
    initial = login(client, headers=browser)
    assert initial.status_code == 200
    claims = decode_token(initial.json()["token"])
    tenant_sub = decode_token(tenant["h"]["Authorization"].split()[1])["sub"]
    assert claims["sub"] == f"admin:{tenant_sub}" and claims["principal_type"] == "admin"
    assert client.post("/api/auth/login", json={"email": EMAIL, "password": PASSWORD}).status_code == 401
    assert client.get(f"{ADMIN}/me", headers=tenant["h"]).status_code == 403
    assert client.get("/api/admin/operations/voice", headers=tenant["h"]).status_code == 403
    assert client.get("/api/admin/operations/voice", headers=bearer(initial)).status_code == 200
    assert client.get("/api/business", headers=bearer(initial)).status_code == 403

    cookies = cookie_line(initial)
    key = "__Secure-admin_voxora_refresh"
    assert set(cookies) == {key, "__Secure-admin_voxora_session_proof", "__Host-admin_voxora_session_hint"}
    for value in initial.headers.get_list("set-cookie"):
        if not value.startswith("__Host-"):
            assert all(flag in value for flag in ("HttpOnly", "Secure", "SameSite=strict", "Path=/api/admin/auth"))
    assert client.post(f"{ADMIN}/refresh", headers=headers({**browser, "Origin": "https://other.example"}, cookies)).status_code == 403
    assert client.post("/api/auth/refresh", headers=headers(browser, cookies)).status_code == 401
    tenant_login = client.post("/api/auth/login", headers=browser,
                               json={"email": tenant["email"], "password": "correct-horse-battery"})
    assert client.post(f"{ADMIN}/refresh", headers=headers(browser, cookie_line(tenant_login))).status_code == 401

    def rotate(_):
        with TestClient(app) as parallel:
            return parallel.post(f"{ADMIN}/refresh", headers=headers(browser, cookies))

    with ThreadPoolExecutor(2) as pool:
        first, second = list(pool.map(rotate, range(2)))
    assert first.status_code == second.status_code == 200
    assert first.cookies[key] == second.cookies[key] != cookies[key]
    with SessionLocal() as db:
        receipt = db.scalar(select(AdminRefreshReceipt).where(AdminRefreshReceipt.session_id == claims["sid"]))
        assert receipt.token_hash == sessions.fingerprint("refresh", cookies[key])

    after_grace = sessions.now() + timedelta(seconds=settings.session_rotation_grace_seconds + 1)
    monkeypatch.setattr(sessions, "now", lambda: after_grace)
    assert client.post(f"{ADMIN}/refresh", headers=headers(browser, cookies)).status_code == 401
    assert client.get(f"{ADMIN}/me", headers=bearer(first)).status_code == 401

    browser_session = login(client, headers=browser)
    other_session = login(client)
    assert client.post(f"{ADMIN}/logout", headers=headers(browser, cookie_line(browser_session))).status_code == 200
    assert client.get(f"{ADMIN}/me", headers=bearer(browser_session)).status_code == 401
    assert client.get(f"{ADMIN}/me", headers=bearer(other_session)).status_code == 200
    assert client.post(f"{ADMIN}/logout-all", headers=bearer(other_session)).status_code == 200
    assert client.get(f"{ADMIN}/me", headers=bearer(other_session)).status_code == 401
    assert client.get("/api/auth/me", headers=bearer(tenant_login)).status_code == 200


@pytest.fixture
def isolated_pg():
    url = os.environ.get("TEST_POSTGRES_ADMIN_URL")
    if not url:
        pytest.skip("Set TEST_POSTGRES_ADMIN_URL to an isolated disposable pgvector server")
    import psycopg
    from psycopg import sql

    database_name = "voxora_admin_" + secrets.token_hex(6)
    name = sql.Identifier(database_name)
    with psycopg.connect(url, autocommit=True) as conn:
        conn.execute(sql.SQL("CREATE DATABASE {}").format(name))
    database_url = url.replace("postgresql://", "postgresql+psycopg://", 1).rsplit("/", 1)[0] + "/" + database_name
    engine = create_engine(database_url)
    try:
        yield engine, _alembic_cfg(database_url)
    finally:
        engine.dispose()
        with psycopg.connect(url, autocommit=True) as conn:
            conn.execute(sql.SQL("DROP DATABASE {} WITH (FORCE)").format(name))


def legacy_token(user_id, version, sid=None):
    claims = decode_token(make_token(user_id, version, sid))
    del claims["principal_type"]
    return jwt.encode(claims, settings.jwt_secret, algorithm="HS256")


def test_pgvector_migration_preserves_credentials_audit_and_tenant_sessions(isolated_pg, client, browser):
    engine, cfg = isolated_pg
    command.upgrade(cfg, "0006_sessions_and_handoff")
    admin_hash, tenant_hash = hash_password(PASSWORD), hash_password("synthetic tenant password")
    created = datetime(2026, 1, 1, tzinfo=UTC)
    sid, tenant_sid = "a" * 32, "b" * 32
    with Session(engine) as db:
        db.add(Business(id=1, name="Preserved tenant"))
        db.flush()
        db.add_all([
            User(id=1, business_id=1, role="owner", email="owner@example.com", password_hash=tenant_hash),
            User(id=2, business_id=1, role="employee", email="staff@example.com", password_hash=tenant_hash),
        ])
        db.flush()
        db.execute(text("""
            INSERT INTO users (id, email, password_hash, role, email_verified, token_version,
                               failed_logins, locked_until, created_at)
            VALUES (40, :email, :hash, 'admin', true, 7, 2, :created, :created)
        """), {"email": EMAIL.upper(), "hash": admin_hash, "created": created})
        db.execute(text("""
            INSERT INTO audit_logs (business_id, user_id, action, detail, created_at)
            VALUES (1, 40, 'legacy.admin', '{"preserved": true}', :created),
                   (1, 2, 'legacy.employee', '{}', :created),
                   (1, NULL, 'legacy.system', '{}', :created),
                   (1, 500, 'legacy.orphan', '{}', :created)
        """), {"created": created})
        for family, user_id, version in [(sid, 40, 7), (tenant_sid, 1, 0)]:
            db.execute(text("""
                INSERT INTO refresh_sessions (id, user_id, token_version, proof_hash, active_hash, expires_at)
                VALUES (:id, :owner, :version, :proof, :token, :expires)
            """), {"id": family, "owner": user_id, "version": version,
                   "proof": "p" * 64, "token": "a" * 64, "expires": sessions.now() + timedelta(days=1)})
            db.execute(text("INSERT INTO refresh_receipts VALUES (:id, :hash, :at)"),
                       {"id": family, "hash": "t" * 64, "at": created})
        db.add(Call(id=1, business_id=1, voice_user_id=40, summary="Preserved call"))
        doc = KnowledgeDoc(id=1, business_id=1, title="Preserved document")
        doc.chunks.append(KnowledgeChunk(
            id=1, business_id=1, text="Preserved embedding", embedding=[1],
            semantic_embedding=[1, 0, 0], semantic_provider="fixture",
            semantic_model="fixture", semantic_dimensions=3,
        ))
        db.add(doc)
        db.commit()

    with pytest.raises(RuntimeError, match="tenant-owned voice call"):
        command.upgrade(cfg, "head")
    assert "admins" not in inspect(engine).get_table_names()
    with engine.begin() as db:
        db.execute(text("UPDATE calls SET voice_user_id = 1 WHERE id = 1"))
    command.upgrade(cfg, "head")
    with pytest.raises(RuntimeError, match="cannot be losslessly downgraded"):
        command.downgrade(cfg, "0006_sessions_and_handoff")
    with Session(engine) as db:
        assert db.scalar(text("SELECT extname FROM pg_extension WHERE extname = 'vector'")) == "vector"
        admin = db.get(Admin, 1)
        assert (admin.legacy_user_id, admin.email, admin.password_hash) == (40, EMAIL, admin_hash)
        assert (admin.email_verified, admin.token_version, admin.failed_logins) == (True, 7, 2)
        assert (admin.created_at, admin.updated_at, admin.locked_until) == (created, created, created)
        assert [(u.id, u.role, u.business_id, u.password_hash) for u in db.scalars(select(User).order_by(User.id))] == [
            (1, "owner", 1, tenant_hash), (2, "employee", 1, tenant_hash),
        ]
        assert db.get(Call, 1).summary == "Preserved call" and db.get(Call, 1).voice_user_id == 1
        assert list(db.get(KnowledgeChunk, 1).semantic_embedding) == [1, 0, 0]
        audit = db.get(AuditLog, 1)
        assert (audit.actor_type, audit.admin_id, audit.user_id, audit.business_id, audit.created_at, audit.detail) == (
            "admin", 1, None, 1, created, {"preserved": True},
        )
        assert db.get(AuditLog, 2).actor_type == "employee" and db.get(AuditLog, 2).user_id == 2
        assert db.get(AuditLog, 3).actor_type == "system"
        assert db.get(AuditLog, 4).actor_type == "legacy_user" and db.get(AuditLog, 4).legacy_user_id == 500
        assert db.get(AdminRefreshSession, sid).revoked_at is not None
        assert db.get(AdminRefreshReceipt, (sid, "t" * 64)) is not None
        assert db.scalar(text("SELECT revoked_at FROM refresh_sessions WHERE id = :id"), {"id": tenant_sid}) is None
        assert db.scalar(text("SELECT count(*) FROM refresh_receipts")) == 1
        # Even explicit reuse of a retired legacy ID cannot revive its old tokens.
        db.add(User(id=40, business_id=1, email="new@example.com", token_version=7, password_hash=tenant_hash))
        db.commit()

    def pg_session():
        with Session(engine, expire_on_commit=False) as db:
            yield db

    app.dependency_overrides[get_db] = pg_session
    try:
        migrated = login(client, headers=browser)
        assert migrated.status_code == 200
        assert client.get(f"{ADMIN}/me", headers=bearer(migrated)).json()["id"] == 1
        assert client.get("/api/admin/businesses", headers=bearer(migrated)).json()[0]["name"] == "Preserved tenant"
        assert any(row["admin_id"] == 1 for row in client.get("/api/admin/audit", headers=bearer(migrated)).json())
        for endpoint in ["/api/auth/me", f"{ADMIN}/me"]:
            assert client.get(endpoint, headers={"Authorization": "Bearer " + legacy_token(40, 7)}).status_code in (401, 403)
        assert client.get("/api/auth/me", headers={"Authorization": "Bearer " + legacy_token(1, 0, tenant_sid)}).status_code == 200
        for address in ["owner@example.com", "staff@example.com"]:
            assert client.post("/api/auth/login", json={"email": address, "password": "synthetic tenant password"}).status_code == 200
    finally:
        app.dependency_overrides.pop(get_db, None)
