import { lazy, Suspense } from "react";
import { Route, Routes } from "react-router";
import { LoadingState } from "@/components/common/states";
import { PublicLayout } from "@/layouts/layouts";
import { GuestOnly, RequireOwner, RequireScope } from "./guards";

const Home = lazy(() =>
  import("@/features/marketing/landing").then(({ HomeScreen }) => ({
    default: HomeScreen,
  })),
);
const Auth = lazy(() =>
  import("@/features/auth/auth-screen").then(({ AuthScreen }) => ({
    default: AuthScreen,
  })),
);
const Unauthorized = lazy(() =>
  import("./public-screens").then(({ UnauthorizedScreen }) => ({
    default: UnauthorizedScreen,
  })),
);
const NotFound = lazy(() =>
  import("./public-screens").then(({ NotFoundScreen }) => ({
    default: NotFoundScreen,
  })),
);
const Portal = lazy(() =>
  import("@/features/portal/layout").then((module) => ({
    default: module.PortalLayout,
  })),
);
const Dashboard = lazy(() =>
  import("@/features/portal/dashboard").then((module) => ({
    default: module.Dashboard,
  })),
);
const Appointments = lazy(() =>
  import("@/features/portal/appointments").then((module) => ({
    default: module.Appointments,
  })),
);
const Onboarding = lazy(() =>
  import("@/features/portal/verification").then((module) => ({
    default: module.Onboarding,
  })),
);
const Settings = lazy(() =>
  import("@/features/portal/settings").then((module) => ({
    default: module.Settings,
  })),
);
const Hours = lazy(() =>
  import("@/features/portal/settings").then((module) => ({
    default: module.BusinessHours,
  })),
);
const Services = lazy(() =>
  import("@/features/portal/records").then((module) => ({
    default: module.Services,
  })),
);
const Staff = lazy(() =>
  import("@/features/portal/records").then((module) => ({
    default: module.Staff,
  })),
);
const Knowledge = lazy(() =>
  import("@/features/knowledge/knowledge").then((module) => ({
    default: module.Knowledge,
  })),
);
const Customers = lazy(() =>
  import("@/features/portal/records").then((module) => ({
    default: module.Customers,
  })),
);
const Escalations = lazy(() =>
  import("@/features/portal/escalations").then((module) => ({
    default: module.Escalations,
  })),
);
const Leads = lazy(() =>
  import("@/features/portal/records").then((module) => ({
    default: module.Leads,
  })),
);
const Studio = lazy(() =>
  import("@/features/receptionist/studio").then((module) => ({
    default: module.Studio,
  })),
);
const Calls = lazy(() =>
  import("@/features/receptionist/calls").then((module) => ({
    default: module.Calls,
  })),
);
const Transcript = lazy(() =>
  import("@/features/receptionist/calls").then((module) => ({
    default: module.CallTranscript,
  })),
);
const Analytics = lazy(() =>
  import("@/features/portal/analytics").then((module) => ({
    default: module.Analytics,
  })),
);
const Integrations = lazy(() =>
  import("@/features/portal/integrations").then((module) => ({
    default: module.Integrations,
  })),
);
const AdminLayout = lazy(() =>
  import("@/features/platform/platform").then((module) => ({
    default: module.AdminLayout,
  })),
);
const AdminOverview = lazy(() =>
  import("@/features/platform/platform").then((module) => ({
    default: module.AdminOverview,
  })),
);
const AdminBusinesses = lazy(() =>
  import("@/features/platform/platform").then((module) => ({
    default: module.AdminBusinesses,
  })),
);
const AdminAudit = lazy(() =>
  import("@/features/platform/platform").then((module) => ({
    default: module.AdminAudit,
  })),
);

export function AppRoutes() {
  return (
    <Suspense fallback={<LoadingState />}>
      <Routes>
        <Route element={<PublicLayout />}>
          <Route index element={<Home />} />
          <Route element={<GuestOnly />}>
            <Route path="login" element={<Auth key="login" kind="login" />} />
            <Route
              path="admin/login"
              element={<Auth key="admin-login" kind="admin-login" />}
            />
            <Route
              path="register"
              element={<Auth key="register" kind="register" />}
            />
          </Route>
          <Route path="unauthorized" element={<Unauthorized />} />
          <Route path="*" element={<NotFound />} />
        </Route>
        <Route element={<RequireScope kind="tenant" />}>
          <Route path="app" element={<Portal />}>
            <Route index element={<Dashboard />} />
            <Route element={<RequireOwner />}>
              <Route path="onboarding" element={<Onboarding />} />
            </Route>
            <Route path="appointments" element={<Appointments />} />
            <Route path="studio" element={<Studio />} />
            <Route path="calls" element={<Calls />} />
            <Route path="calls/:callId" element={<Transcript />} />
            <Route path="analytics" element={<Analytics />} />
            <Route path="integrations" element={<Integrations />} />
            <Route path="customers" element={<Customers />} />
            <Route path="leads" element={<Leads />} />
            <Route path="escalations" element={<Escalations />} />
            <Route path="services" element={<Services />} />
            <Route path="staff" element={<Staff />} />
            <Route path="hours" element={<Hours />} />
            <Route path="knowledge" element={<Knowledge />} />
            <Route path="settings" element={<Settings />} />
            <Route path="*" element={<NotFound />} />
          </Route>
        </Route>
        <Route element={<RequireScope kind="platform" />}>
          <Route path="admin" element={<AdminLayout />}>
            <Route index element={<AdminOverview />} />
            <Route path="businesses" element={<AdminBusinesses />} />
            <Route path="audit" element={<AdminAudit />} />
            <Route path="*" element={<NotFound />} />
          </Route>
        </Route>
      </Routes>
    </Suspense>
  );
}
