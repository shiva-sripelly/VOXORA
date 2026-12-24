from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..models import Appointment, Business, Customer, Service, Staff

from .phone import normalize_e164, PhoneValidationError

GRID_MIN = 15
DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]


class BookingError(Exception):
    pass


def _aware(dt: datetime) -> datetime:
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _open_window(b: Business, d: date) -> tuple[time, time] | None:
    if d.isoformat() in (b.holidays or []):
        return None
    h = (b.hours or {}).get(DAYS[d.weekday()])
    if not h or len(h) != 2:
        return None
    return time.fromisoformat(h[0]), time.fromisoformat(h[1])


def _resolve_local_dt(dt: datetime, tz: ZoneInfo) -> datetime:
    """Resolve naive or aware datetime into the business timezone.

    DST policy:
    - Nonexistent local times (spring-forward gap) are rejected with BookingError.
    - Ambiguous naive local times (fall-back fold) deterministically use fold=0
      (first occurrence); callers targeting the second occurrence must supply an
      explicit UTC offset.
    """
    if dt.tzinfo is None:
        cand = dt.replace(tzinfo=tz, fold=0)
        roundtrip = cand.astimezone(timezone.utc).astimezone(tz)
        if (
            roundtrip.year,
            roundtrip.month,
            roundtrip.day,
            roundtrip.hour,
            roundtrip.minute,
            roundtrip.second,
        ) != (dt.year, dt.month, dt.day, dt.hour, dt.minute, dt.second):
            raise BookingError("Nonexistent local time during DST transition")
        return cand
    return dt.astimezone(tz)


def _open_window_utc(b: Business, d: date, tz: ZoneInfo) -> tuple[datetime, datetime] | None:
    win = _open_window(b, d)
    if not win:
        return None
    open_local = datetime.combine(d, win[0]).replace(tzinfo=tz, fold=0)
    close_local = datetime.combine(d, win[1]).replace(tzinfo=tz, fold=0)
    return open_local.astimezone(timezone.utc), close_local.astimezone(timezone.utc)


def _overlaps(
    db: Session,
    business_id: int,
    staff_id: int,
    start: datetime,
    end: datetime,
    exclude: int | None = None,
) -> bool:
    q = select(Appointment).where(
        Appointment.business_id == business_id,
        Appointment.staff_id == staff_id,
        Appointment.status == "booked",
        Appointment.end_utc > start,
        Appointment.start_utc < end,
    )
    if exclude is not None:
        q = q.where(Appointment.id != exclude)
    for a in db.scalars(q).all():
        s, e = _aware(a.start_utc), _aware(a.end_utc)
        if s < end and start < e:
            return True
    return False


def get_or_create_customer(db: Session, business_id: int, name: str, phone: str) -> Customer:
    """Upsert customer inside the caller's active transaction using a savepoint."""
    if phone.strip().startswith("+"):
        try:
            phone = normalize_e164(phone)
        except PhoneValidationError as exc:
            raise BookingError(str(exc)) from exc
    cust = db.scalars(
        select(Customer).where(Customer.business_id == business_id, Customer.phone == phone)
    ).first()
    if cust:
        if cust.archived:
            raise BookingError("Restore the archived customer before booking")
        return cust
    try:
        with db.begin_nested():
            cust = Customer(business_id=business_id, name=name, phone=phone)
            db.add(cust)
            db.flush()
        return cust
    except IntegrityError:
        cust = db.scalars(
            select(Customer).where(Customer.business_id == business_id, Customer.phone == phone)
        ).first()
        if not cust:
            raise
        return cust


def eligible(staff: Staff, service: Service) -> bool:
    return bool(staff.active and service.active and
                (staff.service_ids is None or service.id in staff.service_ids))


