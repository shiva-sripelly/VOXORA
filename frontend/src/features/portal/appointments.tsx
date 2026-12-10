import { useRef, useState } from "react";
import { useIsMutating } from "@tanstack/react-query";
import type { FormEvent } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, List } from "lucide-react";
import { Badge, Button, Input } from "@/components/ui/fields";
import { Dialog } from "@/components/ui/overlays";
import type { ApiClient } from "@/services/api/client";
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
}: {
  timezone: string;
  services: Service[];
  staff: Staff[];
  existing?: Appointment;
  initialDay: string;
  onDone: (message: string) => void;
}) {
  const today = businessDay(timezone);
  const [day, setDay] = useState(initialDay < today ? today : initialDay);
  const [service, setService] = useState(
    existing?.service_id ?? services[0]?.id ?? 0,
  );
  const [staffId, setStaffId] = useState(existing?.staff_id ?? 0);
  const [selected, setSelected] = useState("");
  const availability = usePortalQuery(
    "availability",
    (api, signal) => readAvailability(api, signal, service, day),
    [service, day],
    Boolean(service && day),
  );
  const bookAction = usePortalMutation(book, [
    "appointments",
    "availability",
    "summary",
    "customers",
  ]);
  const moveAction = usePortalMutation(reschedule, [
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
    if (busy || !slot) return;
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
    } catch {
      setSelected("");
      void availability.refetch();
    }
  }

  return (
    <form
      className="portal-form"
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
      <Feedback error={error} />
      <Button type="submit" loading={busy} disabled={!slot}>
        {existing ? "Confirm reschedule" : "Confirm booking"}
      </Button>
    </form>
  );
}

function CancelForm({
  appointment,
  done,
  dismiss,
}: {
  appointment: Appointment;
  done: (message: string) => void;
  dismiss: () => void;
}) {
  const mutation = usePortalMutation(cancel, [
    "appointments",
    "availability",
    "summary",
  ]);
  return (
    <div className="portal-stack">
      <Feedback error={mutation.error} />
      <div className="portal-inline portal-actions">
        <Button
          variant="secondary"
          disabled={mutation.isPending}
          onClick={dismiss}
        >
          Keep appointment
        </Button>
        <Button
          loading={mutation.isPending}
          onClick={() =>
            mutation.mutate(appointment.id, {
              onSuccess: () => done("Appointment cancelled."),
            })
          }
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
}: {
  timezone: string;
  appointments: Appointment[];
  staff: Staff[];
  services: Service[];
}) {
  const [view, setView] = useState<"list" | "calendar">("calendar");
  const [day, setDay] = useState(() => businessDay(timezone));
  const [action, setAction] = useState<Action>();
  const [success, setSuccess] = useState("");
  const focusReturn = useRef<HTMLButtonElement | null>(null);
  const writePending = useIsMutating() > 0;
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
  function done(message: string) {
    setAction(undefined);
    setSuccess(message);
  }
  function open(next: Action, trigger: HTMLButtonElement) {
    focusReturn.current = trigger;
    setSuccess("");
    setAction(next);
  }

  return (
    <>
      <PortalHeading
        title="Appointments"
        summary={`Availability and appointments in ${timezone}.`}
      >
        <Button
          onClick={(event) => open({ kind: "book" }, event.currentTarget)}
          disabled={!services.length || !staff.length}
        >
          Book appointment
        </Button>
      </PortalHeading>
      <Feedback success={success} />
      {(!services.length || !staff.length) && (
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
            columns={["Start", "Service", "Staff", "Status", "Actions"]}
            rows={selected.map((item) => ({
              key: item.id,
              cells: [
                businessTime(item.start_utc, timezone),
                services.find((service) => service.id === item.service_id)
                  ?.name ?? `Service #${item.service_id}`,
                staff.find((member) => member.id === item.staff_id)?.name ??
                  `Staff #${item.staff_id}`,
                <Badge tone={item.status === "booked" ? "success" : "neutral"}>
                  {item.status}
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
          if (!open && !writePending) setAction(undefined);
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          (focusReturn.current?.isConnected
            ? focusReturn.current
            : document.getElementById("main-content")
          )?.focus();
        }}
        title={title}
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
              dismiss={() => setAction(undefined)}
            />
          ) : (
            <BookingForm
              services={services}
              staff={staff}
              timezone={timezone}
              initialDay={day}
              existing={
                action.kind === "reschedule" ? action.appointment : undefined
              }
              onDone={done}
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
    <Load queries={[business, appointments, services, staff]}>
      {business.data && appointments.data && services.data && staff.data && (
        <AppointmentManager
          timezone={business.data.timezone}
          appointments={appointments.data}
          services={services.data}
          staff={staff.data}
        />
      )}
    </Load>
  );
}
