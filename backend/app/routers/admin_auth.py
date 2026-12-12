"""Authentication for platform administrators and their browser sessions."""
from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.security import HTTPAuthorizationCredentials
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from .. import schemas
from ..config import settings
from ..db import get_db
from ..deps import audit, bearer, check_rate_limit, client_ip, get_current_admin, principal_claims, rate_limit
from ..models import Admin, AdminRefreshSession
from ..security import DUMMY_PASSWORD_HASH, verify_password
from ..services.sessions import SESSION_HEADER, check_origin, fingerprint, now, platform, utc

router = APIRouter(prefix="/admin/auth", dependencies=[Depends(rate_limit)])


def rate_limit_admin_auth(request: Request) -> None:
    policy = "fail_closed" if settings.auth_rate_limit_fail_closed else "local_strict"
    check_rate_limit("admin_auth_ip", client_ip(request), settings.auth_rate_limit_per_minute, policy)


@router.post("/login", dependencies=[Depends(rate_limit_admin_auth)])
def login(body: schemas.LoginIn, request: Request, response: Response, db: Session = Depends(get_db)):
    if SESSION_HEADER in request.headers:
        check_origin(request)
    email = body.email.strip().lower()
    policy = "fail_closed" if settings.auth_rate_limit_fail_closed else "local_strict"
    check_rate_limit("admin_auth_email", fingerprint("admin-login-email", email),
                     settings.auth_rate_limit_per_minute, policy)
    admin = db.scalar(select(Admin).where(Admin.email == email).with_for_update())
    at = now()
    eligible = admin and admin.is_active and (not admin.locked_until or utc(admin.locked_until) <= at)
    valid = verify_password(body.password, admin.password_hash if eligible else DUMMY_PASSWORD_HASH)
    if not eligible or not valid:
        if eligible:
            admin.failed_logins += 1
            if admin.failed_logins >= 5:
                admin.failed_logins = 0
                admin.locked_until = at + timedelta(minutes=15)
        audit(db, admin, "admin.auth.login_failed")
        db.commit()
        raise HTTPException(401, "Invalid credentials")

    admin.failed_logins = 0
    admin.locked_until = None
    admin.last_login_at = at
    audit(db, admin, "admin.auth.login")
    token = platform.issue(db, request, response, admin)
    db.commit()
    return {"token": token}


@router.get("/me")
def me(admin: Admin = Depends(get_current_admin)):
    return {"id": admin.id, "email": admin.email, "role": "admin", "business_id": None}


@router.post("/refresh", dependencies=[Depends(rate_limit_admin_auth)])
def refresh(request: Request, response: Response, db: Session = Depends(get_db)):
    return {"token": platform.refresh(db, request, response)}


@router.post("/logout")
def logout(request: Request, response: Response, body: schemas.SessionLogoutIn | None = None,
           cred: HTTPAuthorizationCredentials | None = Depends(bearer), db: Session = Depends(get_db)):
    if cred is not None:
        admin = get_current_admin(cred, db)
        _, _, sid, _ = principal_claims(cred, "admin")
        if body and body.session_id != sid:
            raise HTTPException(409, "The browser session changed")
        db.execute(update(AdminRefreshSession).where(AdminRefreshSession.id == sid,
                   AdminRefreshSession.revoked_at.is_(None)).values(revoked_at=now()))
        audit(db, admin, "admin.auth.logout")
    else:
        check_origin(request)
        platform.assert_logout_family(request, body.session_id if body else None)
        family = platform.revoke(db, request)
        if family:
            audit(db, db.get(Admin, family.admin_id), "admin.auth.logout")
        platform.clear(response)
    db.commit()
    return {"ok": True}


@router.post("/logout-all")
def logout_all(request: Request, response: Response, admin: Admin = Depends(get_current_admin),
               db: Session = Depends(get_db)):
    db.execute(update(Admin).where(Admin.id == admin.id).values(token_version=Admin.token_version + 1))
    db.execute(update(AdminRefreshSession).where(AdminRefreshSession.admin_id == admin.id,
               AdminRefreshSession.revoked_at.is_(None)).values(revoked_at=now()))
    audit(db, admin, "admin.auth.logout_all")
    platform.clear_for_user(db, request, response, admin.id)
    db.commit()
    return {"ok": True}
