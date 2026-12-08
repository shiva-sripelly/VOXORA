from app.db import SessionLocal
from app.models import Role, User
from app.security import hash_password
from tests.conftest import make_tenant


def test_register_login_me(client, tenant):
    r = client.post("/api/auth/login", json={"email": tenant["email"], "password": "correct-horse-battery"})
    assert r.status_code == 200
    me = client.get("/api/auth/me", headers={"Authorization": f"Bearer {r.json()['token']}"}).json()
    assert me["role"] == "owner"


def test_weak_password_and_duplicate(client, tenant):
    assert client.post("/api/auth/register", json={"email": "x@e.com", "password": "short", "business_name": "x"}).status_code == 422
    assert client.post("/api/auth/register", json={"email": tenant["email"], "password": "correct-horse-battery", "business_name": "x"}).status_code == 409


def test_lockout_after_failures(client, tenant):
    for _ in range(5):
        assert client.post("/api/auth/login", json={"email": tenant["email"], "password": "nope-nope-nope"}).status_code == 401
    assert client.post("/api/auth/login", json={"email": tenant["email"], "password": "correct-horse-battery"}).status_code == 429


def test_logout_all_revokes_tokens(client, tenant):
    assert client.post("/api/auth/logout-all", headers=tenant["h"]).status_code == 200
    assert client.get("/api/auth/me", headers=tenant["h"]).status_code == 401


def test_unauthenticated_rejected(client):
    assert client.get("/api/business").status_code == 401
    assert client.get("/api/business", headers={"Authorization": "Bearer garbage"}).status_code == 401


def test_employee_cannot_modify_business(client, tenant):
    with SessionLocal() as db:
        db.add(User(email="emp@e.com", password_hash=hash_password("employee-password"), role=Role.employee.value, business_id=tenant["biz"]))
        db.commit()
    tok = client.post("/api/auth/login", json={"email": "emp@e.com", "password": "employee-password"}).json()["token"]
    h = {"Authorization": f"Bearer {tok}"}
    assert client.get("/api/business", headers=h).status_code == 200
    assert client.patch("/api/business", json={"name": "hacked"}, headers=h).status_code == 403
    assert client.post("/api/knowledge/docs", json={"title": "t", "text": "x"}, headers=h).status_code == 403


def test_non_admin_cannot_access_admin(client, tenant):
    assert client.get("/api/admin/businesses", headers=tenant["h"]).status_code == 403
    assert client.get("/api/admin/audit", headers=tenant["h"]).status_code == 403


def test_admin_can(client, tenant):
    with SessionLocal() as db:
        db.add(User(email="root@e.com", password_hash=hash_password("admin-password-1"), role=Role.admin.value))
        db.commit()
    tok = client.post("/api/auth/login", json={"email": "root@e.com", "password": "admin-password-1"}).json()["token"]
    assert client.get("/api/admin/businesses", headers={"Authorization": f"Bearer {tok}"}).status_code == 200


def test_tenant_isolation_everywhere(client, tenant, day):
    other = make_tenant(client, "Other Co")
    doc = client.post("/api/knowledge/docs", json={"title": "secret", "text": "Our secret pricing code is PLATINUM-77."}, headers=tenant["h"]).json()["id"]
    assert client.delete(f"/api/knowledge/docs/{doc}", headers=other["h"]).status_code == 404
    assert client.post(f"/api/knowledge/docs/{doc}/reindex", headers=other["h"]).status_code == 404
    assert client.get("/api/knowledge/search", params={"q": "secret pricing code"}, headers=other["h"]).json() == []
    assert client.get("/api/knowledge/docs", headers=other["h"]).json() == []
    # other tenant cannot use our service or staff
    r = client.post("/api/appointments", json={"service_id": tenant["svc"], "staff_id": other["staff"], "start": f"{day}T10:00:00", "customer_name": "x", "customer_phone": "1"}, headers=other["h"])
    assert r.status_code == 404
    r = client.post("/api/appointments", json={"service_id": other["svc"], "staff_id": tenant["staff"], "start": f"{day}T10:00:00", "customer_name": "x", "customer_phone": "1"}, headers=other["h"])
    assert r.status_code == 409
    # agent of other tenant cannot surface our knowledge
    out = client.post("/api/agent/turn", json={"text": "what is the secret pricing code?"}, headers=other["h"]).json()
    assert "PLATINUM" not in out["reply"]
