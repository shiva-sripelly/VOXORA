import { Link } from "react-router";
import {
  ArrowRight,
  CalendarDays,
  CircleHelp,
  MessageSquareText,
  Phone,
  ShieldAlert,
} from "lucide-react";
import { useState } from "react";
import { Badge, ButtonLink, Card } from "@/components/ui/fields";
import { portalReads, usePortalQuery, useTenantSession } from "./api";
import {
  businessTime,
  Empty,
  Load,
  Panel,
  PortalHeading,
  Table,
  toDate,
} from "./ui";

const metrics = [
  ["appointments_booked", "Booked appointments", CalendarDays],
  ["leads", "Leads & messages", MessageSquareText],
  ["total_calls", "Calls and simulations", Phone],
  ["escalations", "Escalations", ShieldAlert],
  ["unanswered_questions", "Unanswered questions", CircleHelp],
] as const;

export function Dashboard() {
  const { owner, identity } = useTenantSession();
  const [referenceTime] = useState(Date.now);
  const business = usePortalQuery("business", portalReads.business);
  const summary = usePortalQuery("summary", portalReads.summary);
  const readiness = usePortalQuery("readiness", portalReads.readiness);
  const appointments = usePortalQuery("appointments", portalReads.appointments);
  const zone = business.data?.timezone ?? "UTC";
  const rows = (appointments.data ?? [])
    .filter(
      (row) =>
        row.status === "booked" &&
        toDate(row.start_utc).getTime() > referenceTime,
    )
    .slice(0, 5);
  return (
    <>
      <PortalHeading
        title="Business workspace"
        summary={
          business.data?.name ?? "Activity and setup for your workspace."
        }
      >
        <ButtonLink>
          <Link to="/app/appointments">
            Manage appointments <ArrowRight size={16} aria-hidden />
          </Link>
        </ButtonLink>
      </PortalHeading>
      <p className="portal-identity">
        <Badge tone="info">
          {owner ? "Business owner" : "Business employee"}
        </Badge>{" "}
        <span>{identity.email}</span>
      </p>
      <Load queries={[summary]}>
        <div className="portal-metrics">
          {metrics.map(([key, label, Icon]) => (
            <Card key={key}>
              <div className="portal-metric-label">
                <Icon size={17} aria-hidden /> {label}
              </div>
              <div className="portal-metric-value">
                {summary.data?.[key]?.toLocaleString() ?? "—"}
              </div>
            </Card>
          ))}
        </div>
      </Load>
      <div className="portal-grid portal-grid--dashboard">
        <Panel
          title="Upcoming appointments"
          summary="Booked appointments in your business timezone."
        >
          <Load queries={[appointments, business]}>
            {rows.length ? (
              <Table
                label="Upcoming appointments"
                columns={["Appointment", "Starts", "Status"]}
                rows={rows.map((row) => ({
                  key: row.id,
                  cells: [
                    `#${row.id}`,
                    businessTime(row.start_utc, zone),
                    <Badge tone="success">Booked</Badge>,
                  ],
                }))}
              />
            ) : (
              <Empty label="No upcoming appointments" />
            )}
          </Load>
        </Panel>
        <Panel title="Receptionist readiness">
          <Load queries={[readiness, business]}>
            <div className="portal-stack">
              <Badge
                tone={
                  business.data?.receptionist_active ? "success" : "neutral"
                }
              >
                {business.data?.receptionist_active
                  ? "Activated"
                  : "Not activated"}
              </Badge>
              {readiness.data?.ready ? (
                <p className="muted">
                  Business setup is complete.{" "}
                  {readiness.data.telephony_configured
                    ? "Inbound routing is configured. Live verification is required."
                    : "Inbound phone routing is not configured."}
                </p>
              ) : (
                <ul className="portal-list">
                  {readiness.data?.missing.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              )}
              {owner && (
                <ButtonLink variant="secondary">
                  <Link to="/app/onboarding">
                    Review onboarding <ArrowRight size={16} aria-hidden />
                  </Link>
                </ButtonLink>
              )}
            </div>
          </Load>
        </Panel>
      </div>
    </>
  );
}
