import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { Badge, Button, Input, Textarea } from "@/components/ui/fields";
import { ApiError } from "@/services/api/errors";
import {
  portalReads,
  saveBusiness,
  usePortalMutation,
  usePortalQuery,
  useTenantSession,
  weekdays,
} from "./api";
import type { Business, BusinessChange, Hours } from "./api";
import { Feedback, Load, Panel, PortalField, PortalHeading } from "./ui";
import { PhoneVerification } from "./verification";
import { FormActions, useUnsavedChanges } from "@/routes/workspace-navigation";

export const portalZones = Array.from(
  new Set([
    "UTC",
    Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...(typeof Intl.supportedValuesOf === "function"
      ? Intl.supportedValuesOf("timeZone")
      : []),
  ]),
);

function ProfileForm({ business }: { business: Business }) {
  const { owner } = useTenantSession();
  const update = usePortalMutation(saveBusiness, [
    "business",
    "readiness",
    "availability",
  ]);
  const [error, setError] = useState<unknown>();
  const [edited, setEdited] = useState(false);
  const submitting = useRef(false);
  useUnsavedChanges(owner && edited);
  function read(form: HTMLFormElement) {
    const values = new FormData(form);
    const value = (key: string) => String(values.get(key) ?? "").trim();
    return {
      name: value("name"),
      industry: value("industry"),
      timezone: value("timezone"),
      phone: value("phone") || null,
    };
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!owner || submitting.current || !edited) return;
    const next = read(event.currentTarget);
    const patch: BusinessChange = {};
    if (next.name !== business.name) patch.name = next.name;
    if (next.industry !== business.industry) patch.industry = next.industry;
    if (next.timezone !== business.timezone) patch.timezone = next.timezone;
    if (next.phone !== business.phone) patch.phone = next.phone;
    setError(undefined);
    if (!Object.keys(patch).length) {
      setError(new ApiError("unexpected", "No profile changes to save."));
      return;
    }
    submitting.current = true;
    try {
      await update.mutateAsync(patch);
      setEdited(false);
    } catch {
      /* Feedback is rendered from mutation state. */
    } finally {
      submitting.current = false;
    }
  }

  return (
    <form
      className="portal-form"
      onSubmit={(event) => {
        void submit(event);
      }}
      onChange={(event) => {
        const next = read(event.currentTarget);
        setEdited(
          next.name !== business.name ||
            next.industry !== business.industry ||
            next.timezone !== business.timezone ||
            next.phone !== business.phone,
        );
      }}
    >
      <fieldset className="portal-form-grid" disabled={update.isPending}>
        <PortalField label="Business name">
          <Input
            name="name"
            defaultValue={business.name}
            maxLength={200}
            required
            readOnly={!owner}
          />
        </PortalField>
        <PortalField label="Industry">
          <Input
            name="industry"
            defaultValue={business.industry}
            maxLength={100}
            required
            readOnly={!owner}
          />
        </PortalField>
        <PortalField label="Business timezone">
          <Input
            name="timezone"
            list="portal-timezones"
            spellCheck={false}
            defaultValue={business.timezone}
            maxLength={64}
            required
            readOnly={!owner}
          />
        </PortalField>
        <datalist id="portal-timezones">
          {portalZones.map((zone) => (
            <option key={zone} value={zone} />
          ))}
        </datalist>
        <PortalField label="Business phone">
          <Input
            name="phone"
            type="tel"
            maxLength={40}
            placeholder="+14155552671"
            defaultValue={business.phone ?? ""}
            readOnly={!owner}
          />
        </PortalField>
      </fieldset>
      {owner && (
        <>
          <p className="muted portal-caption">
            Changing the business phone resets verification and deactivates the
            receptionist. Use an international phone number.
          </p>
          <Feedback
            saved
            error={error ?? update.error}
            success={
              update.isSuccess && !error && !edited
                ? "Your business profile has been updated successfully."
                : undefined
            }
          />
          <div className="portal-inline">
            <FormActions busy={update.isPending} dirty={edited} />
            {edited && <Badge tone="warning">Unsaved changes</Badge>}
          </div>
        </>
      )}
    </form>
  );
}

