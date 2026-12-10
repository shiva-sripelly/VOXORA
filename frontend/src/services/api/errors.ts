import axios from "axios";

const messages: Partial<Record<number, string>> = {
  400: "The request could not be accepted.",
  401: "Sign in to continue.",
  403: "You do not have permission to perform this action.",
  404: "The requested information could not be found.",
  409: "The request conflicts with current data. Refresh and try again.",
  422: "Check the highlighted information and try again.",
  429: "Too many requests. Wait before trying again.",
};

type ErrorCode = "http" | "network" | "timeout" | "cancelled" | "unexpected";

export type FieldIssue = { path: string[]; message: string };

export class ApiError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly status?: number,
    public readonly issues: FieldIssue[] = [],
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

// Handle familiar detail codes while keeping arbitrary upstream text out of the UI.
const safeDetails: Partial<Record<number, Partial<Record<string, string>>>> = {
  400: {
    "Invalid verification code": "That verification code is incorrect.",
    "Verification code expired":
      "The verification code expired. Request a new one.",
  },
  401: { "Invalid credentials": "The email or password is incorrect." },
  409: {
    "Slot no longer available":
      "That time is no longer available. Choose another time.",
    "No pending phone verification challenge":
      "There is no pending verification code. Request a new one.",
    "Phone number is already assigned":
      "That phone number is already assigned.",
    "Critical business information missing":
      "Complete the missing readiness requirements before activating.",
    "Email already registered": "An account already uses this email address.",
  },
  422: { "Unknown timezone": "Choose a supported timezone." },
  429: {
    "Too many invalid verification attempts; request a new code":
      "Too many incorrect codes. Request a new code.",
    "Account temporarily locked":
      "This account is temporarily locked. Try again later.",
  },
  503: {
    "Voice testing is not configured":
      "Browser voice is unavailable in this environment.",
    "Knowledge embedding service unavailable":
      "Knowledge indexing or search is temporarily unavailable. Try again shortly.",
    "Twilio SMS credentials are not configured":
      "SMS verification is not configured for this environment.",
  },
};

function validationIssues(detail: unknown): FieldIssue[] {
  if (!Array.isArray(detail)) return [];
  return detail.flatMap((entry: unknown) => {
    const issue = record(entry);
    const loc = issue?.loc;
    if (
      !Array.isArray(loc) ||
      !loc.every((part) => typeof part === "string" || typeof part === "number")
    ) {
      return [];
    }
    const path = loc.map(String);
    if (["body", "query", "path"].includes(path[0] ?? "")) path.shift();
    return [
      {
        path,
        message:
          issue?.type === "missing"
            ? "This field is required."
            : "Check this value.",
      },
    ];
  });
}

function retryAfter(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  if (/^\d+$/.test(value)) {
    const seconds = Number(value);
    return Number.isFinite(seconds) ? seconds : undefined;
  }
  const seconds = Math.ceil((Date.parse(value) - Date.now()) / 1000);
  return Number.isFinite(seconds) ? Math.max(0, seconds) : undefined;
}

export function cancelledRequest() {
  return new ApiError("cancelled", "The request was cancelled.");
}

export function normalizeApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (axios.isCancel(error)) return cancelledRequest();
  if (!axios.isAxiosError<unknown>(error))
    return new ApiError("unexpected", "Something went wrong.");
  if (error.code === "ECONNABORTED" || error.code === "ETIMEDOUT") {
    return new ApiError("timeout", "The request timed out.");
  }
  if (!error.response)
    return new ApiError(
      "network",
      "Could not reach VOXORA. Check your connection.",
    );

  const { status, data, headers } = error.response;
  const detail = record(data)?.detail;
  const detailMessage =
    typeof detail === "string" ? detail : record(detail)?.message;
  const known =
    typeof detailMessage === "string" &&
    Object.hasOwn(safeDetails[status] ?? {}, detailMessage)
      ? safeDetails[status]?.[detailMessage]
      : undefined;
  return new ApiError(
    "http",
    known ??
      messages[status] ??
      (status >= 500
        ? "VOXORA is temporarily unavailable."
        : "The request could not be completed."),
    status,
    status === 422 ? validationIssues(detail) : [],
    retryAfter(headers["retry-after"]),
  );
}
