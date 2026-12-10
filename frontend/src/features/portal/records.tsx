import { useState } from "react";
import type { FormEvent } from "react";
import { Link } from "react-router";
import { Badge, Button, Input, Textarea } from "@/components/ui/fields";
import type { ApiClient } from "@/services/api/client";
import {
  portalReads,
  usePortalMutation,
  usePortalQuery,
  useTenantSession,
} from "./api";
import type { Service, StaffInput } from "./api";
import { Escalations } from "./escalations";
import { FormActions, useFormDraft } from "@/routes/workspace-navigation";
import {
  Empty,
  Feedback,
  Load,
  Panel,
  PortalField,
  PortalHeading,
  Table,
} from "./ui";

const createService = (api: ApiClient, data: Omit<Service, "id">) =>
  api.request<{ id: number }, typeof data>("/business/services", {
    method: "POST",
    data,
  });
const createStaff = (api: ApiClient, data: StaffInput) =>
  api.request<{ id: number }, StaffInput>("/business/staff", {
    method: "POST",
    data,
  });
const createDoc = (api: ApiClient, data: { title: string; text: string }) =>
  api.request<{ id: number; chunks: number }, typeof data>("/knowledge/docs", {
    method: "POST",
    data,
  });

export function Services() {
  const draft = useFormDraft();
  const { owner } = useTenantSession();
  const list = usePortalQuery("services", portalReads.services);
  const create = usePortalMutation(createService, [
    "services",
    "readiness",
    "availability",
  ]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!owner || create.isPending) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const name = String(data.get("name")).trim();
    if (!name) return;
    const price = data.get("price");
    create.mutate(
      {
        name,
        duration_min: Number(data.get("duration")),
        price_cents: price ? Number(price) : null,
      },
      { onSuccess: () => form.reset() },
    );
  }

  return (
    <>
      <PortalHeading
        title="Services"
        summary="Services and durations used when booking appointments."
      />
      <div className="portal-grid portal-grid--records">
        <Panel title="Service catalog">
          <Load queries={[list]}>
            {list.data?.length ? (
              <Table
                label="Services"
                columns={["Name", "Duration", "Price (cents)"]}
                rows={list.data.map((item) => ({
                  key: item.id,
                  cells: [
                    item.name,
                    `${item.duration_min} min`,
                    item.price_cents?.toLocaleString() ?? "—",
                  ],
                }))}
              />
            ) : (
              <Empty label="No services found" />
            )}
          </Load>
        </Panel>
        {owner && (
          <Panel title="Add a service">
            <form className="portal-form" onSubmit={submit} {...draft.props}>
              <PortalField label="Service name">
                <Input name="name" required pattern=".*\S.*" maxLength={200} />
              </PortalField>
              <PortalField label="Duration (minutes)">
                <Input
                  name="duration"
                  type="number"
                  min={5}
                  max={480}
                  defaultValue={30}
                  required
                />
              </PortalField>
              <PortalField label="Price in cents (optional)">
                <Input
                  name="price"
                  type="number"
                  min={0}
                  max={2147483647}
                  step={1}
                />
              </PortalField>
              <FormActions
                label="Add service"
                busy={create.isPending}
                dirty={draft.dirty}
              />
              <Feedback
                saved
                error={create.error}
                success={create.isSuccess ? "Service added." : undefined}
              />
            </form>
          </Panel>
        )}
      </div>
    </>
  );
}

export function Staff() {
  const draft = useFormDraft();
  const { owner } = useTenantSession();
  const list = usePortalQuery("staff", portalReads.staff);
  const create = usePortalMutation(createStaff, [
    "staff",
    "readiness",
    "availability",
  ]);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!owner || create.isPending) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const name = String(data.get("name")).trim();
    if (!name) return;
    create.mutate(
      {
        name,
        phone: String(data.get("phone")).trim() || null,
        available_for_transfer: data.has("transfer"),
      },
      { onSuccess: () => form.reset() },
    );
  }

  return (
    <>
      <PortalHeading
        title="Staff"
        summary="Scheduling staff records for this business."
      />
      <div className="portal-grid portal-grid--records">
        <Panel title="Staff roster">
          <Load queries={[list]}>
            {list.data?.length ? (
              <Table
                label="Staff"
                columns={["Name", "Transfer preference"]}
                rows={list.data.map((item) => ({
                  key: item.id,
                  cells: [
                    item.name,
                    <Badge
                      tone={item.available_for_transfer ? "info" : "neutral"}
                    >
                      {item.available_for_transfer
                        ? "Available"
                        : "Unavailable"}
                    </Badge>,
                  ],
                }))}
              />
            ) : (
              <Empty label="No staff members found" />
            )}
          </Load>
        </Panel>
        {owner && (
          <Panel title="Add a staff member">
            <form className="portal-form" onSubmit={submit} {...draft.props}>
              <PortalField label="Staff name">
                <Input name="name" required pattern=".*\S.*" maxLength={200} />
              </PortalField>
              <PortalField label="Phone (optional)">
                <Input
                  name="phone"
                  type="tel"
                  maxLength={40}
                  placeholder="+14155552671"
                />
              </PortalField>
              <label className="portal-inline">
                <input name="transfer" type="checkbox" /> Available for transfer
              </label>
              <p className="muted portal-caption">
                This stores a staff preference. Live call transfer is planned
                separately.
              </p>
              <FormActions
                label="Add staff member"
                busy={create.isPending}
                dirty={draft.dirty}
              />
              <Feedback
                saved
                error={create.error}
                success={create.isSuccess ? "Staff member added." : undefined}
              />
            </form>
          </Panel>
        )}
      </div>
    </>
  );
}

