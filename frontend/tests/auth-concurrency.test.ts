import { expect, it, vi } from "vitest";
import { createSession } from "@/features/session/session";
import { admin, deferred, jwt, response } from "./auth-fixtures";

it("ignores a delayed public login response after the next account signs in", async () => {
  const delayed = deferred<string>();
  const freshToken = jwt(180);
  let started = false;
  const session = createSession(async (config) => {
    if (config.url === "/auth/login") {
      const email = (JSON.parse(config.data) as { email: string }).email;
      if (email === "first@example.test") {
        started = true;
        return response(config, { token: await delayed.promise });
      }
      return response(config, { token: freshToken });
    }
    expect(config.headers.get("Authorization")).toBe(`Bearer ${freshToken}`);
    return response(config, admin);
  });
  const first = session
    .authenticate({
      kind: "login",
      data: { email: "first@example.test", password: "first" },
    })
    .catch((error: unknown) => error);
  await vi.waitFor(() => expect(started).toBe(true));
  await session.authenticate({
    kind: "login",
    data: { email: "second@example.test", password: "second" },
  });
  delayed.resolve(jwt(120));
  expect(await first).toMatchObject({ code: "cancelled" });
  expect(session.getSnapshot()).toMatchObject({
    identity: admin,
    scope: { kind: "platform" },
  });
  session.signOut();
});
