import { z } from "zod";
import type { ApiClient } from "./client";
import { ApiError } from "./errors";

export type LoginInput = { email: string; password: string };
export type RegisterInput = LoginInput & {
  business_name: string;
  industry: string;
  timezone: string;
};
export type AuthRequest =
  | { kind: "login" | "admin-login"; data: LoginInput }
  | { kind: "register"; data: RegisterInput };

const tokenResponse = z.object({ token: z.string().min(1) });
const registrationResponse = tokenResponse.extend({
  business_id: z.number().int().positive(),
});

export async function requestSession(
  api: ApiClient,
  request: AuthRequest,
  signal: AbortSignal,
) {
  if (request.kind !== "register") {
    const path =
      request.kind === "admin-login" ? "/admin/auth/login" : "/auth/login";
    const data = await api.request<unknown, LoginInput>(path, {
      method: "POST",
      data: request.data,
      signal,
    });
    const result = tokenResponse.safeParse(data);
    if (!result.success)
      throw new ApiError(
        "unexpected",
        "The server returned an invalid sign-in response. Try again.",
      );
    return { token: result.data.token, business_id: undefined };
  }
  const data = await api.request<unknown, RegisterInput>("/auth/register", {
    method: "POST",
    data: request.data,
    signal,
  });
  const result = registrationResponse.safeParse(data);
  if (!result.success)
    throw new ApiError(
      "unexpected",
      "Your account may already have been created. Try signing in before registering again.",
    );
  return result.data;
}

export async function revokeSessions(api: ApiClient, prefix: AuthPrefix) {
  const data = await api.request<unknown>(`${prefix}/logout-all`, {
    method: "POST",
  });
  if (!z.object({ ok: z.literal(true) }).safeParse(data).success) {
    throw new ApiError(
      "unexpected",
      "VOXORA could not confirm that all sessions were signed out.",
    );
  }
}

const identitySchema = z.object({
  id: z.number().int().positive(),
  email: z.email(),
  role: z.enum(["owner", "employee", "admin"]),
  business_id: z.number().int().positive().nullable(),
});

export type Identity = Readonly<z.infer<typeof identitySchema>>;
export type Role = Identity["role"];
export type AuthPrefix = "/auth" | "/admin/auth";

export async function getIdentity(api: ApiClient, prefix: AuthPrefix) {
  const data = await api.request<unknown>(`${prefix}/me`);
  return Object.freeze(identitySchema.parse(data));
}
