import { expect, test } from "@playwright/test";

test("public pages fit representative mobile, tablet and desktop widths", async ({
  page,
}) => {
  const failures: string[] = [];
  page.on("pageerror", (error) => failures.push(error.message));
  for (const width of [360, 390, 768, 1024, 1440, 1920]) {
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
