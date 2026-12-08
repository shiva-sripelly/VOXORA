import base64, hashlib, hmac

from app.config import settings
from app.security import verify_twilio_signature

URL = "http://testserver/api/webhooks/twilio/voice"


def sign(token, url, params):
    d = url + "".join(f"{k}{params[k]}" for k in sorted(params))
    return base64.b64encode(hmac.new(token.encode(), d.encode(), hashlib.sha1).digest()).decode()


def activate(client, t):
    client.post("/api/knowledge/docs", json={"title": "f", "text": "We open at nine."}, headers=t["h"])
    assert client.post("/api/business/activate", headers=t["h"]).status_code == 200
    return client.get("/api/business", headers=t["h"]).json()["phone"]


def test_rejects_when_unconfigured(client):
    assert client.post("/api/webhooks/twilio/voice", data={"To": "x"}).status_code == 503


def test_signature_verification_unit():
    p = {"CallSid": "CA1", "To": "+1"}
    assert verify_twilio_signature("tok", URL, p, sign("tok", URL, p))
    assert not verify_twilio_signature("tok", URL, p, "forged")


def test_bad_signature_and_idempotency(client, tenant, monkeypatch):
    monkeypatch.setattr(settings, "twilio_auth_token", "tok")
    phone = activate(client, tenant)
    form = {"CallSid": "CA123", "To": phone, "From": "+19998887777"}
    assert client.post("/api/webhooks/twilio/voice", data=form, headers={"X-Twilio-Signature": "forged"}).status_code == 403
    good = {"X-Twilio-Signature": sign("tok", URL, form)}
    r1 = client.post("/api/webhooks/twilio/voice", data=form, headers=good)
    r2 = client.post("/api/webhooks/twilio/voice", data=form, headers=good)  # provider retry
    assert r1.status_code == r2.status_code == 200 and "<Say>" in r1.text
    assert len(client.get("/api/calls", headers=tenant["h"]).json()) == 1
