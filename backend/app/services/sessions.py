"""Rotating browser refresh credentials. Secrets never leave HttpOnly cookies."""
from datetime import UTC, datetime, timedelta
import hashlib
import hmac
import re
import secrets
from urllib.parse import urlsplit

from fastapi import HTTPException, Request, Response
from sqlalchemy import update
from sqlalchemy.orm import Session

from ..config import settings
from ..models import RefreshReceipt, RefreshSession, User
from ..security import make_token

COOKIE_PATH = "/api/auth"
SESSION_HEADER = "X-Voxora-Session"
REFRESH = "voxora_refresh"
PROOF = "voxora_session_proof"
HINT = "voxora_session_hint"


def utc(value):
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def now():
    return datetime.now(UTC)


def cookie_name(name: str) -> str:
    return f"__Secure-{name}" if settings.app_env != "development" else name


def check_origin(request: Request) -> None:
    origin = request.headers.get("Origin", "")
    expected = settings.session_public_origin.rstrip("/")
    site = request.headers.get("Sec-Fetch-Site")
    if request.headers.get(SESSION_HEADER) != "1" or site not in (None, "same-origin"):
        raise HTTPException(403, "Session origin rejected")
    if expected:
        if origin and origin != expected:
            raise HTTPException(403, "Session origin rejected")
        if not origin and site != "same-origin":
            raise HTTPException(403, "Session origin rejected")
    elif settings.app_env == "development":
        try:
            if origin:
                parsed = urlsplit(origin)
                if (parsed.hostname not in {"localhost", "127.0.0.1", "::1", "testserver"}
                        or parsed.scheme not in {"http", "https"} or parsed.path or parsed.query
                        or parsed.fragment or parsed.username or parsed.password):
                    raise ValueError
            elif site != "same-origin":
                raise ValueError
        except ValueError:
            raise HTTPException(403, "Session origin rejected") from None
    else:
        raise HTTPException(503, "Browser session origin not configured")


def fingerprint(label: str, value: str) -> str:
    return hmac.new(settings.jwt_secret.encode(), f"{label}:{value}".encode(), hashlib.sha256).hexdigest()


def cookie(response: Response, name: str, value: str, max_age: int) -> None:
    response.headers["Cache-Control"] = "no-store"
    response.set_cookie(cookie_name(name), value, max_age=max_age, httponly=True, samesite="strict",
                        path=COOKIE_PATH, secure=settings.app_env != "development")


def hint(response: Response, max_age: int) -> None:
    secure = settings.app_env != "development"
    response.set_cookie(f"__Host-{HINT}" if secure else HINT, "1" if max_age else "",
                        max_age=max_age, path="/", samesite="strict", secure=secure)


def clear(response: Response) -> None:
    for name in (REFRESH, PROOF):
        cookie(response, name, "", 0)
    hint(response, 0)


def _credentials(request: Request):
    presented = request.cookies.get(cookie_name(REFRESH), "")
    proof = request.cookies.get(cookie_name(PROOF), "")
    if not re.fullmatch(r"[a-f0-9]{32}\.[a-f0-9]{64}", presented) or not re.fullmatch(r"[a-f0-9]{64}", proof):
        return None
    return presented, proof, presented.split(".", 1)[0]


def _match_locked(db: Session, request: Request):
    credentials = _credentials(request)
    if not credentials:
        return None
    presented, proof, sid = credentials
    proof_hash = fingerprint("proof", proof)
    row = db.execute(update(RefreshSession).where(
        RefreshSession.id == sid, RefreshSession.proof_hash == proof_hash,
        RefreshSession.revoked_at.is_(None), RefreshSession.expires_at > now(),
    ).values(proof_hash=proof_hash).returning(RefreshSession.id)
      .execution_options(synchronize_session=False)).scalar_one_or_none()
    if row is None:
        return None
    family = db.get(RefreshSession, sid)
    return family, presented, fingerprint("refresh", presented)


def issue(db: Session, request: Request, response: Response, user: User) -> str:
    response.headers["Cache-Control"] = "no-store"
    if SESSION_HEADER not in request.headers:
        return make_token(user.id, user.token_version)
    check_origin(request)
    revoke(db, request)
    sid, proof = secrets.token_hex(16), secrets.token_hex(32)
    token = f"{sid}.{secrets.token_hex(32)}"
    expires = now() + timedelta(days=settings.session_lifetime_days)
    db.add(RefreshSession(id=sid, user_id=user.id, token_version=user.token_version,
                          active_hash=fingerprint("refresh", token), proof_hash=fingerprint("proof", proof),
                          expires_at=expires))
    max_age = int((expires - now()).total_seconds())
    cookie(response, REFRESH, token, max_age)
    cookie(response, PROOF, proof, max_age)
    hint(response, max_age)
    return make_token(user.id, user.token_version, sid)


def refresh(db: Session, request: Request, response: Response) -> str:
    check_origin(request)
    locked = _match_locked(db, request)
    if locked is None:
        raise HTTPException(401, "Session expired")
    family, presented, token_hash = locked
    user = db.get(User, family.user_id)
    if not user or user.token_version != family.token_version:
        raise HTTPException(401, "Session revoked")
    at = now()
    grace = timedelta(seconds=settings.session_rotation_grace_seconds)
    successor = f"{family.id}.{fingerprint('next', presented)}"
    if hmac.compare_digest(family.active_hash, token_hash):
        if family.rotated_at is None or at - utc(family.rotated_at) >= grace:
            db.add(RefreshReceipt(session_id=family.id, token_hash=token_hash, consumed_at=at))
            family.active_hash = fingerprint("refresh", successor)
            family.rotated_at = at
        else:
            successor = presented
    else:
        receipt = db.get(RefreshReceipt, (family.id, token_hash))
        if receipt is None:
            raise HTTPException(401, "Session expired")
        if at - utc(receipt.consumed_at) >= grace:
            family.revoked_at = at
            db.commit()
            raise HTTPException(401, "Session revoked")
        if not hmac.compare_digest(family.active_hash, fingerprint("refresh", successor)):
            raise HTTPException(409, "Session refresh in progress")
    cookie(response, REFRESH, successor, max(0, int((utc(family.expires_at) - at).total_seconds())))
    db.commit()
    return make_token(user.id, family.token_version, family.id)


def revoke(db: Session, request: Request) -> None:
    locked = _match_locked(db, request)
    if locked:
        family, _, token_hash = locked
        if (hmac.compare_digest(family.active_hash, token_hash)
                or db.get(RefreshReceipt, (family.id, token_hash))):
            family.revoked_at = now()


def assert_logout_family(request: Request, expected_sid: str | None) -> None:
    credentials = _credentials(request)
    if expected_sid and credentials and not hmac.compare_digest(credentials[2], expected_sid):
        raise HTTPException(409, "The browser session changed")


def clear_for_user(db: Session, request: Request, response: Response, user_id: int) -> None:
    credentials = _credentials(request)
    if credentials is None:
        clear(response)
        return
    family = db.get(RefreshSession, credentials[2])
    if family and family.user_id == user_id:
        clear(response)
