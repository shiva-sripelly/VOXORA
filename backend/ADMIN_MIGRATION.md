# Platform administrator migration

Revision `0007_admin_principals` upgrades `0006_sessions_and_handoff`. Previously, the administrator login, administrator route guards, browser sessions, provisioning and password reset all depended on an administrator row in `users`. Audit rows recorded a single, unconstrained user ID. The browser used one authenticated session for both workspaces.

## Data and access after the upgrade

- `admins` has its own primary keys and normalized, unique emails. `legacy_user_id` records the mapping for migrated accounts. Password hashes, verification, token version, failed count, lockout and creation time are copied. New accounts start active. Legacy accounts had no active flag, last-login timestamp or modification timestamp. Migrated accounts start active, last login starts empty and modification time initially equals creation time.
- `users` accepts only `owner` and `employee`, each with a required business foreign key. The upgrade preserves tenant IDs, credentials and existing refresh families. Numeric legacy tenant access tokens remain eligible for validation. IDs retired by the migration cannot authenticate with legacy access tokens even if explicitly reused.
- The upgrade copies administrator refresh families and receipts into dedicated tables, with all migrated families revoked. Administrators must sign in again. Audit rows retain their original event data and business IDs. Administrator actors link to `admins`, owner and employee actors link to `users`, and system events carry no account ID. Historical tenant actor types use the account role available at migration time. Historical records with a missing actor account retain the original ID under `legacy_user_id`.
- PostgreSQL runs the migration transactionally. It acquires exclusive locks on affected tables and stops on unexpected foreign keys, invalid account associations, ambiguous administrator emails or an administrator reference from a tenant-owned voice call. Resolve the reported condition with the correct business and audit context before retrying.
- The administrator API lives under `/api/admin/auth` and exposes `POST /login`, `GET /me`, `POST /refresh`, `POST /logout` and `POST /logout-all`. The frontends retain `/admin/login` and `/login`. The former API route `/api/auth/admin/login` is retired. The tenant endpoints under `/api/auth` retain their existing contracts.
- JWT validation checks the signed principal type and subject, issuer, audience, expiry, account and token version. Administrator subjects are namespaced as `admin:<id>`, and administrator access tokens require an active session family. Each browser context has its own cookies, query cache, cross-tab events and session restoration. Browser refresh uses HttpOnly cookies, origin and proof checks, rotating refresh credentials and replay detection.

Require administrator MFA before production use. The current native administrator flow is password-based.

## Backup and apply

Schedule a maintenance window and pause API and worker writes. Back up the database **before** the migration. In pgAdmin, use **Backup** on `voxora_db`, choose the **Custom** format and include all sections and data. Confirm the backup completed and retain a copy outside Docker. Verify that it restores to a separate PostgreSQL 16 database with pgvector before proceeding.

For the current local Docker setup, PowerShell can also create the archive as follows. It copies the custom-format binary via Docker to avoid PowerShell text conversion.

```powershell
$archive = "voxora-pre-0007-$(Get-Date -Format yyyyMMdd-HHmmss).dump"
docker exec voxora-postgres pg_dump -U postgres -d voxora_db -Fc -f "/tmp/$archive"
if ($LASTEXITCODE -ne 0) { throw 'pg_dump failed' }
docker exec voxora-postgres pg_restore --list "/tmp/$archive"
if ($LASTEXITCODE -ne 0) { throw 'Backup archive check failed' }
docker cp "voxora-postgres:/tmp/$archive" ".\$archive"
if ($LASTEXITCODE -ne 0) { throw 'Backup copy failed' }
```

From the `voice-receptionist` repository root, run these commands once the backup has been verified and the operator has approved the upgrade. The backend uses its existing configured `DATABASE_URL`. A process-level override takes precedence.

```powershell
Set-Location backend
.\venv\Scripts\python.exe -m alembic current
.\venv\Scripts\python.exe -m alembic upgrade 0007_admin_principals
.\venv\Scripts\python.exe -m alembic current
```

Restart the backend and serve the matching frontend build together. Existing administrators can sign in at `/admin/login` with their retained credentials. For a **new** administrator, set `ADMIN_EMAIL` and `ADMIN_PASSWORD` in the provisioning process environment, then run from the backend with its virtual environment active.

```powershell
python -m scripts.create_admin
```

Use `python -m scripts.reset_admin_password` for explicit credential rotation. Password rotation revokes all administrator sessions. New administrator passwords must be 15 to 128 characters and differ from the email and its username. The provisioning script rejects new administrator emails already in use by a tenant and leaves existing administrator credentials unchanged on a repeat run. Existing cross-table email matches remain separate accounts.

Alembic deliberately refuses to downgrade this revision. Restore the pre-upgrade backup to a separate database for rollback, verify it, and switch back to the matching previous application and database together. Reconcile any writes accepted after the migration before switching databases.

## Verify in pgAdmin

```sql
SELECT version_num FROM alembic_version;

SELECT id, legacy_user_id, email, is_active, email_verified, created_at
FROM admins
ORDER BY id;

SELECT role, count(*) AS account_count
FROM users
GROUP BY role
ORDER BY role;

SELECT count(*) AS invalid_tenant_accounts
FROM users u LEFT JOIN businesses b ON b.id = u.business_id
WHERE u.role NOT IN ('owner', 'employee') OR b.id IS NULL;

SELECT actor_type, count(*) AS event_count
FROM audit_logs
GROUP BY actor_type
ORDER BY actor_type;

SELECT count(*) AS unrevoked_migrated_admin_sessions
FROM admin_refresh_sessions s JOIN admins a ON a.id = s.admin_id
WHERE a.legacy_user_id IS NOT NULL AND s.revoked_at IS NULL;
```

The last query is intended for the maintenance window, before migrated administrators sign in again. Both integrity counts should be zero at that point.

## Implementation files

- Added `backend/alembic/versions/0007_admin_principals.py`, `backend/app/routers/admin_auth.py`, `backend/tests/test_admin_principals.py`, and this runbook.
- Updated backend application files `app/config.py`, `app/deps.py`, `app/main.py`, `app/models.py`, `app/routers/api.py`, `app/security.py`, `app/services/sessions.py`, `app/voice_retention.py` (session cleanup only), and `scripts/create_admin.py`. The existing password reset command uses the updated helper.
- Updated backend tests `conftest.py`, `test_admin_provisioning.py`, `test_auth_tenancy.py`, and `test_phase0_security_migrations.py`.
- Updated frontend application files `src/app/app.tsx`, `src/features/platform/platform.tsx`, `src/features/session/session.ts`, `src/main.tsx`, `src/services/api/auth.ts`, and `src/services/api/client.ts`.
- Updated frontend tests `tests/auth-concurrency.test.ts`, `tests/auth-fixtures.ts`, `tests/auth.test.tsx`, `tests/final-modules.test.tsx`, `tests/route.test.tsx`, `tests/session.test.ts`, `e2e/phase2.spec.ts`, and `e2e/session-reload.spec.ts`, plus the isolated browser harness `scripts/isolated-api.py` and `scripts/live-auth.mjs`.
- Updated the root `.env.example` placeholders and linked this runbook from `README.md`.
