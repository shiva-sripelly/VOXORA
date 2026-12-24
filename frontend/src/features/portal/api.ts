import { useMutation, useQuery } from "@tanstack/react-query";
import { privateQueryKey } from "@/features/session/session";
import { useSession } from "@/features/session/use-session";
import type { ApiClient } from "@/services/api/client";

export const weekdays = [
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
  "sun",
] as const;
export type Weekday = (typeof weekdays)[number];
export type Hours = Partial<Record<Weekday, [string, string]>>;
export type Business = {
  id: number;
  name: string;
  industry: string;
  timezone: string;
  phone: string | null;
  phone_verified: boolean;
  phone_verification_status: string;
  receptionist_active: boolean;
  hours: Hours;
  holidays: string[];
  policies: string;
  greeting: string;
  receptionist_name: string;
  fallback_phone: string | null;
  transcript_retention_days: number;
};
export type BusinessChange = Partial<
  Pick<
    Business,
    | "name"
    | "industry"
    | "timezone"
    | "phone"
    | "hours"
    | "holidays"
    | "policies"
    | "greeting"
    | "receptionist_name"
    | "fallback_phone"
    | "transcript_retention_days"
  >
>;
export type OTPChallenge = {
  status: string;
  phone: string;
  expires_at: string;
};
export type Readiness = {
  ready: boolean;
  missing: string[];
  telephony_configured?: boolean;
};
export type MetricSummary = {
  total_calls: number;
  appointments_booked: number;
  escalations: number;
  unanswered_questions: number;
  leads: number;
};
export type Service = {
  active?: boolean;
  id: number;
  name: string;
  duration_min: number;
  price_cents: number | null;
};
export type Staff = {
  active?: boolean;
  phone?: string | null;
  service_ids?: number[] | null;
  hours?: Hours | null;
  leave?: string[] | null;
  id: number;
  name: string;
  available_for_transfer: boolean;
};
export type StaffInput = Omit<Staff, "id"> & { phone: string | null };
export type Appointment = {
  customer_id?: number;
  call_id?: number | null;
  replaced_by?: number | null;
  id: number;
  status: string;
  start_utc: string;
  service_id: number;
  staff_id: number;
};
export type Slot = { start: string; staff_id: number; staff: string };
export type Booking = {
  service_id: number;
  staff_id: number;
  start: string;
  customer_name: string;
  customer_phone: string;
};
export type Customer = {
  archived?: boolean;
  id: number;
  name: string;
  phone: string | null;
  email: string | null;
};
export type Lead = {
  customer_id?: number | null;
  staff_id?: number | null;
  notes?: string | null;
  id: number;
  status: string;
  summary: string;
  created_at?: string;
  call_id?: number | null;
};
export type Escalation = {
  id: number;
  reason: string;
  status: "open" | "resolved";
  staff_id: number | null;
  call_id: number | null;
  created_at: string;
  resolved_at: string | null;
  handoff_status: string | null;
  context: string | null;
  messages?: Lead[];
};
export type KnowledgeDoc = {
  index_status?: "ready" | "needs_reindex";
  id: number;
  title: string;
  source: string;
  version: number;
  chunks: number;
};

export const portalReads = {
  "voice-capabilities": (api: ApiClient, signal: AbortSignal) =>
    api.request<{ browser_configured: boolean; sip_configured: boolean }>(
      "/voice/capabilities",
      { signal },
    ),
  business: (api: ApiClient, signal: AbortSignal) =>
    api.request<Business>("/business", { signal }),
  readiness: (api: ApiClient, signal: AbortSignal) =>
    api.request<Readiness>("/business/readiness", { signal }),
  summary: (api: ApiClient, signal: AbortSignal) =>
    api.request<MetricSummary>("/analytics/summary", { signal }),
  services: (api: ApiClient, signal: AbortSignal) =>
    api.request<Service[]>("/business/services", { signal }),
  staff: (api: ApiClient, signal: AbortSignal) =>
    api.request<Staff[]>("/business/staff", { signal }),
  appointments: (api: ApiClient, signal: AbortSignal) =>
    api.request<Appointment[]>("/appointments", { signal }),
  customers: (api: ApiClient, signal: AbortSignal) =>
    api.request<Customer[]>("/customers", { signal }),
  leads: (api: ApiClient, signal: AbortSignal) =>
    api.request<Lead[]>("/leads", { signal }),
  escalations: (api: ApiClient, signal: AbortSignal) =>
    api.request<Escalation[]>("/escalations", { signal }),
  knowledge: (api: ApiClient, signal: AbortSignal) =>
    api.request<KnowledgeDoc[]>("/knowledge/docs", { signal }),
  "knowledge-retrieval": (api: ApiClient, signal: AbortSignal) =>
    api.request<{ engine: string; max_upload_bytes: number }>(
      "/knowledge/retrieval",
      { signal },
    ),
};

type PortalKey =
  | "customer-detail"
  | "trends"
  | "providers"
  | keyof typeof portalReads
  | "availability"
  | "knowledge-search"
  | "escalation-detail"
  | "calls"
  | "call-detail"
  | "knowledge-gaps";

export function useTenantSession() {
  const { snapshot } = useSession();
  if (
    snapshot.status !== "authenticated" ||
    snapshot.scope?.kind !== "tenant"
  ) {
    throw new Error("The business portal requires a tenant session.");
  }
  return {
    ...snapshot,
    owner: snapshot.identity.role === "owner",
    scope: snapshot.scope,
  };
}

export function usePortalQuery<T>(
  key: PortalKey,
  read: (api: ApiClient, signal: AbortSignal) => Promise<T>,
  params: readonly unknown[] = [],
  enabled = true,
) {
  const { api, scope } = useTenantSession();
  return useQuery({
    queryKey: privateQueryKey(scope, key, ...params),
    queryFn: ({ signal }) => read(api, signal),
    enabled,
  });
}

export function usePortalMutation<TInput, TOutput>(
  write: (api: ApiClient, input: TInput) => Promise<TOutput>,
  updates: readonly PortalKey[],
) {
  const { api, scope, queryClient } = useTenantSession();
  return useMutation({
    mutationFn: (input: TInput) => write(api, input),
    onSuccess: () =>
      Promise.all(
        updates.map((key) =>
          queryClient.invalidateQueries({
            queryKey: privateQueryKey(scope, key),
          }),
        ),
      ),
  });
}

export function saveBusiness(api: ApiClient, data: BusinessChange) {
  return api.request<{ ok: true }, BusinessChange>("/business", {
    method: "PATCH",
    data,
  });
}

export function readAvailability(
  api: ApiClient,
  signal: AbortSignal,
  serviceId: number,
  day: string,
  rescheduleId?: number,
) {
  return api.request<Slot[]>("/appointments/availability", {
    params: { service_id: serviceId, day, reschedule_id: rescheduleId },
    signal,
  });
}
