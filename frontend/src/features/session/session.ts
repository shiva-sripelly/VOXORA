import { makeQueryClient } from "@/app/query";
import type { AuthPrefix, AuthRequest, Identity } from "@/services/api/auth";
import { createApiClient } from "@/services/api/client";
import type { AxiosAdapter } from "axios";
import {
  ApiError,
  normalizeApiError,
  cancelledRequest,
} from "@/services/api/errors";

type EndReason = "expired" | "revoked" | "signed-out" | "signed-out-all";

type PrivateScope =
  | { kind: "tenant"; sessionId: number; userId: number; businessId: number }
  | { kind: "platform"; sessionId: number; userId: number };

export function privateQueryKey(
  scope: PrivateScope,
  ...key: readonly unknown[]
) {
  return scope.kind === "tenant"
    ? ([
        "private",
        "tenant",
        scope.sessionId,
        scope.userId,
        scope.businessId,
        ...key,
      ] as const)
    : (["private", "platform", scope.sessionId, scope.userId, ...key] as const);
}

type Resources = {
  queryClient: ReturnType<typeof makeQueryClient>;
  generation: number;
};

type SessionSnapshot = Resources &
  (
    | { status: "anonymous"; reason?: EndReason }
    | { status: "resolving" }
    | {
        status: "authenticated";
        identity: Identity;
        entry?: AuthRequest["kind"];
        scope: PrivateScope | undefined;
        api: ReturnType<typeof createApiClient>;
      }
  );

function tokenClaims(token: unknown): {
  exp?: number;
  sid?: string;
  sub?: string;
} {
  if (typeof token !== "string") return {};
  const segments = token.split(".");
  const payload = segments[1];
  if (segments.length !== 3 || !payload) return {};
  try {
    return (
      JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))) ?? {}
    );
  } catch {
    return {};
  }
}

function tokenExpiry(token: unknown): number {
  const exp = tokenClaims(token).exp;
  return typeof exp === "number" && Number.isSafeInteger(exp * 1000)
    ? exp * 1000
    : 0;
}

function makeScope(
  identity: Identity,
  generation: number,
): PrivateScope | undefined {
  if (identity.role === "admin")
    return { kind: "platform", userId: identity.id, sessionId: generation };
  if (identity.business_id === null) return undefined;
  return {
    kind: "tenant",
    userId: identity.id,
    sessionId: generation,
    businessId: identity.business_id,
  };
}

