import { expect, test } from "@playwright/test";

test("public foundation renders and navigates without runtime or network errors", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("requestfailed", (request) =>
    errors.push(new URL(request.url()).pathname),
  );
  page.on("response", (response) => {
    if (response.status() >= 400)
      errors.push(`${response.status()} ${new URL(response.url()).pathname}`);
  });

  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Every Call. Intelligently Handled." }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("foundation-light.png"),
    fullPage: true,
  });
  await page
    .getByRole("navigation", { name: "Public navigation" })
    .getByRole("link", { name: /get started/i })
    .click();
  await expect(
    page.getByRole("heading", { name: "Create a business account" }),
  ).toBeVisible();
  await page
    .getByRole("banner")
    .getByRole("link", { name: "Voxora home" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Every Call. Intelligently Handled." }),
  ).toBeVisible();
  if (await page.getByRole("button", { name: "Open navigation" }).isVisible()) {
    await page.getByRole("button", { name: "Open navigation" }).click();
    await page
      .getByRole("navigation", { name: "Mobile page sections" })
      .getByRole("link", { name: "Sign in" })
      .click();
  } else {
    await page
      .getByRole("navigation", { name: "Public navigation" })
      .getByRole("link", { name: "Sign in" })
      .click();
  }
  await expect(
    page.getByRole("heading", { name: "Sign in to VOXORA" }),
  ).toBeVisible();
  await page.goto("/not-a-page");
  await expect(
    page.getByRole("heading", { name: "Page not found" }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("direct protected navigation demands a resolved identity", async ({
  page,
}) => {
  let apiRequests = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/")) apiRequests++;
  });
  for (const path of ["/app", "/admin"]) {
    await page.goto(path);
    await expect(page).toHaveURL(
      path === "/admin" ? /\/admin\/login$/ : /\/login$/,
    );
    await expect(
      page.getByRole("heading", {
        name: path === "/admin" ? "Admin login" : "Sign in to VOXORA",
      }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: /workspace/i })).toHaveCount(
      0,
    );
  }
  expect(apiRequests).toBe(0);
});

test("theme survives reload and system follows browser preferences", async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.goto("/");
  await page.getByRole("button", { name: "Theme" }).click();
  await page.getByRole("menuitemradio", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(
    page.getByRole("heading", { name: "Every Call. Intelligently Handled." }),
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("foundation-dark.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "Theme" }).click();
  await page.getByRole("menuitemradio", { name: "System" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});
