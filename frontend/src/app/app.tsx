import { OverlayProviders } from "@/components/ui/overlays";
import { SessionProvider } from "@/features/session/provider";
import type { Session } from "@/features/session/session";
import { AppRoutes } from "@/routes/routes";
import { ErrorBoundary } from "./error-boundary";

export function App({ session }: { session: Session }) {
  return (
    <ErrorBoundary>
      <SessionProvider session={session}>
        <OverlayProviders>
          <AppRoutes />
        </OverlayProviders>
      </SessionProvider>
    </ErrorBoundary>
  );
}
