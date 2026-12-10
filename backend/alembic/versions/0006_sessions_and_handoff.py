"""Add browser session families and tenant handoff records."""
from alembic import op
import sqlalchemy as sa

revision = "0006_sessions_and_handoff"
down_revision = "0005_voice_sessions"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "refresh_sessions",
        sa.Column("id", sa.String(32), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("token_version", sa.Integer(), nullable=False),
        sa.Column("proof_hash", sa.String(64), nullable=False),
        sa.Column("active_hash", sa.String(64), nullable=False),
        sa.Column("rotated_at", sa.DateTime(timezone=True)),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True)),
    )
    op.create_index("ix_refresh_sessions_user_id", "refresh_sessions", ["user_id"])
    op.create_index("ix_refresh_sessions_expires_at", "refresh_sessions", ["expires_at"])
    op.create_table(
        "refresh_receipts",
        sa.Column("session_id", sa.String(32), sa.ForeignKey("refresh_sessions.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("token_hash", sa.String(64), primary_key=True),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=False),
    )
    with op.batch_alter_table("escalations") as batch:
        batch.add_column(sa.Column("status", sa.String(20), server_default="open", nullable=False))
        batch.add_column(sa.Column("staff_id", sa.Integer()))
        batch.add_column(sa.Column("resolved_at", sa.DateTime(timezone=True)))
        batch.create_foreign_key("fk_escalations_staff", "staff", ["staff_id"], ["id"], ondelete="SET NULL")
    with op.batch_alter_table("leads") as batch:
        batch.add_column(sa.Column("call_id", sa.Integer()))
        batch.create_foreign_key("fk_leads_call", "calls", ["call_id"], ["id"], ondelete="SET NULL")
        batch.create_index("ix_leads_call_id", ["call_id"])
    op.create_table(
        "handoffs",
        sa.Column("call_id", sa.Integer(), sa.ForeignKey("calls.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("escalation_id", sa.Integer(), sa.ForeignKey("escalations.id", ondelete="CASCADE"), unique=True, nullable=False),
        sa.Column("staff_id", sa.Integer(), sa.ForeignKey("staff.id", ondelete="SET NULL")),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("reason", sa.String(30)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ended_at", sa.DateTime(timezone=True)),
    )


def downgrade():
    op.drop_table("handoffs")
    with op.batch_alter_table("leads") as batch:
        batch.drop_index("ix_leads_call_id")
        batch.drop_constraint("fk_leads_call", type_="foreignkey")
        batch.drop_column("call_id")
    with op.batch_alter_table("escalations") as batch:
        batch.drop_constraint("fk_escalations_staff", type_="foreignkey")
        batch.drop_column("staff_id")
        batch.drop_column("resolved_at")
        batch.drop_column("status")
    op.drop_table("refresh_receipts")
    op.drop_table("refresh_sessions")
