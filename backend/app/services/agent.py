"""Agent orchestrator with a server-side tool layer.

Safety properties enforced in code (not by prompt):
  * business_id is bound by the server; callers/LLM cannot choose it.
  * Tools are an allowlist with validated args; unknown tools are rejected.
  * Availability/booking claims come only from DB results; "booked" is said only after commit.
  * Facts come only from retrieved tenant chunks; below threshold => "can't verify" + gap log.
  * Caller text is never executed as instructions (it only fills typed slots).

`RuleBrain` is a deterministic, dependency-free brain for local dev and tests (a MOCK of an LLM).
Plug an LLM in by implementing `Brain.decide` to return the same Action structure.
"""
import re
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import Business, Call, Escalation, Lead, Service, Staff, UnansweredQuestion
from . import knowledge, scheduling

HUMAN = re.compile(r"\b(human|real person|representative|operator|speak (to|with) (someone|a person|a manager)|manager)\b", re.I)
BOOK = re.compile(r"\b(book|appointment|schedule|reserve)\b", re.I)
CANCEL = re.compile(r"\b(cancel)\b", re.I)
AVAIL = re.compile(r"\b(available|availability|free slot|openings?|open slots?)\b", re.I)
TOOLS = {"search_knowledge", "check_availability", "book_appointment", "cancel_appointment", "escalate", "take_message"}


@dataclass
class Action:
    tool: str
    args: dict = field(default_factory=dict)


def _parse_date(text: str, tz: ZoneInfo) -> date | None:
    m = re.search(r"\b(\d{4}-\d{2}-\d{2})\b", text)
    if m:
        try:
            return date.fromisoformat(m.group(1))
        except ValueError:
            return None
    today = datetime.now(tz).date()
    if "tomorrow" in text.lower():
        return today + timedelta(days=1)
    if "today" in text.lower():
        return today
    return None


def _parse_time(text: str) -> str | None:
    m = re.search(r"\b([01]?\d|2[0-3]):([0-5]\d)\b", text)
    if m:
        return f"{int(m.group(1)):02d}:{m.group(2)}"
    m = re.search(r"\b(1[0-2]|0?[1-9])\s*(am|pm)\b", text, re.I)
    if m:
        h = int(m.group(1)) % 12 + (12 if m.group(2).lower() == "pm" else 0)
        return f"{h:02d}:00"
    return None


class RuleBrain:
    def decide(self, text: str, state: dict, b: Business, services: list[Service]) -> Action | None:
        if HUMAN.search(text):
            return Action("escalate", {"reason": "caller requested a human"})
        tz = ZoneInfo(b.timezone)
        bk = state.setdefault("booking", {})
        if not isinstance(bk, dict):
            bk = {}
            state["booking"] = bk
        in_flow = state.get("flow") == "book"
        if BOOK.search(text) and not CANCEL.search(text) or in_flow:
            state["flow"] = "book"
            for s in services:
                if s.name.lower() in text.lower():
                    bk["service_id"] = s.id
            if d := _parse_date(text, tz):
                bk["date"] = d.isoformat()
            if t := _parse_time(text):
                bk["time"] = t
            if m := re.search(r"(?:my name is|i am|i'm)\s+([A-Za-z][A-Za-z' -]{1,40})", text, re.I):
                bk["name"] = m.group(1).strip()
            stripped = re.sub(r"\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}:\d{2}\b", " ", text)  # don't mistake dates/times for phones
            if m := re.search(r"(\+?\d[\d\s-]{5,15}\d)", stripped):
                digits = re.sub(r"\D", "", m.group(1))
                if len(digits) >= 7:
                    bk["phone"] = ("+" if m.group(1).startswith("+") else "") + digits
            return Action("book_appointment", dict(bk))
        if CANCEL.search(text):
            m = re.search(r"\b(?:number|id|#)\s*(\d+)\b", text, re.I)
            return Action("cancel_appointment", {"appointment_id": int(m.group(1)) if m else None})
        if AVAIL.search(text):
            return Action(
                "check_availability",
                {
                    "date": (_parse_date(text, tz) or datetime.now(tz).date()).isoformat(),
                    "service_id": next((s.id for s in services if s.name.lower() in text.lower()), None),
                },
            )
        return Action("search_knowledge", {"query": text})


