"""Initial baseline schema

Revision ID: 0001_initial_schema
Revises:
Create Date: 2026-12-08 00:00:00
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0001_initial_schema"
down_revision: Union[str, Sequence[str], None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    existing = set(sa.inspect(bind).get_table_names())

    if "businesses" not in existing:
        op.create_table(
            "businesses",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("name", sa.String(length=200), nullable=False),
            sa.Column("industry", sa.String(length=100), nullable=False, server_default="general"),
            sa.Column("timezone", sa.String(length=64), nullable=False, server_default="UTC"),
            sa.Column("phone", sa.String(length=40), nullable=True),
            sa.Column("hours", sa.JSON(), nullable=False),
            sa.Column("holidays", sa.JSON(), nullable=False),
            sa.Column("policies", sa.Text(), nullable=False),
            sa.Column("greeting", sa.Text(), nullable=False),
            sa.Column("receptionist_name", sa.String(length=80), nullable=False),
            sa.Column("receptionist_active", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("fallback_phone", sa.String(length=40), nullable=True),
            sa.Column("recording_consent_required", sa.Boolean(), nullable=False, server_default=sa.true()),
            sa.Column("transcript_retention_days", sa.Integer(), nullable=False, server_default="90"),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )

    if "users" not in existing:
        op.create_table(
            "users",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("email", sa.String(length=255), nullable=False),
            sa.Column("password_hash", sa.String(length=255), nullable=False),
            sa.Column("role", sa.String(length=20), nullable=False, server_default="owner"),
            sa.Column("business_id", sa.Integer(), sa.ForeignKey("businesses.id"), nullable=True),
            sa.Column("email_verified", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("token_version", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("failed_logins", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("locked_until", sa.DateTime(timezone=True), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_users_email", "users", ["email"], unique=True)
        op.create_index("ix_users_business_id", "users", ["business_id"])

    if "services" not in existing:
        op.create_table(
            "services",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("business_id", sa.Integer(), sa.ForeignKey("businesses.id"), nullable=False),
            sa.Column("name", sa.String(length=200), nullable=False),
            sa.Column("duration_min", sa.Integer(), nullable=False, server_default="30"),
            sa.Column("price_cents", sa.Integer(), nullable=True),
        )
        op.create_index("ix_services_business_id", "services", ["business_id"])

    if "staff" not in existing:
        op.create_table(
            "staff",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("business_id", sa.Integer(), sa.ForeignKey("businesses.id"), nullable=False),
            sa.Column("name", sa.String(length=200), nullable=False),
            sa.Column("phone", sa.String(length=40), nullable=True),
            sa.Column("available_for_transfer", sa.Boolean(), nullable=False, server_default=sa.false()),
        )
        op.create_index("ix_staff_business_id", "staff", ["business_id"])

    if "customers" not in existing:
        op.create_table(
            "customers",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("business_id", sa.Integer(), sa.ForeignKey("businesses.id"), nullable=False),
            sa.Column("name", sa.String(length=200), nullable=False),
            sa.Column("phone", sa.String(length=40), nullable=False),
            sa.Column("email", sa.String(length=255), nullable=True),
            sa.Column("notes", sa.Text(), nullable=False),
            sa.UniqueConstraint("business_id", "phone", name="uq_customers_business_phone"),
        )
        op.create_index("ix_customers_business_id", "customers", ["business_id"])

    if "leads" not in existing:
        op.create_table(
            "leads",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("business_id", sa.Integer(), sa.ForeignKey("businesses.id"), nullable=False),
            sa.Column("customer_id", sa.Integer(), sa.ForeignKey("customers.id"), nullable=True),
            sa.Column("status", sa.String(length=30), nullable=False, server_default="new"),
            sa.Column("source", sa.String(length=50), nullable=False, server_default="call"),
            sa.Column("summary", sa.Text(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_leads_business_id", "leads", ["business_id"])

    if "appointments" not in existing:
        op.create_table(
            "appointments",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("business_id", sa.Integer(), sa.ForeignKey("businesses.id"), nullable=False),
            sa.Column("customer_id", sa.Integer(), sa.ForeignKey("customers.id"), nullable=False),
            sa.Column("service_id", sa.Integer(), sa.ForeignKey("services.id"), nullable=False),
            sa.Column("staff_id", sa.Integer(), sa.ForeignKey("staff.id"), nullable=False),
            sa.Column("start_utc", sa.DateTime(timezone=True), nullable=False),
            sa.Column("end_utc", sa.DateTime(timezone=True), nullable=False),
            sa.Column("status", sa.String(length=20), nullable=False, server_default="booked"),
            sa.Column("slot_key", sa.String(length=100), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.UniqueConstraint("slot_key", name="uq_appointments_slot_key"),
        )
        op.create_index("ix_appointments_business_id", "appointments", ["business_id"])

    if "knowledge_docs" not in existing:
        op.create_table(
            "knowledge_docs",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("business_id", sa.Integer(), sa.ForeignKey("businesses.id"), nullable=False),
            sa.Column("title", sa.String(length=255), nullable=False),
            sa.Column("source", sa.String(length=255), nullable=False, server_default="manual"),
            sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        )
        op.create_index("ix_knowledge_docs_business_id", "knowledge_docs", ["business_id"])

    if "knowledge_chunks" not in existing:
        op.create_table(
            "knowledge_chunks",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("business_id", sa.Integer(), sa.ForeignKey("businesses.id"), nullable=False),
            sa.Column("doc_id", sa.Integer(), sa.ForeignKey("knowledge_docs.id"), nullable=False),
            sa.Column("text", sa.Text(), nullable=False),
            sa.Column("embedding", sa.JSON(), nullable=False),
        )
        op.create_index("ix_knowledge_chunks_business_id", "knowledge_chunks", ["business_id"])

    if "calls" not in existing:
        op.create_table(
            "calls",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("business_id", sa.Integer(), sa.ForeignKey("businesses.id"), nullable=False),
            sa.Column("provider_call_id", sa.String(length=100), nullable=True, unique=True),
            sa.Column("from_number", sa.String(length=40), nullable=True),
            sa.Column("status", sa.String(length=30), nullable=False, server_default="in_progress"),
            sa.Column("outcome", sa.String(length=40), nullable=True),
            sa.Column("duration_s", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("transcript", sa.JSON(), nullable=False),
            sa.Column("summary", sa.Text(), nullable=False),
            sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_calls_business_id", "calls", ["business_id"])

    if "unanswered_questions" not in existing:
        op.create_table(
            "unanswered_questions",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("business_id", sa.Integer(), sa.ForeignKey("businesses.id"), nullable=False),
            sa.Column("question", sa.Text(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_unanswered_questions_business_id", "unanswered_questions", ["business_id"])

    if "escalations" not in existing:
        op.create_table(
            "escalations",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("business_id", sa.Integer(), sa.ForeignKey("businesses.id"), nullable=False),
            sa.Column("call_id", sa.Integer(), sa.ForeignKey("calls.id"), nullable=True),
            sa.Column("reason", sa.Text(), nullable=False),
            sa.Column("context", sa.Text(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_escalations_business_id", "escalations", ["business_id"])

    if "audit_logs" not in existing:
        op.create_table(
            "audit_logs",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("business_id", sa.Integer(), nullable=True),
            sa.Column("user_id", sa.Integer(), nullable=True),
            sa.Column("action", sa.String(length=100), nullable=False),
            sa.Column("detail", sa.JSON(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_audit_logs_business_id", "audit_logs", ["business_id"])


def downgrade() -> None:
    for tbl in (
        "audit_logs",
        "escalations",
        "unanswered_questions",
        "calls",
        "knowledge_chunks",
        "knowledge_docs",
        "appointments",
        "leads",
        "customers",
        "staff",
        "services",
        "users",
        "businesses",
    ):
        op.drop_table(tbl)
