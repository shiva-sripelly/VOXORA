from datetime import timedelta
import sys

import pytest

from app.db import SessionLocal
from app.models import Admin, AdminRefreshSession, Business, Role, User, now
from app.security import hash_password, verify_password
from scripts.create_admin import ProvisioningError, configure_credentials, create_admin, main, reset_admin_password, run


EMAIL = "platform-fixture@example.com"
PASSWORD = "synthetic fixture password"
NEW_PASSWORD = "synthetic replacement password"


def test_creation_hashes_password_and_repeated_run_is_unchanged():
    email, password = configure_credentials(EMAIL.upper(), PASSWORD)
    with SessionLocal.begin() as db:
        assert create_admin(db, email, password)
    with SessionLocal.begin() as db:
        user = db.query(Admin).one()
        assert user.email == EMAIL
        original_hash = user.password_hash
        assert original_hash != PASSWORD and verify_password(PASSWORD, original_hash)
        assert not create_admin(db, email, NEW_PASSWORD)
        assert user.password_hash == original_hash
        assert db.query(Admin).count() == 1
        assert db.query(User).count() == 0
        assert db.query(Business).count() == 0


@pytest.mark.parametrize("role", [Role.owner, Role.employee])
def test_tenant_email_is_never_promoted_or_reset(role):
    original_hash = hash_password(PASSWORD)
    with SessionLocal.begin() as db:
        business = Business(name="Tenant fixture")
        db.add(business)
        db.flush()
        db.add(User(email=EMAIL.upper(), password_hash=original_hash, role=role.value, business_id=business.id))
    for operation in (create_admin, reset_admin_password):
        with pytest.raises(ProvisioningError, match="existing non-administrator"):
            with SessionLocal.begin() as db:
                operation(db, EMAIL, NEW_PASSWORD)
    with SessionLocal() as db:
        user = db.query(User).one()
        assert (user.role, user.password_hash, user.token_version) == (role.value, original_hash, 0)


@pytest.mark.parametrize(
    ("email", "password", "variable"),
    [("", PASSWORD, "ADMIN_EMAIL"), ("not-an-email", PASSWORD, "ADMIN_EMAIL"),
     (EMAIL, "", "ADMIN_PASSWORD"), (EMAIL, " " * 10, "ADMIN_PASSWORD"),
     (EMAIL, "x" * 129, "ADMIN_PASSWORD"), (EMAIL, "short-fixture", "ADMIN_PASSWORD"),
     (EMAIL, EMAIL.upper(), "ADMIN_PASSWORD")],
)
def test_credentials_follow_existing_policy(email, password, variable):
    with pytest.raises(ProvisioningError, match=variable):
        configure_credentials(email, password)


def test_command_refuses_sqlite(monkeypatch, capsys):
    from app.config import settings
    from pydantic import SecretStr

    monkeypatch.setattr(settings, "admin_email", EMAIL)
    monkeypatch.setattr(settings, "admin_password", SecretStr(PASSWORD))
    assert run() == 1
    assert "PostgreSQL" in capsys.readouterr().err
    with SessionLocal() as db:
        assert db.query(User).count() == 0


def test_command_line_rejects_arguments_without_echoing_them(monkeypatch, capsys):
    monkeypatch.setattr(sys, "argv", ["create_admin", "--password", PASSWORD])
    with pytest.raises(SystemExit) as failure:
        main("Provision a platform administrator")
    assert failure.value.code == 2
    assert PASSWORD not in capsys.readouterr().err


def test_admin_login_rejects_public_owner_and_redacts_invalid_password(client):
    data = {"email": EMAIL, "password": PASSWORD, "business_name": "Fixture", "role": "admin"}
    registered = client.post("/api/auth/register", json=data)
    assert registered.status_code == 201
    owner_headers = {"Authorization": "Bearer " + registered.json()["token"]}
    assert client.get("/api/auth/me", headers=owner_headers).json()["role"] == "owner"
    assert client.get("/api/admin/businesses", headers=owner_headers).status_code == 403
    rejected = client.post("/api/admin/auth/login", json={"email": EMAIL, "password": PASSWORD})
    assert rejected.status_code == 401
    assert "token" not in rejected.json()
    bad_password = "synthetic-oversized-secret" * 10
    invalid = client.post("/api/admin/auth/login", json={"email": EMAIL, "password": bad_password})
    assert invalid.status_code == 422 and bad_password not in invalid.text
    assert invalid.json()["detail"][0]["loc"] == ["body", "password"]


def test_reset_invalidates_access_and_refresh_sessions(client):
    with SessionLocal.begin() as db:
        assert create_admin(db, EMAIL, PASSWORD)
    auth = client.post("/api/admin/auth/login", json={"email": EMAIL, "password": PASSWORD})
    assert auth.status_code == 200
    headers = {"Authorization": "Bearer " + auth.json()["token"]}
    assert client.get("/api/admin/businesses", headers=headers).status_code == 200
    assert client.get("/api/business", headers=headers).status_code == 403
    with SessionLocal.begin() as db:
        user = db.query(Admin).one()
        session_id = "f" * 32
        db.add(AdminRefreshSession(id=session_id, admin_id=user.id, token_version=user.token_version,
                              proof_hash="p" * 64, active_hash="a" * 64,
                              expires_at=now() + timedelta(hours=1)))
        db.flush()
        reset_admin_password(db, EMAIL, NEW_PASSWORD)
        assert db.get(AdminRefreshSession, session_id).revoked_at is not None
    assert client.get("/api/admin/auth/me", headers=headers).status_code == 401
    assert client.post("/api/admin/auth/login", json={"email": EMAIL, "password": PASSWORD}).status_code == 401
    assert client.post("/api/admin/auth/login", json={"email": EMAIL, "password": NEW_PASSWORD}).status_code == 200