export function createSession(
  adapter?: AxiosAdapter,
  restoreOnStart?: boolean,
  kind: PrivateScope["kind"] = "tenant",
) {
  const platform = kind === "platform";
  const prefix: AuthPrefix = platform ? "/admin/auth" : "/auth";
  const channelName = platform ? "voxora-admin-session" : "voxora-session";
  const persistent = restoreOnStart ?? !adapter;
  const listeners = new Set<() => void>();
  const publicApi = createApiClient(undefined, adapter);
  const channel =
    persistent && typeof BroadcastChannel !== "undefined"
      ? new BroadcastChannel(channelName)
      : undefined;
  let pending: AbortController | undefined;
  let snapshot: SessionSnapshot = {
    status: "anonymous",
    generation: 0,
    queryClient: makeQueryClient(),
  };
  let active:
    | {
        controller: AbortController;
        timer?: ReturnType<typeof setTimeout>;
        sid?: string;
      }
    | undefined;

  async function locked<T>(work: () => Promise<T>): Promise<T> {
    return typeof navigator !== "undefined" && navigator.locks
      ? navigator.locks.request(`${channelName}-cookie`, work)
      : work();
  }

  function requestRefresh(signal?: AbortSignal) {
    return locked(async () => {
      const refreshed = await publicApi.request<{ token: string }>(
        `${prefix}/refresh`,
        {
          method: "POST",
          signal,
        },
      );
      if (!refreshed || tokenExpiry(refreshed.token) <= Date.now())
        throw new ApiError(
          "unexpected",
          "VOXORA could not restore the session.",
        );
      return refreshed;
    });
  }

  function publish(next: SessionSnapshot) {
    snapshot = next;
    listeners.forEach((listener) => listener());
  }

  function replace(
    state:
      { status: "resolving" } | { status: "anonymous"; reason?: EndReason },
  ) {
    if (active) {
      clearTimeout(active.timer);
      active.controller.abort();
      active = undefined;
    }
    void snapshot.queryClient.cancelQueries();
    snapshot.queryClient.clear();
    publish({
      ...state,
      generation: snapshot.generation + 1,
      queryClient: makeQueryClient(),
    });
  }

  async function resolveSession(
    token: string,
    attempt?: {
      kind: AuthRequest["kind"];
      controller: AbortController;
      expectedBusinessId?: number;
    },
  ) {
    replace({ status: "resolving" });
    const sid = tokenClaims(token).sid;
    let expiresAt = tokenExpiry(token);
    const session: NonNullable<typeof active> = {
      controller: new AbortController(),
      sid,
    };
    active = session;

    function end(reason: EndReason) {
      if (active === session) replace({ status: "anonymous", reason });
    }

    function scheduleExpiry() {
      clearTimeout(session.timer);
      const remaining = expiresAt - Date.now();
      if (remaining <= 0) {
        if (sid) void renew();
        else end("expired");
      } else
        session.timer = setTimeout(
          scheduleExpiry,
          Math.min(remaining, 2_147_483_647),
        );
    }

    let refreshFlight: Promise<boolean> | undefined;
    function renew() {
      if (active !== session || !sid) return Promise.resolve(false);
      if (refreshFlight) return refreshFlight;
      refreshFlight = (async () => {
        try {
          const refreshed = await requestRefresh(session.controller.signal);
          if (active !== session) return false;
          const freshClaims = tokenClaims(refreshed.token);
          const nextExpiry = tokenExpiry(refreshed.token);
          if (
            freshClaims.sid !== sid ||
            freshClaims.sub !== tokenClaims(token).sub ||
            nextExpiry <= Date.now()
          ) {
            end("revoked");
            return false;
          }
          credentials.token = refreshed.token;
          credentials.expiresAt = expiresAt = nextExpiry;
          scheduleExpiry();
          return true;
        } catch (error) {
          if (
            normalizeApiError(error).status === 401 ||
            Date.now() >= expiresAt
          )
            end("expired");
          return false;
        } finally {
          refreshFlight = undefined;
        }
      })();
      return refreshFlight;
    }

    const credentials = {
      token,
      signal: session.controller.signal,
      expiresAt,
      onExpired: () => {
        if (!sid) end("expired");
      },
      onUnauthorized: () =>
        end(Date.now() >= expiresAt ? "expired" : "revoked"),
      renew: sid ? renew : undefined,
    };
    scheduleExpiry();
    try {
      const api = createApiClient(credentials, adapter);
      const { getIdentity } = await import("@/services/api/auth");
      const identity = await getIdentity(api, prefix);
      if (Date.now() >= expiresAt) end("expired");
      if (active !== session || attempt?.controller.signal.aborted)
        throw cancelledRequest();
      if (
        attempt?.kind === "register" &&
        (identity.role !== "owner" ||
          identity.business_id !== attempt.expectedBusinessId)
      ) {
        throw new ApiError(
          "unexpected",
          "The registered business could not be verified.",
        );
      }
      if (platform !== (identity.role === "admin")) {
        throw new ApiError(
          "unexpected",
          "VOXORA could not verify this account for the requested workspace.",
        );
      }
      publish({
        ...snapshot,
        status: "authenticated",
        identity,
        entry: attempt?.kind,
        api,
        scope: makeScope(identity, snapshot.generation),
      });
      return identity;
    } catch (error) {
      if (active === session) replace({ status: "anonymous" });
      throw normalizeApiError(error);
    }
  }

  function clearAttempt() {
    pending?.abort();
    pending = undefined;
  }

  async function authenticate(request: AuthRequest, signal?: AbortSignal) {
    if (platform !== (request.kind === "admin-login"))
      throw new ApiError(
        "unexpected",
        "Use the sign-in page for this account.",
      );
    clearAttempt();
    // Invalidate an older identity check as soon as a newer attempt begins.
    if (snapshot.status === "resolving") replace({ status: "anonymous" });
    const controller = new AbortController();
    pending = controller;
    const interrupt = () => {
      if (pending === controller) {
        clearAttempt();
        if (snapshot.status === "resolving") replace({ status: "anonymous" });
      }
    };
    signal?.addEventListener("abort", interrupt, { once: true });
    if (signal?.aborted) interrupt();
    try {
      const { requestSession } = await import("@/services/api/auth");
      if (pending !== controller) throw cancelledRequest();
      const result = await locked(() =>
        requestSession(publicApi, request, controller.signal),
      );
      if (pending !== controller) throw cancelledRequest();
      try {
        const identity = await resolveSession(result.token, {
          kind: request.kind,
          controller,
          expectedBusinessId: result.business_id,
        });
        channel?.postMessage("changed");
        return identity;
      } catch {
        if (pending !== controller) throw cancelledRequest();
        throw new ApiError(
          "unexpected",
          request.kind === "register"
            ? "Your account may already have been created. Try signing in before registering again."
            : "VOXORA could not verify your session. Try signing in again.",
        );
      }
    } finally {
      signal?.removeEventListener("abort", interrupt);
      if (pending === controller) pending = undefined;
    }
  }

  async function signOutEverywhere() {
    const current = snapshot;
    if (current.status !== "authenticated") throw cancelledRequest();
    const { revokeSessions } = await import("@/services/api/auth");
    await locked(() => revokeSessions(current.api, prefix));
    if (snapshot !== current) throw cancelledRequest();
    clearAttempt();
    replace({ status: "anonymous", reason: "signed-out-all" });
    channel?.postMessage("changed");
  }

  async function signOutCurrent() {
    const current = snapshot;
    const sid = active?.sid;
    if (persistent)
      await locked(() =>
        publicApi.request<unknown, { session_id: string }>(`${prefix}/logout`, {
          method: "POST",
          data: sid ? { session_id: sid } : undefined,
        }),
      );
    if (snapshot !== current) return;
    clearAttempt();
    replace({ status: "anonymous", reason: "signed-out" });
    channel?.postMessage("changed");
  }

  function restore() {
    replace({ status: "resolving" });
    const generation = snapshot.generation;
    void requestRefresh().then(
      async ({ token }) => {
        if (generation !== snapshot.generation) return;
        try {
          await resolveSession(token);
        } catch {
          /* Identity failure clears the session. */
        }
      },
      () => {
        if (generation === snapshot.generation)
          replace({ status: "anonymous" });
      },
    );
  }

  if (persistent) {
    channel?.addEventListener("message", (event) => {
      if (event.data === "changed") {
        clearAttempt();
        replace({ status: "anonymous", reason: "signed-out" });
      }
    });
    const hint = platform
      ? "admin_voxora_session_hint=1"
      : "voxora_session_hint=1";
    const browserHint =
      typeof document !== "undefined" &&
      document.cookie
        .split(/;\s*/)
        .some((cookie) => cookie === hint || cookie === `__Host-${hint}`);
    if (restoreOnStart ?? browserHint) restore();
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    publicApi,
    authenticate,
    establish: (token: string) => {
      clearAttempt();
      return resolveSession(token);
    },
    signOut: () => {
      clearAttempt();
      replace({ status: "anonymous", reason: "signed-out" });
      channel?.postMessage("changed");
      if (persistent)
        void locked(() =>
          publicApi.request(`${prefix}/logout`, { method: "POST" }),
        ).catch(() => undefined);
    },
    signOutEverywhere,
    signOutCurrent,
  };
}

export type Session = ReturnType<typeof createSession>;
