import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Building2,
  ClipboardList,
  LayoutDashboard,
  ShieldCheck,
} from "lucide-react";
import { Link } from "react-router";
import { Badge, ButtonLink, Card, Input } from "@/components/ui/fields";
import { privateQueryKey } from "@/features/session/session";
import { useSession } from "@/features/session/use-session";
import { WorkspaceChrome } from "@/features/portal/layout";
import { Pagination, usePages } from "@/features/portal/pagination";
import {
  businessTime,
  Empty,
  Load,
  Panel,
  PortalField,
  PortalHeading,
  Table,
} from "@/features/portal/ui";

type Business = { id: number; name: string; active: boolean };
type Audit = {
  action: string;
  business_id: number | null;
  user_id: number | null;
  admin_id: number | null;
  legacy_user_id: number | null;
  actor_type: "admin" | "owner" | "employee" | "system" | "legacy_user";
  at: string;
};

function auditActor(item: Audit) {
  switch (item.actor_type) {
    case "admin":
      return `Administrator #${item.admin_id}`;
    case "owner":
      return `Owner #${item.user_id}`;
    case "employee":
      return `Employee #${item.user_id}`;
    case "legacy_user":
      return `Legacy user #${item.legacy_user_id}`;
    case "system":
      return "System";
  }
}
const groups = [
  {
    label: "Platform",
    items: [
      ["/admin", "Overview", LayoutDashboard],
      ["/admin/businesses", "Businesses", Building2],
      ["/admin/audit", "Audit logs", ClipboardList],
    ] as const,
  },
];

function usePlatformSession() {
  const { snapshot } = useSession();
  if (
    snapshot.status !== "authenticated" ||
    snapshot.scope?.kind !== "platform"
  )
    throw new Error("A platform session is required.");
  return {
    identity: snapshot.identity,
    scope: snapshot.scope,
    api: snapshot.api,
  };
}

function usePlatformQuery<T>(key: "businesses" | "audit") {
  const { api, scope } = usePlatformSession();
  return useQuery({
    queryKey: privateQueryKey(scope, key),
    queryFn: ({ signal }) => api.request<T>(`/admin/${key}`, { signal }),
  });
}

export function AdminLayout() {
  return (
    <WorkspaceChrome
      groups={groups}
      root="/admin"
      name="Platform administration"
      status={<Badge tone="info">Administrator</Badge>}
    />
  );
}

export function AdminOverview() {
  const { identity } = usePlatformSession();
  const businesses = usePlatformQuery<Business[]>("businesses");
  const stats = businesses.data
    ? ([
        ["Businesses in directory", businesses.data.length],
        [
          "Activated in directory",
          businesses.data.filter((item) => item.active).length,
        ],
        [
          "Not activated in directory",
          businesses.data.filter((item) => !item.active).length,
        ],
      ] as const)
    : [];
  return (
    <>
      <PortalHeading
        title="Platform workspace"
        summary="Read-only access to registered businesses and recent audit records."
      />
      <div className="portal-identity">
        <Badge tone="info">
          <ShieldCheck size={15} aria-hidden /> Platform administrator
        </Badge>
        <span>{identity.email}</span>
      </div>
      <Load queries={[businesses]}>
        <div className="portal-metrics">
          {stats.map(([name, value]) => (
            <Card key={name}>
              <p className="portal-metric-label">{name}</p>
              <p className="portal-metric-value">{value.toLocaleString()}</p>
            </Card>
          ))}
        </div>
      </Load>
      <div className="portal-grid portal-grid--records">
        <Panel
          title="Business directory"
          summary="Browse names, IDs, and receptionist activation status."
        >
          <ButtonLink variant="secondary">
            <Link to="/admin/businesses">Open businesses</Link>
          </ButtonLink>
        </Panel>
        <Panel
          title="Audit logs"
          summary="Review up to 200 recent records from the audit endpoint."
        >
          <ButtonLink variant="secondary">
            <Link to="/admin/audit">Open audit logs</Link>
          </ButtonLink>
        </Panel>
      </div>
    </>
  );
}

export function AdminBusinesses() {
  const query = usePlatformQuery<Business[]>("businesses");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const term = search.trim().toLowerCase();
  const rows =
    query.data?.filter(
      (item) =>
        (status === "all" || item.active === (status === "active")) &&
        (item.name.toLowerCase().includes(term) ||
          String(item.id).includes(term)),
    ) ?? [];
  const pages = usePages(rows);
  return (
    <>
      <PortalHeading
        title="Platform businesses"
        summary="Business records and receptionist activation reported by the API."
      />
      <Panel title="Business directory">
        <div className="portal-inline portal-filters">
          <PortalField label="Filter businesses">
            <Input
              type="search"
              value={search}
              placeholder="Business name or ID"
              onChange={(event) => {
                setSearch(event.target.value);
                pages.setPage(1);
              }}
            />
          </PortalField>
          <PortalField label="Activation status">
            <select
              className="field"
              value={status}
              onChange={(event) => {
                setStatus(event.target.value);
                pages.setPage(1);
              }}
            >
              <option value="all">All statuses</option>
              <option value="active">Activated</option>
              <option value="inactive">Not activated</option>
            </select>
          </PortalField>
        </div>
        <Load queries={[query]}>
          {rows.length ? (
            <>
              <Table
                label="Platform businesses"
                columns={["Business ID", "Business name", "Activation"]}
                rows={pages.visible.map((item) => ({
                  key: item.id,
                  cells: [
                    `#${item.id}`,
                    item.name,
                    <Badge tone={item.active ? "success" : "neutral"}>
                      {item.active ? "Activated" : "Not activated"}
                    </Badge>,
                  ],
                }))}
              />
              <Pagination {...pages} total={rows.length} />
            </>
          ) : (
            <Empty
              label={
                query.data?.length
                  ? "No businesses match the filters"
                  : "No businesses returned"
              }
            />
          )}
        </Load>
      </Panel>
    </>
  );
}

export function AdminAudit() {
  const query = usePlatformQuery<Audit[]>("audit");
  const [search, setSearch] = useState("");
  const term = search.trim().toLowerCase();
  const rows =
    query.data
      ?.map((item, index) => ({ ...item, index }))
      .filter((item) =>
        [item.action, item.business_id, auditActor(item)].some(
          (value) =>
            value !== null && String(value).toLowerCase().includes(term),
        ),
      ) ?? [];
  const pages = usePages(rows);
  return (
    <>
      <PortalHeading
        title="Platform audit logs"
        summary="The API returns up to 200 recent records. Timestamps are shown in UTC."
      />
      <Panel title="Recent audit activity">
        <div className="portal-search">
          <PortalField label="Filter audit logs">
            <Input
              type="search"
              value={search}
              placeholder="Action, business ID, or actor"
              onChange={(event) => {
                setSearch(event.target.value);
                pages.setPage(1);
              }}
            />
          </PortalField>
        </div>
        <Load queries={[query]}>
          {rows.length ? (
            <>
              <Table
                label="Audit logs"
                columns={["Action", "Business ID", "Actor", "Timestamp (UTC)"]}
                rows={pages.visible.map((item) => ({
                  key: item.index,
                  cells: [
                    item.action,
                    item.business_id ?? "—",
                    auditActor(item),
                    businessTime(item.at, "UTC"),
                  ],
                }))}
              />
              <Pagination {...pages} total={rows.length} />
            </>
          ) : (
            <Empty
              label={
                query.data?.length
                  ? "No audit records match the filter"
                  : "No audit records returned"
              }
            />
          )}
        </Load>
      </Panel>
    </>
  );
}
