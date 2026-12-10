import { createContext, useContext } from "react";
import type { Session } from "./session";

export const SessionContext = createContext<{
  session: Session;
  snapshot: ReturnType<Session["getSnapshot"]>;
} | null>(null);

export function useSession() {
  const value = useContext(SessionContext);
  if (!value) throw new Error("A session provider is required.");
  return value;
}
