import { expect, test } from "@playwright/test";

test("section links and keyboard FAQ work at this viewport", async ({
  page,
}, testInfo) => {
  await page.goto("/");
  const heading = page.getByRole("heading", {
    name: "Every Call. Intelligently Handled.",
  });
  await expect(heading).toBeVisible();
  if (testInfo.project.name === "mobile") {
    const menu = page.getByRole("button", { name: "Open navigation" });
    await menu.click();
    const nav = page.getByRole("navigation", { name: "Mobile page sections" });
    await nav.getByRole("link", { name: "Use Cases" }).click();
    await expect(page).toHaveURL(/#use-cases$/);
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await menu.click();
    await nav.getByRole("link", { name: "FAQ" }).click();
  } else {
    const nav = page.getByRole("navigation", { name: "Page sections" });
    await nav.getByRole("link", { name: "How It Works" }).click();
    await expect(page).toHaveURL(/#how-it-works$/);
    await nav.getByRole("link", { name: "FAQ" }).click();
  }
  await expect(page).toHaveURL(/#faq$/);
  const question = page.getByRole("button", {
    name: "Does VOXORA currently support live AI phone calls?",
  });
  await question.focus();
  await question.press("Enter");
  await expect(question).toHaveAttribute("aria-expanded", "true");
  await expect(
    page.getByText(/Live conversational phone answering/),
  ).toBeVisible();
  await question.press("Enter");
  await expect(question).toHaveAttribute("aria-expanded", "false");
});

test("auth pages fit the viewport and show validation (no API fixtures)", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (event) => {
    if (event.type() === "error") errors.push(event.text());
  });
  page.on("requestfailed", (request) =>
    errors.push(new URL(request.url()).pathname),
  );
  await page.goto("/login");
  await expect(
    page.getByRole("heading", { name: "Sign in to VOXORA" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("login.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText("Enter a valid email address.")).toBeVisible();
  await page.getByRole("link", { name: "Create a business account" }).click();
  await expect(
    page.getByRole("heading", { name: "Create a business account" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("registration.png"),
    fullPage: true,
  });
  expect(errors).toEqual([]);
});

for (const role of ["owner", "admin"] as const)
  test(`${role} authentication and sign out everywhere`, async ({
    page,
  }, testInfo) => {
    const home = role === "owner" ? /\/app$/ : /\/admin$/;
    const loginPath = role === "admin" ? "/admin/login" : "/login";
    const email = `${role}@example.test`;
    const token = `test.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 180 })).toString("base64url")}.signature`;
    let revoked = false;
    await page.route("**/api/**", async (route) => {
      const request = route.request();
      switch (new URL(request.url()).pathname) {
        case "/api/business":
          return route.fulfill({
            json: {
              id: 31,
              name: "Browser test business",
              timezone: "UTC",
              receptionist_active: false,
            },
          });
        case "/api/business/readiness":
          return route.fulfill({
            json: { ready: false, missing: ["business phone"] },
          });
        case "/api/analytics/summary":
          return route.fulfill({
            json: {
              total_calls: 0,
              appointments_booked: 0,
              escalations: 0,
              unanswered_questions: 0,
              leads: 0,
            },
          });
        case "/api/admin/businesses":
        case "/api/admin/audit":
        case "/api/appointments":
          return route.fulfill({ json: [] });
        case "/api/auth/login":
        case "/api/admin/auth/login":
          expect(new URL(request.url()).pathname).toBe(
            role === "admin" ? "/api/admin/auth/login" : "/api/auth/login",
          );
          expect(request.method()).toBe("POST");
          if (
            role === "admin" &&
            request.postDataJSON().email === "owner@example.test"
          ) {
            return route.fulfill({
              status: 401,
              json: { detail: "Invalid credentials" },
            });
          }
          expect(request.postDataJSON()).toEqual({
            email,
            password: "browser-test-password",
          });
          return route.fulfill({ json: { token } });
        case "/api/auth/me":
        case "/api/admin/auth/me":
          expect(request.headers().authorization).toBe(`Bearer ${token}`);
          return route.fulfill({
            json: {
              id: 25,
              email,
              role,
              business_id: role === "owner" ? 31 : null,
            },
          });
        case "/api/auth/logout-all":
        case "/api/admin/auth/logout-all":
          expect(request.method()).toBe("POST");
          expect(request.headers().authorization).toBe(`Bearer ${token}`);
          revoked = true;
          return route.fulfill({ json: { ok: true } });
        default:
          return route.abort();
      }
    });
    if (role === "admin") {
      const colorScheme = testInfo.project.name === "mobile" ? "dark" : "light";
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await page.goto("/");
      const adminLink = page
        .getByRole("contentinfo")
        .getByRole("link", { name: "Admin login" });
      await adminLink.click();
      await expect(
        page.getByRole("heading", { name: "Admin login" }),
      ).toBeVisible();
      await page.getByRole("link", { name: "Back", exact: true }).click();
      await expect(page).toHaveURL("/");
      await adminLink.click();
      await expect(page.locator("html")).toHaveAttribute(
        "data-theme",
        colorScheme,
      );
      await page.screenshot({ path: testInfo.outputPath("admin-login.png") });
      await page.getByLabel("Email address").fill("owner@example.test");
      await page
        .getByLabel("Password", { exact: true })
        .fill("browser-test-password");
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      const error = page.getByRole("dialog", { name: "Unable to sign in" });
      await expect(error).toBeVisible();
      await error.getByRole("button", { name: "Close", exact: true }).click();
      await expect(page).toHaveURL(loginPath);
    } else {
      await page.goto(loginPath);
    }
    await page.getByLabel("Email address").fill(email);
    await page
      .getByLabel("Password", { exact: true })
      .fill("browser-test-password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(
      page.getByRole("dialog", { name: "Login successful!" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Go to dashboard" }).click();
    await expect(page).toHaveURL(home);
    await expect(page.getByText(email)).toBeVisible();
    if (role === "admin") {
      await page
        .locator("main")
        .getByRole("link", { name: "Open audit logs" })
        .click();
      await expect(page).toHaveURL("/admin/audit");
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await expect(page).toHaveURL("/admin");
    }
    await page.screenshot({
      path: testInfo.outputPath(`workspace-${role}-test-fixture.png`),
      fullPage: true,
    });
    await page.getByRole("button", { name: "Account menu" }).click();
    await page.getByRole("menuitem", { name: "Sign out everywhere" }).click();
    const confirm = page.getByRole("dialog", { name: "Sign out everywhere?" });
    expect(revoked).toBe(false);
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(
      page.getByRole("button", { name: "Account menu" }),
    ).toBeFocused();
    await page.getByRole("button", { name: "Account menu" }).click();
    await page.getByRole("menuitem", { name: "Sign out everywhere" }).click();
    await confirm.getByRole("button", { name: "Sign out everywhere" }).click();
    await expect(page).toHaveURL(loginPath);
    await expect(
      page.getByRole("dialog", { name: "Logged out successfully!" }),
    ).toBeVisible();
    expect(revoked).toBe(true);
  });
