from datetime import date, datetime, timedelta, timezone
import re
from urllib.parse import urlencode
from xml.sax.saxutils import escape
from zoneinfo import available_timezones

from fastapi import APIRouter, Depends, File, HTTPException, Request, Response, UploadFile
from sqlalchemy import case, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from twilio.twiml.voice_response import VoiceResponse

from .. import schemas
from ..config import settings
from ..db import get_db
from ..deps import (
    audit,
    check_rate_limit,
    client_ip,
    current_user,
    rate_limit,
    rate_limit_auth,
    rate_limit_webhook,
    require_admin,
    require_roles,
    tenant_user,
)
from ..models import (
    Appointment,
    AuditLog,
    Business,
    Call,
    Customer,
    Escalation,
    KnowledgeDoc,
    Lead,
    Role,
    Service,
    Staff,
    UnansweredQuestion,
    User,
)
from ..security import DUMMY_PASSWORD_HASH, hash_password, make_token, verify_password, verify_twilio_signature
from ..services import knowledge, phone as phone_svc, scheduling, sessions, voice as voice_svc
from ..services.agent import Receptionist

router = APIRouter(dependencies=[Depends(rate_limit)])
webhook_router = APIRouter()
owner_only = require_roles(Role.owner)

BUSINESS_PUBLIC_FIELDS = (
    "id",
    "name",
    "industry",
    "timezone",
    "phone",
    "phone_verified",
    "phone_verification_status",
    "phone_verified_at",
    "hours",
    "holidays",
    "policies",
    "greeting",
    "receptionist_name",
    "receptionist_active",
    "fallback_phone",
    "recording_consent_required",
    "transcript_retention_days",
    "created_at",
)


def _get(db: Session, model, id_: int, bid: int):
    obj = db.get(model, id_)
    if not obj or getattr(obj, "business_id", None) != bid:  # 404, never 403: don't leak existence
        raise HTTPException(404, "Not found")
    return obj


def _aware(dt: datetime) -> datetime:
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _twilio_validation_url(request: Request) -> str:
    """Use configured canonical public URL (with query string) rather than untrusted forwarded headers."""
    if settings.public_base_url:
        base = settings.public_base_url.rstrip("/")
        q = f"?{request.url.query}" if request.url.query else ""
        return f"{base}{request.url.path}{q}"
    return str(request.url)


# ---------- auth ----------
@router.post("/auth/register", status_code=201, dependencies=[Depends(rate_limit_auth)])
def register(body: schemas.RegisterIn, db: Session = Depends(get_db), request: Request = None,
             response: Response = None):
    if body.timezone not in available_timezones():
        raise HTTPException(422, "Unknown timezone")
    email_norm = body.email.lower()
    if db.scalars(select(User).where(User.email == email_norm)).first():
        raise HTTPException(409, "Email already registered")
    biz = Business(name=body.business_name, industry=body.industry, timezone=body.timezone)
    db.add(biz)
    db.flush()
    user = User(email=email_norm, password_hash=hash_password(body.password), role=Role.owner.value, business_id=biz.id)
    db.add(user)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Email already registered")
    audit(db, user, "register")
    token = (sessions.issue(db, request, response, user) if request is not None and response is not None
             else make_token(user.id, user.token_version))
    db.commit()
    return {"token": token, "business_id": biz.id}


@router.post("/auth/login", dependencies=[Depends(rate_limit_auth)])
def login(body: schemas.LoginIn, request: Request, db: Session = Depends(get_db), response: Response = None):
    return _login(body, request, db, response)


@router.post("/auth/admin/login", dependencies=[Depends(rate_limit_auth)])
def admin_login(body: schemas.LoginIn, request: Request, response: Response, db: Session = Depends(get_db)):
    return _login(body, request, db, response, platform_only=True)


