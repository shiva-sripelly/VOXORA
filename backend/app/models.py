"""Schema. Every tenant-owned table carries business_id; all queries filter on it."""
from __future__ import annotations

import enum
from datetime import datetime, timezone

from pgvector.sqlalchemy import Vector
from sqlalchemy import JSON, Boolean, CheckConstraint, DateTime, ForeignKey, Index, Integer, String, Text, UniqueConstraint, func, true, false
from sqlalchemy.orm import Mapped, mapped_column, relationship, validates

from .db import Base


def now() -> datetime:
    return datetime.now(timezone.utc)


class Role(str, enum.Enum):
    owner = "owner"
    employee = "employee"


class Business(Base):
    __tablename__ = "businesses"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(200))
    industry: Mapped[str] = mapped_column(String(100), default="general")
    timezone: Mapped[str] = mapped_column(String(64), default="UTC")
    phone: Mapped[str | None] = mapped_column(String(40), unique=True, index=True)
    phone_verified: Mapped[bool] = mapped_column(Boolean, default=False)
    phone_verification_status: Mapped[str] = mapped_column(String(20), default="unverified")
    phone_verification_phone: Mapped[str | None] = mapped_column(String(40))
    phone_verification_code_hash: Mapped[str | None] = mapped_column(String(128))
    phone_verification_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    phone_verification_attempts: Mapped[int] = mapped_column(Integer, default=0)
    phone_verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # {"mon": ["09:00","17:00"], ...}; missing day = closed
    hours: Mapped[dict] = mapped_column(JSON, default=dict)
    holidays: Mapped[list] = mapped_column(JSON, default=list)  # ["2026-12-25"]
    policies: Mapped[str] = mapped_column(Text, default="")
    greeting: Mapped[str] = mapped_column(Text, default="Thank you for calling. How can I help?")
    receptionist_name: Mapped[str] = mapped_column(String(80), default="Alex")
    receptionist_active: Mapped[bool] = mapped_column(Boolean, default=False)
    fallback_phone: Mapped[str | None] = mapped_column(String(40))
    recording_consent_required: Mapped[bool] = mapped_column(Boolean, default=True)
    transcript_retention_days: Mapped[int] = mapped_column(Integer, default=90)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class User(Base):
    __tablename__ = "users"
    __table_args__ = (CheckConstraint("role IN ('owner', 'employee')", name="ck_users_tenant_role"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True)
    password_hash: Mapped[str] = mapped_column(String(255))
    role: Mapped[str] = mapped_column(String(20), default=Role.owner.value)
    business_id: Mapped[int] = mapped_column(ForeignKey("businesses.id"), index=True)
    email_verified: Mapped[bool] = mapped_column(Boolean, default=False)
    token_version: Mapped[int] = mapped_column(Integer, default=0)  # bump to revoke sessions
    failed_logins: Mapped[int] = mapped_column(Integer, default=0)
    locked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class Admin(Base):
    __tablename__ = "admins"
    __table_args__ = (
        CheckConstraint("email = lower(trim(email)) AND length(email) > 0", name="ck_admins_email_normalized"),
        CheckConstraint("token_version >= 0 AND failed_logins >= 0", name="ck_admins_security_counters"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    legacy_user_id: Mapped[int | None] = mapped_column(unique=True)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True)
    password_hash: Mapped[str] = mapped_column(String(255))
    is_active: Mapped[bool] = mapped_column(Boolean, server_default=true())
    email_verified: Mapped[bool] = mapped_column(Boolean, server_default=false())
    token_version: Mapped[int] = mapped_column(server_default="0")
    failed_logins: Mapped[int] = mapped_column(server_default="0")
    locked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=now)

    @validates("email")
    def normalize_email(self, _, email: str) -> str:
        return email.strip().lower()


class SessionFields:
    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    token_version: Mapped[int] = mapped_column(Integer)
    proof_hash: Mapped[str] = mapped_column(String(64))
    active_hash: Mapped[str] = mapped_column(String(64))
    rotated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class RefreshSession(SessionFields, Base):
    __tablename__ = "refresh_sessions"
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)


class AdminRefreshSession(SessionFields, Base):
    __tablename__ = "admin_refresh_sessions"
    admin_id: Mapped[int] = mapped_column(ForeignKey("admins.id", ondelete="CASCADE"), index=True)


class ReceiptFields:
    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    consumed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class RefreshReceipt(ReceiptFields, Base):
    __tablename__ = "refresh_receipts"
    session_id: Mapped[str] = mapped_column(ForeignKey("refresh_sessions.id", ondelete="CASCADE"), primary_key=True)


class AdminRefreshReceipt(ReceiptFields, Base):
    __tablename__ = "admin_refresh_receipts"
    session_id: Mapped[str] = mapped_column(ForeignKey("admin_refresh_sessions.id", ondelete="CASCADE"), primary_key=True)


