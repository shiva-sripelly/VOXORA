import hashlib
import hmac
import re
import secrets
from datetime import datetime, timedelta, timezone

import httpx

from ..config import settings

E164_RE = re.compile(r"^\+[1-9]\d{6,14}$")


class PhoneValidationError(ValueError):
    pass


class PhoneDeliveryUnavailable(RuntimeError):
    pass


class PhoneDeliveryError(RuntimeError):
    pass


def normalize_e164(raw: str) -> str:
    """Normalize and validate an international phone number in E.164 format."""
    cleaned = re.sub(r"[\s().-]+", "", (raw or "").strip())
    if not E164_RE.match(cleaned):
        raise PhoneValidationError("Phone number must be valid E.164 format (e.g. +14155552671)")
    return cleaned


def voice_caller_hash(business_id: int, raw: str) -> str | None:
    try:
        number = normalize_e164(raw)
    except PhoneValidationError:
        return None
    return hmac.new(settings.voice_worker_secret.encode(), f"caller:{business_id}:{number}".encode(),
                    hashlib.sha256).hexdigest()


def generate_otp() -> str:
    return f"{secrets.randbelow(1_000_000):06d}"


def hash_otp(business_id: int, phone_e164: str, code: str) -> str:
    msg = f"phone-otp:{business_id}:{phone_e164}:{code}".encode("utf-8")
    return hmac.new(settings.jwt_secret.encode("utf-8"), msg, hashlib.sha256).hexdigest()


def verify_otp_hash(business_id: int, phone_e164: str, code: str, expected_hash: str | None) -> bool:
    if not expected_hash or not code:
        return False
    candidate = hash_otp(business_id, phone_e164, code.strip())
    return hmac.compare_digest(candidate, expected_hash)


def otp_expiry(now: datetime | None = None) -> datetime:
    base = now or datetime.now(timezone.utc)
    return base + timedelta(seconds=settings.phone_otp_ttl_seconds)


def send_verification_sms(phone_e164: str, code: str) -> None:
    """Send verification OTP via Twilio SMS. Never fakes delivery when unconfigured."""
    sid = (settings.twilio_account_sid or "").strip()
    token = (settings.twilio_auth_token or "").strip()
    sender = (settings.twilio_from_number or "").strip()
    if not sid or not token or not sender:
        raise PhoneDeliveryUnavailable("Twilio SMS credentials are not configured")

    body = f"Your Voxora verification code is {code}. It expires in {max(1, settings.phone_otp_ttl_seconds // 60)} minutes."
    try:
        from twilio.rest import Client as TwilioClient  # type: ignore
    except ImportError:
        TwilioClient = None

    if TwilioClient is not None:
        try:
            from twilio.http.http_client import TwilioHttpClient
            TwilioClient(sid, token, http_client=TwilioHttpClient(timeout=10)).messages.create(
                to=phone_e164, from_=sender, body=body)
            return
        except Exception:
            raise PhoneDeliveryError("SMS delivery failed. Check sender, destination and provider configuration.") from None

    url = f"https://api.twilio.com/2010-04-01/Accounts/{sid}/Messages.json"
    try:
        resp = httpx.post(
            url,
            auth=(sid, token),
            data={"To": phone_e164, "From": sender, "Body": body},
            timeout=10.0,
        )
        resp.raise_for_status()
    except httpx.HTTPError:
        raise PhoneDeliveryError("SMS delivery failed. Check sender, destination and provider configuration.") from None