def _login(body: schemas.LoginIn, request: Request, db: Session, response: Response | None,
           *, platform_only: bool = False):
    email_norm = body.email.lower()
    auth_policy = "fail_closed" if settings.auth_rate_limit_fail_closed else "local_strict"
    check_rate_limit("auth_email", email_norm, settings.auth_rate_limit_per_minute, auth_policy)

    user = db.scalars(select(User).where(User.email == email_norm)).first()
    if not user or (platform_only and user.role != Role.admin.value):
        verify_password(body.password, DUMMY_PASSWORD_HASH)
        raise HTTPException(401, "Invalid credentials")

    now = datetime.now(timezone.utc)
    if user.locked_until and _aware(user.locked_until) > now:
        raise HTTPException(429, "Account temporarily locked")

    if not verify_password(body.password, user.password_hash):
        lock_at = now + timedelta(minutes=15)
        db.execute(
            update(User)
            .where(User.id == user.id)
            .values(
                failed_logins=case((User.failed_logins + 1 >= 5, 0), else_=User.failed_logins + 1),
                locked_until=case((User.failed_logins + 1 >= 5, lock_at), else_=User.locked_until),
            )
        )
        db.commit()
        raise HTTPException(401, "Invalid credentials")

    db.execute(update(User).where(User.id == user.id).values(failed_logins=0, locked_until=None))
    token = (sessions.issue(db, request, response, user) if response is not None
             else make_token(user.id, user.token_version))
    db.commit()
    return {"token": token}


@router.post("/auth/refresh", dependencies=[Depends(rate_limit_auth)])
def refresh_session(request: Request, response: Response, db: Session = Depends(get_db)):
    return {"token": sessions.refresh(db, request, response)}


@router.post("/auth/logout")
def logout_session(request: Request, response: Response, body: schemas.SessionLogoutIn | None = None,
                   db: Session = Depends(get_db)):
    sessions.check_origin(request)
    sessions.assert_logout_family(request, body.session_id if body else None)
    sessions.revoke(db, request)
    db.commit()
    sessions.clear(response)
    return {"ok": True}


@router.get("/auth/me")
def me(user: User = Depends(current_user)):
    return {"id": user.id, "email": user.email, "role": user.role, "business_id": user.business_id}


@router.post("/auth/logout-all")
def logout_all(request: Request, response: Response, user: User = Depends(current_user), db: Session = Depends(get_db)):
    db.execute(update(User).where(User.id == user.id).values(token_version=User.token_version + 1))
    db.commit()
    sessions.clear_for_user(db, request, response, user.id)
    return {"ok": True}


# ---------- business ----------
def _biz(db, user) -> Business:
    return db.get(Business, user.business_id)


@router.get("/business")
def get_business(user: User = Depends(tenant_user), db: Session = Depends(get_db)):
    b = _biz(db, user)
    return {col: getattr(b, col) for col in BUSINESS_PUBLIC_FIELDS}


@router.patch("/business")
def update_business(body: schemas.BusinessUpdate, user: User = Depends(owner_only), db: Session = Depends(get_db)):
    b = _biz(db, user)
    data = body.model_dump(exclude_unset=True)
    if "timezone" in data and data["timezone"] not in available_timezones():
        raise HTTPException(422, "Unknown timezone")

    if "phone" in data:
        new_phone = data["phone"]
        if new_phone is not None:
            existing = db.scalars(
                select(Business).where(Business.phone == new_phone, Business.id != b.id)
            ).first()
            if existing:
                raise HTTPException(409, "Phone number is already assigned")
        if new_phone != b.phone:
            b.phone_verified = False
            b.phone_verification_status = "unverified"
            b.phone_verification_phone = None
            b.phone_verification_code_hash = None
            b.phone_verification_expires_at = None
            b.phone_verification_attempts = 0
            b.phone_verified_at = None
            b.receptionist_active = False

    for k, v in data.items():
        setattr(b, k, v)
    audit(db, user, "business.update", fields=list(data))
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Phone number is already assigned")
    return {"ok": True}


@router.post("/business/phone/verification/request")
def request_phone_verification(
    user: User = Depends(owner_only),
    db: Session = Depends(get_db),
    request: Request = None,
):
    if request is not None:
        otp_policy = "fail_closed" if settings.auth_rate_limit_fail_closed else "local_strict"
        check_rate_limit("otp", f"{user.business_id}:{client_ip(request)}", settings.auth_rate_limit_per_minute, otp_policy)
    b = _biz(db, user)
    if not b.phone:
        raise HTTPException(409, "Business phone must be configured first")
    try:
        normalized = phone_svc.normalize_e164(b.phone)
    except phone_svc.PhoneValidationError as exc:
        raise HTTPException(422, str(exc))

    code = phone_svc.generate_otp()
    now = datetime.now(timezone.utc)
    b.phone_verified = False
    b.phone_verification_status = "pending"
    b.phone_verification_phone = normalized
    b.phone_verification_code_hash = phone_svc.hash_otp(b.id, normalized, code)
    b.phone_verification_expires_at = phone_svc.otp_expiry(now)
    b.phone_verification_attempts = 0

    try:
        phone_svc.send_verification_sms(normalized, code)
    except phone_svc.PhoneDeliveryUnavailable as exc:
        db.rollback()
        raise HTTPException(503, str(exc))
    except phone_svc.PhoneDeliveryError as exc:
        db.rollback()
        raise HTTPException(502, str(exc))

    audit(db, user, "business.phone.verification_requested")
    db.commit()
    return {
        "status": b.phone_verification_status,
        "phone": normalized,
        "expires_at": b.phone_verification_expires_at.isoformat(),
    }


