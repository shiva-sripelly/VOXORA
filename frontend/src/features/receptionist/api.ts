import type { ApiClient } from "@/services/api/client";
import { ApiError } from "@/services/api/errors";

export type TranscriptEntry = { role: string; text: string };
type VoiceMetadata = {
  source?: "browser" | "sip";
  started_at?: string;
  ended_at?: string | null;
  duration_s?: number;
  failure?: string | null;
};
export type CallRow = VoiceMetadata & {
  id: number;
  status: string;
  outcome: string | null;
  from: string | null;
  turns: number;
};
export type CallDetail = VoiceMetadata & {
  deleted?: boolean;
  from?: string | null;
  customer_id?: number | null;
  appointments?: number[];
  escalations?: number[];
  id: number;
  status: string;
  transcript: TranscriptEntry[];
  summary: string | null;
};

export const readCalls = (
  api: ApiClient,
  signal: AbortSignal,
  filters: {
    offset: number;
    q: string;
    status: string;
    simulations_only: boolean;
  },
) =>
  api.request<{ items: CallRow[]; total: number }>("/calls", {
    signal,
    params: { ...filters, limit: 15 },
  });
export const readCall = (api: ApiClient, id: number, signal?: AbortSignal) =>
  api.request<CallDetail>(`/calls/${id}`, { signal });

export async function startCall(api: ApiClient) {
  const value = await api.request<{ call_id?: number; greeting?: string }>(
    "/agent/calls",
    { method: "POST" },
  );
  if (
    !Number.isSafeInteger(value?.call_id) ||
    !value.call_id ||
    value.call_id < 1 ||
    typeof value.greeting !== "string"
  ) {
    throw new ApiError(
      "unexpected",
      "The server did not confirm the test conversation. Check Call history before starting again.",
    );
  }
  return { id: value.call_id, greeting: value.greeting };
}

const actions: Partial<Record<string, string>> = {
  search_knowledge: "Knowledge searched",
  check_availability: "Availability checked",
  book_appointment: "Booking processed",
  cancel_appointment: "Cancellation processed",
  reschedule_appointment: "Reschedule processed",
  take_message: "Message processed",
  escalate: "Escalation processed",
};

export async function sendTurn(
  api: ApiClient,
  data: { call_id: number; text: string },
) {
  const result = await api.request<
    {
      reply?: string;
      action?: string | null;
      engine?: string;
      fallback?: boolean;
      sources?: { document_id: number; title: string }[];
    },
    typeof data
  >("/agent/turn", { method: "POST", data, timeout: 60_000 });
  if (typeof result?.reply !== "string" || !result.reply.trim()) {
    throw new ApiError(
      "unexpected",
      "The server did not confirm a receptionist reply.",
    );
  }
  const action =
    typeof result.action === "string" && Object.hasOwn(actions, result.action)
      ? actions[result.action]
      : undefined;
  return {
    reply: result.reply,
    action,
    sources: Array.isArray(result.sources)
      ? result.sources.filter(
          (source) =>
            Number.isSafeInteger(source?.document_id) &&
            typeof source.title === "string",
        )
      : [],
    degraded: result.engine === "degraded" || result.fallback === true,
  };
}
export const conversationQueries = [
  "calls",
  "call-detail",
  "summary",
  "knowledge-gaps",
  "appointments",
  "availability",
  "customers",
  "customer-detail",
  "leads",
  "escalations",
  "escalation-detail",
  "trends",
];
