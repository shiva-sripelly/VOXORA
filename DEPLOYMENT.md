# VOXORA Deployment and Operations Guide

This guide covers local execution, Docker development, and production deployment for **VOXORA — AI Voice Receptionist**. It does not assume a specific cloud hosting provider; any Linux host or container orchestrator running Docker Engine / Docker Compose with public HTTPS ingress and outbound network access to external AI and telephony providers can run this stack.

---

## 1. System Architecture

```mermaid
flowchart LR
    Caller["Browser (WebRTC) / PSTN Caller (Twilio)"]
    Edge["Caddy Reverse Proxy (:80 / :443)<br/>HTTPS, CSP, Security Headers<br/>Blocks /api/internal/*"]
    FE["Frontend (Nginx Unprivileged :8080)<br/>React 19 + Vite Static SPA"]
    API["FastAPI Backend (:8000)<br/>Auth, Tenancy, Scheduling, RAG, Webhooks"]
    Worker["LiveKit Voice Worker (:8081 health)<br/>Silero VAD + Deepgram STT/TTS"]
    Retention["Retention Scheduler<br/>python -m app.voice_retention --apply"]
    DB[("PostgreSQL 16 + pgvector 1.0<br/>(Internal network only)")]
    Redis[("Redis 7<br/>(Internal network only)")]
    Ext["External Services<br/>Gemini API · LiveKit Cloud · Deepgram · Twilio"]

    Caller -->|"HTTPS / WSS"| Edge
    Edge -->|"SPA static"| FE
    Edge -->|"/api/*, /health*"| API
    Worker <-->|"Private /api/internal/voice/*"| API
    API --> DB
    API --> Redis
    Retention --> DB
    API -->|"HTTPS"| Ext
    Worker <-->|"WSS / WebRTC / SIP"| Ext
```

### Network & Trust Boundaries
- **`edge` / `egress` network**: Only the reverse proxy (`proxy`) publishes ports `80` and `443`. It blocks `/api/internal/*` at the edge (`404`), proxies `/api/*`, `/health`, and `/health/ready` to `api:8000`, and forwards all other routes to `frontend:8080`.
- **`internal` network (`internal: true`)**: Hosts `db` (PostgreSQL + pgvector) and `redis`. Neither service binds host ports or has internet egress.
- **Worker-to-API channel**: `voice_worker` communicates with `api` using `VOICE_WORKER_SECRET` (at least 32 random bytes, distinct from `JWT_SECRET`). In single-host Compose (`docker-compose.prod.yml`), `VOXORA_VOICE_API_URL=http://api:8000` with `VOICE_ALLOW_PRIVATE_HTTP=true` restricts plaintext internal calls to single-label Docker service hostnames; across separate hosts, `VOXORA_VOICE_API_URL` must use `https://`.

---

## 2. Required External Services

| Service | Purpose | Required When |
|---|---|---|
| **Google Gemini API** | Receptionist LLM reasoning (`gemini-2.5-flash` or configured model) and semantic embeddings (`gemini-embedding-001` / `gemini-embedding-2`) | Always for live AI turns and `KNOWLEDGE_RETRIEVAL_MODE=semantic` |
| **LiveKit Cloud** | WebRTC browser audio rooms, SIP inbound trunk, SIP outbound warm-transfer trunk, agent dispatch | Browser voice (`voice_worker` + `/api/voice/sessions`) and PSTN SIP calls |
| **Deepgram** | Streaming speech recognition (`nova-3`) and speech synthesis (`aura-2-*`) | Browser voice and PSTN SIP calls |
| **Twilio** | Programmable Voice inbound webhooks, STIR/SHAKEN attestation, and SMS OTP delivery | Business phone OTP verification and PSTN telephone calls |
| **Public HTTPS Domain** | TLS termination, Secure `__Host-` / `SameSite=Strict` cookies, and Twilio canonical webhook signature verification | Production browser auth and Twilio webhooks |

---

## 3. Environment Variable Checklist

