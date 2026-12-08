"""Phase 0 security and integrity constraints

Revision ID: 0002_phase0_security_integrity
Revises: 0001_initial_schema
Create Date: 2026-12-08 00:01:00
"""
from typing import Sequence, Union
import re

from alembic import op
import sqlalchemy as sa

revision: str = "0002_phase0_security_integrity"
down_revision: Union[str, Sequence[str], None] = "0001_initial_schema"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

E164_RE = re.compile(r"^\+[1-9]\d{6,14}$")


def _normalize_e164_or_none(raw: str | None) -> str | None:
    if not raw:
        return None
    cleaned = re.sub(r"[\s().-]+", "", raw.strip())
    return cleaned if E164_RE.match(cleaned) else None


def _sqlite_chunks_table(cascade: bool) -> sa.Table:
    fk_kw = {"ondelete": "CASCADE"} if cascade else {}
    return sa.Table(
        "knowledge_chunks",
        sa.MetaData(),
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("business_id", sa.Integer(), sa.ForeignKey("businesses.id"), nullable=False, index=True),
        sa.Column(
            "doc_id",
            sa.Integer(),
            sa.ForeignKey("knowledge_docs.id", name="fk_knowledge_chunks_doc_id", **fk_kw),
            nullable=False,
        ),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("embedding", sa.JSON(), nullable=False),
    )


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    biz_cols = {c["name"] for c in insp.get_columns("businesses")}

    with op.batch_alter_table("businesses") as batch_op:
        if "phone_verified" not in biz_cols:
            batch_op.add_column(sa.Column("phone_verified", sa.Boolean(), nullable=False, server_default=sa.false()))
        if "phone_verification_status" not in biz_cols:
            batch_op.add_column(
                sa.Column("phone_verification_status", sa.String(length=20), nullable=False, server_default="unverified")
            )
        if "phone_verification_phone" not in biz_cols:
            batch_op.add_column(sa.Column("phone_verification_phone", sa.String(length=40), nullable=True))
        if "phone_verification_code_hash" not in biz_cols:
            batch_op.add_column(sa.Column("phone_verification_code_hash", sa.String(length=128), nullable=True))
        if "phone_verification_expires_at" not in biz_cols:
            batch_op.add_column(sa.Column("phone_verification_expires_at", sa.DateTime(timezone=True), nullable=True))
        if "phone_verification_attempts" not in biz_cols:
            batch_op.add_column(sa.Column("phone_verification_attempts", sa.Integer(), nullable=False, server_default="0"))
        if "phone_verified_at" not in biz_cols:
            batch_op.add_column(sa.Column("phone_verified_at", sa.DateTime(timezone=True), nullable=True))

    # Inspect existing business phone numbers: normalize valid E.164, clear invalid or duplicate numbers,
    # and require genuine OTP verification before routing calls.
    rows = bind.execute(sa.text("SELECT id, phone FROM businesses ORDER BY id ASC")).fetchall()
    seen_phones: set[str] = set()
    for row in rows:
        bid, raw_phone = row[0], row[1]
        norm = _normalize_e164_or_none(raw_phone)
        if norm is None or norm in seen_phones:
            bind.execute(
                sa.text(
                    "UPDATE businesses SET phone = NULL, phone_verified = :pv, "
                    "phone_verification_status = 'unverified', receptionist_active = :act WHERE id = :id"
                ),
                {"pv": False, "act": False, "id": bid},
            )
        else:
            seen_phones.add(norm)
            bind.execute(
                sa.text(
                    "UPDATE businesses SET phone = :phone, phone_verified = :pv, "
                    "phone_verification_status = 'unverified', receptionist_active = :act WHERE id = :id"
                ),
                {"phone": norm, "pv": False, "act": False, "id": bid},
            )

    biz_indexes = {idx["name"] for idx in insp.get_indexes("businesses")}
    if "ix_businesses_phone" not in biz_indexes:
        op.create_index("ix_businesses_phone", "businesses", ["phone"], unique=True)

    # Cascade deletes on knowledge_chunks.doc_id
    chunk_fks = insp.get_foreign_keys("knowledge_chunks")
    if bind.dialect.name == "sqlite":
        with op.batch_alter_table(
            "knowledge_chunks",
            copy_from=_sqlite_chunks_table(cascade=False),
            recreate="always",
        ) as batch_op:
            batch_op.drop_constraint("fk_knowledge_chunks_doc_id", type_="foreignkey")
            batch_op.create_foreign_key(
                "fk_knowledge_chunks_doc_id",
                "knowledge_docs",
                ["doc_id"],
                ["id"],
                ondelete="CASCADE",
            )
    else:
        for fk in chunk_fks:
            if fk.get("referred_table") == "knowledge_docs" and fk.get("name"):
                op.drop_constraint(fk["name"], "knowledge_chunks", type_="foreignkey")
        op.create_foreign_key(
            "fk_knowledge_chunks_doc_id",
            "knowledge_chunks",
            "knowledge_docs",
            ["doc_id"],
            ["id"],
            ondelete="CASCADE",
        )

    appt_indexes = {idx["name"] for idx in insp.get_indexes("appointments")}
    if "ix_appointments_business_start" not in appt_indexes:
        op.create_index("ix_appointments_business_start", "appointments", ["business_id", "start_utc"])
    if "ix_appointments_staff_status_window" not in appt_indexes:
        op.create_index(
            "ix_appointments_staff_status_window",
            "appointments",
            ["staff_id", "status", "start_utc", "end_utc"],
        )

    call_indexes = {idx["name"] for idx in insp.get_indexes("calls")}
    if "ix_calls_business_started" not in call_indexes:
        op.create_index("ix_calls_business_started", "calls", ["business_id", "started_at"])

    if bind.dialect.name == "postgresql":
        op.execute("CREATE EXTENSION IF NOT EXISTS btree_gist")
        op.execute(
            "ALTER TABLE appointments "
            "ADD CONSTRAINT uq_appointments_no_overlap "
            "EXCLUDE USING gist (staff_id WITH =, tstzrange(start_utc, end_utc, '[)') WITH &&) "
            "WHERE (status = 'booked')"
        )


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        op.execute("ALTER TABLE appointments DROP CONSTRAINT IF EXISTS uq_appointments_no_overlap")

    op.drop_index("ix_calls_business_started", table_name="calls")
    op.drop_index("ix_appointments_staff_status_window", table_name="appointments")
    op.drop_index("ix_appointments_business_start", table_name="appointments")

    insp = sa.inspect(bind)
    chunk_fks = insp.get_foreign_keys("knowledge_chunks")
    if bind.dialect.name == "sqlite":
        with op.batch_alter_table(
            "knowledge_chunks",
            copy_from=_sqlite_chunks_table(cascade=True),
            recreate="always",
        ) as batch_op:
            batch_op.drop_constraint("fk_knowledge_chunks_doc_id", type_="foreignkey")
            batch_op.create_foreign_key(
                "fk_knowledge_chunks_doc_id",
                "knowledge_docs",
                ["doc_id"],
                ["id"],
            )
    else:
        for fk in chunk_fks:
            if fk.get("referred_table") == "knowledge_docs" and fk.get("name"):
                op.drop_constraint(fk["name"], "knowledge_chunks", type_="foreignkey")
        op.create_foreign_key(
            "fk_knowledge_chunks_doc_id",
            "knowledge_chunks",
            "knowledge_docs",
            ["doc_id"],
            ["id"],
        )

    op.drop_index("ix_businesses_phone", table_name="businesses")
    with op.batch_alter_table("businesses") as batch_op:
        for col in (
            "phone_verified_at",
            "phone_verification_attempts",
            "phone_verification_expires_at",
            "phone_verification_code_hash",
            "phone_verification_phone",
            "phone_verification_status",
            "phone_verified",
        ):
            batch_op.drop_column(col)
