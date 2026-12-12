# VOXORA — AI Voice Receptionist

**Every Call. Intelligently Handled.**

VOXORA is a multi-tenant AI voice and text receptionist SaaS built with FastAPI, PostgreSQL (`pgvector`), Redis, React 19 + TypeScript, Google Gemini, LiveKit, Deepgram, and Twilio Programmable Voice/SMS.

> **Verification Transparency:** All automated tests (184 total: 90 backend including isolated PostgreSQL/`pgvector`/Redis integration tests, 78 frontend unit/component tests, and 16 Playwright E2E tests), dependency audits (`npm audit` and `pip-audit`), and the local production Docker Compose + `pg_dump`/`pg_restore` smoke test pass. Live external provider acceptance (live Gemini API calls, physical microphone/speaker LiveKit audio, real Twilio SMS delivery, inbound PSTN calls, and live human warm transfers) remains **pending external credentials and approval**.

---

## Manually provision a platform administrator

For upgrades from the shared `users` table, see the [administrator migration and backup instructions](backend/ADMIN_MIGRATION.md).

Use the backend's Python environment and run the command from `backend/`, where the existing backend reads `.env`. Use the same `DATABASE_URL` as the deployed API and ensure its PostgreSQL migrations are current.

1. Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` in the backend environment. The example file leaves the password empty. Use a unique password of 10–128 characters from your password manager.
2. Run `python -m scripts.create_admin`. The command creates an account in `admins`. An existing administrator email is a no-op. A new administrator email that already belongs to a tenant account is rejected.
3. Remove the `ADMIN_PASSWORD` line or set it back to empty in your backend `.env`. If it was exported, also clear it from that shell (`Remove-Item Env:ADMIN_PASSWORD` in PowerShell or `unset ADMIN_PASSWORD` in a POSIX shell). Keep the password in your password manager. The backend `.env` is ignored by Git.
4. Open the landing page and select **Admin login** in the footer.

To rotate an existing platform administrator password, temporarily set the same `ADMIN_EMAIL` and the new `ADMIN_PASSWORD`, then run `python -m scripts.reset_admin_password`. The reset revokes all existing sessions for that administrator. Remove the provisioning password from the environment again after the command succeeds.

## Problem Statement

Small and mid-sized service businesses lose bookings and leads when calls go unanswered, rely on brittle IVR trees, or risk AI assistants hallucinating policies and double-booking staff. VOXORA provides a strictly tenant-isolated, tool-grounded AI receptionist that answers business-specific questions from verified knowledge documents, checks real staff schedules, books/reschedules/cancels appointments atomically, and warms-transfers callers to verified staff numbers when human help is requested.

---

## Implemented Features

- **Multi-Tenant Business Portal & RBAC**: Owner, employee, and read-only platform admin roles with strict tenant isolation (`404` on cross-tenant access).
- **Business Onboarding & Activation Gate**: Hours, holidays, timezone-aware scheduling (with DST gap/fold validation), services, staff, policies, Twilio SMS OTP phone verification, and readiness checks blocking activation until configured.
- **Gemini AI Intelligence & Tool Layer**: Server-side tool execution (`search_knowledge`, `check_availability`, `book_appointment`, `reschedule_appointment`, `cancel_appointment`, `take_message`, `escalate`) with strict Pydantic `extra="forbid"` schemas, bounded 429/503 retries, prompt-injection safeguards, and post-commit booking confirmation guards.
- **Semantic RAG with pgvector**: `.txt`, `.md`, `.csv`, `.pdf`, and `.docx` ingestion, byte-bounded chunking, versioned reindexing, `gemini-embedding-001` / `gemini-embedding-2` vectors, and tenant/profile-filtered PostgreSQL cosine similarity search.
- **Real-Time Browser & Telephone Voice Pipeline**: Microphone-only room-scoped LiveKit WebRTC tokens, Twilio signed webhooks with recording consent (`Gather` DTMF `1`), TLS/SRTP SIP bridge into LiveKit (`voxora-sip-*`), Deepgram Nova-3 STT, Deepgram Aura-2 TTS, Silero VAD interruption handling, and transactional `voice_turns` replay safety.
- **Human Warm Transfer & Escalation Queue**: Allowlisted E.164 destination enforcement (`HANDOFF_DESTINATIONS` + `HANDOFF_ALLOWED_PREFIXES`), private consultation dial with staff DTMF `1` acceptance before LiveKit participant move, hourly transfer limits, and tenant-scoped Leads & Escalations management.
- **Persistent Browser Sessions & Retention**: Same-origin HttpOnly rotating refresh/proof cookies (`refresh_sessions`, `refresh_receipts`) with reuse family revocation, `logout-all` token versioning, per-tenant transcript retention, owner transcript deletion, and scheduled cleanup (`app.voice_retention`).

---

## System Architecture

```mermaid
flowchart TB
    Browser["Browser SPA (React 19 + LiveKit WebRTC)"]
    Phone["PSTN Caller (Twilio Programmable Voice)"]
    Proxy["Caddy Reverse Proxy (:80 / :443)<br/>HTTPS · CSP · Security Headers · Blocks /api/internal/*"]
    FE["Frontend Container (Nginx Unprivileged)"]
    API["FastAPI Backend (:8000)<br/>Auth · Tenancy · Scheduling · RAG · Twilio Webhooks"]
    Worker["LiveKit Voice Worker (voice_agent)<br/>Silero VAD · Deepgram Nova-3 & Aura-2"]
    DB[("PostgreSQL 16 + pgvector 1.0")]
    Redis[("Redis 7 Rate Limiter")]
    Ext["External APIs<br/>Gemini · LiveKit Cloud · Deepgram · Twilio"]

    Browser -->|"HTTPS"| Proxy
    Browser <-->|"WSS / WebRTC"| Ext
    Phone <-->|"TLS/SRTP SIP + Webhooks"| Ext
    Ext -->|"Signed Webhooks"| Proxy
    Proxy --> FE
    Proxy -->|"/api/*, /health*"| API
    Worker <-->|"Private /api/internal/voice/*"| API
    Worker <-->|"LiveKit + Deepgram"| Ext
    API --> DB
    API --> Redis
