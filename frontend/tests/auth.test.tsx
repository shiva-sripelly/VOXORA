import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import type { AxiosAdapter } from "axios";
import { describe, expect, it, vi } from "vitest";
import { App } from "@/app/app";
import { createSession } from "@/features/session/session";
import {
  admin,
  dashboardFixture,
  deferred,
  employee,
  jwt,
  owner,
  rejected,
  response,
} from "./auth-fixtures";

function open(path: string, adapter: AxiosAdapter, state?: unknown) {
  const session = createSession(
    async (config) => dashboardFixture(config) ?? adapter(config),
    false,
    path === "/admin/login" ? "platform" : "tenant",
  );
  const view = render(
    <MemoryRouter initialEntries={[{ pathname: path, state }]}>
      <App session={session} />
    </MemoryRouter>,
  );
  return {
    session,
    close: () => {
      view.unmount();
      session.signOut();
    },
  };
}

async function fillLogin() {
  const user = userEvent.setup();
  await user.type(
    await screen.findByLabelText("Email address"),
    "user@example.test",
  );
  await user.type(
    screen.getByLabelText("Password", { selector: "input" }),
    "example-password",
  );
  return {
    user,
    submit: screen.getByRole("button", { name: /^Sign in$/ }),
  };
}

async function fillRegistration(
  user: ReturnType<typeof userEvent.setup>,
  confirmation: string,
) {
  await user.type(
    await screen.findByLabelText("Business name"),
    "Test workspace",
  );
  await user.type(screen.getByLabelText("Email address"), "owner@example.test");
  await user.type(
    screen.getByLabelText("Password", { selector: "input" }),
    "example-password",
  );
  await user.type(
    screen.getByLabelText("Confirm password", { selector: "input" }),
    confirmation,
  );
  const timezone = screen.getByLabelText("Business timezone");
  await user.clear(timezone);
  await user.type(timezone, "UTC");
}

