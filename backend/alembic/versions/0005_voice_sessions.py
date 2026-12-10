"""Add private voice session binding and committed-turn receipts."""
import sqlalchemy as sa
from alembic import op

revision = "0005_voice_sessions"
down_revision = "0004_semantic_knowledge"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("calls") as batch:
        batch.add_column(sa.Column("voice_source", sa.String(16)))
        batch.add_column(sa.Column("voice_ticket_hash", sa.String(64)))
        batch.add_column(sa.Column("voice_room", sa.String(160)))
        batch.add_column(sa.Column("voice_participant", sa.String(160)))
        batch.add_column(sa.Column("voice_job", sa.String(160)))
        batch.add_column(sa.Column("voice_user_id", sa.Integer()))
        batch.add_column(sa.Column("voice_expires_at", sa.DateTime(timezone=True)))
        batch.add_column(sa.Column("voice_ended_at", sa.DateTime(timezone=True)))
        batch.add_column(sa.Column("voice_failure", sa.String(40)))
        batch.add_column(sa.Column("voice_utterance", sa.Integer()))
        batch.add_column(sa.Column("voice_reply", sa.Text()))
        batch.create_unique_constraint("uq_calls_voice_ticket", ["voice_ticket_hash"])
        batch.create_unique_constraint("uq_calls_voice_room", ["voice_room"])
        batch.create_foreign_key("fk_calls_voice_user", "users", ["voice_user_id"], ["id"], ondelete="SET NULL")
    op.create_table(
        "voice_turns",
        sa.Column("call_id", sa.Integer(), sa.ForeignKey("calls.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("sequence", sa.Integer(), primary_key=True),
        sa.Column("utterance_hash", sa.String(64), nullable=False),
    )


def downgrade():
    op.drop_table("voice_turns")
    with op.batch_alter_table("calls") as batch:
        batch.drop_constraint("fk_calls_voice_user", type_="foreignkey")
        batch.drop_constraint("uq_calls_voice_room", type_="unique")
        batch.drop_constraint("uq_calls_voice_ticket", type_="unique")
        for column in (
            "voice_source", "voice_ticket_hash", "voice_room", "voice_participant", "voice_job",
            "voice_user_id", "voice_expires_at", "voice_ended_at", "voice_failure", "voice_utterance", "voice_reply",
        ):
            batch.drop_column(column)