class Service(Base):
    __tablename__ = "services"
    active: Mapped[bool] = mapped_column(Boolean, default=True, server_default=true())
    id: Mapped[int] = mapped_column(primary_key=True)
    business_id: Mapped[int] = mapped_column(ForeignKey("businesses.id"), index=True)
    name: Mapped[str] = mapped_column(String(200))
    duration_min: Mapped[int] = mapped_column(Integer, default=30)
    price_cents: Mapped[int | None] = mapped_column(Integer)


class Staff(Base):
    __tablename__ = "staff"
    active: Mapped[bool] = mapped_column(Boolean, default=True, server_default=true())
    service_ids: Mapped[list | None] = mapped_column(JSON)
    hours: Mapped[dict | None] = mapped_column(JSON)
    leave: Mapped[list | None] = mapped_column(JSON)
    id: Mapped[int] = mapped_column(primary_key=True)
    business_id: Mapped[int] = mapped_column(ForeignKey("businesses.id"), index=True)
    name: Mapped[str] = mapped_column(String(200))
    phone: Mapped[str | None] = mapped_column(String(40))
    available_for_transfer: Mapped[bool] = mapped_column(Boolean, default=False)


class Customer(Base):
    __tablename__ = "customers"
    archived: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    __table_args__ = (UniqueConstraint("business_id", "phone"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    business_id: Mapped[int] = mapped_column(ForeignKey("businesses.id"), index=True)
    name: Mapped[str] = mapped_column(String(200))
    phone: Mapped[str] = mapped_column(String(40))
    email: Mapped[str | None] = mapped_column(String(255))
    notes: Mapped[str] = mapped_column(Text, default="")


class Lead(Base):
    __tablename__ = "leads"
    staff_id: Mapped[int | None] = mapped_column(ForeignKey("staff.id"))
    notes: Mapped[str | None] = mapped_column(Text)
    id: Mapped[int] = mapped_column(primary_key=True)
    business_id: Mapped[int] = mapped_column(ForeignKey("businesses.id"), index=True)
    customer_id: Mapped[int | None] = mapped_column(ForeignKey("customers.id"))
    status: Mapped[str] = mapped_column(String(30), default="new")
    source: Mapped[str] = mapped_column(String(50), default="call")
    summary: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    call_id: Mapped[int | None] = mapped_column(ForeignKey("calls.id", ondelete="SET NULL"), index=True)


class Appointment(Base):
    __tablename__ = "appointments"
    call_id: Mapped[int | None] = mapped_column(ForeignKey("calls.id", ondelete="SET NULL"), index=True)
    replaced_by: Mapped[int | None] = mapped_column(Integer)
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    __table_args__ = (
        UniqueConstraint("slot_key"),
        Index("ix_appointments_business_start", "business_id", "start_utc"),
        Index("ix_appointments_staff_status_window", "staff_id", "status", "start_utc", "end_utc"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    business_id: Mapped[int] = mapped_column(ForeignKey("businesses.id"), index=True)
    customer_id: Mapped[int] = mapped_column(ForeignKey("customers.id"))
    service_id: Mapped[int] = mapped_column(ForeignKey("services.id"))
    staff_id: Mapped[int] = mapped_column(ForeignKey("staff.id"))
    start_utc: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    end_utc: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    status: Mapped[str] = mapped_column(String(20), default="booked")  # booked|cancelled
    # DB-level double-booking guard: "<staff>:<start-iso>" while booked, NULL when cancelled.
    slot_key: Mapped[str | None] = mapped_column(String(100))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class KnowledgeDoc(Base):
    __tablename__ = "knowledge_docs"
    fingerprint: Mapped[str | None] = mapped_column(String(64))
    __table_args__ = (Index("ux_docs_tenant_content", "business_id", "fingerprint", unique=True),)
    id: Mapped[int] = mapped_column(primary_key=True)
    business_id: Mapped[int] = mapped_column(ForeignKey("businesses.id"), index=True)
    title: Mapped[str] = mapped_column(String(255))
    source: Mapped[str] = mapped_column(String(255), default="manual")
    version: Mapped[int] = mapped_column(Integer, default=1)
    chunks: Mapped[list["KnowledgeChunk"]] = relationship(cascade="all, delete-orphan", passive_deletes=True)


class KnowledgeChunk(Base):
    __tablename__ = "knowledge_chunks"
    __table_args__ = (Index("ix_knowledge_semantic_profile", "business_id", "semantic_provider", "semantic_model", "semantic_dimensions"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    business_id: Mapped[int] = mapped_column(ForeignKey("businesses.id"), index=True)
    doc_id: Mapped[int] = mapped_column(ForeignKey("knowledge_docs.id", ondelete="CASCADE"), index=True)
    text: Mapped[str] = mapped_column(Text)
    embedding: Mapped[list] = mapped_column(JSON)
    semantic_embedding: Mapped[list[float] | None] = mapped_column(
        JSON(none_as_null=True).with_variant(Vector(), "postgresql")
    )
    semantic_provider: Mapped[str | None] = mapped_column(String(32))
    semantic_model: Mapped[str | None] = mapped_column(String(128))
    semantic_dimensions: Mapped[int | None] = mapped_column(Integer)


class Call(Base):
    __tablename__ = "calls"
    transcript_deleted: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    customer_id: Mapped[int | None] = mapped_column(ForeignKey("customers.id"), index=True)
    __table_args__ = (Index("ix_calls_business_started", "business_id", "started_at"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    business_id: Mapped[int] = mapped_column(ForeignKey("businesses.id"), index=True)
    provider_call_id: Mapped[str | None] = mapped_column(String(100), unique=True)  # idempotency
    from_number: Mapped[str | None] = mapped_column(String(40))
    status: Mapped[str] = mapped_column(String(30), default="in_progress")
    outcome: Mapped[str | None] = mapped_column(String(40))
    duration_s: Mapped[int] = mapped_column(Integer, default=0)
    transcript: Mapped[list] = mapped_column(JSON, default=list)
    session_state: Mapped[dict] = mapped_column(JSON, default=dict)
    summary: Mapped[str] = mapped_column(Text, default="")
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    voice_source: Mapped[str | None] = mapped_column(String(16))
    voice_ticket_hash: Mapped[str | None] = mapped_column(String(64), unique=True)
    voice_room: Mapped[str | None] = mapped_column(String(160), unique=True)
    voice_participant: Mapped[str | None] = mapped_column(String(160))
    voice_job: Mapped[str | None] = mapped_column(String(160))
    voice_user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    voice_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    voice_ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    voice_failure: Mapped[str | None] = mapped_column(String(40))
    voice_utterance: Mapped[int | None] = mapped_column(Integer)
    voice_reply: Mapped[str | None] = mapped_column(Text)


class VoiceTurn(Base):
    __tablename__ = "voice_turns"
    call_id: Mapped[int] = mapped_column(ForeignKey("calls.id", ondelete="CASCADE"), primary_key=True)
    sequence: Mapped[int] = mapped_column(Integer, primary_key=True)
    utterance_hash: Mapped[str] = mapped_column(String(64))


class UnansweredQuestion(Base):
    __tablename__ = "unanswered_questions"
    id: Mapped[int] = mapped_column(primary_key=True)
    business_id: Mapped[int] = mapped_column(ForeignKey("businesses.id"), index=True)
    question: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class Escalation(Base):
    __tablename__ = "escalations"
    id: Mapped[int] = mapped_column(primary_key=True)
    business_id: Mapped[int] = mapped_column(ForeignKey("businesses.id"), index=True)
    call_id: Mapped[int | None] = mapped_column(ForeignKey("calls.id"))
    reason: Mapped[str] = mapped_column(Text)
    context: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    status: Mapped[str] = mapped_column(String(20), default="open")
    staff_id: Mapped[int | None] = mapped_column(ForeignKey("staff.id", ondelete="SET NULL"))
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Handoff(Base):
    __tablename__ = "handoffs"
    call_id: Mapped[int] = mapped_column(ForeignKey("calls.id", ondelete="CASCADE"), primary_key=True)
    escalation_id: Mapped[int] = mapped_column(ForeignKey("escalations.id", ondelete="CASCADE"), unique=True)
    staff_id: Mapped[int | None] = mapped_column(ForeignKey("staff.id", ondelete="SET NULL"))
    status: Mapped[str] = mapped_column(String(20))
    reason: Mapped[str | None] = mapped_column(String(30))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class AuditLog(Base):
    __tablename__ = "audit_logs"
    __table_args__ = (CheckConstraint(
        "(actor_type IN ('owner', 'employee') AND user_id IS NOT NULL AND admin_id IS NULL AND legacy_user_id IS NULL) OR "
        "(actor_type = 'admin' AND admin_id IS NOT NULL AND user_id IS NULL AND legacy_user_id IS NULL) OR "
        "(actor_type = 'system' AND admin_id IS NULL AND user_id IS NULL AND legacy_user_id IS NULL) OR "
        "(actor_type = 'legacy_user' AND legacy_user_id IS NOT NULL AND user_id IS NULL AND admin_id IS NULL)",
        name="ck_audit_logs_actor",
    ),)
    id: Mapped[int] = mapped_column(primary_key=True)
    business_id: Mapped[int | None] = mapped_column(Integer, index=True)
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", name="fk_audit_logs_user"))
    admin_id: Mapped[int | None] = mapped_column(ForeignKey("admins.id", name="fk_audit_logs_admin"), index=True)
    legacy_user_id: Mapped[int | None] = mapped_column(Integer)
    actor_type: Mapped[str] = mapped_column(String(20), server_default="system")
    action: Mapped[str] = mapped_column(String(100))
    detail: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