def has_working_hours(b: Business, staff: Staff, service: Service) -> bool:
    for day, hours in (b.hours or {}).items():
        shift = hours if staff.hours is None else staff.hours.get(day)
        if shift:
            start = time.fromisoformat(max(hours[0], shift[0]))
            end = time.fromisoformat(min(hours[1], shift[1]))
            first = start.hour * 60 + start.minute
            first += -first % GRID_MIN
            if first + service.duration_min <= end.hour * 60 + end.minute:
                return True
    return False


def staff_window(b: Business, staff: Staff, day: date, tz: ZoneInfo):
    window = _open_window_utc(b, day, tz)
    if not window or day.isoformat() in (staff.leave or []):
        return None
    if staff.hours is None:
        return window
    hours = staff.hours.get(DAYS[day.weekday()])
    if not hours:
        return None
    limits = [datetime.combine(day, time.fromisoformat(value), tz).astimezone(timezone.utc) for value in hours]
    return max(window[0], limits[0]), min(window[1], limits[1])


def available_slots(db: Session, b: Business, service: Service, d: date, staff_id: int | None = None, exclude: int | None = None) -> list[dict]:
    """The ONLY source of availability the agent may quote."""
    tz = ZoneInfo(b.timezone)
    win_utc = _open_window_utc(b, d, tz)
    if not win_utc or not service.active or service.business_id != b.id:
        return []
    open_utc, close_utc = win_utc
    staff = db.scalars(
        select(Staff).where(Staff.business_id == b.id, *([Staff.id == staff_id] if staff_id else []))
    ).all()
    out, now_utc = [], datetime.now(timezone.utc)
    dur = timedelta(minutes=service.duration_min)
    step = timedelta(minutes=GRID_MIN)

    intervals = {}
    for row in db.execute(select(Appointment.staff_id, Appointment.start_utc, Appointment.end_utc).where(
        Appointment.business_id == b.id, Appointment.status == "booked",
        Appointment.end_utc > open_utc, Appointment.start_utc < close_utc,
        Appointment.id != exclude,
    )):
        intervals.setdefault(row.staff_id, []).append((_aware(row.start_utc), _aware(row.end_utc)))
    for st in staff:
        window = staff_window(b, st, d, tz)
        if not window or not eligible(st, service):
            continue
        cur_utc, staff_close = window
        cur_utc += timedelta(minutes=(-cur_utc.astimezone(tz).minute) % GRID_MIN)
        while cur_utc + dur <= staff_close:
            s_utc, e_utc = cur_utc, cur_utc + dur
            if s_utc > now_utc and not any(s < e_utc and s_utc < e for s, e in intervals.get(st.id, ())):
                out.append({"staff_id": st.id, "staff": st.name, "start": s_utc.astimezone(tz).isoformat()})
            cur_utc += step
    return out


def _validate_and_create_appt(
    db: Session,
    b: Business,
    customer: Customer,
    service: Service,
    staff_id: int,
    start_local: datetime,
    exclude_appt_id: int | None = None,
) -> Appointment:
    db.refresh(b, with_for_update={"read": True})
    if service.business_id != b.id or customer.business_id != b.id or customer.archived:
        raise BookingError("Resource unavailable")
    service = db.scalar(select(Service).where(Service.id == service.id, Service.business_id == b.id)
                        .with_for_update(read=True).execution_options(populate_existing=True))
    if not service or not service.active:
        raise BookingError("Resource does not belong to this business")
    tz = ZoneInfo(b.timezone)
    resolved_local = _resolve_local_dt(start_local, tz)
    start = resolved_local.astimezone(timezone.utc)
    end = start + timedelta(minutes=service.duration_min)
    if start <= datetime.now(timezone.utc):
        raise BookingError("Time is in the past")
    if resolved_local.minute % GRID_MIN or resolved_local.second or resolved_local.microsecond:
        raise BookingError(f"Start must be on a {GRID_MIN}-minute boundary")
    win_utc = _open_window_utc(b, resolved_local.date(), tz)
    if not win_utc:
        raise BookingError("Business is closed that day")
    open_utc, close_utc = win_utc
    if start < open_utc or end > close_utc:
        raise BookingError("Outside business hours")
    # Lock the staff row (real lock on PostgreSQL; no-op on SQLite) to serialize overlap checks.
    staff = db.scalars(
        select(Staff).where(Staff.id == staff_id, Staff.business_id == b.id).with_for_update().execution_options(populate_existing=True)
    ).first()
    if not staff:
        raise BookingError("Unknown staff member")
    window = staff_window(b, staff, resolved_local.date(), tz)
    if not eligible(staff, service) or not window or start < window[0] or end > window[1]:
        raise BookingError("Staff unavailable for this service or time")
    if _overlaps(db, b.id, staff_id, start, end, exclude=exclude_appt_id):
        raise BookingError("Slot no longer available")
    appt = Appointment(
        business_id=b.id,
        customer_id=customer.id,
        service_id=service.id,
        staff_id=staff_id,
        start_utc=start,
        end_utc=end,
        slot_key=f"{staff_id}:{start.isoformat()}",
    )
    db.add(appt)
    return appt


