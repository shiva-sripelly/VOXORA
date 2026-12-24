import { useState } from "react";
import {
  CalendarDays,
  CircleHelp,
  MessageSquareText,
  Phone,
  ShieldAlert,
} from "lucide-react";
import { Card, Input } from "@/components/ui/fields";
import { portalReads, usePortalQuery } from "./api";
import { Pagination, usePages } from "./pagination";
import {
  businessDay,
  Table,
  Empty,
  Load,
  Panel,
  PortalField,
  PortalHeading,
} from "./ui";

const metrics = [
  ["total_calls", "Total calls", Phone],
  ["appointments_booked", "Booked appointments", CalendarDays],
  ["escalations", "Escalations", ShieldAlert],
  ["unanswered_questions", "Unanswered questions", CircleHelp],
  ["leads", "Leads", MessageSquareText],
] as const;

type Trend = {
  date: string;
  calls: number;
  answered: number;
  missed: number;
  failed: number;
  bookings: number;
  cancellations: number;
  leads: number;
  escalations: number;
  gaps: number;
};
function Trends({ zone }: { zone: string }) {
  const [filters, set] = useState(() => ({
    start: businessDay(zone, new Date(Date.now() - 29 * 86400000)),
    end: businessDay(zone),
    group: "day",
    source: "sip",
  }));
  const trends = usePortalQuery(
    "trends",
    (api, signal) =>
      api.request<{
        rows: Trend[];
        outcomes: Record<string, number>;
        booked_calls: number;
        escalated_calls: number;
        average_duration: number | null;
        timezone: string;
      }>("/analytics/trends", { signal, params: filters }),
    [filters],
    Boolean(
      filters.start &&
      filters.end &&
      filters.start <= filters.end &&
      Date.parse(filters.end) - Date.parse(filters.start) <= 365 * 86400000,
    ),
  );
  const rows = trends.data?.rows ?? [];
  const max = Math.max(1, ...rows.map((row) => row.calls));
  const total = rows.reduce((n, r) => n + r.calls, 0);
  return (
    <Panel
      title="Activity over time"
      summary={`Dates use ${zone}. Source filters calls only. Bookings, cancellations, leads, escalations and gaps cover the entire business.`}
    >
      <div className="portal-stack">
        <div className="portal-inline">
          {(["start", "end"] as const).map((key) => (
            <PortalField key={key} label={key === "start" ? "From" : "Through"}>
              <Input
                type="date"
                required
                value={filters[key]}
                onChange={(e) => set({ ...filters, [key]: e.target.value })}
              />
            </PortalField>
          ))}
          <PortalField label="Group by">
            <select
              className="field"
              value={filters.group}
              onChange={(e) => set({ ...filters, group: e.target.value })}
            >
              <option value="day">Day</option>
              <option value="week">Week</option>
              <option value="month">Month</option>
            </select>
          </PortalField>
          <PortalField label="Call source">
            <select
              className="field"
              value={filters.source}
              onChange={(e) => set({ ...filters, source: e.target.value })}
            >
              <option value="sip">Telephone</option>
              <option value="browser">Browser voice</option>
              <option value="simulation">Text simulations</option>
              <option value="all">All including simulations</option>
            </select>
          </PortalField>
        </div>
        {!filters.start ||
        !filters.end ||
        filters.start > filters.end ||
        Date.parse(filters.end) - Date.parse(filters.start) > 365 * 86400000 ? (
          <p role="alert">Select an ordered range of up to 366 days.</p>
        ) : (
          <Load queries={[trends]}>
            {trends.data && (
              <>
                <p>
                  {total} {total === 1 ? "call" : "calls"} · Average completed
                  voice duration:{" "}
                  {trends.data.average_duration === null
                    ? "No completed calls"
                    : trends.data.average_duration + " seconds"}
                </p>
                {total > 0 && (
                  <p>
                    Calls with a booking {trends.data.booked_calls} of {total} (
                    {((100 * trends.data.booked_calls) / total).toFixed(1)}%) ·
                    Calls with an escalation {trends.data.escalated_calls} of{" "}
                    {total} (
                    {((100 * trends.data.escalated_calls) / total).toFixed(1)}%)
                  </p>
                )}
                <p className="muted">
                  Answered means claimed by the voice worker. Missed means a
                  failed SIP call without a worker. Cancellations exclude
                  rescheduling.
                </p>
                {Object.entries(trends.data.outcomes).map(([label, value]) => (
                  <p key={label}>
                    {label}: {value}
                  </p>
                ))}
                {rows.some(
                  (r) =>
                    r.calls +
                    r.bookings +
                    r.cancellations +
                    r.leads +
                    r.escalations +
                    r.gaps,
                ) ? (
                  <Table
                    label="Activity by period"
                    columns={[
                      "Period",
                      "Calls",
                      "Answered",
                      "Missed",
                      "Failed",
                      "Booked",
                      "Cancelled",
                      "Leads",
                      "Escalations",
                      "Gaps",
                    ]}
                    rows={rows.map((r) => ({
                      key: Date.parse(r.date),
                      cells: [
                        r.date,
                        <span>
                          {r.calls}{" "}
                          <meter
                            aria-hidden
                            min={0}
                            max={max}
                            value={r.calls}
                          />
                        </span>,
                        r.answered,
                        r.missed,
                        r.failed,
                        r.bookings,
                        r.cancellations,
                        r.leads,
                        r.escalations,
                        r.gaps,
                      ],
                    }))}
                  />
                ) : (
                  <Empty label="No activity in this range" />
                )}
              </>
            )}
          </Load>
        )}
      </div>
    </Panel>
  );
}

