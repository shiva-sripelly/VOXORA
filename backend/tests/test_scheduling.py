import threading
from concurrent.futures import ThreadPoolExecutor

from app.db import SessionLocal
from app.models import Appointment, Business, Customer, Service
from app.services import scheduling
from sqlalchemy import select


def body(t, day, time="10:00", phone="555"):
    return {"service_id": t["svc"], "staff_id": t["staff"], "start": f"{day}T{time}:00", "customer_name": "Sam", "customer_phone": phone}


def test_book_and_double_book_prevented(client, tenant, day):
    assert client.post("/api/appointments", json=body(tenant, day), headers=tenant["h"]).status_code == 201
    assert client.post("/api/appointments", json=body(tenant, day, phone="999"), headers=tenant["h"]).status_code == 409
    slots = client.get("/api/appointments/availability", params={"service_id": tenant["svc"], "day": day}, headers=tenant["h"]).json()
    assert "10:00" not in [s["start"][11:16] for s in slots]


def test_overlapping_different_start_rejected(client, tenant, day):
    assert client.post("/api/appointments", json=body(tenant, day, "10:00"), headers=tenant["h"]).status_code == 201
    assert client.post("/api/appointments", json=body(tenant, day, "10:15"), headers=tenant["h"]).status_code == 409
    assert client.post("/api/appointments", json=body(tenant, day, "10:30"), headers=tenant["h"]).status_code == 201


def test_hours_holiday_past_grid(client, tenant, day):
    assert client.post("/api/appointments", json=body(tenant, day, "08:00"), headers=tenant["h"]).status_code == 409
    assert client.post("/api/appointments", json=body(tenant, day, "16:45"), headers=tenant["h"]).status_code == 409
    assert client.post("/api/appointments", json=body(tenant, day, "10:07"), headers=tenant["h"]).status_code == 409
    assert client.post("/api/appointments", json=body(tenant, "2020-01-06", "10:00"), headers=tenant["h"]).status_code == 409
    client.patch("/api/business", json={"holidays": [day]}, headers=tenant["h"])
    assert client.post("/api/appointments", json=body(tenant, day, "11:00"), headers=tenant["h"]).status_code == 409
    assert client.get("/api/appointments/availability", params={"service_id": tenant["svc"], "day": day}, headers=tenant["h"]).json() == []


def test_cancel_frees_slot_and_reschedule(client, tenant, day):
    a = client.post("/api/appointments", json=body(tenant, day), headers=tenant["h"]).json()["id"]
    r = client.post(f"/api/appointments/{a}/reschedule", params={"start": f"{day}T14:00:00"}, headers=tenant["h"])
    assert r.status_code == 200
    assert client.post("/api/appointments", json=body(tenant, day, phone="2"), headers=tenant["h"]).status_code == 201  # 10:00 freed
    assert client.post(f"/api/appointments/{a}/cancel", headers=tenant["h"]).status_code == 404  # already cancelled


def test_timezone_awareness(client, day):
    from tests.conftest import make_tenant
    t = make_tenant(client, "Tokyo", tz="Asia/Tokyo")
    r = client.post("/api/appointments", json=body(t, day, "09:00"), headers=t["h"])
    assert r.status_code == 201
    assert r.json()["start_utc"].startswith(f"{day[:8]}") and "T00:00:00" in r.json()["start_utc"]  # 09:00 JST == 00:00 UTC


def test_concurrent_booking_exactly_one_wins(client, tenant, day):
    from datetime import datetime
    start = datetime.fromisoformat(f"{day}T11:00:00")
    with SessionLocal() as db:
        biz = db.get(Business, tenant["biz"])
        svc = db.get(Service, tenant["svc"])
        custs = []
        for i in range(8):
            c = Customer(business_id=biz.id, name=f"c{i}", phone=f"70{i}")
            db.add(c); db.commit(); custs.append(c.id)
    results = []
    barrier = threading.Barrier(8)

    def attempt(cid):
        with SessionLocal() as db:
            biz, svc, cust = db.get(Business, tenant["biz"]), db.get(Service, tenant["svc"]), db.get(Customer, cid)
            barrier.wait()
            try:
                scheduling.book(db, biz, cust, svc, tenant["staff"], start)
                return "ok"
            except scheduling.BookingError:
                return "rejected"
            except Exception as e:  # DB busy errors count as not-booked, but must never produce 2 bookings
                return "error"
    with ThreadPoolExecutor(8) as ex:
        results = list(ex.map(attempt, custs))
    with SessionLocal() as db:
        booked = db.scalars(select(Appointment).where(Appointment.status == "booked")).all()
    assert results.count("ok") == 1, results
    assert len(booked) == 1
