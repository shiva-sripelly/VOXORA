"""Separate platform credentials and preserve historical actor attribution."""
from alembic import op
import sqlalchemy as sa

revision = "0007_admin_principals"
down_revision = "0006_sessions_and_handoff"
branch_labels = None
depends_on = None


def upgrade():
    db = op.get_bind()

    def execute(sql):
        return db.execute(sa.text(sql))

    if db.dialect.name == "postgresql":
        execute("LOCK TABLE users, audit_logs, calls, refresh_sessions, refresh_receipts IN ACCESS EXCLUSIVE MODE")
        unexpected_fk = execute("""
            SELECT conname FROM pg_constraint
            WHERE contype = 'f'
              AND confrelid IN ('users'::regclass, 'refresh_sessions'::regclass, 'refresh_receipts'::regclass)
              AND NOT (
                  (conrelid = 'calls'::regclass AND conname = 'fk_calls_voice_user') OR
                  (conrelid = 'refresh_sessions'::regclass AND conname = 'refresh_sessions_user_id_fkey') OR
                  (conrelid = 'refresh_receipts'::regclass AND conname = 'refresh_receipts_session_id_fkey')
              )
        """).first()
        if unexpected_fk:
            raise RuntimeError("Unexpected authentication foreign key. Review dependencies before migrating.")

    invalid_user = execute("""
        SELECT id FROM users WHERE role IS NULL OR
            (role = 'admin' AND (business_id IS NOT NULL OR id <= 0 OR length(trim(email)) = 0
                                 OR token_version < 0 OR failed_logins < 0)) OR
            (role <> 'admin' AND (role NOT IN ('owner', 'employee') OR business_id IS NULL OR
                                  NOT EXISTS (SELECT 1 FROM businesses WHERE businesses.id = users.business_id)))
    """).first()
    if invalid_user:
        raise RuntimeError(f"Unexpected legacy account association or state for users.id={invalid_user.id}.")
    if execute("""
        SELECT 1 FROM users WHERE role = 'admin'
        GROUP BY lower(trim(email)) HAVING count(*) > 1
    """).first():
        raise RuntimeError("Legacy administrator emails collide after normalization.")
    if execute("""
        SELECT calls.id FROM calls JOIN users ON users.id = calls.voice_user_id WHERE users.role = 'admin'
    """).first():
        raise RuntimeError("A tenant-owned voice call references a legacy administrator. Review ownership first.")

    timestamp = sa.DateTime(timezone=True)
    op.create_table(
        "admins",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("legacy_user_id", sa.Integer(), unique=True),
        sa.Column("email", sa.String(255), nullable=False),
        sa.Column("password_hash", sa.String(255), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("email_verified", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("token_version", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("failed_logins", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("locked_until", timestamp),
        sa.Column("last_login_at", timestamp),
        sa.Column("created_at", timestamp, nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", timestamp, nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint("email = lower(trim(email)) AND length(email) > 0", name="ck_admins_email_normalized"),
        sa.CheckConstraint("token_version >= 0 AND failed_logins >= 0", name="ck_admins_security_counters"),
    )
    op.create_index("ix_admins_email", "admins", ["email"], unique=True)
    execute("""
        INSERT INTO admins (legacy_user_id, email, password_hash, email_verified, token_version,
                            failed_logins, locked_until, created_at, updated_at)
        SELECT id, lower(trim(email)), password_hash, email_verified, token_version,
               failed_logins, locked_until, created_at, created_at
        FROM users WHERE role = 'admin' ORDER BY id
    """)
    if execute("""
        SELECT u.id FROM users u LEFT JOIN admins a ON a.legacy_user_id = u.id
        WHERE u.role = 'admin' AND (a.id IS NULL OR a.email <> lower(trim(u.email))
            OR a.password_hash <> u.password_hash OR a.email_verified <> u.email_verified
            OR a.token_version <> u.token_version OR a.failed_logins <> u.failed_logins
            OR a.locked_until IS DISTINCT FROM u.locked_until OR a.created_at <> u.created_at)
    """).first():
        raise RuntimeError("Legacy administrator verification failed.")

    op.create_table(
        "admin_refresh_sessions",
        sa.Column("id", sa.String(32), primary_key=True),
        sa.Column("admin_id", sa.Integer(), sa.ForeignKey("admins.id", ondelete="CASCADE"), nullable=False),
        sa.Column("token_version", sa.Integer(), nullable=False),
        sa.Column("proof_hash", sa.String(64), nullable=False),
        sa.Column("active_hash", sa.String(64), nullable=False),
        sa.Column("rotated_at", timestamp),
        sa.Column("expires_at", timestamp, nullable=False),
        sa.Column("revoked_at", timestamp),
    )
    op.create_index("ix_admin_refresh_sessions_admin_id", "admin_refresh_sessions", ["admin_id"])
    op.create_index("ix_admin_refresh_sessions_expires_at", "admin_refresh_sessions", ["expires_at"])
    op.create_table(
        "admin_refresh_receipts",
        sa.Column("session_id", sa.String(32),
                  sa.ForeignKey("admin_refresh_sessions.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("token_hash", sa.String(64), primary_key=True),
        sa.Column("consumed_at", timestamp, nullable=False),
    )
    execute("""
        INSERT INTO admin_refresh_sessions
            (id, admin_id, token_version, proof_hash, active_hash, rotated_at, expires_at, revoked_at)
        SELECT s.id, a.id, s.token_version, s.proof_hash, s.active_hash, s.rotated_at, s.expires_at,
               coalesce(s.revoked_at, CURRENT_TIMESTAMP)
        FROM refresh_sessions s JOIN admins a ON a.legacy_user_id = s.user_id
    """)
    execute("""
        INSERT INTO admin_refresh_receipts (session_id, token_hash, consumed_at)
        SELECT r.session_id, r.token_hash, r.consumed_at FROM refresh_receipts r
        JOIN admin_refresh_sessions s ON s.id = r.session_id
    """)
    execute("DELETE FROM refresh_receipts WHERE session_id IN (SELECT id FROM admin_refresh_sessions)")
    execute("DELETE FROM refresh_sessions WHERE id IN (SELECT id FROM admin_refresh_sessions)")

    op.add_column("audit_logs", sa.Column("actor_type", sa.String(20), nullable=False, server_default="system"))
    op.add_column("audit_logs", sa.Column("admin_id", sa.Integer()))
    op.add_column("audit_logs", sa.Column("legacy_user_id", sa.Integer()))
    execute("""
        UPDATE audit_logs SET actor_type = 'admin', user_id = NULL,
            admin_id = (SELECT id FROM admins WHERE admins.legacy_user_id = audit_logs.user_id)
        WHERE user_id IN (SELECT legacy_user_id FROM admins)
    """)
    execute("""
        UPDATE audit_logs SET actor_type = (SELECT role FROM users WHERE users.id = audit_logs.user_id)
        WHERE user_id IN (SELECT id FROM users)
    """)
    execute("""
        UPDATE audit_logs SET actor_type = 'legacy_user', legacy_user_id = user_id, user_id = NULL
        WHERE user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users WHERE users.id = audit_logs.user_id)
    """)
    execute("DELETE FROM users WHERE role = 'admin' AND id IN (SELECT legacy_user_id FROM admins)")
    with op.batch_alter_table("users") as batch:
        batch.alter_column("business_id", existing_type=sa.Integer(), nullable=False)
        batch.create_check_constraint("ck_users_tenant_role", "role IN ('owner', 'employee')")

    with op.batch_alter_table("audit_logs") as batch:
        batch.create_foreign_key("fk_audit_logs_user", "users", ["user_id"], ["id"])
        batch.create_foreign_key("fk_audit_logs_admin", "admins", ["admin_id"], ["id"])
        batch.create_index("ix_audit_logs_admin_id", ["admin_id"])
        batch.create_check_constraint("ck_audit_logs_actor",
            "(actor_type IN ('owner', 'employee') AND user_id IS NOT NULL AND admin_id IS NULL AND legacy_user_id IS NULL) OR "
            "(actor_type = 'admin' AND admin_id IS NOT NULL AND user_id IS NULL AND legacy_user_id IS NULL) OR "
            "(actor_type = 'system' AND admin_id IS NULL AND user_id IS NULL AND legacy_user_id IS NULL) OR "
            "(actor_type = 'legacy_user' AND legacy_user_id IS NOT NULL AND user_id IS NULL AND admin_id IS NULL)")


def downgrade():
    raise RuntimeError("Administrator separation cannot be losslessly downgraded. Restore a pre-upgrade backup.")