@router.post("/business/phone/verification/confirm")
def confirm_phone_verification(
    body: schemas.PhoneVerifyConfirmIn,
    user: User = Depends(owner_only),
    db: Session = Depends(get_db),
    request: Request = None,
):
    if request is not None:
        otp_policy = "fail_closed" if settings.auth_rate_limit_fail_closed else "local_strict"
        check_rate_limit("otp", f"{user.business_id}:{client_ip(request)}", settings.auth_rate_limit_per_minute, otp_policy)
    b = _biz(db, user)
    if (
        not b.phone
        or b.phone_verification_status != "pending"
        or not b.phone_verification_code_hash
        or b.phone_verification_phone != b.phone
    ):
        raise HTTPException(409, "No pending phone verification challenge")

    now = datetime.now(timezone.utc)
    if not b.phone_verification_expires_at or _aware(b.phone_verification_expires_at) <= now:
        b.phone_verification_status = "unverified"
        b.phone_verification_phone = None
        b.phone_verification_code_hash = None
        b.phone_verification_expires_at = None
        b.phone_verification_attempts = 0
        db.commit()
        raise HTTPException(400, "Verification code expired")

    if b.phone_verification_attempts >= settings.phone_otp_max_attempts:
        b.phone_verification_status = "unverified"
        b.phone_verification_phone = None
        b.phone_verification_code_hash = None
        b.phone_verification_expires_at = None
        b.phone_verification_attempts = 0
        db.commit()
        raise HTTPException(429, "Too many invalid verification attempts; request a new code")

    if not phone_svc.verify_otp_hash(b.id, b.phone, body.code, b.phone_verification_code_hash):
        b.phone_verification_attempts += 1
        exhausted = b.phone_verification_attempts >= settings.phone_otp_max_attempts
        if exhausted:
            b.phone_verification_status = "unverified"
            b.phone_verification_phone = None
            b.phone_verification_code_hash = None
            b.phone_verification_expires_at = None
            b.phone_verification_attempts = 0
        db.commit()
        if exhausted:
            raise HTTPException(429, "Too many invalid verification attempts; request a new code")
        raise HTTPException(400, "Invalid verification code")

    b.phone_verified = True
    b.phone_verification_status = "verified"
    b.phone_verified_at = now
    b.phone_verification_phone = None
    b.phone_verification_code_hash = None
    b.phone_verification_expires_at = None
    b.phone_verification_attempts = 0
    audit(db, user, "business.phone.verified")
    db.commit()
    return {"verified": True, "phone": b.phone}


@router.post("/business/services", status_code=201)
def add_service(body: schemas.ServiceIn, user: User = Depends(owner_only), db: Session = Depends(get_db)):
    s = Service(business_id=user.business_id, **body.model_dump())
    db.add(s)
    db.commit()
    return {"id": s.id}


@router.get("/business/services")
def list_services(user: User = Depends(tenant_user), db: Session = Depends(get_db)):
    return [
        {"id": s.id, "name": s.name, "duration_min": s.duration_min, "price_cents": s.price_cents}
        for s in db.scalars(select(Service).where(Service.business_id == user.business_id))
    ]


@router.post("/business/staff", status_code=201)
def add_staff(body: schemas.StaffIn, user: User = Depends(owner_only), db: Session = Depends(get_db)):
    s = Staff(business_id=user.business_id, **body.model_dump())
    db.add(s)
    db.commit()
    return {"id": s.id}


@router.get("/business/staff")
def list_staff(user: User = Depends(tenant_user), db: Session = Depends(get_db)):
    return [
        {"id": s.id, "name": s.name, "available_for_transfer": s.available_for_transfer}
        for s in db.scalars(select(Staff).where(Staff.business_id == user.business_id))
    ]


