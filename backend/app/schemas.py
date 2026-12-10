from datetime import date, datetime, time
import re
from typing import Annotated

from pydantic import BaseModel, EmailStr, Field, field_validator

from .services.phone import normalize_e164

VALID_DAYS = {"mon", "tue", "wed", "thu", "fri", "sat", "sun"}
HHMM_RE = re.compile(r"^(?:[01]\d|2[0-3]):[0-5]\d$")


NewPassword = Annotated[str, Field(min_length=10, max_length=128)]


class RegisterIn(BaseModel):
    email: EmailStr
    password: NewPassword
    business_name: str = Field(min_length=1, max_length=200)
    industry: str = "general"
    timezone: str = "UTC"


class LoginIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=128)


class SessionLogoutIn(BaseModel):
    session_id: str = Field(pattern=r"^[a-f0-9]{32}$")


class BusinessUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    industry: str | None = Field(default=None, min_length=1, max_length=100)
    timezone: str | None = Field(default=None, min_length=1, max_length=64)
    phone: str | None = Field(default=None, max_length=40)
    hours: dict[str, list[str]] | None = None
    holidays: list[str] | None = None
    policies: str | None = None
    greeting: str | None = None
    receptionist_name: str | None = Field(default=None, min_length=1, max_length=80)
    fallback_phone: str | None = Field(default=None, max_length=40)
    transcript_retention_days: int | None = Field(default=None, ge=1, le=3650)

    @field_validator("phone", "fallback_phone")
    @classmethod
    def _validate_phone(cls, v: str | None) -> str | None:
        if v is None:
            return None
        return normalize_e164(v)

    @field_validator("hours")
    @classmethod
    def _validate_hours(cls, v: dict[str, list[str]] | None) -> dict[str, list[str]] | None:
        if v is None:
            return None
        for day, window in v.items():
            if day not in VALID_DAYS:
                raise ValueError(f"Invalid day key '{day}'; expected one of {sorted(VALID_DAYS)}")
            if not isinstance(window, list) or len(window) != 2:
                raise ValueError(f"Hours for '{day}' must be a [open, close] pair")
            start_s, end_s = window
            if not HHMM_RE.match(start_s) or not HHMM_RE.match(end_s):
                raise ValueError(f"Hours for '{day}' must use HH:MM 24-hour format")
            if time.fromisoformat(start_s) >= time.fromisoformat(end_s):
                raise ValueError(f"Opening time must be before closing time for '{day}'")
        return v

    @field_validator("holidays")
    @classmethod
    def _validate_holidays(cls, v: list[str] | None) -> list[str] | None:
        if v is None:
            return None
        normalized = []
        for item in v:
            try:
                normalized.append(date.fromisoformat(item).isoformat())
            except ValueError as exc:
                raise ValueError(f"Invalid holiday date '{item}'; expected YYYY-MM-DD") from exc
        return normalized


class PhoneVerifyConfirmIn(BaseModel):
    code: str = Field(min_length=4, max_length=12, pattern=r"^\d+$")


class ServiceIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    duration_min: int = Field(default=30, ge=5, le=480)
    price_cents: int | None = Field(default=None, ge=0)


class StaffIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    phone: str | None = Field(default=None, max_length=40)
    available_for_transfer: bool = False

    @field_validator("phone")
    @classmethod
    def _validate_staff_phone(cls, v: str | None) -> str | None:
        if v is None:
            return None
        return normalize_e164(v)


class DocIn(BaseModel):
    title: str = Field(min_length=1, max_length=255)
    text: str = Field(min_length=1, max_length=200_000)


class BookIn(BaseModel):
    service_id: int
    staff_id: int
    start: datetime
    customer_name: str = Field(min_length=1, max_length=200)
    customer_phone: str = Field(min_length=1, max_length=40)


class TurnIn(BaseModel):
    text: str = Field(max_length=1000)
    state: dict = Field(default_factory=dict)
    call_id: int | None = None
