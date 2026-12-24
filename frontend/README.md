# VOXORA frontend

**Every Call. Intelligently Handled.**

VOXORA includes a public site, real authentication, a tenant business portal, and a separate read-only administrator portal.

## Run locally

Use Node.js 24.15 or newer on the Node 24 release line (verified with Node 24.19.0 and npm 11.17.0). The package lock pins the frontend dependency tree.

In Windows CMD:

```cmd
cd /d "C:\Users\S SHIVA\Downloads\Voxora\voice-receptionist\frontend"
npm ci
npm run dev
```

Open `http://localhost:5173`. The marketing site works without the backend. Sign-in and registration require a running FastAPI instance at the configured proxy target.

### Development API proxy

The browser always sends relative requests under `/api`. Vite forwards those paths unchanged to `http://127.0.0.1:8000` by default. To use a different development API, create a frontend-local configuration file and set `API_PROXY_TARGET`.

```cmd
copy .env.example .env.local
notepad .env.local
npm run dev
```

Alternatively, run `set API_PROXY_TARGET=http://127.0.0.1:8000` before starting the dev server. Only the Vite configuration reads this variable. Keep credentials, provider keys, and backend environment files outside the frontend and out of all `VITE_*` variables.

If the deployment operator confirms the backend upload limit, use the public `VITE_KNOWLEDGE_MAX_UPLOAD_BYTES` variable for preflight validation. The backend enforces its own limit. Source defaults to 5,000,000 bytes but deployments can override it.

## Motion and voice visualization

The landing page imports the Voice Signal Vortex and Neural Constellation from `src/components/visual/`. The vortex projects three rotating particle layers and draws a procedural waveform. Its six-step illustrative call uses local data only. The constellation links nearby nodes and responds to a fine pointer. The hero pause button pauses both scenes and the demo. Marketing sections use `Reveal` and CSS transitions. The existing theme selector controls the surrounding surfaces and network colors.

Receptionist Studio loads `VoiceOrb.tsx` with the Voice testing panel. Its liquid ribbons and waveform use the existing LiveKit agent attributes and active-speaker levels. Listening uses local activity and speaking uses agent activity. Thinking maps to Processing. The visualization applies a noise floor, clamps levels and smooths attack and decay. The status, consent, meters and session controls remain usable independently of the drawing surface. The orb pause control affects visuals only.

`motion.tsx` coordinates visible Canvas 2D scenes through a shared frame queue. Resize and intersection observers handle sizing and visibility. The clock pauses when the tab is hidden and resumes without a large time jump. The network uses 26, 42 or 68 nodes and a lower resolution and update rate than the foreground. The vortex uses up to 1,050 particles on narrow canvases and 2,400 elsewhere. Sustained slow frames reduce the drawing budget to 70% and then 45%. Foreground pixel density is capped at 1.5 on small canvases and 2 elsewhere. Reduced motion renders still frames. CSS gradients provide fallbacks when a drawing surface is unavailable. Content remains visible without intersection support.

Run `npm run test:run -- --maxWorkers=2` for the component and lifecycle tests. Run `npm run build` before `npm run test:e2e -- --workers=3` for Chromium desktop and mobile tests. The browser fixtures cover unavailable voice and denied microphone access. Live audio, SIP, SMS and handoff require separate provider acceptance. Frame rates depend on device and browser acceleration. Headless software rendering can fall below 60 FPS.

## Architecture

- React, strict TypeScript, React Router, and Vite provide the SPA and lazy route bundles. `src/app/` owns application composition, the error boundary, and query defaults.
- `src/routes/` defines public and protected navigation. The shared tenant and platform chrome is in `src/features/portal/`. Shared components use Radix, Tailwind CSS, and semantic tokens.
- `src/features/session/` owns identity resolution and the in-memory session. Future feature logic belongs beside it under `src/features/`.
- `src/services/api/` holds Axios transport, safe normalized errors, and the verified identity contract. Zod validates the identity response. The shared field error component accepts React Hook Form errors for future forms.
- `src/styles/` holds semantic tokens and theme behavior. The provisional waveform mark is in `public/`.