def readiness(db: Session, b: Business) -> list[str]:
    missing = []
    if not b.hours:
        missing.append("operating hours")
    if not b.phone:
        missing.append("business phone")
    elif not b.phone_verified:
        missing.append("verified business phone")
    if not db.scalar(select(func.count()).select_from(Service).where(Service.business_id == b.id)):
        missing.append("at least one service")
    if not db.scalar(select(func.count()).select_from(Staff).where(Staff.business_id == b.id)):
        missing.append("at least one staff member")
    if not knowledge.has_indexed_knowledge(db, b.id):
        missing.append("knowledge base content")
    if not b.policies.strip():
        missing.append("business policies")
    return missing


@router.get("/business/readiness")
def get_readiness(user: User = Depends(tenant_user), db: Session = Depends(get_db)):
    m = readiness(db, _biz(db, user))
    return {"ready": not m, "missing": m}


@router.post("/business/activate")
def activate(user: User = Depends(owner_only), db: Session = Depends(get_db)):
    b = _biz(db, user)
    m = readiness(db, b)
    if m:
        raise HTTPException(409, {"message": "Critical business information missing", "missing": m})
    b.receptionist_active = True
    audit(db, user, "receptionist.activate")
    db.commit()
    return {"active": True}


# ---------- knowledge ----------
@router.post("/knowledge/docs", status_code=201)
def add_doc(body: schemas.DocIn, user: User = Depends(owner_only), db: Session = Depends(get_db)):
    try:
        d = knowledge.add_document(db, user.business_id, body.title, body.text)
    except knowledge.EmbeddingError:
        raise HTTPException(503, "Knowledge embedding service unavailable") from None
    except ValueError as e:
        raise HTTPException(422, str(e))
    return {"id": d.id, "chunks": len(d.chunks)}


@router.post("/knowledge/upload", status_code=201)
def upload_doc(file: UploadFile = File(...), user: User = Depends(owner_only), db: Session = Depends(get_db)):
    data = file.file.read(settings.max_upload_bytes + 1)
    try:
        content = knowledge.extract_text(file.filename or "", data)
    except ValueError:
        raise HTTPException(422, "File type, size, or content is invalid") from None
    except Exception:
        raise HTTPException(422, "Could not extract text from the file") from None
    try:
        d = knowledge.add_document(db, user.business_id, (file.filename or "upload")[:255], content, source="upload")
    except knowledge.EmbeddingError:
        raise HTTPException(503, "Knowledge embedding service unavailable") from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return {"id": d.id, "chunks": len(d.chunks)}


@router.get("/knowledge/docs")
def list_docs(user: User = Depends(tenant_user), db: Session = Depends(get_db)):
    return knowledge.list_documents(db, user.business_id)


@router.get("/knowledge/retrieval")
def knowledge_retrieval_info(_: User = Depends(tenant_user)):
    return knowledge.retrieval_status()


@router.delete("/knowledge/docs/{doc_id}", status_code=204)
def delete_doc(doc_id: int, user: User = Depends(owner_only), db: Session = Depends(get_db)):
    db.delete(_get(db, KnowledgeDoc, doc_id, user.business_id))
    db.commit()


@router.post("/knowledge/docs/{doc_id}/reindex")
def reindex_doc(doc_id: int, user: User = Depends(owner_only), db: Session = Depends(get_db)):
    try:
        knowledge.reindex(db, _get(db, KnowledgeDoc, doc_id, user.business_id))
    except knowledge.EmbeddingError:
        raise HTTPException(503, "Knowledge embedding service unavailable") from None
    except knowledge.ConcurrentReindexError:
        raise HTTPException(409, "This document changed during reindexing; try again") from None
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return {"ok": True}


@router.get("/knowledge/search")
def search_kb(q: str, user: User = Depends(tenant_user), db: Session = Depends(get_db)):
    try:
        return knowledge.search(db, user.business_id, q)
    except knowledge.EmbeddingError:
        raise HTTPException(503, "Knowledge embedding service unavailable") from None
    except knowledge.EmbeddingInputError as e:
        raise HTTPException(422, str(e)) from None


# ---------- appointments ----------
@router.get("/appointments/availability")
def availability(service_id: int, day: date, user: User = Depends(tenant_user), db: Session = Depends(get_db)):
    svc = _get(db, Service, service_id, user.business_id)
    return scheduling.available_slots(db, _biz(db, user), svc, day)


