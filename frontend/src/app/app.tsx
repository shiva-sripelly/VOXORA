import { OverlayProviders } from "@/components/ui/overlays";
import { PopupProvider } from "@/components/ui/popups";
import { useLocation } from "react-router";
import { WorkspaceNavigation } from "@/routes/workspace-navigation";
import { SessionProvider } from "@/features/session/provider";
import type { Session } from "@/features/session/session";
import { AppRoutes } from "@/routes/routes";
import { ErrorBoundary } from "./error-boundary";

export function App({
  session,
  platformSession,
}: {
  session: Session;
  platformSession?: Session;
}) {
  const { pathname } = useLocation();
  const current = /^\/admin(?:\/|$)/i.test(pathname)
    ? (platformSession ?? session)
    : session;
  return (
    <ErrorBoundary>
      <SessionProvider session={current}>
        <OverlayProviders>
          <PopupProvider>
            <WorkspaceNavigation>
              <AppRoutes />
            </WorkspaceNavigation>
          </PopupProvider>
        </OverlayProviders>
      </SessionProvider>
    </ErrorBoundary>
  );
}