```

---

## Technology Stack

- **Backend**: Python 3.12, FastAPI, SQLAlchemy 2, Alembic (`0001`–`0006_sessions_and_handoff`), Pydantic v2, `google-genai`, `pgvector`, `psycopg`, `redis`, `PyJWT`, `twilio`, `livekit-api`.
- **Voice Worker**: `livekit-agents` (`1.9.1`), `livekit-plugins-deepgram`, `livekit-plugins-silero`, `httpx`.
- **Frontend**: React 19, TypeScript (strict), Vite 8, Tailwind CSS v4, Radix UI, TanStack Query, React Hook Form, Zod, `livekit-client` (deferred bundle).
- **Infrastructure & QA**: PostgreSQL 16 + `pgvector`, Redis 7, Caddy 2, Nginx Unprivileged, Docker Compose, Pytest, Vitest, Playwright, `pip-audit`, `npm audit`.

---

## Security & Reliability Highlights

- **Password & Token Security**: `scrypt` password hashing with dummy-hash timing equalization on unknown emails, 5-attempt login lockout, HS256 JWTs (`iss`, `aud`, `jti`, `tv`, `sid`), and startup enforcement rejecting weak `JWT_SECRET` or `VOICE_WORKER_SECRET == JWT_SECRET`.
- **Browser Cookie & CSRF Defense**: `HttpOnly`, `SameSite=Strict`, `Secure` (in production) refresh and proof cookies scoped to `/api/auth`, `X-Voxora-Session` header + `Origin`/`Sec-Fetch-Site` validation, database-locked refresh rotation with reuse family revocation.
- **Rate Limiting & Edge Protection**: Redis Lua sliding-window rate limiting (with `local_strict` / `fail_closed` / `fail_open` policies) across auth, OTP, general API, and webhook tiers; `TRUSTED_PROXIES`-validated `X-Forwarded-For` parsing; Caddy edge blocks `/api/internal/*` and enforces CSP, HSTS, `X-Frame-Options: DENY`, and `nosniff`.
- **Concurrency & Double-Booking Prevention**: PostgreSQL `SELECT ... FOR UPDATE` staff locking, `slot_key` unique constraints, and `uq_appointments_no_overlap` `EXCLUDE` constraint; verified under 8-thread concurrent booking and concurrent reschedule races.
- **Toll Fraud & AI Safety**: Transfer destinations are strictly restricted to exact operator-allowlisted E.164 numbers and prefixes (never model-supplied); AI replies cannot fabricate appointment confirmations without database commit.

---

## Application Screenshots

Captured from the verified SQLite live-auth harness under [frontend/test-results/live](file:///c:/Users/S%20SHIVA/Downloads/Voxora/voice-receptionist/frontend/test-results/live):

| Workspace Surface | Screenshot |
|---|---|
| Business Dashboard | [dashboard-sqlite.png](file:///c:/Users/S%20SHIVA/Downloads/Voxora/voice-receptionist/frontend/test-results/live/dashboard-sqlite.png) |
| Receptionist Studio (Desktop) | [studio-sqlite.png](file:///c:/Users/S%20SHIVA/Downloads/Voxora/voice-receptionist/frontend/test-results/live/studio-sqlite.png) |
| Receptionist Studio (Dark Mobile) | [studio-mobile-dark-sqlite.png](file:///c:/Users/S%20SHIVA/Downloads/Voxora/voice-receptionist/frontend/test-results/live/studio-mobile-dark-sqlite.png) |
| Appointment Calendar | [calendar-sqlite.png](file:///c:/Users/S%20SHIVA/Downloads/Voxora/voice-receptionist/frontend/test-results/live/calendar-sqlite.png) |
| Knowledge Base | [knowledge-sqlite.png](file:///c:/Users/S%20SHIVA/Downloads/Voxora/voice-receptionist/frontend/test-results/live/knowledge-sqlite.png) |
| Call History & Transcript | [call-history-sqlite.png](file:///c:/Users/S%20SHIVA/Downloads/Voxora/voice-receptionist/frontend/test-results/live/call-history-sqlite.png) · [call-transcript-sqlite.png](file:///c:/Users/S%20SHIVA/Downloads/Voxora/voice-receptionist/frontend/test-results/live/call-transcript-sqlite.png) |

---

## Local Setup & Testing

### Windows CMD Quickstart
See [DEPLOYMENT.md](file:///c:/Users/S%20SHIVA/Downloads/Voxora/voice-receptionist/DEPLOYMENT.md) for complete local, Docker development (`docker-compose.yml`), and production Docker (`docker-compose.prod.yml`) commands.

```bat
:: 1. Isolated PostgreSQL + pgvector + Redis backend suite (90 tests)
cd /d "C:\Users\S SHIVA\Downloads\Voxora\voice-receptionist\backend"
venv\Scripts\python.exe -B scripts\verify_b1.py --regression

:: 2. Frontend verification (typecheck, lint, format, 78 unit tests, build, 16 Playwright E2E, audit)
cd /d "C:\Users\S SHIVA\Downloads\Voxora\voice-receptionist\frontend"
npm.cmd run typecheck && npm.cmd run lint && npm.cmd run format:check && npm.cmd run test:run && npm.cmd run build && set PLAYWRIGHT_BROWSERS_PATH=0 && npm.cmd run test:e2e -- --output test-results/regression && npm.cmd audit
```

### Verified Test Results (Milestone B4)

| Suite | Result | Notes |
|---|---|---|
| Backend Pytest (SQLite) | **84 passed, 6 skipped** | 6 Postgres/Redis integration tests skipped when run standalone |
| Backend Isolated PostgreSQL (`pgvector 1.0.0`) + Redis (`verify_b1.py --regression`) | **90 passed, 0 skipped** | Full `0001`–`0006` migrations, vector search, session rotation, handoff, retention, Redis rate limiting |
| Frontend TypeScript, ESLint, Prettier, Build | **Passed** | Zero errors or warnings |
| Frontend Unit & Component (Vitest) | **78 passed** | 8 test files |
| Frontend E2E (Playwright Chromium Desktop + Mobile) | **16 passed** | Responsive layouts, theme persistence, route guards, session reload |
| Dependency Audits (`npm audit`, `pip-audit`) | **0 vulnerabilities** | Audited frontend npm lockfile and backend + worker Python requirements |
| Production Docker Compose Smoke Test | **Passed** | `db`, `redis`, `migrate`, `api`, `frontend`, `retention`, `proxy`, plus `pg_dump`/`pg_restore` |

---

## Documentation Index

- [DEPLOYMENT.md](file:///c:/Users/S%20SHIVA/Downloads/Voxora/voice-receptionist/DEPLOYMENT.md) — Architecture, environment checklist, Windows CMD & Docker production deployment, TLS/CSP, backups, and troubleshooting.
- [backend/B1.md](file:///c:/Users/S%20SHIVA/Downloads/Voxora/voice-receptionist/backend/B1.md) — Semantic knowledge (`pgvector`) and Gemini verification runbook.
- [backend/B2.md](file:///c:/Users/S%20SHIVA/Downloads/Voxora/voice-receptionist/backend/B2.md) — LiveKit, Deepgram, and Twilio SIP voice runbook.
- [backend/B3.md](file:///c:/Users/S%20SHIVA/Downloads/Voxora/voice-receptionist/backend/B3.md) — Human warm transfer, persistent browser sessions, monitoring, and retention.
- [backend/B4.md](file:///c:/Users/S%20SHIVA/Downloads/Voxora/voice-receptionist/backend/B4.md) — Final production readiness report, release matrix, and consolidated live approval request.
- [frontend/README.md](file:///c:/Users/S%20SHIVA/Downloads/Voxora/voice-receptionist/frontend/README.md) — Frontend architecture and verification guide.

---

## Known Limitations & Live Verification Status

- **Pending Live Provider Acceptance**: Live Gemini API scenarios, real browser WebRTC microphone/speaker audio via LiveKit + Deepgram, real Twilio SMS delivery, inbound Twilio SIP PSTN calls, and live human warm transfers have **not** been executed because live provider credentials and public HTTPS/SIP trunk provisioning are not configured locally.
- **Out of Scope**: Billing, subscriptions, and monetization are intentionally excluded.