@router.post("/appointments", status_code=201)
def book_appt(body: schemas.BookIn, user: User = Depends(tenant_user), db: Session = Depends(get_db)):
    b, svc = _biz(db, user), _get(db, Service, body.service_id, user.business_id)
    try:
        a = scheduling.book_for_customer(
            db,
            b,
            body.customer_name,
            body.customer_phone,
            svc,
            body.staff_id,
            body.start,
        )
    except scheduling.BookingError as e:
        raise HTTPException(409, str(e))
    return {"id": a.id, "start_utc": a.start_utc.isoformat()}


@router.get("/appointments")
def list_appts(user: User = Depends(tenant_user), db: Session = Depends(get_db)):
    return [
        {"id": a.id, "status": a.status, "start_utc": a.start_utc.isoformat(), "service_id": a.service_id, "staff_id": a.staff_id}
        for a in db.scalars(select(Appointment).where(Appointment.business_id == user.business_id).order_by(Appointment.start_utc))
    ]


@router.post("/appointments/{appt_id}/cancel")
def cancel_appt(appt_id: int, user: User = Depends(tenant_user), db: Session = Depends(get_db)):
    try:
        scheduling.cancel(db, _biz(db, user), appt_id)
    except scheduling.BookingError as e:
        raise HTTPException(404, str(e))
    return {"ok": True}


@router.post("/appointments/{appt_id}/reschedule")
def resched(appt_id: int, start: datetime, user: User = Depends(tenant_user), db: Session = Depends(get_db)):
    try:
        a = scheduling.reschedule(db, _biz(db, user), appt_id, start)
    except scheduling.BookingError as e:
        raise HTTPException(409, str(e))
    return {"id": a.id, "start_utc": a.start_utc.isoformat()}


# ---------- customers / leads ----------
@router.get("/customers")
def customers(user: User = Depends(tenant_user), db: Session = Depends(get_db)):
    return [
        {"id": c.id, "name": c.name, "phone": c.phone, "email": c.email}
        for c in db.scalars(select(Customer).where(Customer.business_id == user.business_id))
    ]


@router.get("/leads")
def leads(user: User = Depends(tenant_user), db: Session = Depends(get_db)):
    stmt = select(Lead, Call.id.label("related_call")).outerjoin(
        Call, (Call.id == Lead.call_id) & (Call.business_id == Lead.business_id),
    ).where(Lead.business_id == user.business_id).order_by(Lead.id.desc())
    return [{"id": l.id, "status": l.status, "summary": l.summary, "created_at": l.created_at,
             "call_id": related_call} for l, related_call in db.execute(stmt)]


# ---------- agent ----------
@router.post("/agent/turn")
def agent_turn(body: schemas.TurnIn, user: User = Depends(tenant_user), db: Session = Depends(get_db)):
    b = _biz(db, user)
    call = _get(db, Call, body.call_id, user.business_id) if body.call_id else None
    if call and call.voice_source:
        raise HTTPException(409, "Voice sessions accept committed audio turns only")
    return Receptionist(db, b, call).turn(body.text, body.state)


@router.post("/agent/calls", status_code=201)
def start_test_call(user: User = Depends(tenant_user), db: Session = Depends(get_db)):
    c = Call(business_id=user.business_id, from_number="web-test")
    db.add(c)
    db.commit()
    return {"call_id": c.id, "greeting": _biz(db, user).greeting}


# ---------- calls / analytics ----------
@router.get("/calls")
def calls(user: User = Depends(tenant_user), db: Session = Depends(get_db)):
    b = _biz(db, user)
    return [
        {"id": c.id, "status": _call_status(c), "outcome": c.outcome, "from": c.from_number,
         "turns": len(c.transcript) if _show_transcript(c, b) else 0, **_voice_metadata(c)}
        for c in db.scalars(select(Call).where(Call.business_id == user.business_id).order_by(Call.id.desc()))
    ]


@router.get("/calls/{call_id}")
def call_detail(call_id: int, user: User = Depends(tenant_user), db: Session = Depends(get_db)):
    c = _get(db, Call, call_id, user.business_id)
    visible = _show_transcript(c, _biz(db, user))
    return {"id": c.id, "status": _call_status(c), "transcript": c.transcript if visible else [],
            "summary": c.summary if visible else None, **_voice_metadata(c)}


def _show_transcript(call: Call, b: Business) -> bool:
    return _aware(call.started_at) > voice_svc.now() - timedelta(days=b.transcript_retention_days)


