"""Tenant directory writes and related history. Archive records to preserve references."""
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import audit, rate_limit, tenant_user
from ..models import Appointment, Business, Call, Customer, Lead, Service, Staff, User
from ..schemas import ServiceIn, StaffIn
from ..services.phone import normalize_e164
from ..services.scheduling import eligible, staff_window
from ..services.sessions import utc
from zoneinfo import ZoneInfo
from .escalations import owner_only, tenant_record

router = APIRouter(dependencies=[Depends(rate_limit)])


class ServiceChange(ServiceIn):
    active: bool = True


class StaffChange(StaffIn):
    active: bool = True


class Contact(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=200)
    phone: str = Field(max_length=40)
    email: EmailStr | None = Field(default=None, max_length=255)
    notes: str = Field(default="", max_length=4000)
    archived: bool = False

    @field_validator("phone")
    @classmethod
    def phone_number(cls, value):
        return normalize_e164(value)


def lock_business(db, user):
    return db.scalar(select(Business).where(Business.id == user.business_id).with_for_update())


def check_name(db, user, model, name, current=None):
    duplicate = db.scalar(select(model.id).where(
        model.business_id == user.business_id, func.lower(model.name) == name.lower(),
        model.id != current,
    ))
    if duplicate:
        raise HTTPException(409, "A record with that name already exists")


def check_staff(db, user, data):
    if data.service_ids:
        ids = set(db.scalars(select(Service.id).where(
            Service.business_id == user.business_id, Service.id.in_(data.service_ids),
        )))
        if ids != set(data.service_ids):
            raise HTTPException(404, "Service not found")


def upcoming(db, user, condition):
    return db.scalars(select(Appointment).where(
        Appointment.business_id == user.business_id, Appointment.status == "booked",
        Appointment.end_utc > datetime.now(timezone.utc), condition,
    ))


@router.patch("/business/services/{item_id}")
def update_service(item_id: int, body: ServiceChange, user: User = Depends(owner_only), db: Session = Depends(get_db)):
    lock_business(db, user)
    row = tenant_record(db, Service, item_id, user, lock=True)
    check_name(db, user, Service, body.name, row.id)
    if (not body.active or "duration_min" in body.model_fields_set and body.duration_min != row.duration_min) and next(
        upcoming(db, user, Appointment.service_id == item_id), None
    ):
        raise HTTPException(409, "Reschedule or cancel upcoming appointments before changing duration or archiving")
    for key, value in body.model_dump(exclude_unset=True).items():
        setattr(row, key, value)
    if not row.active:
        db.get(Business, user.business_id).receptionist_active = False
    audit(db, user, "service.update", service_id=item_id)
    db.commit()
    return {"ok": True}


@router.patch("/business/staff/{item_id}")
def update_staff(item_id: int, body: StaffChange, user: User = Depends(owner_only), db: Session = Depends(get_db)):
    business = lock_business(db, user)
    row = tenant_record(db, Staff, item_id, user, lock=True)
    check_name(db, user, Staff, body.name, row.id)
    check_staff(db, user, body)
    for key, value in body.model_dump(exclude_unset=True).items():
        setattr(row, key, value)
    zone = ZoneInfo(business.timezone)
    for booking in upcoming(db, user, Appointment.staff_id == item_id):
        service = tenant_record(db, Service, booking.service_id, user)
        start = utc(booking.start_utc)
        window = staff_window(business, row, start.astimezone(zone).date(), zone)
        if not eligible(row, service) or not window or start < window[0] or utc(booking.end_utc) > window[1]:
            raise HTTPException(409, "This change conflicts with an upcoming appointment")
    if not row.active or {"hours", "service_ids"} & body.model_fields_set:
        business.receptionist_active = False
    audit(db, user, "staff.update", staff_id=item_id)
    db.commit()
    return {"ok": True}


def save_contact(db, user, body, row=None):
    lock_business(db, user)
    if row is None:
        row = Customer(business_id=user.business_id)
        db.add(row)
    elif body.archived and next(upcoming(db, user, Appointment.customer_id == row.id), None):
        raise HTTPException(409, "Resolve upcoming appointments before archiving this customer")
    for key, value in body.model_dump(exclude_unset=True).items():
        setattr(row, key, value)
    try:
        db.flush()
        audit(db, user, "customer.update", customer_id=row.id)
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "This phone already belongs to a customer") from None
    return {"id": row.id}


@router.post("/customers", status_code=201)
def create_customer(body: Contact, user: User = Depends(owner_only), db: Session = Depends(get_db)):
    return save_contact(db, user, body)


@router.patch("/customers/{item_id}")
def update_customer(item_id: int, body: Contact, user: User = Depends(owner_only), db: Session = Depends(get_db)):
    return save_contact(db, user, body, tenant_record(db, Customer, item_id, user))


@router.get("/customers/{item_id}")
def customer_detail(item_id: int, user: User = Depends(tenant_user), db: Session = Depends(get_db)):
    row = tenant_record(db, Customer, item_id, user)
    def history(model):
        return db.scalars(select(model).where(
            model.business_id == user.business_id, model.customer_id == item_id,
        ).order_by(model.id.desc()).limit(100))
    return {"id": row.id, "name": row.name, "phone": row.phone, "email": row.email,
            "notes": row.notes, "archived": row.archived,
            "appointments": [{"id": a.id, "start": utc(a.start_utc), "status": a.status} for a in history(Appointment)],
            "calls": [{"id": c.id, "started_at": utc(c.started_at)} for c in history(Call)],
            "leads": [{"id": l.id, "status": l.status, "summary": l.summary} for l in history(Lead)]}


@router.post("/leads/{item_id}/convert", status_code=201)
def convert(item_id: int, body: Contact, user: User = Depends(owner_only), db: Session = Depends(get_db)):
    lock_business(db, user)
    lead = tenant_record(db, Lead, item_id, user, lock=True)
    if lead.customer_id:
        raise HTTPException(409, "Lead already linked to a customer")
    if body.archived:
        raise HTTPException(422, "Conversion requires an active customer")
    customer = db.scalar(select(Customer).where(Customer.business_id == user.business_id, Customer.phone == body.phone))
    if customer and customer.archived:
        raise HTTPException(409, "Restore this customer first")
    if not customer:
        customer = Customer(business_id=user.business_id, **body.model_dump())
        db.add(customer)
    try:
        db.flush()
        lead.customer_id = customer.id
        lead.status = "resolved"
        if lead.call_id:
            call = tenant_record(db, Call, lead.call_id, user)
            if call.customer_id and call.customer_id != customer.id:
                raise HTTPException(409, "Call already associated with another customer")
            call.customer_id = customer.id
        audit(db, user, "lead.convert", lead_id=lead.id, customer_id=customer.id)
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Customer already exists. Refresh and try again") from None
    return {"id": customer.id}
