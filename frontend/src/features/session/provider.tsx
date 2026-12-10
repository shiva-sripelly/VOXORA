import { QueryClientProvider } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { SessionContext } from "./use-session";
import type { Session } from "./session";

export function SessionProvider({
  session,
  children,
}: {
  session: Session;
  children: ReactNode;
}) {
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  return (
    <SessionContext.Provider value={{ session, snapshot }}>
      <QueryClientProvider client={snapshot.queryClient}>
        {children}
      </QueryClientProvider>
    </SessionContext.Provider>
  );
}
