import { useState } from "react";
import type { FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { Badge, Button, Input, Textarea } from "@/components/ui/fields";
import type { ApiClient } from "@/services/api/client";
import {
  portalReads,
  usePortalMutation,
  usePortalQuery,
  useTenantSession,
} from "./api";
import type { Service } from "./api";
import { Pagination, usePages } from "./pagination";
import { usePopup } from "@/components/ui/popups";
import { weekdays, type Customer, type Staff, type Lead } from "./api";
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

const createDoc = (api: ApiClient, data: { title: string; text: string }) =>
  api.request<{ id: number; chunks: number }, typeof data>("/knowledge/docs", {
    method: "POST",
    data,
  });

function Catalog({ kind }: { kind: "services" | "staff" }) {
  const { owner } = useTenantSession();
  const services = usePortalQuery("services", portalReads.services);
  const staff = usePortalQuery(
    "staff",
    portalReads.staff,
    [],
    kind === "staff",
  );
  const [selected, setSelected] = useState<Service | Staff>();
  const list = kind === "services" ? services : staff;
  const pages = usePages<Service | Staff>(list.data ?? []);
  const title = kind === "services" ? "Services" : "Staff";
  return (
    <>
      <PortalHeading
        title={title}
        summary={
          kind === "services"
            ? "Service durations and prices used for appointments."
            : "Scheduling and transfer preferences for your team."
        }
      />
      <div className="portal-grid portal-grid--records">
        <Panel title={kind === "services" ? "Service catalog" : "Staff roster"}>
          <Load queries={[list]}>
            {pages.visible.length ? (
              <>
                <Table
                  label={title}
                  columns={[
                    "Name",
                    "Details",
                    "Status",
                    ...(owner ? ["Actions"] : []),
                  ]}
                  rows={pages.visible.map((item) => ({
                    key: item.id,
                    cells: [
                      item.name,
                      "duration_min" in item ? (
                        `${item.duration_min} min · ${item.price_cents ?? "—"} cents`
                      ) : (
                        <div>
                          {item.available_for_transfer
                            ? "Transfer enabled"
                            : "Transfer disabled"}
                          <p>
                            {item.service_ids === null ||
                            item.service_ids === undefined
                              ? "All services"
                              : item.service_ids
                                  .map(
                                    (id) =>
                                      services.data?.find((s) => s.id === id)
                                        ?.name ?? "#" + id,
                                  )
                                  .join(", ") || "No services"}
                          </p>
                          <p>
                            {item.hours ? "Custom hours" : "Business hours"} ·{" "}
                            {item.leave?.length ?? 0} leave days
                          </p>
                        </div>
                      ),
                      <Badge>
                        {item.active === false ? "Archived" : "Active"}
                      </Badge>,
                      ...(owner
                        ? [
                            <Button
                              variant="ghost"
                              onClick={() => setSelected(item)}
                            >
                              Edit {item.name}
                            </Button>,
                          ]
                        : []),
                    ],
                  }))}
                />
                <Pagination {...pages} total={list.data?.length ?? 0} />
              </>
            ) : (
              <Empty
                label={
                  kind === "services"
                    ? "No services found"
                    : "No staff members found"
                }
              />
            )}
          </Load>
        </Panel>
        {owner && (
          <CatalogEditor
            key={selected?.id ?? "new"}
            kind={kind}
            selected={selected}
            clear={() => setSelected(undefined)}
            services={services.data ?? []}
          />
        )}
      </div>
    </>
  );
}

function CatalogEditor({
  kind,
  selected,
  clear,
  services,
}: {
  kind: "services" | "staff";
  selected?: Service | Staff;
  clear: () => void;
  services: Service[];
}) {
  const draft = useFormDraft();
  const popup = usePopup();
  const service = selected && "duration_min" in selected ? selected : undefined;
  const member =
    selected && "available_for_transfer" in selected ? selected : undefined;
  const [custom, setCustom] = useState(!!member?.hours);
  const [restricted, setRestricted] = useState(member?.service_ids != null);
  const save = usePortalMutation(
    (api, data: object) =>
      api.request<unknown, object>(
        `/business/${kind}${selected ? "/" + selected.id : ""}`,
        { method: selected ? "PATCH" : "POST", data },
      ),
    [kind, "readiness", "availability", "business", "appointments"],
  );
  const noun = kind === "services" ? "service" : "staff member";
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const name = String(data.get("name")).trim();
    const active = !data.has("archive");
    const hours = Object.fromEntries(
      weekdays
        .filter((day) => data.get(day + "-start") || data.get(day + "-end"))
        .map((day) => [
          day,
          [data.get(day + "-start"), data.get(day + "-end")],
        ]),
    );
    const payload =
      kind === "services"
        ? {
            name,
            duration_min: Number(data.get("duration")),
            price_cents: data.get("price") ? Number(data.get("price")) : null,
          }
        : {
            name,
            phone: String(data.get("phone")).trim() || null,
            available_for_transfer: data.has("transfer"),
            service_ids: restricted ? data.getAll("service").map(Number) : null,
            hours: custom ? hours : null,
            leave: String(data.get("leave"))
              .split(/[\s,]+/)
              .filter(Boolean),
          };
    const submit = () =>
      save.mutate(selected ? { ...payload, active } : payload, {
        onSuccess: () => {
          form.reset();
          setCustom(false);
          setRestricted(false);
          clear();
        },
      });
    if (selected && selected.active !== false && !active)
      popup({
        title: "Archive " + noun + "?",
        description:
          "The record stays in history. New bookings will be blocked and you must review activation again.",
        tone: "warning",
        primary: { label: "Archive", destructive: true, run: submit },
        secondary: { label: "Cancel" },
      });
    else submit();
  }
  return (
    <Panel title={selected ? "Edit " + noun : "Add a " + noun}>
      <form className="portal-form" onSubmit={submit} {...draft.props}>
        <PortalField
          label={kind === "services" ? "Service name" : "Staff name"}
        >
          <Input
            name="name"
            required
            pattern=".*\S.*"
            maxLength={200}
            defaultValue={selected?.name}
          />
        </PortalField>
        {kind === "services" ? (
          <>
            <PortalField label="Duration (minutes)">
              <Input
                name="duration"
                type="number"
                min={5}
                max={480}
                required
                defaultValue={service?.duration_min ?? 30}
              />
            </PortalField>
            <PortalField label="Price in cents (optional)">
              <Input
                name="price"
                type="number"
                min={0}
                max={2147483647}
                defaultValue={service?.price_cents ?? ""}
              />
            </PortalField>
          </>
        ) : (
          <>
            <PortalField label="Phone (optional)">
              <Input
                name="phone"
                type="tel"
                maxLength={40}
                defaultValue={member?.phone ?? ""}
                placeholder="+14155552671"
              />
            </PortalField>
            <label className="portal-inline">
              <input
                type="checkbox"
                name="transfer"
                defaultChecked={member?.available_for_transfer}
              />
              Available for transfer
            </label>
            <p className="muted portal-caption">
              Transfers also require an approved destination and a configured
              trunk.
            </p>
            <label className="portal-inline">
              <input
                name="restricted"
                type="checkbox"
                checked={restricted}
                onChange={(e) => setRestricted(e.target.checked)}
              />
              Limit to selected services
            </label>
            {restricted && (
              <fieldset>
                <legend>Assigned services</legend>
                {services.map((s) => (
                  <label className="portal-inline" key={s.id}>
                    <input
                      type="checkbox"
                      name="service"
                      value={s.id}
                      defaultChecked={member?.service_ids?.includes(s.id)}
                    />
                    {s.name}
                  </label>
                ))}
              </fieldset>
            )}
            <label className="portal-inline">
              <input
                name="custom"
                type="checkbox"
                checked={custom}
                onChange={(e) => setCustom(e.target.checked)}
              />
              Custom hours within business hours
            </label>
            {custom && (
              <fieldset>
                <legend>Leave both times blank for closed days</legend>
                {weekdays.map((day) => (
                  <div key={day} className="portal-form-grid">
                    <PortalField label={day + " start"}>
                      <Input
                        name={day + "-start"}
                        type="time"
                        defaultValue={member?.hours?.[day]?.[0]}
                      />
                    </PortalField>
                    <PortalField label={day + " end"}>
                      <Input
                        name={day + "-end"}
                        type="time"
                        defaultValue={member?.hours?.[day]?.[1]}
                      />
                    </PortalField>
                  </div>
                ))}
              </fieldset>
            )}
            <PortalField label="Leave dates (YYYY-MM-DD, comma separated)">
              <Textarea name="leave" defaultValue={member?.leave?.join(", ")} />
            </PortalField>
          </>
        )}
        {selected && (
          <label className="portal-inline">
            <input
              type="checkbox"
              name="archive"
              defaultChecked={selected.active === false}
            />
            Archived
          </label>
        )}
        <FormActions
          label={selected ? "Save changes" : "Add " + noun}
          dirty={draft.dirty}
          busy={save.isPending}
          onBack={selected ? clear : undefined}
        />
        <Feedback
          inline
          error={save.error}
          success={save.isSuccess ? "Saved." : undefined}
        />
      </form>
    </Panel>
  );
}
export function Services() {
  return <Catalog kind="services" />;
}
export function Staff() {
  return <Catalog kind="staff" />;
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

type Detail = Customer & {
  notes: string;
  appointments: { id: number; start: string; status: string }[];
  calls: { id: number; started_at: string }[];
  leads: Lead[];
};
function ContactForm({
  customer,
  lead,
  close,
}: {
  customer?: Detail;
  lead?: Lead;
  close: () => void;
}) {
  const draft = useFormDraft();
  const popup = usePopup();
  const save = usePortalMutation(
    (api, data: object) =>
      api.request<{ id: number }, object>(
        lead
          ? `/leads/${lead.id}/convert`
          : customer
            ? `/customers/${customer.id}`
            : "/customers",
        { method: customer ? "PATCH" : "POST", data },
      ),
    [
      "customers",
      "customer-detail",
      "leads",
      "calls",
      "call-detail",
      "summary",
    ],
  );
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const archived = data.has("archived");
    const send = () =>
      save.mutate(
        {
          name: data.get("name"),
          phone: data.get("phone"),
          email: data.get("email") || null,
          notes: data.get("notes"),
          archived,
        },
        { onSuccess: close },
      );
    if (archived && !customer?.archived)
      popup({
        title: "Archive customer?",
        description:
          "History is retained. Restore this customer before booking another visit.",
        tone: "warning",
        primary: { label: "Archive", destructive: true, run: send },
        secondary: { label: "Cancel" },
      });
    else send();
  }
  return (
    <form className="portal-form" {...draft.props} onSubmit={submit}>
      {lead && (
        <p>
          Existing customers are matched by phone. Their contact information
          will be retained.
        </p>
      )}
      <PortalField label="Customer name">
        <Input
          name="name"
          required
          maxLength={200}
          pattern=".*\S.*"
          defaultValue={customer?.name}
        />
      </PortalField>
      <PortalField label="Phone (international format)">
        <Input
          type="tel"
          required
          name="phone"
          maxLength={40}
          defaultValue={customer?.phone ?? ""}
          placeholder="+14155552671"
        />
      </PortalField>
      <PortalField label="Email">
        <Input
          type="email"
          name="email"
          maxLength={255}
          defaultValue={customer?.email ?? ""}
        />
      </PortalField>
      <PortalField label="Notes">
        <Textarea
          name="notes"
          maxLength={4000}
          defaultValue={customer?.notes}
        />
      </PortalField>
      {customer && (
        <label className="portal-inline">
          <input
            type="checkbox"
            name="archived"
            defaultChecked={customer.archived}
          />
          Archived
        </label>
      )}
      <FormActions
        onBack={close}
        label={
          lead ? "Convert lead" : customer ? "Save changes" : "Create customer"
        }
        busy={save.isPending}
        dirty={draft.dirty}
      />
      <Feedback inline error={save.error} />
    </form>
  );
}

