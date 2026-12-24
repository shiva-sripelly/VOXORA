import { expect, test } from "@playwright/test";

test("landing page reflows at enlarged text sizes and in landscape", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.locator(".marketing-hero")).toBeVisible();
  for (const [width, height, size] of [
    [320, 580, 32],
    [390, 844, 32],
    [844, 390, 16],
    [640, 360, 16],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size + "px";
    }, size);
    await page.evaluate(() => document.fonts.ready);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
      String(width),
    ).toBeLessThanOrEqual(width);
    await expect(page.locator(".hero-actions .button")).toBeVisible();
  }
});

test("hero motion controls and reduced motion keep navigation usable", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator("canvas[data-ready]")).toHaveCount(2);
  await page.getByRole("button", { name: "Pause animation" }).click();
  await expect(page.locator(".marketing-home")).toHaveAttribute(
    "data-paused",
    "true",
  );
  await page.getByRole("button", { name: "Play animation" }).click();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(page.locator(".marketing-home")).toHaveAttribute(
    "data-paused",
    "true",
  );
  await expect(page.locator("canvas[data-ready]")).toHaveCount(2);
  await page
    .getByRole("link", { name: "Get Started", exact: true })
    .first()
    .click();
  await expect(page).toHaveURL(/register$/);
});

test("public pages fit representative mobile, tablet and desktop widths", async ({
  page,
}) => {
  const failures: string[] = [];
  page.on("pageerror", (error) => failures.push(error.message));
  for (const width of [320, 375, 390, 430, 768, 1024, 1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 960 });
    for (const [path, title] of [
      ["/", "Every Call. Intelligently Handled."],
      ["/login", "Sign in to VOXORA"],
      ["/register", "Create a business account"],
    ]) {
      await page.goto(path!);
      await expect(
        page.getByRole("heading", { name: title, exact: true }),
      ).toBeVisible();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
    }
  }
  expect(failures).toEqual([]);
});
