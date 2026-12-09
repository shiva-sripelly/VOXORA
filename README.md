# AI Voice Receptionist — backend core (v0.1)

This is a **tested vertical slice**, not the full platform in the brief. It was built in a single session; the
React frontend, live voice pipeline, and most integrations are **not** built. Nothing below is claimed beyond what is stated.

## Run
```
cd backend && pip install -r requirements.txt && python -m pytest -q     # 30 tests
uvicorn app.main:app --reload                                            # SQLite dev DB, docs at /docs
# or: cp .env.example .env && docker compose up --build                  # Postgres (compose file NOT executed here)
```

## Implementation matrix
| Area | Status |
|---|---|
| Auth: register/login, scrypt hashing, JWT, lockout, session revocation, RBAC (owner/employee/admin) | **Implemented and tested** |
| Multi-tenancy (business_id on every table; cross-tenant access returns 404) incl. KB, appointments, agent | **Implemented and tested** (SQLite) |
| Business profile, hours, holidays, timezone, services, staff, activation gate (blocks activation with missing info) | **Implemented and tested** |
| Appointments: availability, book/cancel/reschedule, hours/holiday/past/grid validation, timezone, double-booking prevention incl. 8-thread race | **Implemented and tested on SQLite.** Postgres row-lock path (`FOR UPDATE`) is written but **not tested** |
| Knowledge base: txt/md/csv/pdf/docx ingest, chunking, versioned reindex, delete, tenant-filtered search | **Implemented and tested.** Embeddings are a **local lexical hashing vector, not neural/pgvector** — replace for real semantic recall |
| Agent tool layer: grounded answers, "can't verify" + gap logging, multi-turn booking, cancel, human escalation, injection tests | **Implemented and tested with `RuleBrain` — a deterministic MOCK, not an LLM.** LLM brain interface exists; no LLM provider implemented |
| Twilio webhook: signature verification, idempotent on CallSid | **Implemented and tested** (unit-level; never run against real Twilio) |
| Analytics summary, knowledge gaps, admin list/audit log, rate limiting (in-memory) | **Implemented and tested** (basic) |
| Voice worker (LiveKit/Deepgram/ElevenLabs) | **Skeleton only, never run**; requires credentials and real-world validation |
| Call transfer (SIP), real escalation to staff | **Not implemented** (escalations are logged; agent says "callback" when no staff available) |
| Alembic migrations | **Not implemented** (tables created via `create_all`); dependency listed |
| Email/SMS, reminders, retries, Google/Outlook calendar, CRM, webhooks mgmt | **Not implemented** |
| Email verification, password reset | **Not implemented** |
| React/TypeScript frontend (all 20 screens), WebSockets, live monitoring | **Not implemented** |
| Autopilot (auto config, sample Q&A, knowledge tests), eval framework, multilingual, sentiment, billing/usage | **Not implemented** (activation readiness check is the only partial piece) |
| CI/CD, monitoring/tracing, backups, retention enforcement, recording consent flow | **Not implemented** (retention/consent are only schema fields) |
| Docker / Compose | **Written, not built or run** |

## Test report
See `TEST_REPORT.txt` (output of `pytest` in this build environment). Frontend, voice, Postgres, and Docker were not tested.

## Known limitations
- Rate limiter is per-process memory; use Redis behind multiple instances.
- Availability scans all of a staff member's bookings per slot (fine for demos, needs an indexed range query at scale).
- Default JWT secret must be overridden; no refresh tokens; no email verification.
- Agent date/time parsing is simple (ISO dates, "today/tomorrow", HH:MM / 3pm).
"# VOXORA" 


## Development

This project is actively maintained and improved through regular development.

Contributions, bug fixes, and suggestions are welcome.



docs/pair-extraordinaire
## API Configuration

VOXORA uses the Gemini API for AI-powered voice interactions.

Configure your Gemini API key in the backend environment file:

```env
GEMINI_API_KEY=your_gemini_api_key

## Development Contributions

Contributions to VOXORA are welcome. Please open a pull request with a clear description of the changes and relevant testing details.


## Contribution Workflow

1. Fork the repository or create a feature branch.
2. Keep changes focused and include relevant tests.
3. Open a pull request describing the implementation and validation performed.
4. Clearly document any limitations or features that require external credentials.

## Development Contributions

Contributions to VOXORA are welcome. Please open a pull request with a clear description of the changes and relevant testing details.
main
