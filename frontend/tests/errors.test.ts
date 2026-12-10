import { AxiosError, AxiosHeaders, CanceledError } from "axios";
import { describe, expect, it } from "vitest";
import { normalizeApiError } from "@/services/api/errors";
import { response } from "./auth-fixtures";

function error(
  status: number,
  detail: unknown,
  headers: Record<string, string> = {},
) {
  return normalizeApiError(
    new AxiosError("Provider details", undefined, undefined, undefined, {
      ...response({ headers: new AxiosHeaders() }, { detail }, status),
      headers,
    }),
  );
}

describe("API error normalization", () => {
  it.each([400, 401, 403, 404, 409, 422, 429, 500, 502, 503])(
    "normalizes HTTP %s without exposing diagnostic detail",
    (status) => {
      expect(error(status, "provider diagnostic")).toMatchObject({
        code: "http",
        status,
      });
      expect(error(status, "provider diagnostic").message).not.toContain(
        "diagnostic",
      );
    },
  );

  it("maps structured validation paths without echoing input or error context", () => {
    expect(
      error(422, [
        {
          loc: ["body", "contacts", 0, "phone"],
          type: "missing",
          input: "private",
        },
      ]).issues,
    ).toEqual([
      { path: ["contacts", "0", "phone"], message: "This field is required." },
    ]);
  });

  it("maps conflict objects and preserves rate-limit timing", () => {
    expect(error(409, { message: "Email already registered" }).message).toBe(
      "An account already uses this email address.",
    );
    expect(
      error(429, "Account temporarily locked", { "retry-after": "45" }),
    ).toMatchObject({
      retryAfterSeconds: 45,
      message: expect.stringContaining("temporarily locked"),
    });
  });

  it("distinguishes network failures, timeouts, and cancellation", () => {
    expect(normalizeApiError(new AxiosError("Network error")).code).toBe(
      "network",
    );
    expect(
      normalizeApiError(new AxiosError("Timeout", "ECONNABORTED")).code,
    ).toBe("timeout");
    expect(normalizeApiError(new CanceledError()).code).toBe("cancelled");
  });
});
