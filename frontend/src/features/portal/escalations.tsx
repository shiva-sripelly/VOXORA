import { useState } from "react";
import { Link } from "react-router";
import { Badge, Button } from "@/components/ui/fields";
import type { ApiClient } from "@/services/api/client";
import { BackButton } from "@/routes/workspace-navigation";
import {
  portalReads,
  usePortalMutation,
  usePortalQuery,
  useTenantSession,
} from "./api";
import type { Escalation } from "./api";
import {
  Empty,
  Feedback,
  Load,
  Panel,
  PortalField,
  Table,
  PortalHeading,
} from "./ui";

type Change = { status?: "open" | "resolved"; staff_id?: number | null };
const update = (api: ApiClient, input: { id: number; change: Change }) =>
  api.request<{ ok: boolean }, Change>(`/escalations/${input.id}`, {
    method: "PATCH",
    data: input.change,
  });

export function Escalations() {
  const { owner } = useTenantSession();
  const list = usePortalQuery("escalations", portalReads.escalations);
  const staff = usePortalQuery("staff", portalReads.staff);
  const change = usePortalMutation(update, [
    "escalations",
    "escalation-detail",
  ]);
  const [selected, setSelected] = useState<number>();
  const detail = usePortalQuery(
    "escalation-detail",
    (api, signal) =>
      api.request<Escalation>(`/escalations/${selected}`, { signal }),
    [selected],
    Boolean(selected),
  );
  const item = detail.data;
  return (
    <>
      <PortalHeading
        title="Escalations"
        summary="Review requests for human assistance and transfer outcomes."
      />
      <Panel title="Follow-up queue">
        <div className="portal-stack">
          <Load queries={[list]}>
            {list.data?.length ? (
              <Table
                label="Escalation queue"
                columns={["Reason", "Status", "Handoff", "Details"]}
                rows={list.data.map((row) => ({
                  key: row.id,
                  cells: [
                    row.reason,
                    <Badge>{row.status}</Badge>,
                    row.handoff_status ?? "Follow-up",
                    <Button
                      variant="ghost"
                      onClick={() => {
                        change.reset();
                        setSelected(row.id);
                      }}
                    >
                      View escalation #{row.id}
                    </Button>,
                  ],
                }))}
              />
            ) : (
              <Empty label="No escalations yet" />
            )}
          </Load>
          {selected && (
            <Load queries={[detail]}>
              {item && (
                <div className="portal-stack">
                  <BackButton onBack={() => setSelected(undefined)} />
                  <strong>{item.reason}</strong>
                  <p>
                    Assigned staff:{" "}
                    {staff.data?.find((member) => member.id === item.staff_id)
                      ?.name ??
                      (item.staff_id
                        ? "Staff #" + item.staff_id
                        : "Unassigned")}
                  </p>
                  <Feedback inline error={staff.error} />
                  <p className="muted">
                    {new Date(item.created_at).toLocaleString()}
                  </p>
                  {item.context && <p>{item.context}</p>}
                  {item.call_id && (
                    <Link to={`/app/calls/${item.call_id}`}>
                      View related call
                    </Link>
                  )}
                  {item.messages?.map((message) => (
                    <p key={message.id}>{message.summary}</p>
                  ))}
                  {owner && (
                    <div className="portal-inline">
                      <PortalField label="Assigned staff">
                        <select
                          value={item.staff_id ?? ""}
                          disabled={change.isPending || !staff.data}
                          onChange={(event) =>
                            change.mutate({
                              id: item.id,
                              change: {
                                staff_id: event.target.value
                                  ? Number(event.target.value)
                                  : null,
                              },
                            })
                          }
                        >
                          <option value="">Unassigned</option>
                          {staff.data
                            ?.filter(
                              (member) =>
                                member.active !== false ||
                                member.id === item.staff_id,
                            )
                            .map((member) => (
                              <option value={member.id} key={member.id}>
                                {member.name}
                              </option>
                            ))}
                        </select>
                      </PortalField>
                      <Button
                        variant="secondary"
                        disabled={change.isPending}
                        onClick={() =>
                          change.mutate({
                            id: item.id,
                            change: {
                              status:
                                item.status === "resolved"
                                  ? "open"
                                  : "resolved",
                            },
                          })
                        }
                      >
                        {item.status === "resolved"
                          ? "Reopen escalation"
                          : "Resolve escalation"}
                      </Button>
                    </div>
                  )}
                  <Feedback
                    error={change.error}
                    success={
                      change.isSuccess
                        ? change.variables?.change.status === "resolved"
                          ? "Escalation resolved."
                          : change.variables?.change.status === "open"
                            ? "Escalation reopened."
                            : "Escalation assignment updated."
                        : undefined
                    }
                  />
                </div>
              )}
            </Load>
          )}
        </div>
      </Panel>
    </>
  );
}
