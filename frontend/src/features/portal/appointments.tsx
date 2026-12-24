import { useRef, useState } from "react";
import { Link } from "react-router";
import { useIsMutating } from "@tanstack/react-query";
import type { FormEvent } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, List } from "lucide-react";
import { Badge, Button, Input } from "@/components/ui/fields";
import { Dialog } from "@/components/ui/overlays";
import type { ApiClient } from "@/services/api/client";
import { normalizeApiError } from "@/services/api/errors";
import { FormActions, useUnsavedChanges } from "@/routes/workspace-navigation";
import {
  portalReads,
  readAvailability,
  usePortalMutation,
  usePortalQuery,
} from "./api";
import type { Appointment, Booking, Service, Slot, Staff } from "./api";
import {
  businessDay,
  businessTime,
  Empty,
  Feedback,
  Load,
  Panel,
  PortalField,
  PortalHeading,
  Table,
  toDate,
} from "./ui";

const book = (api: ApiClient, data: Booking) =>
  api.request<{ id: number; start_utc: string }, Booking>("/appointments", {
    method: "POST",
    data,
  });
const cancel = (api: ApiClient, id: number) =>
  api.request<{ ok: true }>(`/appointments/${id}/cancel`, { method: "POST" });
const reschedule = (api: ApiClient, data: { id: number; start: string }) =>
  api.request<{ id: number; start_utc: string }>(
    `/appointments/${data.id}/reschedule`,
    { method: "POST", params: { start: data.start } },
  );

type Action =
  | { kind: "book" }
  | { kind: "cancel" | "reschedule"; appointment: Appointment };
type SlotKey = string;

function slotKey(slot: Slot): SlotKey {
  return `${slot.staff_id}|${slot.start}`;
}

export function monthCells(month: string) {
  const [year, monthNumber] = month.split("-").map(Number) as [number, number];
  const first = new Date(Date.UTC(year, monthNumber - 1, 1));
  const blank = (first.getUTCDay() + 6) % 7;
  const length = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return [
    ...Array.from({ length: blank }, () => null),
    ...Array.from(
      { length },
      (_, index) => `${month}-${String(index + 1).padStart(2, "0")}`,
    ),
  ];
}

function Calendar({
  selected,
  timezone,
  appointments,
  choose,
}: {
  selected: string;
  timezone: string;
  appointments: Appointment[];
  choose: (day: string) => void;
}) {
  const [month, setMonth] = useState(selected.slice(0, 7));
  const counts = new Map<string, number>();
  for (const item of appointments) {
    if (item.status !== "booked") continue;
    const day = businessDay(timezone, toDate(item.start_utc));
    counts.set(day, (counts.get(day) ?? 0) + 1);
  }
  const monthDate = new Date(month + "-01T12:00:00Z");
  const title = new Intl.DateTimeFormat(undefined, {
    timeZone: "UTC",
    month: "long",
    year: "numeric",
  }).format(monthDate);
  function move(offset: number) {
    monthDate.setUTCMonth(monthDate.getUTCMonth() + offset);
    setMonth(monthDate.toISOString().slice(0, 7));
  }
  const today = businessDay(timezone);

  return (
    <section className="portal-calendar" aria-label="Appointment calendar">
      <div className="portal-calendar-header">
        <button
          className="icon-button"
          type="button"
          aria-label="Previous month"
          onClick={() => move(-1)}
        >
          <ChevronLeft size={19} aria-hidden />
        </button>
        <strong aria-live="polite">{title}</strong>
        <button
          className="icon-button"
          type="button"
          aria-label="Next month"
          onClick={() => move(1)}
        >
          <ChevronRight size={19} aria-hidden />
        </button>
      </div>
      <div className="portal-calendar-grid">
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((label) => (
          <span className="portal-calendar-weekday" key={label}>
            {label}
          </span>
        ))}
        {monthCells(month).map((day, index) =>
          day ? (
            <button
              type="button"
              className="portal-calendar-day"
              key={day}
              aria-label={`${day}, ${counts.get(day) ?? 0} booked appointments`}
              aria-pressed={selected === day}
              aria-current={today === day ? "date" : undefined}
              onClick={() => choose(day)}
            >
              <span>{Number(day.slice(-2))}</span>
              {counts.has(day) && <small>{counts.get(day)}</small>}
            </button>
          ) : (
            <span key={`blank-${index}`} aria-hidden />
          ),
        )}
      </div>
    </section>
  );
}

