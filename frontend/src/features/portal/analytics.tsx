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
import { Empty, Load, Panel, PortalField, PortalHeading } from "./ui";

const metrics = [
  ["total_calls", "Total calls", Phone],
  ["appointments_booked", "Booked appointments", CalendarDays],
  ["escalations", "Escalations", ShieldAlert],
  ["unanswered_questions", "Unanswered questions", CircleHelp],
  ["leads", "Leads", MessageSquareText],
] as const;

export function Analytics() {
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
