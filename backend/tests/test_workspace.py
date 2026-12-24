from datetime import date, datetime, timezone
from unittest.mock import patch

from app.db import SessionLocal
from app.models import Call, Escalation, Lead, User, Role, VoiceTurn
from app.security import hash_password
from tests.conftest import make_tenant


def test_directory_permissions_and_history(client, tenant, day):
    h = tenant["h"]
    other = make_tenant(client)["h"]
    data = {"name": "Sam", "phone": "+1 (202) 555-0111", "email": "sam@example.com"}
    route = "/api/customers"
    created = client.post(route, headers=h, json=data)
    assert created.status_code == 201
    customer = f"{route}/{created.json()['id']}"
    assert client.post(route, headers=h, json={**data, "phone": "+12025550111"}).status_code == 409
    assert client.get(customer, headers=other).status_code == 404
    assert client.patch(customer, headers=other, json=data).status_code == 404
    assert client.patch(customer, headers=h, json={**data, "notes": "Call before visit"}).status_code == 200
    assert client.get(route, headers=h, params={"q": "sam", "limit": 1}).json()[0]["phone"] == "+12025550111"
    with SessionLocal() as db:
        db.add(User(email="employee@example.com", role=Role.employee, business_id=tenant["biz"],
                    password_hash=hash_password("employee-testing-password")))
        db.commit()
    token = client.post("/api/auth/login", json={"email": "employee@example.com",
                        "password": "employee-testing-password"}).json()["token"]
    employee = {"Authorization": f"Bearer {token}"}
    assert client.patch(customer, headers=employee, json=data).status_code == 403
    assert client.post(route, headers=employee, json=data).status_code == 403
    assert client.get(customer, headers=employee).status_code == 200
    appointment = {"service_id": tenant["svc"], "staff_id": tenant["staff"], "start": day+"T10:00:00",
                   "customer_name": "Sam", "customer_phone": "+12025550111"}
    booking = client.post("/api/appointments", headers=h, json=appointment)
    assert booking.status_code == 201
    item = booking.json()["id"]
    archive = {**data, "archived": True}
    assert client.patch(customer, headers=h, json=archive).status_code == 409
    assert client.post(f"/api/appointments/{item}/cancel", headers=h).status_code == 200
    assert client.patch(customer, headers=h, json=archive).status_code == 200
    assert client.post("/api/appointments", headers=h, json=appointment).status_code == 409
    assert client.get(customer, headers=h).json()["appointments"][0]["status"] == "cancelled"


def test_staff_schedules_and_service_archival(client, tenant, day):
    h = tenant["h"]
    other = make_tenant(client)
    staff = f"/api/business/staff/{tenant['staff']}"
    service = f"/api/business/services/{tenant['svc']}"
    fields = {"name": "Pat", "service_ids": [tenant["svc"]], "leave": [day]}
    assert client.patch(staff, json={**fields,"service_ids":[other["svc"]]}, headers=h).status_code == 404
    assert client.patch(staff, json=fields, headers=h).status_code == 200
    slots = "/api/appointments/availability"
    query = {"service_id": tenant["svc"], "day": day}
    assert client.get(slots, params=query, headers=h).json() == []
    day_key = date.fromisoformat(day).strftime("%a").lower()
    assert client.patch(staff, json={**fields,"leave":[],"hours":{day_key:["10:00","12:00"]}}, headers=h).status_code == 200
    assert len(client.get(slots, params=query, headers=h).json()) == 7
    booking = {"service_id":tenant["svc"], "staff_id":tenant["staff"], "customer_name":"Alex",
               "customer_phone":"+12025550112","start":day+"T10:00:00"}
    item = client.post("/api/appointments", headers=h, json=booking).json()["id"]
    assert client.patch(staff, json=fields, headers=h).status_code == 409
    assert client.patch(service, json={"name":"Visit","duration_min":45},headers=h).status_code == 409
    assert client.patch(service, json={"name":"Visit","active":False},headers=h).status_code == 409
    assert client.patch(staff, json={**fields,"active":False},headers=h).status_code == 409
    assert client.get(slots, params={**query,"reschedule_id":item},headers=h).json()[0]["start"][11:16]=="10:00"
    assert client.post(f"/api/appointments/{item}/cancel",headers=h).status_code==200
    assert client.patch(service, json={"name":"Visit","active":False},headers=h).status_code == 200
    assert client.get(slots, params=query,headers=h).json()==[]
    assert client.post("/api/appointments", headers=h, json=booking).status_code == 409