def _call_status(call: Call) -> str:
    if call.voice_source and call.status in {"connecting", "in_progress"} and not voice_svc.active(call):
        return "expired"
    return call.status


def _voice_metadata(call: Call) -> dict:
    if not call.voice_source:
        return {}
    return {"source": call.voice_source, "started_at": call.started_at, "ended_at": call.voice_ended_at,
            "duration_s": call.duration_s, "failure": call.voice_failure}


@router.get("/analytics/summary")
def analytics(user: User = Depends(tenant_user), db: Session = Depends(get_db)):
    bid = user.business_id
    cnt = lambda m, *w: db.scalar(select(func.count()).select_from(m).where(m.business_id == bid, *w)) or 0
    return {
        "total_calls": cnt(Call),
        "appointments_booked": cnt(Appointment, Appointment.status == "booked"),
        "escalations": cnt(Escalation),
        "unanswered_questions": cnt(UnansweredQuestion),
        "leads": cnt(Lead),
    }


@router.get("/analytics/knowledge-gaps")
def gaps(user: User = Depends(tenant_user), db: Session = Depends(get_db)):
    return [q.question for q in db.scalars(select(UnansweredQuestion).where(UnansweredQuestion.business_id == user.business_id))]


# ---------- telephony webhook (Twilio) ----------
async def _signed_twilio_form(request: Request) -> dict[str, str]:
    if not settings.twilio_auth_token:
        raise HTTPException(503, "Twilio not configured")  # never accept unsigned webhooks
    form = {k: str(v) for k, v in (await request.form()).items()}
    sig = request.headers.get("X-Twilio-Signature", "")
    expected_url = _twilio_validation_url(request)
    if not verify_twilio_signature(settings.twilio_auth_token, expected_url, form, sig):
        # Throttle forged/unsigned attempts without ever blocking valid signed webhooks
        check_rate_limit(
            "webhook_bad_sig",
            client_ip(request),
            settings.auth_rate_limit_per_minute,
            "fail_closed" if settings.auth_rate_limit_fail_closed else "local_strict",
        )
        raise HTTPException(403, "Bad signature")
    return form


@webhook_router.post("/webhooks/twilio/voice")
async def twilio_voice(request: Request, db: Session = Depends(get_db)):
    form = await _signed_twilio_form(request)
    sid = form.get("CallSid", "").strip()
    if not sid or len(sid) > 100:
        raise HTTPException(422, "Missing or invalid CallSid")
    try:
        to_e164 = phone_svc.normalize_e164(form.get("To", ""))
    except phone_svc.PhoneValidationError as exc:
        raise HTTPException(422, str(exc))

    rate_limit_webhook(request, f"{to_e164}:{client_ip(request)}")
    if settings.voice_inbound_numbers:
        slot = _sip_business(db, to_e164, form)
        if slot.recording_consent_required:
            response = VoiceResponse()
            prompt = response.gather(input="dtmf", num_digits=1, timeout=8, method="POST",
                                     action=_sip_callback("consent"), action_on_empty_result=True)
            prompt.say("This is an automated receptionist. Press one to agree to speech processing and a saved text transcript.")
            response.hangup()
            return _twiml(response)
        return _route_sip(db, slot, form, to_e164)

    from_num = form.get("From", "").strip()[:40] or None
    b = db.scalars(select(Business).where(Business.phone == to_e164)).first()
    if not b or not b.phone_verified or not b.receptionist_active:
        raise HTTPException(404, "No active verified receptionist for this number")

    if not db.scalars(select(Call).where(Call.provider_call_id == sid)).first():  # idempotent on retries
        try:
            with db.begin_nested():
                db.add(Call(business_id=b.id, provider_call_id=sid, from_number=from_num))
                db.flush()
            db.commit()
        except IntegrityError:
            db.rollback()
    return Response(f"<Response><Say>{escape(b.greeting)}</Say></Response>", media_type="application/xml")


def _sip_callback(name: str) -> str:
    return f"{settings.public_base_url.rstrip('/')}/api/webhooks/twilio/voice/{name}"


def _twiml(response: VoiceResponse) -> Response:
    return Response(str(response), media_type="application/xml", headers={"Cache-Control": "no-store"})


