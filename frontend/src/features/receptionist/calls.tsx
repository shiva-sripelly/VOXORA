import { useEffect, useMemo, useState } from "react";
import { ChevronRight } from "lucide-react";
import { Link, useParams } from "react-router";
import { Badge, Input } from "@/components/ui/fields";
import { usePortalQuery, useTenantSession } from "@/features/portal/api";
import { privateQueryKey } from "@/features/session/session";
import { Pagination, usePages } from "@/features/portal/pagination";
import {
  Empty,
  Load,
  Panel,
  PortalField,
  PortalHeading,
  Table,
} from "@/features/portal/ui";
import { readCall, readCalls } from "./api";
import { Transcript } from "./transcript";
import "./receptionist.css";

export function Calls() {
  const calls = usePortalQuery("calls", readCalls);
  const { queryClient, scope } = useTenantSession();
  const viewKey = useMemo(
    () => privateQueryKey(scope, "call-history-view"),
    [scope],
  );
  const prior = queryClient.getQueryData<{
    search: string;
    status: string;
    simulationsOnly: boolean;
    page: number;
  }>(viewKey);
  const [search, setSearch] = useState(prior?.search ?? "");
  const [status, setStatus] = useState(prior?.status ?? "");
  const [simulationsOnly, setSimulationsOnly] = useState(
    prior?.simulationsOnly ?? false,
  );
  const term = search.trim().toLowerCase();
  const rows =
    calls.data?.filter(
      (call) =>
        (!status || call.status === status) &&
        (!simulationsOnly || call.from === "web-test") &&
        [
          String(call.id),
          call.from,
          call.status,
          call.outcome,
          call.from === "web-test" ? "simulation" : null,
        ].some((value) => value?.toLowerCase().includes(term)),
    ) ?? [];
  const pagination = usePages(rows, 15, prior?.page);
  useEffect(() => {
    if (calls.data)
      queryClient.setQueryData(viewKey, {
        search,
        status,
        simulationsOnly,
        page: pagination.page,
      });
  }, [
    calls.data,
    pagination.page,
    queryClient,
    search,
    simulationsOnly,
    status,
    viewKey,
  ]);
  const statuses = [...new Set(calls.data?.map((call) => call.status))].sort();

  return (
    <>
      <PortalHeading
        title="Call history"
        summary="Review recorded call sessions and their saved text transcripts."
      />
      <Panel title="Calls">
        <div className="portal-inline portal-filters">
          <PortalField label="Filter calls">
            <Input
              type="search"
              placeholder="ID, caller, status, or outcome"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                pagination.setPage(1);
              }}
            />
          </PortalField>
          <PortalField label="Call status">
            <select
              className="field"
              value={status}
              onChange={(event) => {
                setStatus(event.target.value);
                pagination.setPage(1);
              }}
            >
              <option value="">All statuses</option>
              {statuses.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </PortalField>
          <label className="portal-inline portal-filter-check">
            <input
              type="checkbox"
              checked={simulationsOnly}
              onChange={(event) => {
                setSimulationsOnly(event.target.checked);
                pagination.setPage(1);
              }}
            />{" "}
            Simulations only
          </label>
        </div>
        <Load queries={[calls]}>
          {rows.length ? (
            <>
              <Table
                label="Calls"
                columns={[
                  "Call",
                  "Caller",
                  "Status",
                  "Outcome",
                  "Transcript entries",
                  "Details",
                ]}
                rows={pagination.visible.map((call) => ({
                  key: call.id,
                  cells: [
                    `#${call.id}`,
                    call.from === "web-test" ? (
                      <Badge tone="info">Simulation</Badge>
                    ) : call.source === "browser" ? (
                      <Badge tone="info">Browser voice</Badge>
                    ) : call.source === "sip" ? (
                      <Badge tone="info">Telephone</Badge>
                    ) : (
                      (call.from ?? "Unavailable")
                    ),
                    <Badge>{call.status}</Badge>,
                    call.outcome || "—",
                    call.turns,
                    <Link
                      className="portal-row-link"
                      to={`/app/calls/${call.id}`}
                      aria-label={`View call ${call.id}`}
                    >
                      View <ChevronRight size={15} aria-hidden />
                    </Link>,
                  ],
                }))}
              />
              <Pagination {...pagination} total={rows.length} />
            </>
          ) : (
            <Empty
              label={
                calls.data?.length
                  ? "No calls match the filters"
                  : "No calls recorded yet"
              }
            />
          )}
        </Load>
      </Panel>
    </>
  );
}

export function CallTranscript() {
  const { callId } = useParams();
  const id = callId && /^[1-9]\d*$/.test(callId) ? Number(callId) : 0;
  const valid = id > 0 && Number.isSafeInteger(id);
  const detail = usePortalQuery(
    "call-detail",
    (api, signal) => readCall(api, id, signal),
    [id],
    valid,
  );
  return (
    <>
      <PortalHeading
        title={valid ? `Call #${id}` : "Call unavailable"}
        summary="Saved conversation and call summary."
      />
      {!valid ? (
        <Empty label="The call identifier is invalid" />
      ) : (
        <Load queries={[detail]}>
          {detail.data && (
            <div className="portal-stack">
              <Panel title="Call summary">
                <div className="portal-stack">
                  <Badge>{detail.data.status}</Badge>
                  {detail.data.source && (
                    <p className="muted">
                      {detail.data.source === "sip"
                        ? "Telephone"
                        : "Browser voice"}
                      {detail.data.ended_at &&
                      typeof detail.data.duration_s === "number"
                        ? ` · ${detail.data.duration_s}s`
                        : ""}
                      {detail.data.failure ? " · Session ended early" : ""}
                    </p>
                  )}
                  <p className="conversation-summary">
                    {detail.data.summary ||
                      "No summary was supplied for this call."}
                  </p>
                </div>
              </Panel>
              <Panel title="Transcript">
                {detail.data.transcript.length ? (
                  <Transcript entries={detail.data.transcript} />
                ) : (
                  <Empty label="No transcript entries yet" />
                )}
              </Panel>
            </div>
          )}
        </Load>
      )}
    </>
  );
}