def book(db: Session, b: Business, customer: Customer, service: Service, staff_id: int, start_local: datetime) -> Appointment:
    try:
        appt = _validate_and_create_appt(db, b, customer, service, staff_id, start_local)
        db.commit()  # unique(slot_key) + Postgres EXCLUDE constraint protect against races
        return appt
    except BookingError:
        db.rollback()
        raise
    except IntegrityError:
        db.rollback()
        raise BookingError("Slot no longer available")


def book_for_customer(
    db: Session,
    b: Business,
    customer_name: str,
    customer_phone: str,
    service: Service,
    staff_id: int,
    start_local: datetime,
    call_id: int | None = None,
) -> Appointment:
    """Use the same checks as rescheduling and roll back a new customer on failure."""
    try:
        cust = get_or_create_customer(db, b.id, customer_name, customer_phone)
        appt = _validate_and_create_appt(db, b, cust, service, staff_id, start_local)
        appt.call_id = call_id
        db.commit()
        return appt
    except BookingError:
        db.rollback()
        raise
    except IntegrityError:
        db.rollback()
        raise BookingError("Slot no longer available")


def cancel(db: Session, b: Business, appt_id: int) -> Appointment:
    a = db.scalar(select(Appointment).where(Appointment.id == appt_id, Appointment.business_id == b.id).with_for_update())
    if not a or a.status != "booked":
        raise BookingError("Appointment not found")
    a.cancelled_at = datetime.now(timezone.utc)
    a.status, a.slot_key = "cancelled", None
    db.commit()
    return a


def reschedule(db: Session, b: Business, appt_id: int, new_start_local: datetime) -> Appointment:
    """Atomically validate new slot, cancel old appointment, and create new appointment."""
    try:
        db.refresh(b, with_for_update={"read": True})
        old = db.scalars(
            select(Appointment)
            .where(Appointment.id == appt_id, Appointment.business_id == b.id)
            .with_for_update()
        ).first()
        if not old or old.status != "booked":
            raise BookingError("Appointment not found")
        cust = db.get(Customer, old.customer_id)
        svc = db.get(Service, old.service_id)
        if not cust or not svc:
            raise BookingError("Appointment dependencies missing")
        staff_id = old.staff_id
        # Temporarily release old slot_key inside the uncommitted TX so same/adjacent slots don't collide.
        old.status = "cancelled"
        old.slot_key = None
        db.flush()
        new = _validate_and_create_appt(db, b, cust, svc, staff_id, new_start_local, exclude_appt_id=old.id)
        new.call_id = old.call_id
        db.flush()
        old.replaced_by = new.id
        db.commit()
        return new
    except BookingError:
        db.rollback()
        raise
    except IntegrityError:
        db.rollback()
        raise BookingError("Slot no longer available")
