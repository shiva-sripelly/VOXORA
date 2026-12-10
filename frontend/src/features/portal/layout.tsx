import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { NavLink, Outlet, useLocation } from "react-router";
import {
  BookOpen,
  AudioLines,
  ChartNoAxesColumnIncreasing,
  Building2,
  CalendarDays,
  ClipboardList,
  Clock3,
  ContactRound,
  Home,
  Menu,
  MessageSquareText,
  PhoneCall,
  Plug,
  Settings2,
  Users,
  Wrench,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Brand } from "@/components/common/brand";
import { ThemeSwitcher } from "@/components/common/theme-switcher";
import { AccountMenu } from "@/features/session/account-menu";
import { useSession } from "@/features/session/use-session";
import { Badge } from "@/components/ui/fields";
import { Dialog, Toast } from "@/components/ui/overlays";
import { portalReads, usePortalQuery, useTenantSession } from "./api";
import "./portal.css";

const work = [
  ["/app", "Overview", Home],
  ["/app/studio", "Receptionist Studio", AudioLines],
  ["/app/calls", "Call history", PhoneCall],
  ["/app/appointments", "Appointments", CalendarDays],
  ["/app/customers", "Customers", ContactRound],
  ["/app/leads", "Leads & messages", MessageSquareText],
  ["/app/analytics", "Analytics", ChartNoAxesColumnIncreasing],
] as const;
const setup = [
  ["/app/onboarding", "Onboarding", ClipboardList],
  ["/app/services", "Services", Wrench],
  ["/app/staff", "Staff", Users],
  ["/app/hours", "Hours & holidays", Clock3],
  ["/app/knowledge", "Knowledge", BookOpen],
  ["/app/integrations", "Integrations", Plug],
  ["/app/settings", "Business settings", Settings2],
] as const;

type NavItem = readonly [to: string, label: string, icon: LucideIcon];
type NavGroup = { label: string; items: readonly NavItem[] };

function PortalNav({
  onSelect,
  groups,
  label,
  root,
}: {
  onSelect?: () => void;
  groups: readonly NavGroup[];
  label: string;
  root: string;
}) {
  return (
    <nav aria-label={label} className="portal-nav">
      {groups.map((group) => (
        <div key={group.label} className="portal-nav-group">
          <p>{group.label}</p>
          {group.items.map(([to, menuLabel, Icon]) => (
            <NavLink to={to} key={to} end={to === root} onClick={onSelect}>
              <Icon size={17} aria-hidden /> {menuLabel}
            </NavLink>
          ))}
        </div>
      ))}
    </nav>
  );
}

export function WorkspaceChrome({
  groups,
  name,
  root,
  status,
}: {
  groups: readonly NavGroup[];
  name: string;
  root: "/app" | "/admin";
  status?: ReactNode;
}) {
  const { snapshot } = useSession();
  const entry =
    snapshot.status === "authenticated" ? snapshot.entry : undefined;
  const tenant = root === "/app";
  const label = tenant ? "Tenant navigation" : "Platform navigation";
  const [drawer, setDrawer] = useState(false);
  const [welcome, setWelcome] = useState(Boolean(entry));
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  const current =
    groups
      .flatMap((group) => group.items)
      .find(
        ([to]) =>
          pathname === to || (to !== root && pathname.startsWith(to + "/")),
      )?.[1] ?? "Workspace";
  return (
    <div className="portal-shell">
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      <aside className="portal-sidebar">
        <Brand />
        <PortalNav groups={groups} label={label} root={root} />
      </aside>
      <div className="portal-main">
        <header className="portal-header">
          <div className="portal-breadcrumb">
            <div className="portal-mobile-nav">
              <Dialog
                title={tenant ? "Business navigation" : "Platform navigation"}
                description="Open a workspace page."
                open={drawer}
                onOpenChange={setDrawer}
                trigger={
                  <button
                    type="button"
                    aria-label={
                      tenant
                        ? "Open business navigation"
                        : "Open platform navigation"
                    }
                    className="icon-button"
                  >
                    <Menu size={20} aria-hidden />
                  </button>
                }
              >
                <PortalNav
                  groups={groups}
                  label={label}
                  root={root}
                  onSelect={() => setDrawer(false)}
                />
              </Dialog>
            </div>
            <Building2 size={17} aria-hidden />
            <span>{name}</span>
            <span className="portal-crumb-current">/ {current}</span>
          </div>
          <div className="header-actions">
            {status}
            <ThemeSwitcher />
            <AccountMenu />
          </div>
        </header>
        <main id="main-content" tabIndex={-1} className="portal-content">
          <Outlet />
        </main>
        {entry && (
          <Toast
            open={welcome}
            onOpenChange={setWelcome}
            tone="success"
            title={
              entry === "register" ? "Business account created" : "Signed in"
            }
          />
        )}
      </div>
    </div>
  );
}

export function PortalLayout() {
  const { owner } = useTenantSession();
  const business = usePortalQuery("business", portalReads.business);
  const groups = [
    { label: "Workspace", items: work },
    {
      label: "Business",
      items: setup.filter(([to]) => owner || to !== "/app/onboarding"),
    },
  ];
  return (
    <WorkspaceChrome
      groups={groups}
      root="/app"
      name={business.data?.name ?? "Business workspace"}
      status={
        business.data && (
          <Badge
            tone={business.data.receptionist_active ? "success" : "neutral"}
          >
            {business.data.receptionist_active ? "Activated" : "Not activated"}
          </Badge>
        )
      }
    />
  );
}