export function ReceptionistForm({ business }: { business: Business }) {
  const { owner } = useTenantSession();
  const update = usePortalMutation(saveBusiness, ["business", "readiness"]);
  const [edited, setEdited] = useState(false);
  useUnsavedChanges(owner && edited);
  const submitting = useRef(false);
  function read(formElement: HTMLFormElement) {
    const form = new FormData(formElement);
    return {
      policies: String(form.get("policies") ?? "").trim(),
      greeting: String(form.get("greeting") ?? ""),
      receptionist_name: String(form.get("receptionist_name") ?? "").trim(),
      fallback_phone: String(form.get("fallback_phone") ?? "").trim() || null,
      transcript_retention_days: Number(form.get("transcript_retention_days")),
    };
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!owner || submitting.current || !edited) return;
    submitting.current = true;
    update.mutate(read(event.currentTarget), {
      onSuccess: () => setEdited(false),
      onSettled: () => {
        submitting.current = false;
      },
    });
  }

  return (
    <form
      className="portal-form"
      onSubmit={submit}
      onChange={(event) => {
        const next = read(event.currentTarget);
        setEdited(
          (Object.keys(next) as (keyof typeof next)[]).some(
            (key) => next[key] !== business[key],
          ),
        );
      }}
    >
      <fieldset className="portal-form" disabled={update.isPending}>
        <div className="portal-form-grid">
          <PortalField label="Receptionist name">
            <Input
              name="receptionist_name"
              required
              maxLength={80}
              defaultValue={business.receptionist_name}
              readOnly={!owner}
            />
          </PortalField>
          <PortalField label="Fallback phone">
            <Input
              name="fallback_phone"
              type="tel"
              maxLength={40}
              defaultValue={business.fallback_phone ?? ""}
              readOnly={!owner}
            />
          </PortalField>
        </div>
        <PortalField label="Greeting">
          <Textarea
            name="greeting"
            defaultValue={business.greeting}
            readOnly={!owner}
          />
        </PortalField>
        <PortalField label="Business policies">
          <Textarea
            name="policies"
            defaultValue={business.policies}
            readOnly={!owner}
          />
        </PortalField>
        <PortalField label="Transcript retention preference (days)">
          <Input
            name="transcript_retention_days"
            type="number"
            required
            min={1}
            max={3650}
            defaultValue={business.transcript_retention_days}
            readOnly={!owner}
          />
        </PortalField>
        <p className="muted portal-caption">
          The retention preference is a saved setting. This screen cannot verify
          retention enforcement.
        </p>
      </fieldset>
      {owner && (
        <>
          <Feedback
            saved
            error={update.error}
            success={
              update.isSuccess && !edited
                ? "Your receptionist settings have been updated successfully."
                : undefined
            }
          />
          <div className="portal-inline">
            <FormActions busy={update.isPending} dirty={edited} />
            {edited && <Badge tone="warning">Unsaved changes</Badge>}
          </div>
        </>
      )}
    </form>
  );
}

export function Settings() {
  const query = usePortalQuery("business", portalReads.business);
  const business = query.data;
  return (
    <>
      <PortalHeading
        title="Business settings"
        summary="Business profile, phone verification, and receptionist preferences."
      />
      <Load queries={[query]}>
        {business && (
          <div className="portal-stack">
            <Panel title="Business profile">
              <ProfileForm business={business} />
            </Panel>
            <Panel title="Phone verification">
              <PhoneVerification business={business} />
            </Panel>
            <Panel title="Receptionist and policies">
              <ReceptionistForm business={business} />
            </Panel>
          </div>
        )}
      </Load>
    </>
  );
}

const dayLabels = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