### Authentication and data isolation

Sign-in posts credentials to `POST /api/auth/login`. Registration posts the business name, industry, timezone, email, and password to `POST /api/auth/register`. Password confirmation is local to the form. Both flows validate the token response and resolve identity through `GET /api/auth/me` before publishing a session. Registration also verifies that the owner’s business matches the ID from the creation response. In-flight authentication attempts are superseded when a newer attempt begins. If account creation may have happened but the session could not be verified, try signing in before registering again.

Only a resolved owner or employee with a business ID can enter `/app`. Only a resolved administrator can enter `/admin`. Anonymous access redirects to `/login`; a role mismatch redirects to `/unauthorized`. Return destinations are limited to the currently supported workspace route for that role. The backend remains responsible for authorizing requests.

A reload or separately opened tab requires sign-in again. Tokens and private query data stay in memory. Standard sign-out is local. **Sign out everywhere** confirms the operation with the user and posts to `POST /api/auth/logout-all`. The UI reports success only after the server returns `{"ok":true}`. The frontend checks JWT expiry for session timing and uses the server to validate identity, permissions, and revocation.

For future private queries use the session-bound `api`, pass each query's `signal`, and key the data using `privateQueryKey` and the active scope. Platform keys have their own scope. Ending or changing the session aborts protected requests, cancels queries, clears query and mutation caches, and replaces the QueryClient. API errors expose safe messages and sanitized validation paths. Automatic mutation retries are disabled. Client-side cancellation cannot undo a mutation the server has already processed.

### Design tokens

The CSS variables in `src/styles/globals.css` define surfaces, typography, actions, border and focus colors, semantic statuses, spacing, radii, shadows, and motion timing. Light, dark, and system preferences are available from the header, and only the theme preference is persisted. A same-origin script applies the initial theme before rendering. Inter and Manrope are self-hosted through Fontsource.

## Verification

```cmd
npm run typecheck
npm run lint
npm run format:check
npm run test:run
npm run build
set PLAYWRIGHT_BROWSERS_PATH=0
npx playwright install chromium
npm run test:e2e
npm audit
```

Use `npm run format` to apply formatting and `npm run test` for Vitest watch mode. Playwright runs against the built app through Vite preview. Its desktop Chromium and emulated mobile Chromium projects check navigation, protected routes, themes, FAQ keyboard access, forms, and browser errors. The authenticated browser scenario uses explicit test-only API responses. Successful screenshots are written under `test-results/`. Vitest uses test-only adapters for session states, role checks, concurrent attempts, cancellation, and API failures. Live verification requires an approved isolated database and designated test accounts.

### Live SQLite verification

With approval for the isolated instance, run from frontend Windows CMD. The backend virtual environment must already be installed.

```cmd
set PLAYWRIGHT_BROWSERS_PATH=0
npx playwright install chromium
node scripts/live-auth.mjs --portal --final
```

Omit both flags to verify authentication only. The harness checks the SQLite target under the frontend dependency cache before writes, applies and confirms the existing Alembic head, disables Redis and external providers, and binds FastAPI to port 8012 and Vite to 5182. It stops both temporary processes and removes its own database on exit. Screenshots go in `test-results/live/`. Keep that directory through browser regressions by running `npm run test:e2e -- --output test-results/regression`.

## Business portal

Owners can edit the business profile, hours and holidays, phone verification, activation, receptionist fields and policies. They can add services, staff, and manual knowledge text. Employees can view these business records and manage appointments with the existing tenant permissions. Customer and lead screens allow local filtering of server records. Staff and service edits, customer history and editing, and lead status changes need API capabilities beyond the current contracts.

The calendar groups appointments in the business timezone. Booking and rescheduling use times from the availability endpoint and wait for persistence before showing success. Rescheduling retains the original staff member and service. The availability endpoint can omit slots that overlap the original appointment, even though the reschedule operation can accept some of them.