Copy `.env.example` to `backend/.env` (never commit real secrets). Replace all placeholder values before production startup.

| Variable | Purpose | Production Requirement |
|---|---|---|
| `APP_ENV` | Runtime mode | Must be `production` |
| `AUTO_CREATE_TABLES` | Dev-only SQLite auto-DDL | Must be `false` (ignored in `production`) |
| `JWT_SECRET` | HS256 signing & HMAC key | Strong random secret (`>= 32` bytes, `>= 6` unique chars, never sample/default) |
| `JWT_ISSUER` / `JWT_AUDIENCE` | JWT `iss` / `aud` claims | e.g. `voxora-api` / `voxora-clients` |
| `DATABASE_URL` | SQLAlchemy Postgres URL | `postgresql+psycopg://<user>:<pass>@<host>:5432/<db>` |
| `DB_PASSWORD` | Postgres container password | Strong random password for `docker-compose.prod.yml` |
| `REDIS_URL` | Redis rate-limiter URL | `redis://redis:6379/0` |
| `TRUSTED_PROXIES` | CIDRs allowed for `X-Forwarded-For` | Proxy/Docker subnet CIDRs (e.g. `10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,127.0.0.1`) |
| `SESSION_PUBLIC_ORIGIN` | Exact browser origin for cookies/CSRF | `https://your-domain.example` (must be `https://` in `production`) |
| `SESSION_ACCESS_MINUTES` | Browser access token TTL | `1`–`15` (default `10`) |
| `SESSION_LIFETIME_DAYS` | Refresh family lifetime | `1`–`90` (default `14`) |
| `SESSION_ROTATION_GRACE_SECONDS` | Concurrent refresh grace window | `2`–`30` (default `12`) |
| `PUBLIC_BASE_URL` | Canonical public URL for Twilio signatures | `https://your-domain.example` (no trailing slash) |
| `LLM_PROVIDER` | Primary LLM adapter | `gemini` (also supports `openai`, `anthropic`) |
| `GEMINI_API_KEY` | Gemini API credential | Required for live generation (and embeddings if `EMBEDDING_API_KEY` unset) |
| `GEMINI_MODEL` | Gemini model ID | `gemini-2.5-flash` |
| `LLM_FALLBACK_TO_RULES` | Deterministic fallback toggle | `false` in production |
| `KNOWLEDGE_RETRIEVAL_MODE` | Search mode | `semantic` (with pgvector) or `lexical` |
| `EMBEDDING_PROVIDER` / `EMBEDDING_MODEL` / `EMBEDDING_DIMENSIONS` | Semantic profile | `gemini` / `gemini-embedding-001` (or `gemini-embedding-2`) / `768` (`1536`, `3072`) |
| `EMBEDDING_API_KEY` | Optional separate embedding key | Defaults to `GEMINI_API_KEY` if unset |
| `LIVEKIT_URL` / `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` | LiveKit Cloud project credentials | `wss://...` URL and project API key/secret |
| `DEEPGRAM_API_KEY` | Deepgram STT/TTS credential | Required by `voice_worker` |
| `VOICE_WORKER_SECRET` | Shared HMAC/bearer secret (`api` ↔ `voice_worker`) | `>= 32` random bytes, must differ from `JWT_SECRET` |
| `VOXORA_VOICE_API_URL` | FastAPI base URL seen by worker | `https://...` or internal `http://api:8000` with `VOICE_ALLOW_PRIVATE_HTTP=true` |
| `VOICE_ALLOW_PRIVATE_HTTP` | Allow internal single-label HTTP in Docker | `true` only inside private Compose network; `false` otherwise |
| `VOICE_SESSION_SECONDS` | Max voice call duration | `60`–`1800` (default `300`) |
| `VOICE_LANGUAGE` / `VOICE_TTS_MODEL` | Deepgram Nova-3 / Aura-2 voice | `en-US` / `aura-2-asteria-en` |
| `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` / `TWILIO_FROM_NUMBER` | Twilio SMS OTP & webhook auth | Required for phone verification and PSTN webhooks |
| `VOICE_SIP_HOST` / `VOICE_SIP_USERNAME` / `VOICE_SIP_PASSWORD` / `VOICE_SIP_TRUNK_ID` | LiveKit inbound SIP trunk | Required for PSTN inbound calls |
| `VOICE_INBOUND_NUMBERS` | JSON map `{"+1...": <business_id>}` | Maps provisioned Twilio E.164 numbers to tenant IDs |
| `HANDOFF_TRUNK_ID` | LiveKit outbound SIP trunk ID | Required for human warm transfer |
| `HANDOFF_DESTINATIONS` | JSON map `{"<biz_id>": ["+1..."]}` | Exact operator-authorized transfer destinations |
| `HANDOFF_ALLOWED_PREFIXES` | JSON list `["+1..."]` | Allowed E.164 geographic prefixes |
| `HANDOFF_RING_SECONDS` / `HANDOFF_HOURLY_LIMIT` | Transfer limits | `5`–`45` (default `20`) / `1`–`30` (default `6`) |
| `CALL_METADATA_RETENTION_DAYS` | Retention purge age | `1`–`3650` (default `365`) |
| `SITE_ADDRESS` | Caddy listen address / domain | `:80` (local) or `your-domain.example` (HTTPS) |
| `CSP_CONNECT_EXTRA` | Extra `connect-src` origins | Pin to `wss://<livekit-host> https://<livekit-host>` in production |
| `RETENTION_INTERVAL_SECONDS` | Retention scheduler sleep interval | `86400` (24 hours) |

