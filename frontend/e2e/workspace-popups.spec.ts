import { expect, test } from "@playwright/test";
import type { Page, TestInfo } from "@playwright/test";

async function fixture(page: Page) {
  const token = `test.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 600 })).toString("base64url")}.fixture`;
  let rejectLogin = true;
  let saves = 0;
  const model = {
    id: 31,
    name: "Willow Studio",
    industry: "Wellness",
    timezone: "UTC",
    phone: "+12025550123",
    phone_verified: true,
    phone_verification_status: "verified",
    receptionist_active: false,
    hours: { mon: ["09:00", "17:00"], wed: ["10:00", "18:00"] },
    holidays: ["2030-01-01"],
    policies: "Please contact the team to reschedule.",
    greeting: "Welcome to Willow Studio.",
    receptionist_name: "Willow",
    fallback_phone: null,
    transcript_retention_days: 90,
  };
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/auth/login" && rejectLogin) {
      rejectLogin = false;
      return route.fulfill({
        status: 401,
        json: { detail: "Invalid credentials" },
      });
    }
    if (path === "/api/business" && request.method() === "PATCH") {
      Object.assign(model, request.postDataJSON());
      saves++;
      return route.fulfill({ json: { ok: true } });
    }
    const responses: Record<string, unknown> = {
      "/api/auth/login": { token },
      "/api/auth/refresh": { token },
      "/api/auth/register": { token, business_id: 31 },
      "/api/auth/logout": { ok: true },
      "/api/auth/me": {
        id: 25,
        business_id: 31,
        email: "owner@example.test",
        role: "owner",
      },
      "/api/business": model,
      "/api/business/readiness": { ready: true, missing: [] },
      "/api/analytics/summary": {
        total_calls: 1,
        appointments_booked: 1,
        escalations: 0,
        unanswered_questions: 0,
        leads: 0,
      },
      "/api/business/services": [
        { id: 1, name: "Consultation", duration_min: 30, price_cents: 6500 },
      ],
      "/api/business/staff": [
        { id: 1, name: "Sam", available_for_transfer: false },
      ],
      "/api/appointments": [
        {
          id: 5,
          status: "booked",
          service_id: 1,
          staff_id: 1,
          start_utc: new Date().toISOString(),
        },
      ],
      "/api/knowledge/docs": [
        {
          id: 7,
          title: "Booking policy",
          source: "upload",
          version: 1,
          chunks: 2,
          index_status: "ready",
        },
      ],
      "/api/knowledge/retrieval": {
        engine: "semantic",
        max_upload_bytes: 5000000,
      },
    };
    return route.fulfill({ json: responses[path] ?? [] });
  });
  return { saves: () => saves };
}

const loginButton = (page: Page) =>
  page.getByRole("button", { name: "Sign in", exact: true });
const modal = (page: Page, name: string) =>
  page.getByRole("dialog", { name, exact: true });

