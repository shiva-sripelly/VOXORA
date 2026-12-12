import type { AxiosAdapter, InternalAxiosRequestConfig } from "axios";
import { AxiosError } from "axios";
import type { Identity } from "@/services/api/auth";

export function jwt(expiresInSeconds = 120) {
  return `test.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + expiresInSeconds }))}.signature`;
}

export const owner: Identity = {
  id: 10,
  email: "owner@example.test",
  role: "owner",
  business_id: 101,
};
export const employee: Identity = {
  id: 11,
  email: "employee@example.test",
  role: "employee",
  business_id: 101,
};
export const admin: Identity = {
  id: 12,
  email: "admin@example.test",
  role: "admin",
  business_id: null,
};

export function response(
  config: InternalAxiosRequestConfig,
  data: unknown,
  status = 200,
) {
  return { data, status, statusText: String(status), headers: {}, config };
}

export function rejected(
  config: InternalAxiosRequestConfig,
  status: number,
  data: unknown,
) {
  return new AxiosError(
    "Sensitive transport diagnostic",
    undefined,
    config,
    undefined,
    response(config, data, status),
  );
}

export function identityAdapter(identity: Identity): AxiosAdapter {
  return async (config) => {
    const fixture = dashboardFixture(config);
    if (fixture) return fixture;
    if (
      config.url !== (identity.role === "admin" ? "/admin/auth/me" : "/auth/me")
    )
      throw new Error("Unexpected request in test");
    return response(config, identity);
  };
}

export function dashboardFixture(config: InternalAxiosRequestConfig) {
  switch (config.url) {
    case "/business":
      return response(config, {
        id: 101,
        name: "Test business",
        timezone: "UTC",
        receptionist_active: false,
      });
    case "/analytics/summary":
      return response(config, {
        total_calls: 0,
        appointments_booked: 0,
        escalations: 0,
        unanswered_questions: 0,
        leads: 0,
      });
    case "/business/readiness":
      return response(config, { ready: false, missing: ["business phone"] });
    case "/admin/businesses":
    case "/admin/audit":
    case "/appointments":
      return response(config, []);
  }
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { resolve, promise };
}