---

## 4. Exact Windows CMD Local Startup Commands

Open separate Windows CMD terminals from `C:\Users\S SHIVA\Downloads\Voxora\voice-receptionist`:

### Terminal 1 — Backend API (SQLite local isolation)
```bat
cd /d "C:\Users\S SHIVA\Downloads\Voxora\voice-receptionist\backend"
set "APP_ENV=development"
set "DATABASE_URL=sqlite:///./voxora-local.db"
set "AUTO_CREATE_TABLES=false"
set "SESSION_PUBLIC_ORIGIN=http://127.0.0.1:5178"
venv\Scripts\python.exe -m alembic upgrade head
venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8012 --no-access-log
```

### Terminal 2 — LiveKit Voice Worker (requires LiveKit & Deepgram keys in environment)
```bat
cd /d "C:\Users\S SHIVA\Downloads\Voxora\voice-receptionist"
set "VOXORA_VOICE_API_URL=http://127.0.0.1:8012"
set "VOICE_WORKER_SECRET=<your-32-plus-byte-secret>"
set "LIVEKIT_URL=wss://<your-project>.livekit.cloud"
set "LIVEKIT_API_KEY=<your-livekit-key>"
set "LIVEKIT_API_SECRET=<your-livekit-secret>"
set "DEEPGRAM_API_KEY=<your-deepgram-key>"
backend\venv\Scripts\python.exe voice_agent\agent.py download-files
backend\venv\Scripts\python.exe voice_agent\agent.py start
```

### Terminal 3 — React Frontend Dev Server
```bat
cd /d "C:\Users\S SHIVA\Downloads\Voxora\voice-receptionist\frontend"
set "API_PROXY_TARGET=http://127.0.0.1:8012"
npm.cmd ci
npm.cmd run dev -- --host 127.0.0.1 --port 5178
```

---

## 5. Docker Development & Production Commands

### Docker Development (`docker-compose.yml`)
Preserves the existing `pgdata` volume and runs Postgres 16, Redis 7, and FastAPI on port `8000`:
```bat
cd /d "C:\Users\S SHIVA\Downloads\Voxora\voice-receptionist"
docker compose up --build
```