export function Customers() {
  const { owner } = useTenantSession();
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState("");
  const [offset, setOffset] = useState(0);
  const requested = Number(params.get("customer"));
  const selected =
    Number.isSafeInteger(requested) && requested > 0 ? requested : undefined;
  const [adding, setAdding] = useState(false);
  const list = usePortalQuery(
    "customers",
    (api, signal) =>
      api.request<Customer[]>("/customers", {
        signal,
        params: { q: filter, offset, limit: 16 },
      }),
    [filter, offset],
  );
  const detail = usePortalQuery(
    "customer-detail",
    (api, signal) => api.request<Detail>(`/customers/${selected}`, { signal }),
    [selected],
    !!selected,
  );
  const customer = detail.data;
  const close = () => {
    setAdding(false);
    setParams({});
  };
  return (
    <>
      <PortalHeading
        title="Customers"
        summary="Contact details and recent activity."
      >
        {owner && !adding && !selected && (
          <Button onClick={() => setAdding(true)}>Add customer</Button>
        )}
      </PortalHeading>
      {adding ? (
        <Panel title="New customer">
          <ContactForm close={close} />
        </Panel>
      ) : selected ? (
        <Panel title={"Customer #" + selected}>
          {detail.isError && <Button onClick={close}>Back to directory</Button>}
          <Load queries={[detail]}>
            {customer && (
              <div className="portal-stack">
                {owner ? (
                  <ContactForm
                    key={customer.id}
                    customer={customer}
                    close={close}
                  />
                ) : (
                  <>
                    <Button onClick={close}>Back to directory</Button>
                    <p>
                      {customer.name} · {customer.phone} · {customer.email}
                    </p>
                    <p>{customer.notes}</p>
                  </>
                )}
                <h3>Recent appointments, calls and leads</h3>
                {customer.appointments.map((a) => (
                  <p key={a.id}>
                    Appointment #{a.id} · {new Date(a.start).toLocaleString()} ·{" "}
                    {a.status}
                  </p>
                ))}
                {customer.calls.map((c) => (
                  <Link key={c.id} to={`/app/calls/${c.id}`}>
                    Call #{c.id} · {new Date(c.started_at).toLocaleString()}
                  </Link>
                ))}
                {customer.leads.map((l) => (
                  <p key={l.id}>
                    Lead #{l.id} · {l.status} · {l.summary}
                  </p>
                ))}
                {!customer.calls.length &&
                  !customer.appointments.length &&
                  !customer.leads.length && (
                    <Empty label="No related activity" />
                  )}
              </div>
            )}
          </Load>
        </Panel>
      ) : (
        <Panel title="Customer directory">
          <PortalField label="Filter customers">
            <Input
              type="search"
              maxLength={255}
              placeholder="Name, phone, or email"
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value);
                setOffset(0);
              }}
            />
          </PortalField>
          <Load queries={[list]}>
            {list.data?.length ? (
              <Table
                label="Customers"
                columns={["Name", "Phone", "Email", "Status", "Details"]}
                rows={list.data.slice(0, 15).map((item) => ({
                  key: item.id,
                  cells: [
                    item.name,
                    item.phone,
                    item.email ?? "—",
                    item.archived ? "Archived" : "Active",
                    <Button
                      variant="ghost"
                      onClick={() => setParams({ customer: String(item.id) })}
                    >
                      View {item.name}
                    </Button>,
                  ],
                }))}
              />
            ) : (
              <Empty
                label={filter ? "No matching customers" : "No customers yet"}
              />
            )}
            <div className="portal-inline">
              <Button
                variant="secondary"
                disabled={!offset}
                onClick={() => setOffset(offset - 15)}
              >
                Previous
              </Button>
              <span>Page {offset / 15 + 1}</span>
              <Button
                variant="secondary"
                disabled={(list.data?.length ?? 0) < 16}
                onClick={() => setOffset(offset + 15)}
              >
                Next
              </Button>
            </div>
          </Load>
        </Panel>
      )}
    </>
  );
}

