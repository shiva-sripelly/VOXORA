import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { App } from "@/app/app";
import { createSession } from "@/features/session/session";
import { safeReturnPath } from "@/routes/return-path";
import { setTheme } from "@/styles/theme";
import {
  admin,
  dashboardFixture,
  deferred,
  employee,
  identityAdapter,
  jwt,
  owner,
  response,
} from "./auth-fixtures";

function open(path: string, session = createSession()) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App session={session} />
    </MemoryRouter>,
  );
}

describe("application routes", () => {
  it("renders the public shell and navigates to the registration placeholder", async () => {
    open("/");
    expect(
      await screen.findByRole("heading", {
        name: "Every Call. Intelligently Handled.",
      }),
    ).toBeVisible();
    const nav = screen.getByRole("navigation", { name: "Public navigation" });
    expect(nav).toBeVisible();
    await userEvent.click(
      within(nav).getByRole("link", { name: "Get started" }),
    );
    expect(
      await screen.findByRole("heading", { name: "Create a business account" }),
    ).toBeVisible();
  });

  it("renders a not-found route", async () => {
    open("/missing");
    expect(
      await screen.findByRole("heading", { name: "Page not found" }),
    ).toBeVisible();
  });

  it.each([
    ["/app", "Sign in to VOXORA"],
    ["/admin", "Admin login"],
  ])("redirects an anonymous visit to %s", async (path, title) => {
    open(path);
    expect(await screen.findByRole("heading", { name: title })).toBeVisible();
    expect(
      screen.queryByRole("heading", { name: /workspace/i }),
    ).not.toBeInTheDocument();
  });

  it("withholds workspace content while identity is resolving", async () => {
    const wait = deferred<typeof owner>();
    const session = createSession(
      async (config) =>
        dashboardFixture(config) ?? response(config, await wait.promise),
    );
    const signingIn = session.establish(jwt());
    open("/app", session);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Checking your session",
    );
    expect(
      screen.queryByRole("heading", { name: "Business workspace" }),
    ).not.toBeInTheDocument();
    await act(async () => {
      wait.resolve(owner);
      await signingIn;
    });
    expect(
      await screen.findByRole("heading", { name: "Business workspace" }),
    ).toBeVisible();
    session.signOut();
  });

  it.each([
    { identity: owner, path: "/admin", title: "Access denied" },
    { identity: owner, path: "/admin/login", title: "Access denied" },
    { identity: employee, path: "/admin", title: "Access denied" },
    { identity: employee, path: "/app", title: "Business workspace" },
    {
      identity: { ...owner, business_id: null },
      path: "/app",
      title: "Access denied",
    },
    { identity: admin, path: "/app", title: "Access denied" },
    { identity: admin, path: "/admin", title: "Platform workspace" },
  ])(
    "restricts $path for $identity.role using the resolved identity",
    async ({ identity, path, title }) => {
      const session = createSession(
        identityAdapter(identity),
        false,
        identity.role === "admin" ? "platform" : "tenant",
      );
      await session.establish(jwt());
      const view = open(path, session);
      expect(await screen.findByRole("heading", { name: title })).toBeVisible();
      view.unmount();
      session.signOut();
    },
  );

  it("drops workspace access after local sign-out", async () => {
    const session = createSession(identityAdapter(owner));
    await session.establish(jwt());
    open("/app", session);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Account menu" }),
    );
    await user.click(screen.getByRole("menuitem", { name: /^Sign out$/ }));
    await user.click(await screen.findByRole("button", { name: /^Logout$/ }));
    await user.click(
      await screen.findByRole("button", { name: "Back to login" }),
    );
    expect(
      await screen.findByRole("heading", { name: "Sign in to VOXORA" }),
    ).toBeVisible();
  });

  it("switches themes using the keyboard and persists only the preference", async () => {
    setTheme("system");
    open("/");
    const theme = await screen.findByRole("button", { name: "Theme" });
    theme.focus();
    const user = userEvent.setup();
    await user.keyboard("{Enter}");
    expect(
      screen.getByRole("menuitemradio", { name: "System" }),
    ).toHaveAttribute("aria-checked", "true");
    await user.keyboard("{Home}{ArrowDown}{Enter}");
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
    expect(window.localStorage.getItem("voxora.theme")).toBe("dark");
    setTheme("system");
  });
});

describe("safe redirects", () => {
  it.each(["/app", "/app/calls/123", "/admin/audit"])(
    "allows an internal workspace path %s",
    (path) => {
      expect(safeReturnPath(path)).toBe(path);
    },
  );

  it.each([
    "//evil.example",
    "https://evil.example",
    "/\\evil.example",
    "/app/../login",
    "/app%2f..",
    "/admin?email=user",
    "/admin/login",
    "/admin/login/",
    "/app\n",
    "/register",
  ])("rejects %j", (path) => {
    expect(safeReturnPath(path)).toBeUndefined();
  });
});
