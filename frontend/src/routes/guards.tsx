import { Navigate, Outlet, useLocation, useNavigate } from "react-router";
import { LayoutDashboard, Rocket } from "lucide-react";
import { ActionPopup } from "@/components/ui/popups";
import { LoadingState } from "@/components/common/states";
import { useSession } from "@/features/session/use-session";
import { safeReturnPath } from "./return-path";

export function RequireScope({ kind }: { kind: "tenant" | "platform" }) {
  const { snapshot } = useSession();
  const location = useLocation();

  if (snapshot.status === "resolving")
    return <LoadingState label="Checking your session…" />;
  if (snapshot.status === "anonymous") {
    const signedOut =
      snapshot.reason === "signed-out" || snapshot.reason === "signed-out-all";
    return (
      <Navigate
        to={kind === "platform" ? "/admin/login" : "/login"}
        replace
        state={{
          returnTo: signedOut ? undefined : safeReturnPath(location.pathname),
          reason: snapshot.reason,
        }}
      />
    );
  }
  if (snapshot.scope?.kind !== kind)
    return <Navigate to="/unauthorized" replace />;
  return <Outlet key={snapshot.generation} />;
}

export function GuestOnly() {
  const { snapshot } = useSession();
  const { state, pathname } = useLocation();
  const navigate = useNavigate();
  if (snapshot.status !== "authenticated") return <Outlet />;
  if (!snapshot.scope) return <Navigate to="/unauthorized" replace />;
  const adminLogin = pathname.replace(/\/$/, "") === "/admin/login";
  if (adminLogin && snapshot.scope.kind !== "platform")
    return <Navigate to="/unauthorized" replace />;
  const home = snapshot.scope.kind === "platform" ? "/admin" : "/app";
  const destination = safeReturnPath(state?.returnTo);
  const allowed = destination === home || destination?.startsWith(home + "/");
  if (
    (snapshot.entry === "login" && pathname.replace(/\/$/, "") === "/login") ||
    (snapshot.entry === "admin-login" && adminLogin) ||
    (snapshot.entry === "register" && pathname === "/register")
  ) {
    const registration = snapshot.entry === "register";
    const complete = () => {
      void navigate(
        registration
          ? "/app/onboarding"
          : allowed && destination
            ? destination
            : home,
        { replace: true },
      );
    };
    return (
      <>
        <Outlet />
        <ActionPopup
          close={() => undefined}
          popup={{
            tone: "success",
            title: registration
              ? "Account created successfully!"
              : "Login successful!",
            description: registration
              ? "Your VOXORA account is ready. Let’s set up your business."
              : "Welcome back! You have successfully signed in to VOXORA.",
            countdown: registration ? undefined : 3,
            dismiss: complete,
            primary: {
              label: registration ? "Continue to setup" : "Go to dashboard",
              icon: registration ? (
                <Rocket size={15} aria-hidden />
              ) : (
                <LayoutDashboard size={15} aria-hidden />
              ),
              run: complete,
            },
          }}
        />
      </>
    );
  }
  return <Navigate to={allowed && destination ? destination : home} replace />;
}

export function RequireOwner() {
  const { snapshot } = useSession();
  return snapshot.status === "authenticated" &&
    snapshot.identity.role === "owner" ? (
    <Outlet />
  ) : (
    <Navigate to="/unauthorized" replace />
  );
}
