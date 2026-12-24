import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const desktop = [
  [2560, 1440],
  [1920, 1080],
  [1600, 900],
  [1536, 864],
  [1440, 900],
  [1366, 768],
  [1280, 720],
  [1024, 768],
] as const;
const smaller = [
  [768, 1024],
  [430, 932],
  [390, 844],
  [375, 667],
  [320, 568],
] as const;
const authPages = [
  ["/login", "Sign in to VOXORA"],
  ["/register", "Create a business account"],
  ["/admin/login", "Admin login"],
] as const;

async function noPageOverflow(page: Page, label: string) {
  expect(
    await page.evaluate(() => {
      const root = document.documentElement;
      return root.scrollWidth - root.clientWidth;
    }),
    label,
  ).toBeLessThanOrEqual(1);
}

for (const colorScheme of ["light", "dark"] as const) {
  test(`authentication fits available space in ${colorScheme}`, async ({
    page,
  }, info) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.route("**/api/**", (route) => route.abort());
    const desktopProject = info.project.name === "desktop";
    for (const [width, height] of desktopProject ? desktop : smaller) {
      await page.setViewportSize({ width, height });
      await page.goto("/");
      await expect(
        page.getByRole("heading", {
          name: "Every Call. Intelligently Handled.",
        }),
      ).toBeVisible();
      await noPageOverflow(page, `Landing ${width}×${height}`);
      for (const [path, heading] of authPages) {
        const label = `${path} ${width}×${height}`;
        await page.goto(path);
        await expect(
          page.getByRole("heading", { name: heading, exact: true }),
        ).toBeVisible();
        await page.evaluate(() => document.fonts.ready.then(() => true));
        await noPageOverflow(page, label);
        if (desktopProject) {
          const geometry = await page.locator(".auth-grid").evaluate((card) => {
            const root = document.documentElement;
            const rect = card.getBoundingClientRect();
            const header = document
              .querySelector(".public-header")!
              .getBoundingClientRect();
            return {
              overflow: root.scrollHeight - root.clientHeight,
              top: rect.top - header.bottom,
              bottom: root.clientHeight - rect.bottom,
            };
          });
          expect(geometry.overflow, label).toBeLessThanOrEqual(1);
          expect(
            Math.abs(geometry.top - geometry.bottom),
            label,
          ).toBeLessThanOrEqual(2);
          await expect(page.locator(".auth-art"), label).toBeInViewport();
          await expect(page.locator(".auth-submit"), label).toBeInViewport({
            ratio: 1,
          });
          const link =
            path === "/admin/login"
              ? page.getByRole("link", { name: "Back", exact: true })
              : page.locator(".auth-switch a");
          await expect(link, label).toBeInViewport({ ratio: 1 });
        } else {
          await expect(page.locator(".auth-art")).toBeHidden();
          await page.locator(".auth-submit").click({ trial: true });
        }
      }
    }
  });
}

const businessName = "Willow " + "LongBusinessName".repeat(12);
const timestamp = "2026-12-01T12:00:00Z";
const audit = Array.from({ length: 16 }, (_, id) => ({
  action: "business." + "configuration".repeat(14),
  business_id: id,
  user_id: id,
  actor_type: "owner",
  admin_id: null,
  legacy_user_id: null,
  at: timestamp,
}));

async function workspaceFixture(page: Page) {
  const token = `test.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 600 })).toString("base64url")}.fixture`;
  const tenant = {
    id: 8,
    role: "owner",
    email: "owner@example.test",
    business_id: 31,
  };
  const admin = {
    id: 8,
    role: "admin",
    email: "admin@example.test",
    business_id: null,
  };
  const call = {
    id: 7,
    status: "completed",
    started_at: timestamp,
    duration_s: 120,
    from_number: "+12025550123",
    summary: "Long summary ".repeat(14),
    transcript: [{ role: "caller", text: "unbroken".repeat(40) }],
  };
  const responses: Record<string, unknown> = {
    "/auth/refresh": { token },
    "/admin/auth/refresh": { token },
    "/auth/me": tenant,
    "/admin/auth/me": admin,
    "/business": {
      id: 31,
      name: businessName,
      industry: "Wellness",
      timezone: "UTC",
      phone: "+12025550123",
      phone_verified: false,
      phone_verification_status: "pending",
      receptionist_active: false,
      hours: { mon: ["09:00", "18:00"] },
      holidays: [],
      greeting: "Welcome",
      policies: "Policy",
      receptionist_name: "Willow",
      transcript_retention_days: 90,
    },
    "/business/readiness": { ready: false, missing: ["Verify phone"] },
    "/voice/capabilities": { browser_configured: false, sip_configured: false },
    "/analytics/trends": {
      rows: [],
      outcomes: {},
      average_duration: null,
      timezone: "UTC",
    },
    "/integrations/readiness": {
      Database: { status: "available", guidance: "SQLite" },
    },
    "/analytics/summary": {
      total_calls: 1,
      appointments_booked: 0,
      escalations: 0,
      unanswered_questions: 0,
      leads: 0,
    },
    "/business/services": [
      {
        id: 1,
        name: "LongServiceName".repeat(14),
        duration_min: 30,
        price_cents: 5000,
      },
    ],
    "/business/staff": [
      { id: 1, name: "Casey", available_for_transfer: false },
    ],
    "/calls": { items: [call], total: 1 },
    "/calls/7": call,
    "/knowledge/retrieval": { engine: "lexical", max_upload_bytes: 5000000 },
    "/admin/businesses": [{ id: 31, name: businessName, active: false }],
    "/admin/audit": audit,
  };
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname.slice("/api".length);
    return route.fulfill({ json: responses[path] ?? [] });
  });
}

