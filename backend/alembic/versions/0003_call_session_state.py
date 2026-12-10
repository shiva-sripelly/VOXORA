"""Add server-side session_state to calls

Revision ID: 0003_call_session_state
Revises: 0002_phase0_security_integrity
Create Date: 2026-12-08 00:02:00
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0003_call_session_state"
down_revision: Union[str, Sequence[str], None] = "0002_phase0_security_integrity"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    cols = {c["name"] for c in sa.inspect(bind).get_columns("calls")}
    if "session_state" not in cols:
        with op.batch_alter_table("calls") as batch_op:
            batch_op.add_column(sa.Column("session_state", sa.JSON(), nullable=False, server_default="{}"))


def downgrade() -> None:
    bind = op.get_bind()
    cols = {c["name"] for c in sa.inspect(bind).get_columns("calls")}
    if "session_state" in cols:
        with op.batch_alter_table("calls") as batch_op:
            batch_op.drop_column("session_state")