export function ManualKnowledgeEntry() {
  const draft = useFormDraft();
  const { owner } = useTenantSession();
  const create = usePortalMutation(createDoc, [
    "knowledge",
    "knowledge-search",
    "readiness",
  ]);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!owner || create.isPending) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const title = String(data.get("title")).trim(),
      text = String(data.get("text")).trim();
    if (!title || !text) {
      const field = form.elements.namedItem(title ? "text" : "title") as
        HTMLInputElement | HTMLTextAreaElement;
      field.setCustomValidity("Enter text before saving.");
      field.reportValidity();
      return;
    }
    create.mutate({ title, text }, { onSuccess: () => form.reset() });
  }
  return owner ? (
    <Panel title="Add reference text">
      <form className="portal-form" onSubmit={submit} {...draft.props}>
        <PortalField label="Title">
          <Input
            name="title"
            required
            maxLength={255}
            onChange={(event) => event.currentTarget.setCustomValidity("")}
          />
        </PortalField>
        <PortalField label="Reference text">
          <Textarea
            name="text"
            required
            maxLength={200000}
            onChange={(event) => event.currentTarget.setCustomValidity("")}
          />
        </PortalField>
        <FormActions
          label="Save knowledge item"
          busy={create.isPending}
          dirty={draft.dirty}
        />
        <Feedback
          saved
          error={create.error}
          success={create.isSuccess ? "Knowledge item saved." : undefined}
        />
      </form>
    </Panel>
  ) : null;
}

export function Customers() {
  const list = usePortalQuery("customers", portalReads.customers);
  const [filter, setFilter] = useState("");
  const match = filter.trim().toLowerCase();
  const items = list.data?.filter((item) =>
    [item.name, item.phone, item.email].some((field) =>
      field?.toLowerCase().includes(match),
    ),
  );
  return (
    <>
      <PortalHeading
        title="Customers"
        summary="Customer records associated with this business."
      />
      <Panel title="Customer directory">
        <div className="portal-search">
          <PortalField label="Filter customers">
            <Input
              type="search"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="Name, phone, or email"
            />
          </PortalField>
        </div>
        <Load queries={[list]}>
          {items?.length ? (
            <Table
              label="Customers"
              columns={["Name", "Phone", "Email"]}
              rows={items.map((item) => ({
                key: item.id,
                cells: [item.name, item.phone ?? "—", item.email ?? "—"],
              }))}
            />
          ) : (
            <Empty
              label={match ? "No matching customers" : "No customers yet"}
            />
          )}
        </Load>
      </Panel>
    </>
  );
}

export function Leads() {
  const { owner } = useTenantSession();
  const list = usePortalQuery("leads", portalReads.leads);
  const message = usePortalMutation(
    (api, input: { id: number; status: "new" | "resolved" }) =>
      api.request<{ ok: boolean }, { status: string }>(`/leads/${input.id}`, {
        method: "PATCH",
        data: { status: input.status },
      }),
    ["leads", "escalation-detail"],
  );
  const [filter, setFilter] = useState("");
  const match = filter.trim().toLowerCase();
  const items = list.data?.filter((item) =>
    (item.status + " " + item.summary).toLowerCase().includes(match),
  );
  return (
    <>
      <PortalHeading
        title="Leads and messages"
        summary="Follow-up summaries saved for this business."
      />
      <Panel title="Inbox">
        <div className="portal-search">
          <PortalField label="Filter leads">
            <Input
              type="search"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="Summary or status"
            />
          </PortalField>
        </div>
        <Load queries={[list]}>
          {items?.length ? (
            <Table
              label="Leads and messages"
              columns={[
                "Lead",
                "Summary",
                "Status",
                "Call",
                ...(owner ? ["Actions"] : []),
              ]}
              rows={items.map((item) => ({
                key: item.id,
                cells: [
                  `#${item.id}`,
                  item.summary,
                  <Badge>{item.status}</Badge>,
                  item.call_id ? (
                    <Link to={`/app/calls/${item.call_id}`}>View call</Link>
                  ) : (
                    "—"
                  ),
                  ...(owner
                    ? [
                        <Button
                          variant="ghost"
                          disabled={message.isPending}
                          onClick={() =>
                            message.mutate({
                              id: item.id,
                              status:
                                item.status === "resolved" ? "new" : "resolved",
                            })
                          }
                        >
                          {item.status === "resolved"
                            ? "Reopen message"
                            : "Resolve message"}
                        </Button>,
                      ]
                    : []),
                ],
              }))}
            />
          ) : (
            <Empty
              label={match ? "No matching leads" : "No leads or messages yet"}
            />
          )}
        </Load>
        <Feedback
          error={message.error}
          success={message.isSuccess ? "Message updated." : undefined}
        />
      </Panel>
      <Escalations />
    </>
  );
}