def _sip_business(db: Session, dialed: str, form: dict[str, str]) -> Business:
    if not voice_svc.sip_configured():
        raise HTTPException(503, "Inbound voice is not configured")
    if form.get("AccountSid") != settings.twilio_account_sid or not re.fullmatch(r"CA[a-fA-F0-9]{32}", form.get("CallSid", "")):
        raise HTTPException(403, "Unexpected Twilio account or call")
    business_id = settings.voice_inbound_numbers.get(dialed)
    business = db.get(Business, business_id) if business_id else None
    if not business or not business.phone_verified or not business.receptionist_active:
        raise HTTPException(404, "No active verified receptionist for this number")
    return business


def _route_sip(db: Session, business: Business, form: dict[str, str], dialed: str) -> Response:
    sid = form["CallSid"]
    ticket = voice_svc.sip_ticket(sid)
    call = db.scalar(select(Call).where(Call.provider_call_id == sid))
    if call is None:
        try:
            with db.begin_nested():
                caller = phone_svc.voice_caller_hash(business.id, form.get("From", "")) if (
                    form.get("StirVerstat") == "TN-Validation-Passed-A"
                ) else None
                call = voice_svc.new_call(business.id, "sip", ticket, provider_call_id=sid,
                                          session_state={"voice_caller": caller} if caller else {})
                db.add(call)
                db.flush()
            db.commit()
        except IntegrityError:
            db.rollback()
            call = db.scalar(select(Call).where(Call.provider_call_id == sid))
    if not call or call.business_id != business.id or call.voice_source != "sip":
        raise HTTPException(404, "Voice session unavailable")
    response = VoiceResponse()
    if voice_svc.active(call):
        query = urlencode({"x-voxora-ticket": ticket})
        # This identifier matches the operator-configured LiveKit inbound trunk number.
        uri = f"sip:{dialed}@{settings.voice_sip_host};transport=tls;secure=true?{query}"
        response.dial(action=_sip_callback("status"), method="POST", record="do-not-record",
                      answer_on_bridge=True, timeout=25, time_limit=settings.voice_session_seconds).sip(
            uri, username=settings.voice_sip_username, password=settings.voice_sip_password,
        )
    else:
        response.hangup()
    return _twiml(response)


@webhook_router.post("/webhooks/twilio/voice/consent")
async def twilio_voice_consent(request: Request, db: Session = Depends(get_db)):
    form = await _signed_twilio_form(request)
    try:
        dialed = phone_svc.normalize_e164(form.get("To", ""))
    except phone_svc.PhoneValidationError:
        raise HTTPException(422, "Invalid inbound number") from None
    business = _sip_business(db, dialed, form)
    rate_limit_webhook(request, f"{dialed}:{client_ip(request)}")
    if form.get("Digits") != "1":
        response = VoiceResponse()
        response.say("We cannot start the automated conversation without consent. Goodbye.")
        response.hangup()
        return _twiml(response)
    return _route_sip(db, business, form, dialed)


@webhook_router.post("/webhooks/twilio/voice/status")
async def twilio_voice_status(request: Request, db: Session = Depends(get_db)):
    form = await _signed_twilio_form(request)
    if not voice_svc.sip_configured() or form.get("AccountSid") != settings.twilio_account_sid:
        raise HTTPException(403, "Unexpected Twilio account")
    status = (form.get("DialCallStatus") or form.get("CallStatus") or "").lower()
    call = db.scalar(select(Call).where(Call.provider_call_id == form.get("CallSid"), Call.voice_source == "sip"))
    if call and status in {"completed", "busy", "no-answer", "failed", "canceled"}:
        reason = None if status == "completed" else "provider_failure"
        voice_svc.finish(db, call, reason)
    response = VoiceResponse()
    if status in {"busy", "no-answer", "failed"}:
        response.say("The automated receptionist is unavailable right now. Please try again later.")
    response.hangup()
    return _twiml(response)


# ---------- admin ----------
@router.get("/admin/businesses")
def admin_businesses(_: User = Depends(require_admin), db: Session = Depends(get_db)):
    return [{"id": b.id, "name": b.name, "active": b.receptionist_active} for b in db.scalars(select(Business))]


@router.get("/admin/audit")
def admin_audit(_: User = Depends(require_admin), db: Session = Depends(get_db)):
    return [
        {"action": a.action, "business_id": a.business_id, "user_id": a.user_id, "at": a.created_at.isoformat()}
        for a in db.scalars(select(AuditLog).order_by(AuditLog.id.desc()).limit(200))
    ]
