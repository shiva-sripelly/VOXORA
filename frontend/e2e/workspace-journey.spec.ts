import { expect, test } from "@playwright/test";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { resolve } from "node:path";

test("owner workspace journey against a migrated local API", async ({
  page,
}, info) => {
  test.skip(
    !process.env.VOXORA_BROWSER_PYTHON,
    "Set VOXORA_BROWSER_PYTHON for the isolated API",
  );
  test.setTimeout(150000);
  page.setDefaultTimeout(10000);
  const server = spawn(
    process.env.VOXORA_BROWSER_PYTHON!,
    ["-B", resolve("../backend/tests/browser_server.py")],
    {
      env: { ...process.env, VOXORA_BROWSER_TEST: "1" },
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const field = (name: string) => page.getByLabel(name, { exact: true });
  const navigate = async (path: string) => {
    const open = button("Open business navigation");
    if (await open.isVisible()) await open.click();
    await page.locator(`nav a[href="/app/${path}"]:visible`).click();
    await expect(page).toHaveURL(new RegExp("/app/" + path + "$"));
    await expect(page.locator(".portal-content h1")).toBeVisible();
  };
  const done = async () => {
    await button("Done").click();
  };
  const capture = async (name: string) =>
    page.screenshot({ path: info.outputPath(name + ".png"), fullPage: true });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    const output = createInterface({ input: server.stdout });
    const port = await output[Symbol.asyncIterator]().next();
    if (port.done || !/^\d+$/.test(port.value))
      throw new Error("Isolated API failed to start");
    const url = "http://127.0.0.1:" + port.value;
    await expect
      .poll(
        async () => {
          try {
            return (await page.request.get(url + "/health/live")).ok();
          } catch {
            return false;
          }
        },
        { timeout: 40000 },
      )
      .toBe(true);
    await page.route("**/api/**", async (route) => {
      const request = route.request();
      const response = await route.fetch({
        url:
          url + new URL(request.url()).pathname + new URL(request.url()).search,
        headers: {
          ...(await request.allHeaders()),
          origin: "http://127.0.0.1:4173",
          "sec-fetch-site": "same-origin",
        },
      });
      await route.fulfill({ response });
    });
    await page.goto("/register");
    await field("Business name").fill("Harbor Clinic");
    await field("Email address").fill(randomUUID() + "@example.com");
    const password = randomUUID();
    await field("Password").fill(password);
    await field("Confirm password").fill(password);
    await field("Business timezone").fill("UTC");
    await button("Create account").click();
    await button("Continue to setup").click();
    await navigate("settings");
    await field("Business phone").fill("+12025550111");
    await button("Save changes").first().click();
    await done();
    await field("Business policies").fill(
      "Please cancel at least one day in advance.",
    );
    await button("Save changes").last().click();
    await done();
    await navigate("hours");
    for (const name of [
      "Monday",
      "Tuesday",
      "Wednesday",
      "Thursday",
      "Friday",
      "Saturday",
      "Sunday",
    ])
      await field(name).check();
    await button("Save changes").click();
    await done();
    await navigate("services");
    await field("Service name").fill("Consultation");
    await button("Add service").click();
    await button("Edit Consultation").click();
    await field("Price in cents (optional)").fill("5000");
    await button("Save changes").click();
    await expect(page.getByText(/5000 cents/)).toBeVisible();
    await capture("services");
    await navigate("staff");
    await field("Staff name").fill("Casey");
    await field("Limit to selected services").check();
    await field("Consultation").check();
    await button("Add staff member").click();
    await expect(button("Edit Casey")).toBeVisible();
    await capture("staff");
    await navigate("knowledge");
    await page.locator('input[type="file"]').setInputFiles({
      name: "policy.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Our office has free parking."),
    });
    await button("Upload document").click();
    await done();
    await navigate("onboarding");
    await button("Send verification code").click();
    await done();
    await field("Digit 1 of 6").fill("123456");
    await button("Verify phone").click();
    await done();
    await button("Activate receptionist").click();
    await done();
    await capture("onboarding");
    await navigate("studio");
    await page
      .getByRole("checkbox", { name: /test conversation can change/ })
      .check();
    await button("Start test conversation").click();
    await field("Message").fill("I want to speak with a human");
    await button("Send message").click();
    await expect(page.getByText(/recorded a callback/)).toBeVisible();
    await field("Message").fill(
      "Leave a message: Please call me about parking",
    );
    await button("Send message").click();
    await expect(page.getByText(/recorded your message/)).toBeVisible();
    await navigate("leads");
    await button("View #1").click();
    await page
      .getByRole("textbox", { name: "Lead notes" })
      .fill("Follow up this week");
    await button("Save changes").click();
    await button("View #1").click();
    await expect(page.getByRole("textbox", { name: "Lead notes" })).toHaveValue(
      "Follow up this week",
    );
    await capture("leads");
    await button("Convert to customer").click();
    await field("Customer name").fill("Alex");
    await field("Phone (international format)").fill("+12025550113");
    await button("Convert lead").click();
    await expect(button("View #1")).toBeVisible();
    await navigate("customers");
    await button("Add customer").click();
    await field("Customer name").fill("Sam Lee");
    await field("Phone (international format)").fill("+12025550112");
    await button("Create customer").click();
    await button("View Sam Lee").click();
    await field("Notes").fill("Prefers mornings");
    await button("Save changes").click();
    await expect(button("View Sam Lee")).toBeVisible();
    await capture("customers");
    await navigate("appointments");
    await button("Book appointment").click();
    const day = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
    await field("Appointment date").fill(day);
    await page
      .getByRole("combobox", { name: "Available time" })
      .selectOption({ index: 1 });
    await field("Customer name").fill("Sam Lee");
    await field("Customer phone").fill("+12025550112");
    await button("Confirm booking").click();
    await done();
    await button("List").click();
    await capture("appointments");
    await button("Reschedule").click();
    await field("Appointment date").fill(day);
    await page
      .getByRole("combobox", { name: "Available time" })
      .selectOption({ index: 3 });
    await button("Confirm reschedule").click();
    await done();
    await button("Cancel").click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /Cancel appointment/ })
      .click();
    await done();
    await navigate("escalations");
    await button("View escalation #1").click();
    await page
      .getByRole("combobox", { name: "Assigned staff" })
      .selectOption({ label: "Casey" });
    await done();
    await button("Resolve escalation").click();
    await done();
    await expect(button("Reopen escalation")).toBeVisible();
    await capture("escalations");
    await navigate("analytics");
    await page
      .getByRole("combobox", { name: "Call source" })
      .selectOption("simulation");
    await expect(page.getByText(/1 call ·/)).toBeVisible();
    await capture("analytics");
    await navigate("calls");
    await page.getByRole("link", { name: "View call 1" }).click();
    await capture("transcript");
    await button("Delete transcript").click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Delete transcript" })
      .click();
    await expect(page.getByText("Transcript deleted or expired")).toBeVisible();
    await button("Account menu").click();
    await page.getByRole("menuitem", { name: "Sign out", exact: true }).click();
    await button("Logout").click();
    await expect(page).toHaveURL(/login$/);
    expect(errors).toEqual([]);
  } finally {
    server.stdin.end();
  }
});