function BookingForm({
  timezone,
  services,
  staff,
  existing,
  initialDay,
  onDone,
  onBack,
  onUncertain,
  discard,
  onEdit,
  onContinue,
  onDiscard,
}: {
  timezone: string;
  services: Service[];
  staff: Staff[];
  existing?: Appointment;
  initialDay: string;
  onDone: (message: string) => void;
  onBack: () => void;
  onUncertain: () => void;
  discard: boolean;
  onEdit: () => void;
  onContinue: () => void;
  onDiscard: () => void;
}) {
  const today = businessDay(timezone);
  const [day, setDay] = useState(initialDay < today ? today : initialDay);
  const [service, setService] = useState(
    existing?.service_id ?? services[0]?.id ?? 0,
  );
  const [staffId, setStaffId] = useState(existing?.staff_id ?? 0);
  const [selected, setSelected] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const locked = useRef(false);
  const availability = usePortalQuery(
    "availability",
    (api, signal) => readAvailability(api, signal, service, day, existing?.id),
    [service, day, existing?.id],
    Boolean(service && day),
  );
  const bookAction = usePortalMutation(book, [
    "appointments",
    "availability",
    "summary",
    "customers",
    "customer-detail",
    "trends",
  ]);
  const moveAction = usePortalMutation(reschedule, [
    "customer-detail",
    "trends",
    "call-detail",
    "appointments",
    "availability",
    "summary",
  ]);
  const slots = (availability.data ?? []).filter(
    (slot) => !staffId || slot.staff_id === staffId,
  );
  const slot = slots.find((item) => slotKey(item) === selected);
  const busy = bookAction.isPending || moveAction.isPending;
  const error = bookAction.error ?? moveAction.error;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked.current || discard || uncertain || !slot) return;
    locked.current = true;
    try {
      if (existing) {
        await moveAction.mutateAsync({ id: existing.id, start: slot.start });
        onDone("Appointment rescheduled.");
      } else {
        const form = new FormData(event.currentTarget);
        const name = String(form.get("customer_name") ?? "").trim();
        const phone = String(form.get("customer_phone") ?? "").trim();
        if (!name || !phone) return;
        await bookAction.mutateAsync({
          service_id: service,
          staff_id: slot.staff_id,
          start: slot.start,
          customer_name: name,
          customer_phone: phone,
        });
        onDone("Appointment booked.");
      }
    } catch (issue) {
      const failure = normalizeApiError(issue);
      if (
        failure.code === "network" ||
        failure.code === "timeout" ||
        (failure.status ?? 0) >= 500
      ) {
        setUncertain(true);
        onUncertain();
      }
      setSelected("");
      void availability.refetch();
    } finally {
      locked.current = false;
    }
  }

  return (
    <form
      className="portal-form"
      onChange={onEdit}
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      <div className="portal-form-grid">
        <PortalField label="Service">
          <select
            className="field"
            value={service}
            disabled={Boolean(existing) || busy}
            onChange={(event) => {
              setService(Number(event.target.value));
              setSelected("");
            }}
          >
            {!services.length && <option value={0}>No services</option>}
            {services.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </PortalField>
        <PortalField label="Staff">
          <select
            className="field"
            value={staffId}
            disabled={Boolean(existing) || busy}
            onChange={(event) => {
              setStaffId(Number(event.target.value));
              setSelected("");
            }}
          >
            <option value={0}>Any staff</option>
            {staff.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </PortalField>
      </div>
      <PortalField label="Appointment date">
        <Input
          type="date"
          min={today}
          value={day}
          required
          readOnly={busy}
          onChange={(event) => {
            setDay(event.target.value);
            setSelected("");
          }}
        />
      </PortalField>
      {service > 0 && day && (
        <Load queries={[availability]}>
          {slots.length > 0 ? (
            <PortalField label="Available time">
              <select
                className="field"
                value={slot ? selected : ""}
                required
                disabled={busy}
                onChange={(event) => setSelected(event.target.value)}
              >
                <option value="">Select a time</option>
                {slots.map((item) => (
                  <option key={slotKey(item)} value={slotKey(item)}>
                    {businessTime(item.start, timezone, true)} · {item.staff}
                  </option>
                ))}
              </select>
            </PortalField>
          ) : (
            <Empty
              label="No available times"
              detail="Choose a different day or staff member."
            />
          )}
        </Load>
      )}
      {!existing && (
        <div className="portal-form-grid">
          <PortalField label="Customer name">
            <Input
              name="customer_name"
              required
              pattern=".*\S.*"
              maxLength={200}
              readOnly={busy}
            />
          </PortalField>
          <PortalField label="Customer phone">
            <Input
              name="customer_phone"
              type="tel"
              required
              pattern=".*\S.*"
              maxLength={40}
              readOnly={busy}
            />
          </PortalField>
        </div>
      )}
      {existing && (
        <p className="muted portal-caption">
          A successful change replaces the original booking. The server keeps
          the original if the new time cannot be booked.
        </p>
      )}
      {uncertain ? (
        <p role="alert">
          The server did not confirm the outcome. Review the refreshed
          appointments list before making another booking.
        </p>
      ) : (
        <Feedback inline error={error} />
      )}
      {discard ? (
        <div className="portal-stack">
          <strong>Unsaved changes</strong>
          <p>
            You have unsaved changes. Are you sure you want to leave this page?
          </p>
          <div className="popup-actions popup-actions--paired">
            <Button variant="secondary" onClick={onContinue}>
              Continue editing
            </Button>
            <Button className="popup-danger" onClick={onDiscard}>
              Discard changes
            </Button>
          </div>
        </div>
      ) : (
        <FormActions
          label={existing ? "Confirm reschedule" : "Confirm booking"}
          busy={busy}
          dirty={Boolean(slot) && !uncertain}
          onBack={onBack}
        />
      )}
    </form>
  );
}

function CancelForm({
  appointment,
  done,
  dismiss,
  onUncertain,
}: {
  appointment: Appointment;
  done: (message: string) => void;
  dismiss: () => void;
  onUncertain: () => void;
}) {
  const mutation = usePortalMutation(cancel, [
    "trends",
    "customer-detail",
    "call-detail",
    "appointments",
    "availability",
    "summary",
  ]);
  const [uncertain, setUncertain] = useState(false);
  const locked = useRef(false);
  return (
    <div className="portal-stack">
      {uncertain ? (
        <p role="alert">
          The server did not confirm cancellation. Review the refreshed
          appointments list.
        </p>
      ) : (
        <Feedback inline error={mutation.error} />
      )}
      <div className="portal-inline portal-actions">
        <Button
          variant="secondary"
          data-safe-action
          disabled={mutation.isPending}
          onClick={dismiss}
        >
          Keep appointment
        </Button>
        <Button
          className="popup-danger"
          loading={mutation.isPending}
          disabled={uncertain}
          onClick={() => {
            if (locked.current || uncertain) return;
            locked.current = true;
            mutation.mutate(appointment.id, {
              onSuccess: () => done("Appointment cancelled."),
              onError: (error) => {
                const failure = normalizeApiError(error);
                if (
                  failure.code === "network" ||
                  failure.code === "timeout" ||
                  (failure.status ?? 0) >= 500
                ) {
                  setUncertain(true);
                  onUncertain();
                }
              },
              onSettled: () => {
                locked.current = false;
              },
            });
          }}
        >
          Cancel appointment
        </Button>
      </div>
    </div>
  );
}

function AppointmentManager({
  timezone,
  appointments,
  staff,
  services,
  reconcile,
}: {
  timezone: string;
  appointments: Appointment[];
  staff: Staff[];
  services: Service[];
  reconcile: () => Promise<boolean>;
}) {
  const [view, setView] = useState<"list" | "calendar">("calendar");
  const [day, setDay] = useState(() => businessDay(timezone));
  const [action, setAction] = useState<Action>();
  const [draft, setDraft] = useState<"clean" | "edited" | "confirm">("clean");
  const [success, setSuccess] = useState("");
  const [review, setReview] = useState<"pending" | "ready" | "failed">();
  const focusReturn = useRef<HTMLButtonElement | null>(null);
  const writePending = useIsMutating() > 0;
  useUnsavedChanges(draft !== "clean");
  const selected =
    view === "list"
      ? appointments
      : appointments.filter(
          (item) => businessDay(timezone, toDate(item.start_utc)) === day,
        );
  const title =
    !action || action.kind === "book"
      ? "Book appointment"
      : action.kind === "reschedule"
        ? "Reschedule appointment"
        : "Cancel appointment?";
  function close() {
    setAction(undefined);
    setDraft("clean");
  }
  function requestClose() {
    if (writePending) return;
    if (draft === "clean") close();
    else setDraft(draft === "edited" ? "confirm" : "edited");
  }
  function done(message: string) {
    close();
    setSuccess(message);
  }
  function open(next: Action, trigger: HTMLButtonElement) {
    if (review) return;
    focusReturn.current = trigger;
    setSuccess("");
    setAction(next);
  }
  async function refreshReview() {
    setView("list");
    setReview("pending");
    setReview((await reconcile()) ? "ready" : "failed");
  }

  return (
    <>
      <PortalHeading
        title="Appointments"
        summary={`Availability and appointments in ${timezone}.`}
      >
        <Button
          onClick={(event) => open({ kind: "book" }, event.currentTarget)}
          disabled={
            Boolean(review) ||
            !services.some((s) => s.active !== false) ||
            !staff.some((s) => s.active !== false)
          }
        >
          Book appointment
        </Button>
      </PortalHeading>
      {review && (
        <div className="portal-notice" role="status">
          Review the appointments list to check whether the last request took
          effect.
          {review === "failed" && (
            <Button variant="secondary" onClick={() => void refreshReview()}>
              Reload appointments
            </Button>
          )}
          {review === "ready" && (
            <Button variant="secondary" onClick={() => setReview(undefined)}>
              I reviewed the appointments
            </Button>
          )}
        </div>
      )}
      <Feedback
        saved={Boolean(success && success !== "Appointment cancelled.")}
        success={success || undefined}
        onBack={() => setView("list")}
      />
      {(!services.some((s) => s.active !== false) ||
        !staff.some((s) => s.active !== false)) && (
        <p className="muted portal-notice">
          Booking requires at least one service and staff member.
        </p>
      )}
      <Panel title="Schedule">
        <div
          className="portal-inline portal-view-options"
          role="group"
          aria-label="Appointment view"
        >
          <Button
            variant={view === "calendar" ? "primary" : "secondary"}
            aria-pressed={view === "calendar"}
            onClick={() => setView("calendar")}
          >
            <CalendarDays size={16} aria-hidden /> Calendar
          </Button>
          <Button
            variant={view === "list" ? "primary" : "secondary"}
            aria-pressed={view === "list"}
            onClick={() => setView("list")}
          >
            <List size={16} aria-hidden /> List
          </Button>
        </div>
        {view === "calendar" && (
          <Calendar
            selected={day}
            timezone={timezone}
            appointments={appointments}
            choose={setDay}
          />
        )}
        {view === "calendar" && (
          <h3 className="portal-day-label">Appointments for {day}</h3>
        )}
        {selected.length ? (
          <Table
            label="Appointments"
            columns={[
              "Start",
              "Service",
              "Staff",
              "Customer",
              "Status",
              "Actions",
            ]}
            rows={selected.map((item) => ({
              key: item.id,
              cells: [
                businessTime(item.start_utc, timezone),
                services.find((service) => service.id === item.service_id)
                  ?.name ?? `Service #${item.service_id}`,
                staff.find((member) => member.id === item.staff_id)?.name ??
                  `Staff #${item.staff_id}`,
                item.customer_id ? (
                  <Link to={"/app/customers?customer=" + item.customer_id}>
                    Customer #{item.customer_id}
                  </Link>
                ) : (
                  "—"
                ),
                <Badge tone={item.status === "booked" ? "success" : "neutral"}>
                  {item.replaced_by ? "Rescheduled" : item.status}
                </Badge>,
                item.status === "booked" ? (
                  <div className="portal-inline portal-table-actions">
                    <Button
                      variant="ghost"
                      onClick={(event) =>
                        open(
                          { kind: "reschedule", appointment: item },
                          event.currentTarget,
                        )
                      }
                    >
                      Reschedule
                    </Button>
                    <Button
                      variant="ghost"
                      onClick={(event) =>
                        open(
                          { kind: "cancel", appointment: item },
                          event.currentTarget,
                        )
                      }
                    >
                      Cancel
                    </Button>
                  </div>
                ) : (
                  "—"
                ),
              ],
            }))}
          />
        ) : (
          <Empty
            label={
              view === "list"
                ? "No appointments yet"
                : "No appointments on this day"
            }
          />
        )}
      </Panel>
      <Dialog
        open={Boolean(action)}
        onOpenChange={(open) => {
          if (!open) requestClose();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          (focusReturn.current?.isConnected
            ? focusReturn.current
            : document.getElementById("main-content")
          )?.focus();
        }}
        title={title}
        tone={action?.kind === "cancel" ? "warning" : "info"}
        dismissible={!writePending}
        description={
          action?.kind === "cancel"
            ? `Cancel appointment #${action.appointment.id} and release its time slot?`
            : "Times come from the business availability API."
        }
      >
        {action &&
          (action.kind === "cancel" ? (
            <CancelForm
              appointment={action.appointment}
              done={done}
              dismiss={close}
              onUncertain={() => void refreshReview()}
            />
          ) : (
            <BookingForm
              services={services.filter((s) => s.active !== false)}
              staff={staff.filter((s) => s.active !== false)}
              timezone={timezone}
              initialDay={day}
              existing={
                action.kind === "reschedule" ? action.appointment : undefined
              }
              onDone={done}
              onBack={requestClose}
              onUncertain={() => {
                setDraft("clean");
                void refreshReview();
              }}
              discard={draft === "confirm"}
              onEdit={() => setDraft("edited")}
              onContinue={() => setDraft("edited")}
              onDiscard={close}
            />
          ))}
      </Dialog>
    </>
  );
}

export function Appointments() {
  const business = usePortalQuery("business", portalReads.business);
  const appointments = usePortalQuery("appointments", portalReads.appointments);
  const services = usePortalQuery("services", portalReads.services);
  const staff = usePortalQuery("staff", portalReads.staff);
  return (
    <Load
      queries={[
        business,
        ...(!appointments.data ? [appointments] : []),
        services,
        staff,
      ]}
    >
      {business.data && appointments.data && services.data && staff.data && (
        <AppointmentManager
          timezone={business.data.timezone}
          appointments={appointments.data}
          services={services.data}
          staff={staff.data}
          reconcile={async () => (await appointments.refetch()).isSuccess}
        />
      )}
    </Load>
  );
}