### Production Docker Stack (`docker-compose.prod.yml`)
1. Populate `backend/.env` with all production keys (`APP_ENV=production`, `JWT_SECRET`, `GEMINI_API_KEY`, `LIVEKIT_*`, `DEEPGRAM_API_KEY`, `TWILIO_*`, `VOICE_WORKER_SECRET`, `SESSION_PUBLIC_ORIGIN`, `PUBLIC_BASE_URL`, etc.).
2. Export `DB_PASSWORD`, `SITE_ADDRESS`, and `CSP_CONNECT_EXTRA` in the host shell (or root `.env` used by Compose interpolation):
   ```sh
   export DB_PASSWORD="<strong-random-db-password>"
   export SITE_ADDRESS="app.example.com"
   export CSP_CONNECT_EXTRA="wss://your-project.livekit.cloud https://your-project.livekit.cloud"
   docker compose -f docker-compose.prod.yml build
   docker compose -f docker-compose.prod.yml up -d
   ```
3. Verify service health and logs:
   ```sh
   docker compose -f docker-compose.prod.yml ps
   curl -fsS https://app.example.com/health/ready
   ```

---

## 6. Database Migration, Backup & Restore Procedures

### Migrations (`0001` through `0006_sessions_and_handoff`)
- **Production Compose**: The one-shot `migrate` service automatically runs `python -m alembic upgrade head` against `db` before `api` and `retention` start.
- **Manual migration**:
  ```sh
  cd backend
  python -m alembic upgrade head
  python -m alembic current
  ```
- **Rollback guidance**:
  1. Take a `pg_dump` backup before every upgrade.
  2. Stop `api`, `voice_worker`, and `retention` before downgrading schema revisions:
     ```sh
     python -m alembic downgrade <target_revision>
     ```
  3. Never modify previously applied migration files (`0001`–`0006`).

### Backup & Restore
- **Create backup (Linux/macOS)**:
  ```sh
  ./deploy/backup_postgres.sh ./backups
  ```
- **Create backup (Windows CMD/PowerShell)**:
  ```bat
  mkdir backups
  docker compose -f docker-compose.prod.yml exec -T db pg_dump -U app -d receptionist -Fc --no-owner --no-acl -f /tmp/voxora.dump
  docker compose -f docker-compose.prod.yml cp db:/tmp/voxora.dump backups\voxora-backup.dump
  ```
- **Restore backup to an isolated or target database**:
  ```sh
  ./deploy/restore_postgres.sh ./backups/voxora-20261210T000000Z.dump receptionist
  ```

---

## 7. External Provider & HTTPS Setup

### Gemini
- Set `LLM_PROVIDER=gemini`, `GEMINI_MODEL=gemini-2.5-flash`, and `GEMINI_API_KEY`.
- For semantic RAG, ensure `pgvector` is installed (`pgvector/pgvector:pg16` in `docker-compose.prod.yml`), run `alembic upgrade head`, set `KNOWLEDGE_RETRIEVAL_MODE=semantic`, `EMBEDDING_PROVIDER=gemini`, `EMBEDDING_MODEL=gemini-embedding-001`, `EMBEDDING_DIMENSIONS=768`, and reindex existing documents from the Knowledge UI.

### Deepgram
- Set `DEEPGRAM_API_KEY` for `voice_worker`.
- `voice_agent/agent.py` uses `nova-3` STT (`VOICE_LANGUAGE=en-US`) and `aura-2-asteria-en` TTS (`VOICE_TTS_MODEL`) with `mip_opt_out=True` and `record=False` to disable provider audio retention/telemetry.

### Twilio Webhooks & LiveKit SIP Trunks
1. **LiveKit Inbound Trunk**: Provision an authenticated SIP trunk with TLS + required SRTP, map SIP header `X-Voxora-Ticket` to participant attribute `voxora.ticket`, and create an individual-room dispatch rule (`room_prefix="voxora-sip-"`, explicit agent `voxora-receptionist`, hidden caller numbers).
2. **Twilio Inbound Voice Webhook**: Point your Twilio number's Voice webhook (`POST`) to `https://<your-domain>/api/webhooks/twilio/voice` and ensure `PUBLIC_BASE_URL=https://<your-domain>` matches the exact scheme/host/path (no trailing slash).
3. **Outbound Warm Transfer Trunk**: Provision a separate LiveKit outbound SIP trunk (`HANDOFF_TRUNK_ID`) with TLS + required SRTP and carrier geographic restrictions matching `HANDOFF_ALLOWED_PREFIXES`. Configure `HANDOFF_DESTINATIONS` with exact tenant-approved E.164 numbers.

