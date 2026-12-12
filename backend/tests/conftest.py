import os, pathlib, tempfile

TEST_DIRECTORY = tempfile.TemporaryDirectory(prefix="voxora-pytest-")
DB = pathlib.Path(TEST_DIRECTORY.name) / "isolated.sqlite"
os.environ.update(
    DATABASE_URL=f"sqlite:///{DB}",
    SESSION_PUBLIC_ORIGIN="",
    JWT_SECRET="test-secret-test-secret-test-secret",
    RATE_LIMIT_PER_MINUTE="100000",
    AUTH_RATE_LIMIT_PER_MINUTE="100000",
    WEBHOOK_RATE_LIMIT_PER_MINUTE="100000",
    TWILIO_AUTH_TOKEN="",
    REDIS_URL=" ",
    GEMINI_API_KEY="",
    LLM_API_KEY="",
    EMBEDDING_API_KEY="",
    KNOWLEDGE_RETRIEVAL_MODE="lexical",
    LLM_FALLBACK_TO_RULES="true",
)

import itertools
from datetime import date, timedelta
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from app.db import Base, SessionLocal, engine
from app.deps import _local_limiter
from app.main import app

_n = itertools.count()


@pytest.fixture(scope="session", autouse=True)
def dispose_test_database():
    yield
    engine.dispose()
    TEST_DIRECTORY.cleanup()


@pytest.fixture(autouse=True)
def fresh_db():
    _local_limiter.clear()
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    yield


@pytest.fixture
def client():
    return TestClient(app)


def verify_phone_via_otp(client, headers: dict):
    captured = {}

    def _capture_sms(phone_e164: str, code: str) -> None:
        captured["code"] = code

    with patch("app.services.phone.send_verification_sms", side_effect=_capture_sms):
        req = client.post("/api/business/phone/verification/request", headers=headers)
        assert req.status_code == 200, req.text
    conf = client.post("/api/business/phone/verification/confirm", json={"code": captured["code"]}, headers=headers)
    assert conf.status_code == 200, conf.text


def make_tenant(client, name="Acme Dental", tz="UTC"):
    email = f"owner{next(_n)}@example.com"
    r = client.post(
        "/api/auth/register",
        json={"email": email, "password": "correct-horse-battery", "business_name": name, "timezone": tz},
    )
    assert r.status_code == 201, r.text
    h = {"Authorization": f"Bearer {r.json()['token']}"}
    patch_r = client.patch(
        "/api/business",
        json={
            "hours": {d: ["09:00", "17:00"] for d in ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]},
            "phone": f"+1555000{next(_n):04d}",
            "policies": "24h cancellation notice.",
        },
        headers=h,
    )
    assert patch_r.status_code == 200, patch_r.text
    verify_phone_via_otp(client, h)
    svc = client.post("/api/business/services", json={"name": "Cleaning", "duration_min": 30, "price_cents": 9900}, headers=h).json()["id"]
    staff = client.post("/api/business/staff", json={"name": "Dr. Lee"}, headers=h).json()["id"]
    return {"h": h, "svc": svc, "staff": staff, "email": email, "biz": r.json()["business_id"]}


@pytest.fixture
def tenant(client):
    return make_tenant(client)


@pytest.fixture
def day():
    return (date.today() + timedelta(days=3)).isoformat()