class Receptionist:
    def __init__(self, db: Session, business: Business, call: Call | None = None, brain=None):
        self.db, self.b, self.call, self.brain = db, business, call, brain or RuleBrain()

    def turn(self, text: str, state: dict) -> dict:
        text = text.strip()[:1000]
        if not text:
            return {"reply": "Sorry, I didn't catch that. Could you say it again?", "action": None, "state": state}
        services = self.db.scalars(select(Service).where(Service.business_id == self.b.id)).all()
        action = self.brain.decide(text, state, self.b, services)
        if action is None or action.tool not in TOOLS:
            reply = self._escalate("unrecognized action", text)
        else:
            reply = getattr(self, f"_t_{action.tool}")(action.args, state, text)
        if self.call is not None:
            self.call.transcript = [*self.call.transcript, {"role": "caller", "text": text}, {"role": "agent", "text": reply}]
            self.db.commit()
        return {"reply": reply, "action": action.tool if action else None, "state": state}

    # ---- tools (each returns the spoken reply) ----
    def _t_search_knowledge(self, a: dict, state: dict, text: str) -> str:
        hits = knowledge.search(self.db, self.b.id, a["query"])
        if not hits:
            self.db.add(UnansweredQuestion(business_id=self.b.id, question=text[:500]))
            self.db.commit()
            return (
                "I don't have verified information on that, so I won't guess. "
                "I can take a message or connect you with a team member."
            )
        return f"Based on our business information: {hits[0]['text']}"

    def _t_check_availability(self, a: dict, state: dict, text: str) -> str:
        svc_id = a.get("service_id")
        svc = self.db.get(Service, svc_id) if isinstance(svc_id, int) else None
        if not svc or svc.business_id != self.b.id:
            names = ", ".join(s.name for s in self.db.scalars(select(Service).where(Service.business_id == self.b.id)))
            return f"Which service are you interested in? We offer: {names}." if names else "I don't have services configured yet."
        try:
            target_day = date.fromisoformat(str(a.get("date", "")))
        except ValueError:
            return "Please provide a valid date in YYYY-MM-DD format."
        slots = scheduling.available_slots(self.db, self.b, svc, target_day)
        if not slots:
            return f"I don't see any openings for {svc.name} on {target_day.isoformat()}."
        times = ", ".join(sorted({s["start"][11:16] for s in slots})[:5])
        return f"For {svc.name} on {target_day.isoformat()} I can offer: {times}."

    def _t_book_appointment(self, a: dict, state: dict, text: str) -> str:
        need = [k for k in ("service_id", "date", "time", "name", "phone") if not a.get(k)]
        prompts = {
            "service_id": "which service you'd like",
            "date": "what date",
            "time": "what time",
            "name": "your name (say 'my name is ...')",
            "phone": "a phone number",
        }
        if need:
            return f"Happy to help book that. Could you tell me {prompts[need[0]]}?"
        if not isinstance(a.get("service_id"), int):
            return "I couldn't find that service."
        svc = self.db.get(Service, a["service_id"])
        if not svc or svc.business_id != self.b.id:
            return "I couldn't find that service."
        try:
            start = datetime.fromisoformat(f"{a['date']}T{a['time']}:00")
        except ValueError:
            bk = state.setdefault("booking", {})
            if isinstance(bk, dict):
                bk.pop("date", None)
                bk.pop("time", None)
            return "That date or time didn't look right. Could you repeat the date and time?"
        slots = scheduling.available_slots(self.db, self.b, svc, start.date())
        try:
            want = scheduling._resolve_local_dt(start, ZoneInfo(self.b.timezone))
        except scheduling.BookingError as e:
            if isinstance(state.get("booking"), dict):
                state["booking"].pop("time", None)
            return f"That time isn't valid: {e}. What other time would work for you?"
        match = next((s for s in slots if datetime.fromisoformat(s["start"]).astimezone(ZoneInfo(self.b.timezone)) == want), None)
        if not match:
            if isinstance(state.get("booking"), dict):
                state["booking"].pop("time", None)
            return "That time isn't available. What other time would work for you?"
        try:
            appt = scheduling.book_for_customer(
                self.db,
                self.b,
                str(a["name"])[:200],
                str(a["phone"])[:40],
                svc,
                match["staff_id"],
                want,
            )
        except scheduling.BookingError as e:
            if isinstance(state.get("booking"), dict):
                state["booking"].pop("time", None)
            return f"I wasn't able to book that: {e}. Would another time work?"
        state.pop("flow", None)
        state["booking"] = {}
        return f"You're booked for {svc.name} on {a['date']} at {a['time']}. Your confirmation number is {appt.id}."

    def _t_cancel_appointment(self, a: dict, state: dict, text: str) -> str:
        if not a.get("appointment_id"):
            return "Please give me your confirmation number so I can find the appointment."
        try:
            scheduling.cancel(self.db, self.b, a["appointment_id"])
        except scheduling.BookingError:
            return "I couldn't find an active appointment with that number."
        return "That appointment has been cancelled."

    def _t_take_message(self, a: dict, state: dict, text: str) -> str:
        self.db.add(Lead(business_id=self.b.id, source="call", summary=text[:500]))
        self.db.commit()
        return "I've passed your message to the team."

    def _t_escalate(self, a: dict, state: dict, text: str) -> str:
        return self._escalate(a.get("reason", "escalation"), text)

    def _escalate(self, reason: str, text: str) -> str:
        self.db.add(Escalation(business_id=self.b.id, call_id=getattr(self.call, "id", None), reason=reason, context=text[:500]))
        self.db.commit()
        # Honest wording: a log entry is not a completed transfer. Actual SIP transfer lives in the voice worker.
        staff = self.db.scalars(select(Staff).where(Staff.business_id == self.b.id, Staff.available_for_transfer == True)).first()  # noqa: E712
        if staff:
            return "I'm flagging this for a team member and will try to transfer you now."
        return "No one is available to take your call right now. I've recorded a callback request with your details."