test("voice visualization and permission denial preserve the session controls", async ({
  page,
  context,
  baseURL,
}) => {
  await workspaceFixture(page);
  await context.addCookies([
    { name: "voxora_session_hint", value: "1", url: baseURL! },
  ]);
  await page.goto("/app/studio");
  await page.getByRole("button", { name: "Voice testing" }).click();
  await expect(page.getByText(/Browser voice is unavailable/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Start voice session" }),
  ).toBeDisabled();
  await expect(page.locator(".voice-visual canvas")).toHaveAttribute(
    "data-ready",
    "true",
  );
  await page.route("**/api/voice/capabilities", (route) =>
    route.fulfill({
      json: { browser_configured: true, sip_configured: false },
    }),
  );
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "mediaDevices", {
      value: {
        getUserMedia: () =>
          Promise.reject(new DOMException("Denied", "NotAllowedError")),
      },
    }),
  );
  await page.reload();
  await page.getByRole("button", { name: "Voice testing" }).click();
  await page.getByRole("checkbox", { name: /microphone processing/ }).check();
  await page.getByRole("button", { name: "Start voice session" }).click();
  await expect(
    page.getByText(/Microphone permission was denied/),
  ).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Text testing" }).click();
  await expect(page.locator(".voice-visual")).toHaveCount(0);
});

test("tenant and platform screens reflow without document-level horizontal scrolling", async ({
  page,
  context,
  baseURL,
}, info) => {
  test.setTimeout(90_000);
  const mobile = info.project.name !== "desktop";
  await page.emulateMedia({
    colorScheme: mobile ? "dark" : "light",
    reducedMotion: "reduce",
  });
  await workspaceFixture(page);
  await context.addCookies(
    ["voxora_session_hint", "admin_voxora_session_hint"].map((name) => ({
      name,
      value: "1",
      url: baseURL!,
    })),
  );
  for (const width of mobile ? [320, 768] : [1024, 1920]) {
    await page.setViewportSize({ width, height: mobile ? 600 : 720 });
    for (const path of [
      "/app",
      "/app/studio",
      "/app/calls",
      "/app/calls/7",
      "/app/appointments",
      "/app/customers",
      "/app/leads",
      "/app/escalations",
      "/app/analytics",
      "/app/onboarding",
      "/app/services",
      "/app/staff",
      "/app/hours",
      "/app/knowledge",
      "/app/integrations",
      "/app/settings",
      "/admin",
      "/admin/businesses",
      "/admin/audit",
    ]) {
      await page.goto(path);
      await expect(page.locator(".portal-content h1"), path).toBeVisible();
      await expect(page.locator(".portal-content h1"), path).not.toHaveText(
        "Something went wrong",
      );
      await expect(page.locator(".portal-header")).toBeInViewport({ ratio: 1 });
      if (path === "/app/settings") {
        await expect(
          page.getByLabel("Business name", { exact: true }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Save changes" }).first(),
        ).toBeVisible();
      }
      await page.evaluate(() => document.fonts.ready.then(() => true));
      await noPageOverflow(page, `${path} at ${width}px`);
    }
    const table = page.getByRole("region", { name: "Audit logs", exact: true });
    await expect(table.getByRole("row").nth(1)).toBeVisible();
    if (width === 320) {
      expect(
        await table.evaluate((el) => el.scrollWidth > el.clientWidth),
      ).toBe(true);
      await table.focus();
      await table.press("ArrowRight");
      await expect
        .poll(() => table.evaluate((el) => el.scrollLeft))
        .toBeGreaterThan(0);
      await page.getByRole("button", { name: /next/i }).click();
      await noPageOverflow(page, "Audit table page two");
    }
  }
});

test("actions stay reachable in a short popup and a scrollable registration form", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 280 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/register");
  await page.locator(".auth-submit").click();
  await expect(page.getByText("Enter a valid email address.")).toBeVisible();
  await noPageOverflow(page, "Registration validation at 320×280");
  await page.route("**/api/auth/login", (route) =>
    route.fulfill({ status: 401, json: { detail: "Invalid credentials" } }),
  );
  await page.setViewportSize({ width: 320, height: 190 });
  await page.goto("/login");
  await page.getByLabel("Email address").fill("owner@example.test");
  await page.getByLabel("Password", { exact: true }).fill("fixture-password");
  await page.locator(".auth-submit").click();
  const dialog = page.getByRole("dialog", { name: "Unable to sign in" });
  await expect(dialog).toBeInViewport({ ratio: 1 });
  expect(
    await dialog
      .locator(".dialog-scroll")
      .evaluate((el) => el.scrollHeight > el.clientHeight),
  ).toBe(true);
  const action = dialog.getByRole("button", { name: "Close", exact: true });
  await expect(action).toBeInViewport({ ratio: 1 });
  await action.click();
  await expect(dialog).toBeHidden();
});