def test_leads_escalation_and_privacy(client,tenant):
    h = tenant["h"]
    other = make_tenant(client)["h"]
    with SessionLocal() as db:
        call = Call(business_id=tenant["biz"],from_number="web-test",transcript=[{"role":"caller","text":"Private"}])
        db.add(call)
        db.flush()
        lead = Lead(business_id=tenant["biz"],call_id=call.id,summary="Follow up")
        escalation = Escalation(business_id=tenant["biz"],call_id=call.id,reason="Help",context="Private")
        db.add_all([lead,escalation,VoiceTurn(call_id=call.id,sequence=1,utterance_hash="fixture")])
        db.commit()
        cid, lid, eid = call.id, lead.id, escalation.id
    path = f"/api/escalations/{eid}"
    assert client.patch(path,headers=other,json={"status":"resolved"}).status_code == 404
    assert client.patch(path,headers=h,json={"status":"resolved","staff_id":tenant["staff"]}).status_code == 200
    assert client.get(path,headers=h).json()["resolved_at"]
    assert client.patch(f"/api/leads/{lid}",headers=h,json={"notes":"Review","staff_id":tenant["staff"]}).status_code == 200
    convert = f"/api/leads/{lid}/convert"
    contact = {"name":"Sam","phone":"+12025550114"}
    assert client.post(convert,json=contact,headers=other).status_code == 404
    customer = client.post(convert,json=contact,headers=h).json()["id"]
    assert client.post(convert,json=contact,headers=h).status_code == 409
    assert client.get(f"/api/customers/{customer}",headers=h).json()["calls"][0]["id"] == cid
    transcript = f"/api/calls/{cid}/transcript"
    assert client.delete(transcript,headers=other).status_code == 404
    assert client.delete(transcript,headers=h).status_code == 204
    assert client.get(path,headers=h).json()["context"] == ""
    assert client.get(f"/api/calls/{cid}",headers=h).json()["transcript"] == []
    assert client.post("/api/agent/turn",headers=h,json={"text":"hello","call_id":cid}).status_code == 409
    with SessionLocal() as db:
        assert db.get(VoiceTurn,(cid,1)) is None


def test_reporting_and_provider_status(client,tenant):
    h = tenant["h"]
    other = make_tenant(client)["h"]
    client.post("/api/agent/calls",headers=h)
    today = datetime.now(timezone.utc).date().isoformat()
    query = {"start":today,"end":today,"source":"simulation"}
    url = "/api/analytics/trends"
    assert client.get(url,headers=h,params=query).json()["rows"][0]["calls"]==1
    assert client.get(url,headers=other,params=query).json()["rows"][0]["calls"]==0
    assert client.get(url,headers=h,params={**query,"source":"sip"}).json()["rows"][0]["calls"]==0
    assert client.get(url,headers=h,params={**query,"start":"1990-01-01"}).status_code==422
    providers = client.get("/api/integrations/readiness",headers=h).json()
    assert providers["Database"]["status"]=="available"
    assert providers["SIP/PSTN"]["status"]=="not_configured"
    assert client.get("/api/integrations/readiness").status_code in (401,403)
    assert client.get("/health/live").json()["status"]=="alive"


