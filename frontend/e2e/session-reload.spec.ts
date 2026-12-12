import { expect, test } from "@playwright/test";

test("restores a protected workspace after a browser reload", async ({
  page,
  context,
}) => {
  const token = `test.${Buffer.from(
    JSON.stringify({
      sub: "admin:57",
      principal_type: "admin",
      sid: "browser-fixture",
      exp: Math.floor(Date.now() / 1000) + 180,
    }),
  ).toString("base64url")}.signature`;
  await context.addCookies([
    {
      name: "admin_voxora_session_hint",
      value: "1",
      url: "http://127.0.0.1:4173",
    },
  ]);
  let refreshed = 0;
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    switch (new URL(request.url()).pathname) {
      case "/api/admin/auth/refresh":
        expect(request.headers()["x-voxora-session"]).toBe("1");
        refreshed++;
        return route.fulfill({ json: { token } });
      case "/api/admin/auth/me":
        expect(request.headers().authorization).toBe(`Bearer ${token}`);
        return route.fulfill({
          json: {
            id: 57,
            email: "admin@example.test",
            role: "admin",
            business_id: null,
          },
        });
      default:
        return route.fulfill({ json: [] });
    }
  });
  await page.goto("/admin");
  await expect(
    page.getByRole("button", { name: "Account menu" }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Account menu" }),
  ).toBeVisible();
  expect(refreshed).toBe(2);
  expect(
    await page.evaluate(
      () => JSON.stringify(localStorage) + JSON.stringify(sessionStorage),
    ),
  ).not.toContain(token);
});