function LeadDetails({ lead, close }: { lead: Lead; close: () => void }) {
  const { owner } = useTenantSession();
  const staff = usePortalQuery("staff", portalReads.staff);
  const [convert, setConvert] = useState(false);
  const draft = useFormDraft();
  const save = usePortalMutation(
    (api, data: object) =>
      api.request<unknown, object>(`/leads/${lead.id}`, {
        method: "PATCH",
        data,
      }),
    ["leads", "escalation-detail", "customer-detail"],
  );
  return (
    <Panel title={"Lead #" + lead.id}>
      <div className="portal-stack">
        <p>{lead.summary}</p>
        <p>
          {lead.status} ·{" "}
          {lead.created_at && new Date(lead.created_at).toLocaleString()}
        </p>
        {lead.customer_id && (
          <Link to={"/app/customers?customer=" + lead.customer_id}>
            Customer #{lead.customer_id}
          </Link>
        )}
        {lead.call_id && (
          <Link to={`/app/calls/${lead.call_id}`}>View related call</Link>
        )}
        {owner ? (
          convert ? (
            <ContactForm lead={lead} close={close} />
          ) : (
            <form
              className="portal-form"
              {...draft.props}
              onSubmit={(e) => {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                save.mutate(
                  {
                    notes: data.get("notes"),
                    staff_id: Number(data.get("staff")) || null,
                  },
                  { onSuccess: close },
                );
              }}
            >
              <Load queries={[staff]}>
                <PortalField label="Assigned staff">
                  <select
                    className="field"
                    name="staff"
                    defaultValue={lead.staff_id ?? ""}
                  >
                    <option value="">Unassigned</option>
                    {staff.data
                      ?.filter(
                        (s) => s.active !== false || s.id === lead.staff_id,
                      )
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                  </select>
                </PortalField>
              </Load>
              <PortalField label="Lead notes">
                <Textarea
                  name="notes"
                  maxLength={4000}
                  defaultValue={lead.notes ?? ""}
                />
              </PortalField>
              <FormActions
                onBack={close}
                busy={save.isPending}
                dirty={draft.dirty && !!staff.data}
              />
              <Feedback inline error={save.error} />
              {!lead.customer_id && (
                <Button
                  type="button"
                  disabled={draft.dirty}
                  onClick={() => setConvert(true)}
                >
                  Convert to customer
                </Button>
              )}
            </form>
          )
        ) : (
          <>
            <p>{lead.notes}</p>
            <Button onClick={close}>Back to inbox</Button>
          </>
        )}
      </div>
    </Panel>
  );
}

export function Leads() {
  const { owner } = useTenantSession();
  const list = usePortalQuery("leads", portalReads.leads);
  const [selected, setSelected] = useState<Lead>();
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
  const pages = usePages(items ?? []);
  if (selected)
    return <LeadDetails lead={selected} close={() => setSelected(undefined)} />;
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
              onChange={(event) => {
                setFilter(event.target.value);
                pages.setPage(1);
              }}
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
              rows={pages.visible.map((item) => ({
                key: item.id,
                cells: [
                  <Button variant="ghost" onClick={() => setSelected(item)}>
                    View #{item.id}
                  </Button>,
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
        {!!items?.length && <Pagination {...pages} total={items.length} />}
        <Feedback
          error={message.error}
          success={message.isSuccess ? "Message updated." : undefined}
        />
      </Panel>
      <Link to="/app/escalations">Review escalations</Link>
    </>
  );
}
