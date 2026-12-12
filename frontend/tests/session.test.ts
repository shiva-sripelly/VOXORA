import { afterEach, describe, expect, it, vi } from "vitest";
import type { AxiosResponse } from "axios";
import { createApiClient } from "@/services/api/client";
import { createSession, privateQueryKey } from "@/features/session/session";
import {
  admin,
  deferred,
  identityAdapter,
  jwt,
  owner,
  rejected,
  response,
} from "./auth-fixtures";

afterEach(() => vi.useRealTimers());

describe("session and API integration", () => {
  it("restores both namespaces and signs out the platform without clearing tenant state", async () => {
    const endpoints: string[] = [];
    const adapter: Parameters<typeof createSession>[0] = async (config) => {
      const path = config.url ?? "";
      endpoints.push(path);
      switch (path) {
        case "/auth/refresh":
        case "/admin/auth/refresh":
          expect(config.headers.get("X-Voxora-Session")).toBe("1");
          return response(config, { token: jwt() });
        case "/auth/me":
          return response(config, owner);
        case "/admin/auth/me":
          return response(config, { ...admin, id: owner.id });
        case "/admin/auth/logout":
          expect(config.headers.get("X-Voxora-Session")).toBe("1");
          return response(config, { ok: true });
        default:
          throw new Error(`Unexpected endpoint ${path}`);
      }
    };
    vi.stubGlobal("BroadcastChannel", undefined);
    try {
      const tenantSession = createSession(adapter, true);
      const platformSession = createSession(adapter, true, "platform");
      await vi.waitFor(() => {
        expect(tenantSession.getSnapshot()).toMatchObject({
          status: "authenticated",
          scope: { kind: "tenant" },
        });
        expect(platformSession.getSnapshot()).toMatchObject({
          status: "authenticated",
          scope: { kind: "platform" },
        });
      });
      const tenantCache = tenantSession.getSnapshot().queryClient;
      const platformCache = platformSession.getSnapshot().queryClient;
      tenantCache.setQueryData(["private"], "tenant");
      platformCache.setQueryData(["private"], "platform");
      await platformSession.signOutCurrent();
      expect(platformSession.getSnapshot().status).toBe("anonymous");
      expect(platformCache.getQueryData(["private"])).toBeUndefined();
      expect(tenantSession.getSnapshot().status).toBe("authenticated");
      expect(tenantCache.getQueryData(["private"])).toBe("tenant");
      expect(endpoints).toContain("/admin/auth/logout");
      expect(endpoints).not.toContain("/auth/logout");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("restores the browser session, refreshes once, and replays reads only", async () => {
    const token = (tag: string) =>
      `a.${btoa(JSON.stringify({ sub: "1", sid: "browser-family", exp: Math.ceil(Date.now() / 1000) + 120 }))}.${tag}`;
    const initial = token("old");
    const fresh = token("new");
    const rotation = deferred<string>();
    let refreshes = 0;
    let reads = 0;
    let writes = 0;
    vi.stubGlobal("BroadcastChannel", undefined);
    try {
      const session = createSession(async (config) => {
        if (config.url === "/auth/refresh") {
          expect(config.headers.get("X-Voxora-Session")).toBe("1");
          return response(config, {
            token: ++refreshes === 1 ? initial : await rotation.promise,
          });
        }
        if (config.url === "/auth/me") return response(config, owner);
        if (config.url === "/auth/logout")
          return response(config, { ok: true });
        if (config.method === "post") writes++;
        else reads++;
        if (config.headers.get("Authorization") === `Bearer ${initial}`)
          throw rejected(config, 401, { detail: "Expired" });
        return response(config, { ok: true });
      }, true);
      expect(session.getSnapshot().status).toBe("resolving");
      await vi.waitFor(() =>
        expect(session.getSnapshot().status).toBe("authenticated"),
      );
      const current = session.getSnapshot();
      if (current.status !== "authenticated")
        throw new Error("Expected restored session");
      const read = current.api.request("/business");
      const write = current.api
        .request("/appointments", { method: "POST" })
        .catch((error: unknown) => error);
      await vi.waitFor(() => expect(refreshes).toBe(2));
      rotation.resolve(fresh);
      expect(await read).toEqual({ ok: true });
      expect(await write).toMatchObject({ status: 401 });
      expect(reads).toBe(2);
      expect(writes).toBe(1);
      expect(session.getSnapshot()).toBe(current);
      await session.signOutCurrent();
      expect(session.getSnapshot().status).toBe("anonymous");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("attaches the bearer to /auth/me and keeps it outside browser storage", async () => {
    const token = jwt();
    const session = createSession(async (config) => {
      expect(config.baseURL).toBe("/api");
      expect(config.timeout).toBe(15_000);
      expect(config.url).toBe("/auth/me");
      expect(config.headers.get("Authorization")).toBe(`Bearer ${token}`);
      return response(config, owner);
    });
    await expect(session.establish(token)).resolves.toEqual(owner);
    expect(JSON.stringify(window.localStorage)).not.toContain(token);
    expect(JSON.stringify(window.sessionStorage)).not.toContain(token);
    session.signOut();
  });

  it("keeps the active session on public 401 and clears it on authenticated 401", async () => {
    const session = createSession(async (config) => {
      if (config.url === "/auth/me") return response(config, owner);
      throw rejected(config, 401, {
        detail:
          config.url === "/auth/login"
            ? "Invalid credentials"
            : "Session revoked",
      });
    });
    await session.establish(jwt());
    const current = session.getSnapshot();
    if (current.status !== "authenticated")
      throw new Error("Expected authenticated session");
    current.queryClient.setQueryData(["private"], "private");
    await expect(
      session.publicApi.request("/auth/login", { method: "POST" }),
    ).rejects.toMatchObject({
      status: 401,
      message: "The email or password is incorrect.",
    });
    expect(session.getSnapshot()).toBe(current);
    await expect(current.api.request("/business")).rejects.toMatchObject({
      status: 401,
    });
    expect(session.getSnapshot()).toMatchObject({
      status: "anonymous",
      reason: "revoked",
    });
    expect(current.queryClient.getQueryData(["private"])).toBeUndefined();
  });

  it("expires proactively and drops private query and mutation caches", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
    const session = createSession(identityAdapter(owner));
    await session.establish(jwt(1));
    const current = session.getSnapshot();
    current.queryClient.setQueryData(["business"], "private");
    current.queryClient
      .getMutationCache()
      .build(current.queryClient, { mutationKey: ["private"] });
    await vi.advanceTimersByTimeAsync(1000);
    const next = session.getSnapshot();
    expect(next).toMatchObject({ status: "anonymous", reason: "expired" });
    expect(current.queryClient.getQueryCache().getAll()).toHaveLength(0);
    expect(current.queryClient.getMutationCache().getAll()).toHaveLength(0);
    expect(next.queryClient).not.toBe(current.queryClient);
  });

  it("discards an earlier identity response when another sign-in finishes first", async () => {
    const slow = deferred<IdentityResponse>();
    let requests = 0;
    const session = createSession(async (config) => {
      requests++;
      if (requests === 1) return response(config, await slow.promise);
      return response(config, { ...owner, id: admin.id });
    });
    const earlier = session.establish(jwt()).catch((error: unknown) => error);
    await vi.waitFor(() => expect(requests).toBe(1));
    await session.establish(jwt(200));
    slow.resolve(owner);
    expect(await earlier).toMatchObject({ code: "cancelled" });
    expect(session.getSnapshot()).toMatchObject({
      identity: { ...owner, id: admin.id },
    });
    session.signOut();
  });

  it("aborts old private work and rejects its late response after an account change", async () => {
    const pending = deferred<AxiosResponse>();
    let sendLate: (() => void) | undefined;
    let requestSignal: AbortSignal | undefined;
    let identity = owner;
    const session = createSession(async (config) => {
      if (config.url === "/auth/me") return response(config, identity);
      requestSignal = config.signal as AbortSignal;
      sendLate = () =>
        pending.resolve(response(config, { secret: "old account" }));
      return pending.promise;
    });
    await session.establish(jwt());
    const earlier = session.getSnapshot();
    if (earlier.status !== "authenticated")
      throw new Error("Expected authenticated session");
    const inFlight = earlier.api
      .request("/business")
      .catch((error: unknown) => error);
    identity = { ...owner, id: 22, business_id: 202 };
    await session.establish(jwt(200));
    expect(requestSignal?.aborted).toBe(true);
    sendLate?.();
    expect(await inFlight).toMatchObject({ code: "cancelled" });
    await expect(earlier.api.request("/business")).rejects.toMatchObject({
      code: "cancelled",
    });
    expect(
      session.getSnapshot().queryClient.getQueryCache().getAll(),
    ).toHaveLength(0);
    session.signOut();
  });

  it("separates tenant, user, generation and platform keys", () => {
    const scope = {
      kind: "tenant",
      sessionId: 1,
      userId: 10,
      businessId: 101,
    } as const;
    expect(privateQueryKey(scope, "calls")).toEqual([
      "private",
      "tenant",
      1,
      10,
      101,
      "calls",
    ]);
    expect(privateQueryKey({ ...scope, businessId: 102 }, "calls")).not.toEqual(
      privateQueryKey(scope, "calls"),
    );
    expect(privateQueryKey({ ...scope, sessionId: 2 }, "calls")).not.toEqual(
      privateQueryKey(scope, "calls"),
    );
    expect(
      privateQueryKey({ kind: "platform", sessionId: 1, userId: 10 }, "calls"),
    ).toEqual(["private", "platform", 1, 10, "calls"]);
  });

  it("rejects absolute and traversal endpoints before dispatch", async () => {
    const adapter = vi.fn();
    const api = createApiClient(undefined, adapter);
    await expect(api.request("//outside.example")).rejects.toThrow(
      "relative API endpoint",
    );
    await expect(api.request("/../auth/me")).rejects.toThrow(
      "relative API endpoint",
    );
    await expect(api.request("/%2e%2e/private")).rejects.toThrow(
      "relative API endpoint",
    );
    expect(adapter).not.toHaveBeenCalled();
  });
});

type IdentityResponse = typeof owner;