export function Analytics() {
  const business = usePortalQuery("business", portalReads.business);
  const summary = usePortalQuery("summary", portalReads.summary);
  const gaps = usePortalQuery("knowledge-gaps", (api, signal) =>
    api.request<string[]>("/analytics/knowledge-gaps", { signal }),
  );
  const [search, setSearch] = useState("");
  const term = search.trim().toLowerCase();
  const rows =
    gaps.data
      ?.map((question, id) => ({ question, id }))
      .filter((item) => item.question.toLowerCase().includes(term)) ?? [];
  const pages = usePages(rows);
  return (
    <>
      <PortalHeading
        title="Business analytics"
        summary="Current backend totals. Call counts include receptionist simulations."
      />
      <Load queries={[summary]}>
        <div className="portal-metrics">
          {metrics.map(([key, label, Icon]) => (
            <Card key={key}>
              <p className="portal-metric-label">
                <Icon size={16} aria-hidden /> {label}
              </p>
              <p className="portal-metric-value">
                {summary.data?.[key]?.toLocaleString() ?? "—"}
              </p>
            </Card>
          ))}
        </div>
      </Load>
      <Load queries={[business]}>
        {business.data && (
          <Trends key={business.data.timezone} zone={business.data.timezone} />
        )}
      </Load>
      <Panel
        title="Knowledge gaps"
        summary="Review unanswered questions to identify where to add reference material."
      >
        <div className="portal-search">
          <PortalField label="Filter knowledge gaps">
            <Input
              type="search"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                pages.setPage(1);
              }}
            />
          </PortalField>
        </div>
        <Load queries={[gaps]}>
          {rows.length ? (
            <>
              <ol className="portal-gap-list">
                {pages.visible.map((item) => (
                  <li key={item.id}>{item.question}</li>
                ))}
              </ol>
              <Pagination {...pages} total={rows.length} />
            </>
          ) : (
            <Empty
              label={
                gaps.data?.length
                  ? "No questions match the filter"
                  : "No knowledge gaps recorded"
              }
            />
          )}
        </Load>
      </Panel>
    </>
  );
}
