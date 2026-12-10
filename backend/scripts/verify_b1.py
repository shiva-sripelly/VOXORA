"""Run B1 against disposable PostgreSQL and optionally the configured Gemini APIs."""
import argparse
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import time
from datetime import UTC, datetime, timedelta
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
IMAGE = "pgvector/pgvector@sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30"
HOST = "127.0.0.1"
PORT = 55439
DATABASE = "voxora_b1"
USER = "voxora_fixture"


def require(condition, stage):
    if not condition:
        raise AssertionError(stage)


def verify(url, admin_url, args):
    import httpx
    from alembic import command
    from alembic.config import Config
    from fastapi.testclient import TestClient
    from sqlalchemy import text

    from app.config import settings
    from app.db import engine
    from app.main import app
    from app.services import agent, knowledge, llm
    from app.services.embeddings import EmbeddingError, GeminiEmbeddingProvider, embedding_profile

    require(engine.url.render_as_string(hide_password=False) == url, "unexpected effective database URL")
    for attempt in range(45):
        try:
            with engine.connect() as connection:
                identity = connection.execute(text("select current_database(), current_user")).one()
            break
        except Exception:
            if attempt == 44:
                raise AssertionError("isolated PostgreSQL did not become ready") from None
            time.sleep(1)
    require(identity == (DATABASE, USER), "unexpected database identity")
    migration = Config("alembic.ini")
    migration.set_main_option("sqlalchemy.url", url)
    command.upgrade(migration, "0003_call_session_state")

    failed = []

    def check(label, function):
        try:
            value = function()
        except Exception as exc:
            failed.append(label)
            message = f" ({exc})" if isinstance(exc, AssertionError) else f" ({type(exc).__name__})"
            print(f"FAIL {label}{message}", flush=True)
            return None
        print(f"PASS {label}", flush=True)
        return value

    counts = {"generation": 0, "embedding": 0}

    def count(kind, request):
        if request.url.host != "generativelanguage.googleapis.com":
            raise RuntimeError("Unexpected provider host")
        budget = args.generation_budget if kind == "generation" else args.embedding_budget
        if counts[kind] >= budget:
            raise RuntimeError("Approved verification budget exhausted")
        counts[kind] += 1

    class EmbeddingTransport(httpx.HTTPTransport):
        def handle_request(self, request):
            count("embedding", request)
            return super().handle_request(request)

    original_client = llm.genai.Client

    def generation_status(response):
        if response.status_code >= 400:
            print(f"Gemini generation HTTP {response.status_code}", flush=True)

    def counted_client(**kwargs):
        kwargs["http_options"].client_args = {"event_hooks": {
            "request": [lambda req: count("generation", req)], "response": [generation_status],
        }}
        return original_client(**kwargs)

    def run_regression():
        redis = subprocess.run([
            "docker", "run", "--pull", "never", "--rm", "-d", "--name", f"voxora-b1-redis-{secrets.token_hex(5)}",
            "-p", f"{HOST}::6379", "--tmpfs", "/data", "redis:7-alpine",
            "redis-server", "--save", "", "--appendonly", "no",
        ], capture_output=True, text=True)
        require(redis.returncode == 0, "isolated Redis could not start")
        redis_container = redis.stdout.strip()
        try:
            redis_address = subprocess.check_output(
                ["docker", "port", redis_container, "6379/tcp"], text=True,
            ).strip()
            redis_host, _, redis_port = redis_address.rpartition(":")
            require(redis_host == HOST and redis_port.isdecimal(), "unexpected isolated Redis binding")
            result = subprocess.run(
                [sys.executable, "-B", "-m", "pytest", "-q", "-p", "no:cacheprovider"],
                env={**os.environ, "TEST_POSTGRES_ADMIN_URL": admin_url,
                     "TEST_REDIS_URL": f"redis://{redis_address}/0"},
            )
            require(result.returncode == 0, "backend regression had failures")
        finally:
            subprocess.run(["docker", "stop", redis_container], check=True, capture_output=True)

    try:
        with TestClient(app) as client:
            def call(method, path, status=200, headers=None, **kwargs):
                response = client.request(method, "/api" + path, headers=headers, **kwargs)
                require(response.status_code == status, f"{method} {path} returned HTTP {response.status_code}")
                return response.json() if response.content else None

            def register(name, email):
                body = call("POST", "/auth/register", 201, json={
                    "email": email, "password": secrets.token_urlsafe(24),
                    "business_name": name, "timezone": "UTC",
                })
                return {"Authorization": "Bearer " + body["token"]}

            owner = register("B1 Fixture Studio", "b1-owner@example.com")
            other = register("B1 Other Studio", "b1-other@example.com")
            call("PATCH", "/business", headers=owner, json={
                "hours": {day: ["09:00", "17:00"] for day in ("mon", "tue", "wed", "thu", "fri", "sat", "sun")},
                "greeting": "Welcome to the B1 Fixture Studio.",
            })
            service = {"name": "Fixture consultation", "duration_min": 30, "price_cents": 6500}
            service_id = call("POST", "/business/services", 201, headers=owner, json=service)["id"]
            staff_id = call("POST", "/business/staff", 201, headers=owner, json={"name": "Fixture Staff"})["id"]
            policy = {"title": "Raincheck policy", "text": "A Raincheck voucher remains valid for fourteen days after issue. Apply it to your next visit."}
            business_id = call("GET", "/business", headers=owner)["id"]
            with engine.begin() as connection:
                document = connection.scalar(text(
                    "INSERT INTO knowledge_docs (business_id, title, source, version) "
                    "VALUES (:tenant, :title, 'manual', 1) RETURNING id"
                ), {"tenant": business_id, "title": policy["title"]})
                connection.execute(text(
                    "INSERT INTO knowledge_chunks (business_id, doc_id, text, embedding) "
                    "VALUES (:tenant, :document, :content, CAST(:embedding AS json))"
                ), {"tenant": business_id, "document": document, "content": policy["text"],
                    "embedding": json.dumps(knowledge.embed(policy["text"]))})
            command.upgrade(migration, "head")
            settings.knowledge_retrieval_mode = "semantic"

            def migration_check():
                with engine.connect() as connection:
                    version = connection.scalar(text("select extversion from pg_extension where extname='vector'"))
                    print(f"PostgreSQL pgvector extension {version}", flush=True)
                    require(version, "missing vector extension")
                docs = call("GET", "/knowledge/docs", headers=owner)
                require(docs[0]["id"] == document and docs[0]["index_status"] == "needs_reindex", "legacy index state")
                require(call("GET", "/knowledge/search", headers=owner, params={"q": "Raincheck"}) == [], "legacy chunks in semantic search")

            check("migrate existing lexical data to pgvector", migration_check)

            class FixtureProvider:
                profile = embedding_profile(settings)

                def embed_documents(self, texts, *, title):
                    return [[1.0, *([0.0] * (self.profile.dimensions - 1))] for _ in texts]

                def embed_query(self, query):
                    return self.embed_documents([query], title="")[0]

            def semantic_check():
                call("POST", f"/knowledge/docs/{document}/reindex", headers=owner)
                other_doc = call("POST", "/knowledge/docs", 201, headers=other, json=policy)["id"]
                require(other_doc != document, "fixture identities")
                require(call("GET", "/knowledge/docs", headers=owner)[0]["index_status"] == "ready", "reindex status")
                with engine.connect() as connection:
                    dims = connection.execute(text("select distinct vector_dims(semantic_embedding) from knowledge_chunks")).scalars().all()
                require(dims == [settings.embedding_dimensions], "persisted vector dimension")
                for headers, expected in ((owner, document), (other, other_doc)):
                    hits = call("GET", "/knowledge/search", headers=headers, params={"q": "How long can I use my credit?"})
                    require({hit["document_id"] for hit in hits} == {expected}, "semantic tenant results")
                call("DELETE", f"/knowledge/docs/{other_doc}", 204, headers=other)
                require(call("GET", "/knowledge/search", headers=other, params={"q": "Raincheck"}) == [], "deleted document searchable")

            with patch.object(knowledge, "build_embedding_provider", return_value=FixtureProvider()):
                check("PostgreSQL vector rank, dimensions, owner isolation, and delete with deterministic vectors", semantic_check)

            if args.gemini:
                require(settings.llm_provider.lower() == "gemini", "configured generation provider is not Gemini")
                provider = llm.build_llm_provider(settings)
                require(bool(provider.api_key), "Gemini generation credentials are unavailable")
                profile = embedding_profile(settings)
                print(f"Gemini models: generation={provider.model_name}, embedding={profile.model} ({profile.dimensions} dimensions)", flush=True)
                patch_embeddings = patch.object(knowledge, "build_embedding_provider",
                    side_effect=lambda config: GeminiEmbeddingProvider(config, transport=EmbeddingTransport(retries=0)))
                with patch_embeddings, patch.object(llm.genai, "Client", side_effect=counted_client):
                    def live_embedding():
                        call("POST", f"/knowledge/docs/{document}/reindex", headers=owner)
                        response = call("GET", "/knowledge/search", headers=owner, params={"q": "How long is my Raincheck voucher usable?"})
                        require(response and response[0]["document_id"] == document, "live embedding did not rank the fixture")
                        require(call("GET", "/knowledge/search", headers=other, params={"q": "Raincheck voucher"}) == [], "tenant leakage")

                    if args.focus in (None, "policy"):
                        check("actual Gemini embeddings through PostgreSQL semantic retrieval", live_embedding)
                    elif args.focus == "remaining":
                        check("refresh real embeddings for policy retry",
                              lambda: call("POST", f"/knowledge/docs/{document}/reindex", headers=owner))
                    started = call("POST", "/agent/calls", 201, headers=owner)
                    call_id = started["call_id"]
                    check("configured initial greeting", lambda: require(started["greeting"] == "Welcome to the B1 Fixture Studio.", "incorrect greeting"))

                    next_turn = 0.0

                    def live_turn(prompt, *, action=None, accept=None):
                        nonlocal next_turn
                        time.sleep(max(0, next_turn - time.monotonic()))
                        data = call("POST", "/agent/turn", headers=owner, json={"call_id": call_id, "text": prompt})
                        next_turn = time.monotonic() + args.turn_interval
                        require(data["engine"] == "llm" and data.get("provider") == "gemini" and data.get("fallback") is False,
                                f"Gemini unavailable ({data.get('fallback_reason')})")
                        if action:
                            require(data["action"] == action, f"unexpected tool ({data['action']})")
                        if accept:
                            require(accept(data), "result did not match fixture")
                        return data

                    def policy_answer(data):
                        return bool(data.get("sources")) and any(word in data["reply"].lower() for word in ("14", "fourteen"))

                    if args.focus in (None, "policy", "remaining"):
                        check("Gemini business policy and grounded source", lambda: live_turn("How long does my Raincheck voucher stay valid?", action="search_knowledge", accept=policy_answer))
                    if args.focus == "policy":
                        return int(bool(failed))
                    if not args.focus:
                        check("Gemini multi-turn reference", lambda: live_turn("Can I apply that voucher to my next visit?", accept=lambda d: "next" in d["reply"].lower()))
                        check("Gemini service offering and price", lambda: live_turn("Do you offer a Fixture consultation and what does it cost?", accept=lambda d: "65" in d["reply"]))
                    day = (datetime.now(UTC).date() + timedelta(days=3)).isoformat()
                    if not args.focus:
                        check("Gemini appointment availability", lambda: live_turn(f"What time slots are open for Fixture consultation on {day}?", action="check_availability"))

                    def appointment_row(status, hour=None, number=None):
                        sql = ("SELECT id, EXTRACT(HOUR FROM start_utc AT TIME ZONE 'UTC') FROM appointments "
                               "WHERE status = :status AND (:number = 0 OR id = :number)")
                        with engine.connect() as connection:
                            row = connection.execute(text(sql), {"status": status, "number": number or 0}).one()
                        require(hour is None or row[1] == hour, "appointment did not change as expected")
                        return row[0]

                    def book():
                        data = live_turn(f"Please book Fixture consultation at 10:00 UTC on {day} for Synthetic Caller, +12025550123.", action="book_appointment")
                        number = appointment_row("booked", 10)
                        require(f"Appointment #{number} is booked" in data["reply"], "missing backend confirmation")
                        return number

                    if args.focus in ("appointments", "remaining"):
                        number = call("POST", "/appointments", 201, headers=owner, json={
                            "service_id": service_id, "staff_id": staff_id, "start": f"{day}T10:00:00+00:00",
                            "customer_name": "Synthetic Caller", "customer_phone": "+12025550123",
                        })["id"]
                    else:
                        number = check("Gemini booking with persisted confirmation", book)
                    if number:
                        def reschedule():
                            data = live_turn(f"Reschedule appointment #{number} to 11:00 UTC on {day}.", action="reschedule_appointment")
                            replacement = appointment_row("booked", 11)
                            require(f"Appointment #{replacement} is rescheduled" in data["reply"], "missing reschedule confirmation")
                            return replacement

                        def cancel():
                            active = replacement or number
                            live_turn(f"Cancel appointment #{active}.", action="cancel_appointment")
                            appointment_row("cancelled", number=active)

                        replacement = check("Gemini rescheduling", reschedule)
                        check("Gemini cancellation", cancel)
                    else:
                        failed.append("reschedule and cancel depend on a booked fixture")
                    if args.focus == "appointments":
                        return int(bool(failed))
                    if not args.focus:
                        check("Gemini unknown business detail", lambda: live_turn("Do you provide on-site reptile boarding?", accept=lambda d: not d.get("sources") and ("verify" in d["reply"].lower() or "don't" in d["reply"].lower())))
                    def escalation():
                        live_turn("I want to speak with a member of your team. Please flag this for a callback.", action="escalate",
                                  accept=lambda d: "transfer you now" not in d["reply"].lower())
                        with engine.connect() as connection:
                            require(connection.scalar(text("SELECT count(*) FROM escalations WHERE call_id = :call"), {"call": call_id}) == 1,
                                    "escalation record missing")

                    check("Gemini escalation recorded", escalation)

                    def failed_booking():
                        data = live_turn(f"Book Fixture consultation at 02:00 UTC on {day} for Synthetic Caller, +12025550123.")
                        require(" is booked " not in data["reply"].lower(), "closed-hours appointment was reported as booked")
                        with engine.connect() as connection:
                            require(connection.scalar(text("SELECT count(*) FROM appointments WHERE EXTRACT(HOUR FROM start_utc AT TIME ZONE 'UTC') = 2")) == 0,
                                    "closed-hours appointment exists")

                    check("Gemini unavailable slot produces no confirmation", failed_booking)
                    if args.focus == "remaining":
                        return int(bool(failed))

                    def persisted():
                        detail = call("GET", f"/calls/{call_id}", headers=owner)
                        require(len(detail["transcript"]) >= 12, "conversation turns missing")
                        call("GET", f"/calls/{call_id}", 404, headers=other)
                        call("POST", "/agent/turn", 404, headers=other, json={"call_id": call_id, "text": "Hello"})

                    check("persisted multi-turn conversation and cross-account denial", persisted)
                    with patch.object(agent, "build_llm_provider", side_effect=llm.LLMUnavailableError("synthetic outage")):
                        check("simulated generation outage stays visible", lambda: require(call("POST", "/agent/turn", headers=owner, json={"call_id": call_id, "text": "Hello"})["engine"] == "degraded", "expected degraded response"))
                    with patch.object(knowledge, "build_embedding_provider", side_effect=EmbeddingError("synthetic outage")):
                        check("simulated embedding outage returns safe 503", lambda: call("GET", "/knowledge/search", 503, headers=owner, params={"q": "Raincheck"}))
        if args.regression:
            check("backend regression with disposable PostgreSQL tests", run_regression)
    finally:
        print(f"Gemini HTTP requests used: generation={counts['generation']}, embedding={counts['embedding']}", flush=True)
        engine.dispose()
    return int(bool(failed))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--gemini", action="store_true")
    parser.add_argument("--regression", action="store_true")
    parser.add_argument("--focus", choices=("policy", "appointments", "remaining"), help="Recheck a subset of live scenarios")
    parser.add_argument("--generation-budget", type=int, default=40, choices=range(41), metavar="0–40")
    parser.add_argument("--embedding-budget", type=int, default=10, choices=range(11), metavar="0–10")
    parser.add_argument("--turn-interval", type=float, default=16, metavar="SECONDS")
    args = parser.parse_args()
    os.chdir(ROOT)
    sys.path.insert(0, str(ROOT))
    password = secrets.token_urlsafe(30)
    endpoint = f"{USER}:{password}@{HOST}:{PORT}"
    url = f"postgresql+psycopg://{endpoint}/{DATABASE}"
    env = dict(os.environ, POSTGRES_PASSWORD=password)
    process = subprocess.run([
        "docker", "run", "--rm", "-d", "--name", f"voxora-b1-{secrets.token_hex(5)}",
        "-p", f"{HOST}:{PORT}:5432", "--tmpfs", "/var/lib/postgresql/data",
        "-e", f"POSTGRES_USER={USER}", "-e", f"POSTGRES_DB={DATABASE}",
        "-e", "POSTGRES_PASSWORD", IMAGE,
    ], env=env, capture_output=True, text=True)
    if process.returncode:
        print(f"Disposable PostgreSQL container could not bind to {HOST}:{PORT} or start.", file=sys.stderr)
        return 1
    container = process.stdout.strip()
    try:
        os.environ.update(
            DATABASE_URL=url, JWT_SECRET=secrets.token_urlsafe(48), APP_ENV="development",
            AUTO_CREATE_TABLES="false", REDIS_URL="", AUTH_RATE_LIMIT_FAIL_CLOSED="false",
            TWILIO_ACCOUNT_SID="", TWILIO_AUTH_TOKEN="", TWILIO_FROM_NUMBER="",
            KNOWLEDGE_RETRIEVAL_MODE="lexical", LLM_FALLBACK_TO_RULES="false",
            LLM_MAX_RETRIES="1" if args.focus else "0", EMBEDDING_MAX_RETRIES="0",
            GOOGLE_GENAI_USE_VERTEXAI="false",
        )
        return verify(url, f"postgresql://{endpoint}/postgres", args)
    except Exception as exc:
        reason = str(exc) if isinstance(exc, AssertionError) else type(exc).__name__
        print(f"Verification stopped: {reason}", file=sys.stderr)
        return 1
    finally:
        subprocess.run(["docker", "stop", container], check=True, capture_output=True)


if __name__ == "__main__":
    sys.exit(main())
