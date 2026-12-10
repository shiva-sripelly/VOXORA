import { Navigate, Outlet, useLocation } from "react-router";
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
        to="/login"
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
  const { state } = useLocation();
  if (snapshot.status !== "authenticated") return <Outlet />;
  if (!snapshot.scope) return <Navigate to="/unauthorized" replace />;
  const home = snapshot.scope.kind === "platform" ? "/admin" : "/app";
  const destination = safeReturnPath(state?.returnTo);
  const allowed = destination === home || destination?.startsWith(home + "/");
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
