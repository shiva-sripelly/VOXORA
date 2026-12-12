import base64, hashlib, hmac, os, uuid
from datetime import datetime, timedelta, timezone

import jwt

from .config import settings


def hash_password(pw: str) -> str:
    salt = os.urandom(16)
    h = hashlib.scrypt(pw.encode("utf-8"), salt=salt, n=2**14, r=8, p=1)
    return base64.b64encode(salt).decode() + "$" + base64.b64encode(h).decode()


def verify_password(pw: str, stored: str) -> bool:
    try:
        s, h = stored.split("$")
        salt, expected = base64.b64decode(s), base64.b64decode(h)
    except Exception:
        return False
    got = hashlib.scrypt(pw.encode("utf-8"), salt=salt, n=2**14, r=8, p=1)
    return hmac.compare_digest(got, expected)


# Precomputed hash used when login email does not exist so scrypt timing stays constant.
DUMMY_PASSWORD_HASH = hash_password("voxora-constant-time-dummy-password")


def make_token(user_id: int, token_version: int, session_id: str | None = None, *, principal: str = "user") -> str:
    now = datetime.now(timezone.utc)
    exp = now + timedelta(minutes=settings.session_access_minutes if session_id else settings.jwt_expire_minutes)
    payload = {
        "sub": f"admin:{user_id}" if principal == "admin" else str(user_id),
        "principal_type": principal,
        "tv": token_version,
        "iat": int(now.timestamp()),
        "exp": int(exp.timestamp()),
        "iss": settings.jwt_issuer,
        "aud": settings.jwt_audience,
        "jti": uuid.uuid4().hex,
    }
    if session_id:
        payload["sid"] = session_id
    return jwt.encode(payload, settings.jwt_secret, algorithm="HS256")


def decode_token(tok: str) -> dict:
    return jwt.decode(
        tok,
        settings.jwt_secret,
        algorithms=["HS256"],
        issuer=settings.jwt_issuer,
        audience=settings.jwt_audience,
        options={"require": ["sub", "tv", "exp", "iat", "iss", "aud", "jti"]},
    )


def verify_twilio_signature(auth_token: str, url: str, params: dict, signature: str) -> bool:
    """Twilio: base64(HMAC-SHA1(token, url + sorted(key+value)))."""
    if not auth_token or not signature:
        return False
    data = url + "".join(f"{k}{params[k]}" for k in sorted(params))
    digest = hmac.new(auth_token.encode("utf-8"), data.encode("utf-8"), hashlib.sha1).digest()
    return hmac.compare_digest(base64.b64encode(digest).decode(), signature)
