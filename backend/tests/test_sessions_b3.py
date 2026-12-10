from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import select

from app.config import settings
from app.db import SessionLocal
from app.main import app
from app.models import RefreshReceipt, RefreshSession
from app.security import decode_token
from app.services import sessions
from tests.conftest import make_tenant


@pytest.fixture
def browser(monkeypatch):
    monkeypatch.setattr(settings, "app_env", "production")
    monkeypatch.setattr(settings, "session_public_origin", "https://studio.example.com")
    return {"Origin": settings.session_public_origin, "Sec-Fetch-Site": "same-origin", "X-Voxora-Session": "1"}


def cookie_line(response, base=None):
    pairs = dict(base or {})
    pairs.update(response.cookies.items())
    return pairs


def headers(browser, cookies):
    return {**browser, "Cookie": "; ".join(f"{key}={value}" for key, value in cookies.items())}


def bearer(response):
    return {"Authorization": "Bearer " + response.json()["token"]}


def login(client, browser, email):
    result = client.post("/api/auth/login", headers=browser, json={"email": email, "password": "correct-horse-battery"})
    assert result.status_code == 200
    return result


def test_secure_rotation_concurrency_and_reuse_family_revocation(client, browser, monkeypatch):
    tenant = make_tenant(client)
    initial = login(client, browser, tenant["email"])
    initial_cookies = cookie_line(initial)
    for value in initial.headers.get_list("set-cookie"):
        if value.startswith("__Host-voxora_session_hint="):
            assert "Secure" in value and "Path=/" in value
        else:
            assert all(flag in value for flag in ("HttpOnly", "Secure", "SameSite=strict", "Path=/api/auth"))
    assert initial_cookies.pop("__Host-voxora_session_hint") == "1"
    assert len(initial_cookies) == 2 and set(initial.json()) == {"token"}
    sid = decode_token(initial.json()["token"])["sid"]
    assert client.post("/api/auth/refresh", headers=headers({**browser, "Origin": "https://elsewhere.example"}, initial_cookies)).status_code == 403
    assert client.post("/api/auth/refresh", headers={"Cookie": headers(browser, initial_cookies)["Cookie"]}).status_code == 403

    def refresh_one(_):
        with TestClient(app) as parallel:
            return parallel.post("/api/auth/refresh", headers=headers(browser, initial_cookies))

    with ThreadPoolExecutor(2) as pool:
        first, second = list(pool.map(refresh_one, range(2)))
    assert first.status_code == second.status_code == 200
    refreshed = cookie_line(first, initial_cookies)
    key = sessions.cookie_name(sessions.REFRESH)
    assert first.cookies[key] == second.cookies[key] != initial_cookies[key]
    assert client.get("/api/auth/me", headers=bearer(second)).status_code == 200
    with SessionLocal() as db:
        used = db.scalar(select(RefreshReceipt).where(RefreshReceipt.session_id == sid))
        family = db.get(RefreshSession, sid)
        assert initial_cookies[key] not in used.token_hash and refreshed[key] not in family.active_hash

    original = sessions.now()
    monkeypatch.setattr(sessions, "now", lambda: original + timedelta(seconds=30))
    assert client.post("/api/auth/refresh", headers=headers(browser, {key: initial_cookies[key]})).status_code == 401
    assert client.get("/api/auth/me", headers=bearer(second)).status_code == 200
    assert client.post("/api/auth/refresh", headers=headers(browser, initial_cookies)).status_code == 401
    assert client.get("/api/auth/me", headers=bearer(second)).status_code == 401
    assert client.post("/api/auth/refresh", headers=headers(browser, refreshed)).status_code == 401


def test_logout_current_all_and_expiration(client, browser, monkeypatch):
    tenant = make_tenant(client)
    first = login(client, browser, tenant["email"])
    second = login(client, browser, tenant["email"])
    old_sid = decode_token(first.json()["token"])["sid"]
    assert client.post("/api/auth/logout", headers=headers(browser, cookie_line(second)),
                       json={"session_id": old_sid}).status_code == 409
    assert client.post("/api/auth/logout", headers=headers(browser, cookie_line(first))).status_code == 200
    assert client.get("/api/auth/me", headers=bearer(first)).status_code == 401
    assert client.get("/api/auth/me", headers=bearer(second)).status_code == 200
    assert client.post("/api/auth/logout-all", headers=bearer(second)).status_code == 200
    assert client.post("/api/auth/refresh", headers=headers(browser, cookie_line(second))).status_code == 401
    third = login(client, browser, tenant["email"])
    original = sessions.now()
    monkeypatch.setattr(sessions, "now", lambda: original + timedelta(days=settings.session_lifetime_days + 1))
    assert client.get("/api/auth/me", headers=bearer(third)).status_code == 401
    assert client.post("/api/auth/refresh", headers=headers(browser, cookie_line(third))).status_code == 401