async function picture(page: Page, info: TestInfo, name: string) {
  await page.screenshot({
    path: info.outputPath(name + ".png"),
    animations: "disabled",
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`workspace popups and navigation in ${theme}`, async ({
    page,
    context,
  }, info) => {
    test.setTimeout(85_000);
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    const business = await fixture(page);
    await page.goto("/login");
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await page.getByLabel("Email address").fill("owner@example.test");
    await page.getByLabel("Password", { exact: true }).fill("fixture-password");
    await loginButton(page).click();
    await expect(modal(page, "Unable to sign in")).toBeVisible();
    await picture(page, info, "06-error");
    await modal(page, "Unable to sign in")
      .getByRole("button", { name: "Close", exact: true })
      .click();
    await expect(page.getByLabel("Email address")).toHaveValue(
      "owner@example.test",
    );
    await loginButton(page).click();
    await expect(modal(page, "Login successful!")).toContainText(
      /Redirecting in/,
    );
    await picture(page, info, "01-login-success");
    if (info.project.name === "mobile")
      await picture(page, info, "14-mobile-popup");
    await expect(page).toHaveURL(/\/app$/, { timeout: 10_000 });

    async function account(action: string) {
      await page.getByRole("button", { name: "Account menu" }).click();
      await page.getByRole("menuitem", { name: action, exact: true }).click();
    }
    await account("Sign out everywhere");
    await expect(
      modal(page, "Sign out everywhere?").getByRole("button", {
        name: "Cancel",
      }),
    ).toBeFocused();
    await picture(page, info, "07-warning");
    const opposite = theme === "light" ? "dark" : "light";
    await page.emulateMedia({ colorScheme: opposite, reducedMotion: "reduce" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", opposite);
    await expect(modal(page, "Sign out everywhere?")).toBeVisible();
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", { name: "Account menu" }),
    ).toBeFocused();
    await account("Sign out");
    await expect(modal(page, "Confirm logout")).toBeVisible();
    await picture(page, info, "03-logout-confirmation");
    await modal(page, "Confirm logout")
      .getByRole("button", { name: "Cancel" })
      .click();
    await expect(page).toHaveURL(/\/app$/);
    await account("Sign out");
    await modal(page, "Confirm logout")
      .getByRole("button", { name: "Logout" })
      .click();
    await expect(modal(page, "Logged out successfully!")).toBeVisible();
    await picture(page, info, "04-logout-success");
    await modal(page, "Logged out successfully!")
      .getByRole("button", { name: "Back to login" })
      .click();

    await page
      .locator("main")
      .getByRole("link", { name: "Create a business account" })
      .click();
    await page.getByLabel("Business name").fill("Willow Studio");
    await page.getByLabel("Email address").fill("owner@example.test");
    await page.getByLabel("Password", { exact: true }).fill("fixture-password");
    await page
      .getByLabel("Confirm password", { exact: true })
      .fill("fixture-password");
    await page
      .getByRole("button", { name: "Create account", exact: true })
      .click();
    await expect(modal(page, "Account created successfully!")).toBeVisible();
    await picture(page, info, "02-registration-success");
    await modal(page, "Account created successfully!")
      .getByRole("button", { name: "Continue to setup" })
      .click();
    const headingBack = page
      .locator(".portal-heading")
      .getByRole("button", { name: "Back", exact: true });
    const hours = page.locator("main a[href='/app/hours']");
    await hours.first().click();
    await expect(
      page.getByRole("heading", { name: "Hours and holidays" }),
    ).toBeVisible();
    await picture(page, info, "11-hours-and-holidays");
    await picture(page, info, "12-global-back");
    await page.getByLabel("Monday opens").fill("08:30");
    await headingBack.click();
    await expect(modal(page, "Unsaved changes")).toBeVisible();
    await picture(page, info, "08-unsaved-changes");
    await modal(page, "Unsaved changes")
      .getByRole("button", { name: "Continue editing" })
      .click();
    await expect(page.getByLabel("Monday opens")).toHaveValue("08:30");
    await page.getByLabel("Holiday date").scrollIntoViewIfNeeded();
    await expect(page.locator(".form-actions--sticky")).toBeVisible();
    await picture(page, info, "13-sticky-actions");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(modal(page, "Changes saved!")).toBeVisible();
    await picture(page, info, "05-changes-saved");
    await modal(page, "Changes saved!")
      .getByRole("button", { name: "Done" })
      .click();
    await expect(page).toHaveURL(/\/app\/hours$/);
    await expect(
      page.getByRole("button", { name: "Save changes" }),
    ).toBeDisabled();
    await page.getByLabel("Monday opens").fill("08:00");
    await page.getByRole("button", { name: "Save changes" }).click();
    await modal(page, "Changes saved!")
      .getByRole("button", { name: "Back" })
      .click();
    await expect(page).toHaveURL(/\/app\/onboarding$/);
    expect(business.saves()).toBe(2);
    await hours.first().click();
    await expect(page.getByLabel("Monday opens")).toHaveValue("08:00");
    await page.getByLabel("Monday opens").fill("08:15");
    await page.getByRole("button", { name: "Save changes" }).click();
    await modal(page, "Changes saved!")
      .getByRole("button", { name: "Close dialog" })
      .click();
    await expect(page).toHaveURL(/\/app\/hours$/);
    await expect(page.getByLabel("Monday opens")).toHaveValue("08:15");
    await headingBack.click();
    await expect(page).toHaveURL(/\/app\/onboarding$/);
    await hours.first().click();
    await page.getByLabel("Monday opens").fill("08:45");
    await headingBack.click();
    await modal(page, "Unsaved changes")
      .getByRole("button", { name: "Discard changes" })
      .click();
    await expect(page).toHaveURL(/\/app\/onboarding$/);
    await hours.first().click();
    await expect(page.getByLabel("Monday opens")).toHaveValue("08:15");

    await context.addCookies([
      { name: "voxora_session_hint", value: "1", url: "http://127.0.0.1:4173" },
    ]);
    await page.goto("/app/hours");
    await headingBack.click();
    await expect(page).toHaveURL(/\/app\/settings$/);
    await page.goto("/app/appointments");
    await page.getByRole("button", { name: "List", exact: true }).click();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(modal(page, "Cancel appointment?")).toBeVisible();
    await picture(page, info, "09-appointment-confirmation");
    await modal(page, "Cancel appointment?")
      .getByRole("button", { name: "Keep appointment" })
      .click();
    await page
      .getByRole("button", { name: "Book appointment", exact: true })
      .click();
    const booking = modal(page, "Book appointment");
    await booking.getByLabel("Customer name").fill("VOXORA test customer");
    await booking.getByRole("button", { name: "Close dialog" }).click();
    await booking.getByRole("button", { name: "Continue editing" }).click();
    await expect(booking.getByLabel("Customer name")).toHaveValue(
      "VOXORA test customer",
    );
    await page.keyboard.press("Escape");
    await booking.getByRole("button", { name: "Discard changes" }).click();
    await expect(booking).not.toBeVisible();
    await page.goto("/app/knowledge");
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(modal(page, "Delete knowledge document?")).toBeVisible();
    await picture(page, info, "10-knowledge-deletion");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  });
}