def test_otp_cooldown_and_duplicate_knowledge(client,tenant):
    h = tenant["h"]
    with patch("app.services.phone.send_verification_sms") as send:
        url = "/api/business/phone/verification/request"
        assert client.post(url,headers=h).status_code==200
        assert client.post(url,headers=h).status_code==429
        assert send.call_count==1
    doc = {"title":"Hours","text":"We are open every Monday."}
    assert client.post("/api/knowledge/docs",headers=h,json=doc).status_code==201
    assert client.post("/api/knowledge/docs",headers=h,json={**doc,"title":"Copy"}).status_code==409
    assert client.patch("/api/business",headers=h,json={"hours":None}).status_code==422
    assert client.patch("/api/business",headers=h,json={"receptionist_active":True}).status_code==422

def test_saved_turn_confirmation_and_message_replay(client, tenant, day):
    h = tenant["h"]
    call = client.post("/api/agent/calls", headers=h).json()["call_id"]

    def send(text):
        return client.post("/api/agent/turn", headers=h, json={"text": text, "call_id": call}).json()

    request = f"Book Cleaning on {day} at 10:00 my name is Sam Lee +12025550112"
    assert "confirm" in send(request)["reply"]
    assert "cleared" in send("no")["reply"]
    send("yes")
    assert client.get("/api/appointments", headers=h).json() == []
    assert "confirm" in send(request)["reply"]
    assert "confirmation number" in send("yes")["reply"]
    send("yes")
    rows = client.get("/api/appointments", headers=h).json()
    assert len(rows) == 1
    assert "confirm" in send(f"Reschedule appointment number {rows[0]['id']} to {day} at 11:00")["reply"]
    assert "rescheduled" in send("yes")["reply"]
    assert "What message" in send("leave a message")["reply"]
    send("Please call me")
    send("Leave a message: Please call me")
    assert len(client.get("/api/leads", headers=h).json()) == 1
    today = datetime.now(timezone.utc).date().isoformat()
    report = client.get("/api/analytics/trends", headers=h, params={
        "start": today, "end": today, "source": "simulation",
    }).json()
    assert report["booked_calls"] == 1


def test_call_filters_and_retention(client, tenant):
    h = tenant["h"]
    for _ in range(3):
        client.post("/api/agent/calls", headers=h)
    other = make_tenant(client)["h"]
    client.post("/api/agent/calls", headers=other)
    params = {"limit": 1, "offset": 1, "q": "simulation", "status": "in_progress"}
    result = client.get("/api/calls", headers=h, params=params).json()
    assert result["total"] == 3 and len(result["items"]) == 1
    cid = result["items"][0]["id"]
    assert client.get("/api/calls", headers=h, params={"limit": 101}).status_code == 422
    with SessionLocal() as db:
        item = db.get(Call, cid)
        item.started_at = datetime(2000, 1, 1, tzinfo=timezone.utc)
        item.transcript = [{"text": "Private"}]
        db.commit()
    assert client.get("/api/calls", headers=h, params=params).json()["items"][0]["turns"] == 0
    detail = client.get(f"/api/calls/{cid}", headers=h).json()
    assert detail["deleted"] and detail["transcript"] == [] and detail["summary"] is None


def test_catalog_duplicate_and_business_schedule_guard(client, tenant, day):
    h = tenant["h"]
    assert client.post("/api/business/services", headers=h, json={"name": " cleaning "}).status_code == 409
    assert client.post("/api/business/staff", headers=h, json={"name": "DR. Lee"}).status_code == 409
    appointment = {"service_id": tenant["svc"], "staff_id": tenant["staff"], "customer_name": "Sam",
                   "customer_phone": "+1 (202) 555-0111", "start": day+"T10:00:00"}
    assert client.post("/api/appointments", headers=h, json=appointment).status_code == 201
    assert client.get("/api/customers", headers=h).json()[0]["phone"] == "+12025550111"
    assert client.patch("/api/business", headers=h, json={"holidays": [day]}).status_code == 409
    assert client.patch(f"/api/business/services/{tenant['svc']}", headers=h, json={"name": "Visit"}).status_code == 200
    assert client.get("/api/business/services", headers=h).json()[0]["price_cents"] == 9900

