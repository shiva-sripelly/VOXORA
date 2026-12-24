import { useEffect, useMemo, useState } from "react";
import { ChevronRight } from "lucide-react";
import { Link, useParams } from "react-router";
import { Badge, Input, Button } from "@/components/ui/fields";
import { usePopup } from "@/components/ui/popups";
import {
  usePortalMutation,
  usePortalQuery,
  useTenantSession,
} from "@/features/portal/api";
import { privateQueryKey } from "@/features/session/session";
import { Pagination } from "@/features/portal/pagination";
import {
  Empty,
  Feedback,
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
  const [page, setPage] = useState(prior?.page ?? 1);
  const [term, setTerm] = useState(search);
  useEffect(() => {
    const timer = setTimeout(() => setTerm(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);
  const filters = {
    q: term,
    status,
    simulations_only: simulationsOnly,
    offset: (page - 1) * 15,
  };
  const calls = usePortalQuery(
    "calls",
    (api, signal) => readCalls(api, signal, filters),
    [filters],
  );
  const rows = calls.data?.items ?? [];
  const total = calls.data?.total ?? 0;
  const last = Math.max(1, Math.ceil(total / 15));
  if (calls.data && page > last) setPage(last);
  useEffect(() => {
    if (calls.data)
      queryClient.setQueryData(viewKey, {
        search,
        status,
        simulationsOnly,
        page,
      });
  }, [calls.data, page, queryClient, search, simulationsOnly, status, viewKey]);
  const statuses = [
    "completed",
    "connecting",
    "expired",
    "failed",
    "in_progress",
  ];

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
              maxLength={100}
              placeholder="ID, caller, status, or outcome"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(1);
              }}
            />
          </PortalField>
          <PortalField label="Call status">
            <select
              className="field"
              value={status}
              onChange={(event) => {
                setStatus(event.target.value);
                setPage(1);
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
                setPage(1);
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
                rows={rows.map((call) => ({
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
              <Pagination
                page={page}
                last={last}
                setPage={setPage}
                total={total}
              />
            </>
          ) : (
            <Empty
              label={
                term || status || simulationsOnly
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
  const { owner } = useTenantSession();
  const popup = usePopup();
  const remove = usePortalMutation(
    (api, id: number) =>
      api.request<void>(`/calls/${id}/transcript`, { method: "DELETE" }),
    ["calls", "call-detail", "escalation-detail"],
  );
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
                  {detail.data.from === "web-test" && <Badge>Simulation</Badge>}
                  {detail.data.from && !detail.data.from.startsWith("web-") && (
                    <p>Caller: {detail.data.from}</p>
                  )}
                  {detail.data.customer_id && (
                    <Link
                      to={"/app/customers?customer=" + detail.data.customer_id}
                    >
                      Customer #{detail.data.customer_id}
                    </Link>
                  )}
                  {!!detail.data.appointments?.length && (
                    <Link to="/app/appointments">
                      Appointments: {detail.data.appointments.join(", ")}
                    </Link>
                  )}
                  {!!detail.data.escalations?.length && (
                    <Link to="/app/escalations">
                      Escalations: {detail.data.escalations.join(", ")}
                    </Link>
                  )}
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
                {owner &&
                  !detail.data.deleted &&
                  (detail.data.transcript.length > 0 ||
                    detail.data.summary) && (
                    <Button
                      variant="secondary"
                      disabled={remove.isPending}
                      onClick={() =>
                        popup({
                          title: "Delete transcript?",
                          description:
                            "Permanently delete the transcript, summary and escalation context. Call metadata, appointments and separate lead messages remain.",
                          tone: "warning",
                          secondary: { label: "Cancel" },
                          primary: {
                            label: "Delete transcript",
                            destructive: true,
                            run: () => remove.mutate(id),
                          },
                        })
                      }
                    >
                      Delete transcript
                    </Button>
                  )}
                <Feedback
                  inline
                  error={remove.error}
                  success={remove.isSuccess ? "Transcript deleted." : undefined}
                />
                {detail.data.transcript.length ? (
                  <Transcript entries={detail.data.transcript} />
                ) : (
                  <Empty
                    label={
                      detail.data.deleted
                        ? "Transcript deleted or expired"
                        : "No transcript entries yet"
                    }
                  />
                )}
              </Panel>
            </div>
          )}
        </Load>
      )}
    </>
  );
}
