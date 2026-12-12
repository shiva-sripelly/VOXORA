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
from ..deps import audit
from ..models import Admin, AdminRefreshReceipt, AdminRefreshSession, RefreshReceipt, RefreshSession, User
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


class SessionStore:
    def __init__(self, principal: str, account_model, family_model, receipt_model,
                 owner_key: str, path: str, prefix: str = ""):
        self.principal = principal
        self.account_model = account_model
        self.family_model = family_model
        self.receipt_model = receipt_model
        self.owner_key = owner_key
        self.path = path
        self.prefix = prefix

    def cookie(self, response: Response, name: str, value: str, max_age: int) -> None:
        response.headers["Cache-Control"] = "no-store"
        response.set_cookie(cookie_name(self.prefix + name), value, max_age=max_age, httponly=True, samesite="strict",
                            path=self.path, secure=settings.app_env != "development")

    def hint(self, response: Response, max_age: int) -> None:
        secure = settings.app_env != "development"
        response.set_cookie(f"__Host-{self.prefix + HINT}" if secure else self.prefix + HINT, "1" if max_age else "",
                            max_age=max_age, path="/", samesite="strict", secure=secure)

    def clear(self, response: Response) -> None:
        for name in (REFRESH, PROOF):
            self.cookie(response, name, "", 0)
        self.hint(response, 0)

    def _credentials(self, request: Request):
        presented = request.cookies.get(cookie_name(self.prefix + REFRESH), "")
        proof = request.cookies.get(cookie_name(self.prefix + PROOF), "")
        if not re.fullmatch(r"[a-f0-9]{32}\.[a-f0-9]{64}", presented) or not re.fullmatch(r"[a-f0-9]{64}", proof):
            return None
        return presented, proof, presented.split(".", 1)[0]

    def _match_locked(self, db: Session, request: Request):
        credentials = self._credentials(request)
        if not credentials:
            return None
        presented, proof, sid = credentials
        proof_hash = fingerprint("proof", proof)
        row = db.execute(update(self.family_model).where(
            self.family_model.id == sid, self.family_model.proof_hash == proof_hash,
            self.family_model.revoked_at.is_(None), self.family_model.expires_at > now(),
        ).values(proof_hash=proof_hash).returning(self.family_model.id)
          .execution_options(synchronize_session=False)).scalar_one_or_none()
        if row is None:
            return None
        family = db.get(self.family_model, sid)
        return family, presented, fingerprint("refresh", presented)

    def issue(self, db: Session, request: Request, response: Response, user: User | Admin) -> str:
        response.headers["Cache-Control"] = "no-store"
        browser = SESSION_HEADER in request.headers
        if not browser and self.principal == "user":
            return make_token(user.id, user.token_version)
        if browser:
            check_origin(request)
            self.revoke(db, request)
        sid, proof = secrets.token_hex(16), secrets.token_hex(32)
        token = f"{sid}.{secrets.token_hex(32)}"
        expires = now() + timedelta(days=settings.session_lifetime_days)
        db.add(self.family_model(id=sid, **{self.owner_key: user.id}, token_version=user.token_version,
                              active_hash=fingerprint("refresh", token), proof_hash=fingerprint("proof", proof),
                              expires_at=expires))
        if browser:
            max_age = int((expires - now()).total_seconds())
            self.cookie(response, REFRESH, token, max_age)
            self.cookie(response, PROOF, proof, max_age)
            self.hint(response, max_age)
        return make_token(user.id, user.token_version, sid, principal=self.principal)

    def refresh(self, db: Session, request: Request, response: Response) -> str:
        check_origin(request)
        locked = self._match_locked(db, request)
        if locked is None:
            raise HTTPException(401, "Session expired")
        family, presented, token_hash = locked
        user = db.get(self.account_model, getattr(family, self.owner_key))
        if (not user or user.token_version != family.token_version
                or isinstance(user, Admin) and not user.is_active):
            raise HTTPException(401, "Session revoked")
        at = now()
        grace = timedelta(seconds=settings.session_rotation_grace_seconds)
        successor = f"{family.id}.{fingerprint('next', presented)}"
        if hmac.compare_digest(family.active_hash, token_hash):
            if family.rotated_at is None or at - utc(family.rotated_at) >= grace:
                db.add(self.receipt_model(session_id=family.id, token_hash=token_hash, consumed_at=at))
                family.active_hash = fingerprint("refresh", successor)
                family.rotated_at = at
            else:
                successor = presented
        else:
            receipt = db.get(self.receipt_model, (family.id, token_hash))
            if receipt is None:
                raise HTTPException(401, "Session expired")
            if at - utc(receipt.consumed_at) >= grace:
                family.revoked_at = at
                if isinstance(user, Admin):
                    audit(db, user, "admin.auth.refresh_reuse")
                db.commit()
                raise HTTPException(401, "Session revoked")
            if not hmac.compare_digest(family.active_hash, fingerprint("refresh", successor)):
                raise HTTPException(409, "Session refresh in progress")
        self.cookie(response, REFRESH, successor, max(0, int((utc(family.expires_at) - at).total_seconds())))
        if isinstance(user, Admin):
            audit(db, user, "admin.auth.refresh")
        db.commit()
        return make_token(user.id, family.token_version, family.id, principal=self.principal)

    def revoke(self, db: Session, request: Request) -> RefreshSession | AdminRefreshSession | None:
        locked = self._match_locked(db, request)
        if locked:
            family, _, token_hash = locked
            if (hmac.compare_digest(family.active_hash, token_hash)
                    or db.get(self.receipt_model, (family.id, token_hash))):
                family.revoked_at = now()
                return family
        return None

    def assert_logout_family(self, request: Request, expected_sid: str | None) -> None:
        credentials = self._credentials(request)
        if expected_sid and credentials and not hmac.compare_digest(credentials[2], expected_sid):
            raise HTTPException(409, "The browser session changed")

    def clear_for_user(self, db: Session, request: Request, response: Response, user_id: int) -> None:
        credentials = self._credentials(request)
        if credentials is None:
            self.clear(response)
            return
        family = db.get(self.family_model, credentials[2])
        if family and getattr(family, self.owner_key) == user_id:
            self.clear(response)


tenant = SessionStore("user", User, RefreshSession, RefreshReceipt, "user_id", COOKIE_PATH)
platform = SessionStore("admin", Admin, AdminRefreshSession, AdminRefreshReceipt,
                        "admin_id", "/api/admin/auth", "admin_")