describe("auth forms and redirects", () => {
  it("validates fields and toggles visibility without sending a request", async () => {
    const adapter = vi.fn<AxiosAdapter>();
    open("/login", adapter);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Email address"), "bad");
    await user.click(screen.getByRole("button", { name: /^Sign in$/ }));
    expect(
      await screen.findByText("Enter a valid email address."),
    ).toBeVisible();
    expect(screen.getByText("Enter your password.")).toBeVisible();
    const password = screen.getByLabelText("Password", { selector: "input" });
    await user.click(screen.getByRole("button", { name: "Show password" }));
    expect(password).toHaveAttribute("type", "text");
    await user.click(screen.getByRole("button", { name: "Hide password" }));
    expect(password).toHaveAttribute("type", "password");
    expect(adapter).not.toHaveBeenCalled();
  });

  it.each([
    [owner, "Business workspace"],
    [employee, "Business workspace"],
    [admin, "Platform workspace"],
    [{ ...employee, business_id: null }, "Access denied"],
  ] as const)(
    "routes the resolved role and excludes an unsafe return URL",
    async (identity, title) => {
      const token = jwt();
      const platform = identity.role === "admin";
      const prefix = platform ? "/admin/auth" : "/auth";
      const adapter = vi.fn<AxiosAdapter>(async (config) => {
        if (config.url === `${prefix}/login`) {
          expect(JSON.parse(config.data)).toEqual({
            email: "user@example.test",
            password: "example-password",
          });
          expect(config.headers.has("Authorization")).toBe(false);
          return response(config, { token });
        }
        expect(config.url).toBe(`${prefix}/me`);
        expect(config.headers.get("Authorization")).toBe(`Bearer ${token}`);
        return response(config, identity);
      });
      const app = open(platform ? "/admin/login" : "/login", adapter, {
        returnTo: "//outside.example",
      });
      const { user, submit } = await fillLogin();
      await user.click(submit);
      if (identity.role === "admin" || identity.business_id !== null)
        await user.click(
          await screen.findByRole("button", { name: "Go to dashboard" }),
        );
      expect(await screen.findByRole("heading", { name: title })).toBeVisible();
      expect(adapter).toHaveBeenCalledTimes(2);
      app.close();
    },
  );

  it.each([
    [401, "Invalid credentials", "The email or password is incorrect."],
    [
      429,
      "Account temporarily locked",
      "This account is temporarily locked. Try again later.",
    ],
    [
      429,
      "Rate limit exceeded",
      "Too many requests. Wait before trying again.",
    ],
    [503, "sensitive details", "VOXORA is temporarily unavailable."],
  ])(
    "handles status %i with safe popup feedback",
    async (status, detail, message) => {
      const adapter = vi.fn<AxiosAdapter>(async (config) => {
        throw rejected(config, status, { detail });
      });
      const app = open("/login", adapter);
      const { user, submit } = await fillLogin();
      await user.click(submit);
      expect(
        await screen.findByRole("dialog", { name: "Unable to sign in" }),
      ).toHaveTextContent(message);
      expect(adapter).toHaveBeenCalledTimes(1);
      expect(app.session.getSnapshot()).toMatchObject({ status: "anonymous" });
    },
  );

  it("shows the identity failure inline and keeps the login form usable", async () => {
    const app = open("/login", async (config) => {
      if (config.url === "/auth/login")
        return response(config, { token: jwt() });
      throw rejected(config, 401, { detail: "Invalid token" });
    });
    const { user, submit } = await fillLogin();
    await user.click(submit);
    expect(
      await screen.findByRole("dialog", { name: "Unable to sign in" }),
    ).toHaveTextContent("could not verify your session");
    expect(submit).toBeEnabled();
    expect(app.session.getSnapshot().status).toBe("anonymous");
  });

  it("prevents duplicate login submissions while the request is pending", async () => {
    const hold = deferred<string>();
    const adapter = vi.fn<AxiosAdapter>(async (config) =>
      config.url === "/auth/login"
        ? response(config, { token: await hold.promise })
        : response(config, owner),
    );
    const app = open("/login", adapter);
    const { user, submit } = await fillLogin();
    await user.dblClick(submit);
    await waitFor(() => expect(adapter).toHaveBeenCalledTimes(1));
    expect(submit).toBeDisabled();
    await act(async () => {
      hold.resolve(jwt());
      await waitFor(() =>
        expect(app.session.getSnapshot().status).toBe("authenticated"),
      );
    });
    await user.click(
      await screen.findByRole("button", { name: "Go to dashboard" }),
    );
    expect(
      await screen.findByRole("heading", { name: "Business workspace" }),
    ).toBeVisible();
    expect(adapter).toHaveBeenCalledTimes(2);
    app.close();
  });

  it("requires password confirmation and omits it from successful registration", async () => {
    const adapter = vi.fn<AxiosAdapter>(async (config) => {
      if (config.url === "/auth/register") {
        expect(JSON.parse(config.data)).toEqual({
          email: "owner@example.test",
          password: "example-password",
          business_name: "Test workspace",
          industry: "general",
          timezone: "UTC",
        });
        return response(
          config,
          { token: jwt(), business_id: owner.business_id },
          201,
        );
      }
      return response(config, owner);
    });
    const app = open("/register", adapter);
    const user = userEvent.setup();
    await fillRegistration(user, "does-not-match");
    const submit = screen.getByRole("button", { name: "Create account" });
    await user.click(submit);
    expect(await screen.findByText("Passwords must match.")).toBeVisible();
    expect(adapter).not.toHaveBeenCalled();
    const confirmation = screen.getByLabelText("Confirm password", {
      selector: "input",
    });
    await user.clear(confirmation);
    await user.type(confirmation, "example-password");
    await user.click(submit);
    expect(
      await screen.findByRole("dialog", {
        name: "Account created successfully!",
      }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Continue to setup" }));
    expect(
      await screen.findByRole("heading", { name: "Receptionist onboarding" }),
    ).toBeVisible();
    app.close();
  });

  it("keeps a mismatched registered business out of the workspace and offers sign-in", async () => {
    const app = open("/register", async (config) =>
      config.url === "/auth/register"
        ? response(config, { token: jwt(), business_id: 999 }, 201)
        : response(config, owner),
    );
    const user = userEvent.setup();
    await fillRegistration(user, "example-password");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(
      await screen.findByRole("dialog", { name: "Unable to create account" }),
    ).toHaveTextContent("account may already have been created");
    expect(
      screen.queryByRole("heading", { name: "Business workspace" }),
    ).not.toBeInTheDocument();
    expect(app.session.getSnapshot().status).toBe("anonymous");
  });

  it("uses accessible FAQ controls", async () => {
    open("/", vi.fn<AxiosAdapter>());
    const user = userEvent.setup();
    const item = await screen.findByRole("button", {
      name: "Does VOXORA currently support live AI phone calls?",
    });
    item.focus();
    await user.keyboard("{Enter}");
    expect(item).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByText(/Live conversational phone answering/),
    ).toBeVisible();
    await user.keyboard(" ");
    expect(item).toHaveAttribute("aria-expanded", "false");
  });

  it("redirects an already authenticated visitor out of the registration screen", async () => {
    const app = open("/register", async (config) => response(config, owner));
    await app.session.establish(jwt());
    expect(
      await screen.findByRole("heading", { name: "Business workspace" }),
    ).toBeVisible();
    app.close();
  });
});

describe("account menu", () => {
  it.each([true, false])(
    "confirms sign out everywhere and handles backend success=%s",
    async (success) => {
      const adapter = vi.fn<AxiosAdapter>(async (config) => {
        if (config.url === "/auth/logout-all") {
          expect(config.method).toBe("post");
          expect(config.headers.has("Authorization")).toBe(true);
          if (!success)
            throw rejected(config, 503, { detail: "provider diagnostic" });
          return response(config, { ok: true });
        }
        return response(config, owner);
      });
      const app = open("/app", adapter);
      await app.session.establish(jwt());
      const user = userEvent.setup();
      await user.click(
        await screen.findByRole("button", { name: "Account menu" }),
      );
      await user.click(
        screen.getByRole("menuitem", { name: "Sign out everywhere" }),
      );
      const dialog = await screen.findByRole("dialog", {
        name: "Sign out everywhere?",
      });
      expect(adapter).toHaveBeenCalledTimes(1);
      await user.click(
        within(dialog).getByRole("button", { name: "Sign out everywhere" }),
      );
      if (success) {
        expect(
          await screen.findByRole("dialog", {
            name: "Logged out successfully!",
          }),
        ).toBeVisible();
      } else {
        const error = await screen.findByRole("dialog", {
          name: "Could not confirm logout",
        });
        expect(app.session.getSnapshot().status).toBe("authenticated");
        await user.click(
          within(error).getByRole("button", { name: /^Close$/ }),
        );
        expect(app.session.getSnapshot().status).toBe("authenticated");
      }
      expect(adapter).toHaveBeenCalledTimes(2);
      app.close();
    },
  );
});