| Surface                    | Verified API contract                                                                                                                                                                                                                                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Business and onboarding    | `/api/business`, `/api/business/readiness`, `/api/business/phone/verification/request`, `/api/business/phone/verification/confirm`, `/api/business/activate`, service and staff lists and creation                                                                                                            |
| Operations                 | Availability, booking, cancellation and rescheduling under `/api/appointments`; read-only `/api/customers` and `/api/leads`                                                                                                                                                                                   |
| Receptionist Studio        | `POST /api/agent/calls` creates the test session and returns its greeting; `POST /api/agent/turn` sends text against that call ID. Uncertain writes are reconciled against persisted transcript entries. No automatic resend                                                                                  |
| Knowledge                  | Manual entry and list via `/api/knowledge/docs`, multipart `/api/knowledge/upload`, tenant-scoped `/api/knowledge/search`, and owner-scoped reindex/delete. `/api/knowledge/retrieval` reports the selected engine and upload limit. Supported files have `.txt`, `.md`, `.csv`, `.pdf` or `.docx` extensions |
| Call history and analytics | `/api/calls`, `/api/calls/{call_id}`, `/api/analytics/summary`, `/api/analytics/knowledge-gaps`. Call totals include simulations. Call timestamps, duration and audio are outside the current response contracts                                                                                              |
| Platform administration    | `/api/admin/businesses` and `/api/admin/audit`; local filtering and pagination. Audit is capped at 200 recent entries                                                                                                                                                                                         |
| Integrations               | Capability descriptions based on backend support. Connection status needs a backend status source                                                                                                                                                                                                             |

Testing the receptionist requires acknowledgment because a turn can modify appointments or persist records. The simulator uses server-owned conversation state and derives nothing from internal provider state. Leaving the Studio ends the current browser view; the persisted conversation remains in Call history.

## Production deployment

`npm run build` emits `dist/`. `npm run preview` serves it locally for inspection. Deploy the static output under HTTPS. Route `/api` and `/api/*` to FastAPI before the SPA fallback, preserving paths and bearer headers. Serve real assets directly and return `index.html` for frontend deep links. Keep Vite preview out of the production serving path.

Use `Cache-Control: no-store` for sensitive authenticated API responses. Revalidate the entry HTML and unversioned assets such as `theme-init.js`; cache fingerprinted build assets immutably. Configure HTTPS redirects, HSTS when appropriate, `X-Content-Type-Options: nosniff`, a restrictive referrer policy, and a restrictive permissions policy. Start CSP validation in report-only mode with `default-src 'self'; script-src 'self'; connect-src 'self'; font-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'`. Review the `style-src` and `style-src-attr` directives with real browser tests. Radix-generated positioning uses inline styles. Apply and verify the final headers at the deployment gateway.

## Pending backend and provider verification

- **Gemini.** Obtain approval for external calls, provision an isolated backend with an approved server-side Gemini credential and dedicated test tenants, then run two benign text turns and confirm the real provider reply, tool outcomes where relevant, and the persisted transcript. The provider-disabled harness verifies the real backend’s degraded mode.
- **Twilio.** Use an approved Twilio sender and designated recipient, then verify successful SMS delivery, code confirmation, and activation against an isolated test business. The isolated harness leaves SMS disabled and verifies that activation remains blocked.
- **PostgreSQL and Redis.** Provide a fresh approved PostgreSQL database, an isolated Redis instance, and a FastAPI staging origin. Set the staging-only `DATABASE_URL` and `REDIS_URL`, verify both targets before applying Alembic `upgrade head`, run the existing readiness endpoint, then run the auth, booking/conflict, activation, and tenant-isolation scenarios through the staging proxy.
- **Voice and product readiness.** Receptionist Studio offers text and browser voice testing. It uses microphone-only LiveKit tokens from the API and displays actual room state, audio activity, and committed transcripts. The Integrations page shows server configuration availability. Browser audio and inbound telephone acceptance require configured providers. See the [B2 runbook](../backend/B2.md).