function HoursForm({ business }: { business: Business }) {
  const { owner } = useTenantSession();
  const update = usePortalMutation(saveBusiness, [
    "business",
    "readiness",
    "availability",
  ]);
  const [hours, setHours] = useState<Hours>(business.hours ?? {});
  const [holidays, setHolidays] = useState(business.holidays ?? []);
  const [holiday, setHoliday] = useState("");
  const [error, setError] = useState<unknown>();
  const [baseline, setBaseline] = useState({
    hours: business.hours ?? {},
    holidays: business.holidays ?? [],
  });
  const edited =
    weekdays.some(
      (day) => String(hours[day] ?? "") !== String(baseline.hours[day] ?? ""),
    ) || String(holidays) !== String(baseline.holidays);
  const submitting = useRef(false);
  useUnsavedChanges(owner && (edited || Boolean(holiday)));
  const change = (day: keyof Hours, range: [string, string] | undefined) => {
    setHours((previous) => ({ ...previous, [day]: range }));
  };

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!owner || submitting.current || !edited) return;
    setError(undefined);
    const invalid = weekdays.find((day) => {
      const range = hours[day];
      return range && (!range[0] || !range[1] || range[0] >= range[1]);
    });
    if (invalid) {
      setError(
        new ApiError(
          "unexpected",
          "Each open day must have a closing time after its opening time.",
        ),
      );
      return;
    }
    submitting.current = true;
    update.mutate(
      { hours, holidays },
      {
        onSuccess: () => {
          setBaseline({ hours, holidays });
          setHoliday("");
        },
        onSettled: () => {
          submitting.current = false;
        },
      },
    );
  }

  return (
    <form className="portal-form" onSubmit={submit}>
      <fieldset className="portal-week" disabled={update.isPending}>
        <legend>Weekly operating hours</legend>
        <div
          className="portal-hours-row portal-hours-labels"
          aria-hidden="true"
        >
          <span>Day</span>
          <span>Opening time</span>
          <span>Closing time</span>
        </div>
        {weekdays.map((day, index) => {
          const range = hours[day];
          return (
            <div className="portal-hours-row" key={day}>
              <label>
                <input
                  type="checkbox"
                  checked={Boolean(range)}
                  disabled={!owner}
                  onChange={(event) =>
                    change(
                      day,
                      event.target.checked ? ["09:00", "17:00"] : undefined,
                    )
                  }
                />{" "}
                {dayLabels[index]}
              </label>
              {range ? (
                <>
                  <Input
                    aria-label={`${dayLabels[index]} opens`}
                    type="time"
                    value={range[0]}
                    readOnly={!owner}
                    onChange={(event) =>
                      change(day, [event.target.value, range[1]])
                    }
                    required
                  />
                  <Input
                    aria-label={`${dayLabels[index]} closes`}
                    type="time"
                    value={range[1]}
                    readOnly={!owner}
                    onChange={(event) =>
                      change(day, [range[0], event.target.value])
                    }
                    required
                  />
                </>
              ) : (
                <span className="muted">Closed</span>
              )}
            </div>
          );
        })}
      </fieldset>
      <fieldset className="portal-stack" disabled={update.isPending}>
        <legend>Holidays</legend>
        {owner && (
          <div className="portal-inline portal-holiday-add">
            <PortalField label="Holiday date">
              <Input
                type="date"
                value={holiday}
                onChange={(event) => setHoliday(event.target.value)}
              />
            </PortalField>
            <Button
              variant="secondary"
              disabled={!holiday || holidays.includes(holiday)}
              onClick={() => {
                setHolidays((previous) => [...previous, holiday].sort());
                setHoliday("");
              }}
            >
              Add holiday
            </Button>
          </div>
        )}
        {holidays.length ? (
          <ul className="portal-holidays">
            {holidays.map((date) => (
              <li key={date}>
                <span>{date}</span>
                {owner && (
                  <Button
                    variant="ghost"
                    aria-label={`Remove holiday ${date}`}
                    onClick={() => {
                      setHolidays((previous) =>
                        previous.filter((item) => item !== date),
                      );
                    }}
                  >
                    Remove
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">No holidays configured.</p>
        )}
      </fieldset>
      {owner && (
        <>
          <Feedback
            saved
            error={error ?? update.error}
            success={
              update.isSuccess && !edited && !error
                ? "Your business hours and holidays have been updated successfully."
                : undefined
            }
          />
          <FormActions busy={update.isPending} dirty={edited} sticky />
        </>
      )}
    </form>
  );
}

export function BusinessHours() {
  const query = usePortalQuery("business", portalReads.business);
  return (
    <>
      <PortalHeading
        title="Hours and holidays"
        summary="Availability is calculated by the server using your business hours and timezone."
      />
      <Load queries={[query]}>
        {query.data && (
          <Panel title="Operating schedule" summary={query.data.timezone}>
            <HoursForm business={query.data} />
          </Panel>
        )}
      </Load>
    </>
  );
}