### HTTPS & Reverse Proxy (`deploy/Caddyfile`)
- Set `SITE_ADDRESS=app.example.com` so Caddy provisions and renews TLS certificates automatically via ACME.
- `Caddyfile` enforces `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy: microphone=(self), camera=(), geolocation=()`, and a strict `Content-Security-Policy` allowing `'self'` + `CSP_CONNECT_EXTRA` for LiveKit `wss://` WebRTC connections.
- Never expose `/api/internal/*` publicly (`Caddyfile` returns `404`).

---

## 8. Scheduled Maintenance, Monitoring & Troubleshooting

### Scheduled Maintenance (`retention` service)
- `docker-compose.prod.yml` runs a dedicated `retention` container executing `python -m app.voice_retention --apply` every `RETENTION_INTERVAL_SECONDS` (default `86400`s / 24h) with `SIGTERM` handling.
- For manual dry-run or execution:
  ```sh
  docker compose -f docker-compose.prod.yml exec -T retention python -m app.voice_retention
  docker compose -f docker-compose.prod.yml exec -T retention python -m app.voice_retention --apply
  ```

### Monitoring
- **API health/readiness**: `GET /health` and `GET /health/ready` probe PostgreSQL (`SELECT 1`) and configured Redis (`PING`).
- **Voice worker health**: LiveKit SDK private health endpoint on `http://127.0.0.1:8081/` (`VOICE_HEALTH_HOST` / `VOICE_HEALTH_PORT`).
- **Operator voice dashboard**: Authenticated admin-only `GET /api/admin/operations/voice` returns active voice sessions, 24h failures, last claimed call timestamp, and 24h handoff outcome counts.
- **Structured logs**: Every HTTP request emits JSON (`event=http_request`, `request_id` matching `X-Request-ID`, route template, status, `latency_ms`) without bodies, cookies, or secrets.

### Troubleshooting
- **503 on `/health/ready`**: Check `db` and `redis` container health (`docker compose -f docker-compose.prod.yml ps`) and `REDIS_URL`.
- **403 on `/api/auth/refresh`**: Verify `SESSION_PUBLIC_ORIGIN` matches the browser's exact `https://` origin and `X-Voxora-Session: 1` is sent.
- **403 on Twilio webhook**: Verify `PUBLIC_BASE_URL` matches Twilio's configured webhook URL exactly (including scheme and host) and `TWILIO_AUTH_TOKEN` is set.
- **Voice worker fails to connect to API**: Inside Docker Compose, confirm `VOXORA_VOICE_API_URL=http://api:8000` and `VOICE_ALLOW_PRIVATE_HTTP=true`; across hosts, use `https://`.

---

## 9. Provider Cost Considerations & Known Limitations
- **Cost drivers**: Gemini token/embedding volume, LiveKit WebRTC/SIP participant minutes, Deepgram Nova-3 STT + Aura-2 TTS minutes, and Twilio PSTN/SMS per-message/minute rates. Use `VOICE_SESSION_SECONDS` (default `300`s) and `HANDOFF_HOURLY_LIMIT` (default `6`/hr) to cap runaway calls and transfers.
- **Known limitations**:
  - Live external provider calls (Gemini live scenarios, LiveKit Cloud WebRTC audio, Deepgram STT/TTS, Twilio SMS OTP delivery, inbound PSTN calls, and live human warm transfer) remain pending live credentials and explicit approval.
  - Billing, subscriptions, and payment workflows are out of scope.
