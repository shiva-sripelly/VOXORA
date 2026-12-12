/* global process, fetch, AbortSignal, setTimeout, window, document, PopStateEvent, console, URL */
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, unlink, rmdir } from "node:fs/promises";
import { resolve, join } from "node:path";
import { chromium } from "playwright";

const frontend = process.cwd();
const backend = resolve(frontend, "../backend");
const windows = process.platform === "win32";
const python = resolve(
  backend,
  windows ? "venv/Scripts/python.exe" : "venv/bin/python",
);
const apiScript = resolve(frontend, "scripts/isolated-api.py");
const apiOrigin = "http://127.0.0.1:8012";
const webOrigin = "http://127.0.0.1:5182";

async function free(origin) {
  try {
    await fetch(origin, { signal: AbortSignal.timeout(1000) });
  } catch (error) {
    if (error.cause?.code === "ECONNREFUSED") return;
    throw new Error("Could not establish that the test port is unoccupied");
  }
  throw new Error("An intended test port is already occupied");
}

await free(apiOrigin);
await free(webOrigin);
const cache = resolve(frontend, "node_modules/.cache");
await mkdir(cache, { recursive: true });
const folder = await mkdtemp(join(cache, "phase2-live-"));
const database = join(folder, "isolated.sqlite");
const id = randomUUID().slice(0, 8);
const password = randomBytes(24).toString("base64url");
const owner = `owner-${id}@example.com`;
const alternate = `alternate-${id}@example.com`;
const employee = `employee-${id}@example.com`;
const admin = `admin-${id}@example.com`;
const children = [];
const env = {
  ...process.env,
  PYTHONPATH: backend,
  VOXORA_TEST_DB: database,
  DATABASE_URL: "sqlite:///" + database.replaceAll("\\", "/"),
  JWT_SECRET: randomBytes(48).toString("base64url"),
  APP_ENV: "development",
  SESSION_PUBLIC_ORIGIN: webOrigin,
  KNOWLEDGE_RETRIEVAL_MODE: "lexical",
  EMBEDDING_API_KEY: "",
  AUTO_CREATE_TABLES: "false",
  REDIS_URL: " ",
  TRUSTED_PROXIES: " ",
  AUTH_RATE_LIMIT_FAIL_CLOSED: "false",
  AUTH_RATE_LIMIT_PER_MINUTE: "100",
  RATE_LIMIT_PER_MINUTE: "300",
  TWILIO_ACCOUNT_SID: " ",
  TWILIO_AUTH_TOKEN: " ",
  TWILIO_FROM_NUMBER: " ",
  LLM_PROVIDER: "gemini",
  GEMINI_API_KEY: " ",
  LLM_API_KEY: " ",
  OPENAI_API_KEY: " ",
  ANTHROPIC_API_KEY: " ",
  LLM_FALLBACK_TO_RULES: "false",
};

function start(bin, args, opts, showLogs = false) {
  const child = spawn(bin, args, {
    ...opts,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  child.on("error", () => {
    /* Startup polling handles this. */
  });
  child.stdout.on("data", (chunk) => {
    if (showLogs) process.stdout.write(chunk);
  });
  child.stderr.on("data", (chunk) => {
    if (showLogs) process.stderr.write(chunk);
  });
  return child;
}

async function ready(url, child, check) {
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null || !child.pid)
      throw new Error("Temporary server failed to start");
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (response.ok && (await check(response))) return;
    } catch {
      /* Wait for the listener. */
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("Temporary server did not become ready");
}

async function request(path, { method = "GET", body, token } = {}) {
  const response = await fetch(webOrigin + "/api" + path, {
    method,
    headers: {
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, data: await response.json() };
}

function status(response, expected) {
  assert.equal(response.status, expected);
  return response.data;
}

let browser;
let stage = "startup";
try {
  const api = start(
    python,
    ["-B", apiScript, "serve"],
    { cwd: backend, env },
    true,
  );
  await ready(apiOrigin + "/health/ready", api, async (response) => {
    const health = await response.json();
    return health.database === "ok" && health.redis === "not_configured";
  });
  stage = "frontend startup";
  const vite = start(
    process.execPath,
    [
      "node_modules/vite/bin/vite.js",
      "--host",
      "127.0.0.1",
      "--port",
      "5182",
      "--strictPort",
      "--bypass-lock",
    ],
    {
      cwd: frontend,
      env: { ...process.env, API_PROXY_TARGET: apiOrigin },
    },
  );
  await ready(webOrigin, vite, async (response) =>
    (await response.text()).includes("<title>VOXORA</title>"),
  );
  stage = "Chromium startup";
  browser = await chromium.launch();
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  let browserErrors = 0;
  page.on("pageerror", () => {
    browserErrors++;
  });
  const heading = (name) =>
    page
      .getByRole("heading", { name, exact: true })
      .waitFor({ state: "visible", timeout: 10000 });

  async function logIn(email, title) {
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.getByRole("button", { name: "Go to dashboard" }).click();
    await heading(title);
    assert.equal(
      await page.getByText(email, { exact: true }).isVisible(),
      true,
    );
  }

  async function localLogout(loginHeading = "Sign in to VOXORA") {
    await page.getByRole("button", { name: "Account menu" }).click();
    await page.getByRole("menuitem", { name: "Sign out", exact: true }).click();
    await page.getByRole("button", { name: "Logout", exact: true }).click();
    await page
      .getByRole("button", { name: "Back to login", exact: true })
      .click();
    await heading(loginHeading);
  }

  async function spaRoute(path) {
    await page.evaluate((pathname) => {
      window.history.pushState(
        { idx: (window.history.state?.idx ?? 0) + 1 },
        "",
        pathname,
      );
      window.dispatchEvent(new PopStateEvent("popstate"));
    }, path);
  }

  stage = "guest access and registration";
  await page.goto(webOrigin + "/app");
  await heading("Sign in to VOXORA");
  await page.goto(webOrigin + "/register");
  await page.getByLabel("Business name").fill("Isolated live auth owner A");
  await page.getByLabel("Email address").fill(owner);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByLabel("Confirm password", { exact: true }).fill(password);
  await page.getByLabel("Business timezone").fill("UTC");
  await page
    .getByRole("button", { name: "Create account", exact: true })
    .click();
  await page.getByRole("button", { name: "Continue to setup" }).click();
  await page.waitForURL("**/app/onboarding");
  await spaRoute("/app");
  await heading("Business workspace");
  assert.equal(await page.getByText(owner, { exact: true }).isVisible(), true);
  await spaRoute("/admin");
  await heading("Admin login");
  await spaRoute("/app");
  await heading("Business workspace");

  stage = "local sign-out and invalid credentials";
  const ownerToken = status(
    await request("/auth/login", {
      method: "POST",
      body: { email: owner, password },
    }),
    200,
  ).token;
  await localLogout();
  assert.equal(
    status(await request("/auth/me", { token: ownerToken }), 200).role,
    "owner",
  );
  await page.getByLabel("Email address").fill(owner);
  await page
    .getByLabel("Password", { exact: true })
    .fill("Invalid-only-for-test");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Unable to sign in" })
    .waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await logIn(owner, "Business workspace");

  stage = "logout everywhere and token revocation";
  await page.getByRole("button", { name: "Account menu" }).click();
  await page
    .getByRole("menuitem", { name: "Sign out everywhere", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Sign out everywhere", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Back to login", exact: true })
    .click();
  await heading("Sign in to VOXORA");
  status(await request("/auth/me", { token: ownerToken }), 401);

  stage = "employee and administrator role routing";
  const seed = spawnSync(python, ["-B", apiScript, "seed"], {
    cwd: backend,
    windowsHide: true,
    stdio: "ignore",
    env: {
      ...env,
      VOXORA_TEST_OWNER: owner,
      VOXORA_TEST_EMPLOYEE: employee,
      VOXORA_TEST_ADMIN: admin,
      VOXORA_TEST_PASSWORD: password,
    },
  });
  assert.equal(seed.status, 0);
  await logIn(employee, "Business workspace");
  const employeeSession = status(
    await request("/auth/login", {
      method: "POST",
      body: { email: employee, password },
    }),
    200,
  );
  status(
    await request("/business", {
      method: "PATCH",
      token: employeeSession.token,
      body: { name: "Unauthorized fixture edit" },
    }),
    403,
  );
  status(
    await request("/admin/businesses", { token: employeeSession.token }),
    403,
  );
  await spaRoute("/admin");
  await heading("Admin login");
  await logIn(admin, "Platform workspace");
  await spaRoute("/app");
  await heading("Business workspace");
  assert.equal(
    await page.getByText(employee, { exact: true }).isVisible(),
    true,
  );
  await page.reload();
  await heading("Business workspace");
  await spaRoute("/admin");
  await heading("Platform workspace");
  await page.reload();
  await heading("Platform workspace");
  await localLogout("Admin login");
  await spaRoute("/app");
  await heading("Business workspace");
  await localLogout();

  stage = "live-backed cross-account query isolation";
  status(
    await request("/auth/register", {
      method: "POST",
      body: {
        email: alternate,
        password,
        business_name: "Isolated live auth owner B",
        timezone: "UTC",
      },
    }),
    201,
  );
  const isolation = await page.evaluate(
    async (credentials) => {
      // Import the production session implementation through the Vite test server.
      const { createSession, privateQueryKey } =
        await import("/src/features/session/session.ts");
      const session = createSession();
      await session.authenticate({
        kind: "login",
        data: { email: credentials.owner, password: credentials.password },
      });
      const first = session.getSnapshot();
      if (first.status !== "authenticated" || first.scope?.kind !== "tenant")
        return false;
      const key = privateQueryKey(first.scope, "business");
      const business = await first.queryClient.fetchQuery({
        queryKey: key,
        queryFn: ({ signal }) => first.api.request("/business", { signal }),
      });
      await session.authenticate({
        kind: "login",
        data: { email: credentials.alternate, password: credentials.password },
      });
      const second = session.getSnapshot();
      if (second.status !== "authenticated" || second.scope?.kind !== "tenant")
        return false;
      const other = await second.api.request("/business");
      let rejected = false;
      try {
        await first.api.request("/business");
      } catch (error) {
        rejected = error.code === "cancelled";
      }
      const passed =
        business.id !== other.id &&
        first.queryClient.getQueryData(key) === undefined &&
        second.queryClient.getQueryData(key) === undefined &&
        rejected &&
        JSON.stringify(key) !==
          JSON.stringify(privateQueryKey(second.scope, "business"));
      await session.signOutCurrent();
      return passed;
    },
    { owner, alternate, password },
  );
  assert.equal(isolation, true);
  await logIn(alternate, "Business workspace");
  assert.equal(await page.getByText(owner, { exact: true }).count(), 0);
  await page.reload();
  await heading("Business workspace");
  console.log(
    "Passed: live registration, login, /auth/me, invalid credentials, owner/employee/admin routing, role guards, local sign-out, all-device token revocation, and cross-account cache isolation.",
  );

  if (process.argv.includes("--portal")) {
    stage = "portal profile, policies and unavailable SMS";
    await spaRoute("/app/settings");
    await heading("Business settings");
    await page
      .getByLabel("Business phone", { exact: true })
      .fill("+14155550123");
    await page.getByRole("button", { name: "Save business profile" }).click();
    await page.getByText("Business settings saved.", { exact: true }).waitFor();
    await page
      .getByLabel("Business policies", { exact: true })
      .fill("Contact the business for rescheduling and cancellation.");
    await page
      .getByRole("button", { name: "Save receptionist settings" })
      .click();
    await page
      .getByText("Business settings saved.", { exact: true })
      .last()
      .waitFor();
    const sms = page.waitForResponse(
      (result) =>
        new URL(result.url()).pathname ===
        "/api/business/phone/verification/request",
    );
    await page.getByRole("button", { name: "Send verification code" }).click();
    assert.equal((await sms).status(), 503);
    await page
      .getByText("SMS verification is not configured for this environment.")
      .waitFor();

    stage = "portal hours, services, staff and knowledge";
    const tomorrow = new Date(Date.now() + 86_400_000);
    const day = tomorrow.toISOString().slice(0, 10);
    const weekday = new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      weekday: "long",
    }).format(tomorrow);
    const holiday = new Date(Date.now() + 3 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    await spaRoute("/app/hours");
    await page.getByRole("checkbox", { name: weekday }).check();
    await page.getByLabel("Holiday date").fill(holiday);
    await page.getByRole("button", { name: "Add holiday" }).click();
    await page.getByRole("button", { name: "Save hours and holidays" }).click();
    await page.getByText("Business settings saved.", { exact: true }).waitFor();
    await spaRoute("/app/services");
    await page.getByLabel("Service name").fill("Isolated consultation");
    await page
      .getByRole("button", { name: "Add service", exact: true })
      .click();
    await page.getByText("Service added.", { exact: true }).waitFor();
    await spaRoute("/app/staff");
    await page.getByLabel("Staff name").fill("Isolated staff record");
    await page
      .getByRole("button", { name: "Add staff member", exact: true })
      .click();
    await page.getByText("Staff member added.", { exact: true }).waitFor();
    await spaRoute("/app/knowledge");
    await page
      .getByLabel("Title", { exact: true })
      .fill("Isolated booking guide");
    await page
      .getByLabel("Reference text")
      .fill("Reception handles booking and rescheduling questions.");
    await page.getByRole("button", { name: "Save knowledge item" }).click();
    await page.getByText("Knowledge item saved.", { exact: true }).waitFor();
    await spaRoute("/app/onboarding");
    await page.getByText("5 of 6 activation requirements met").waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: "Activate receptionist" })
        .isDisabled(),
      true,
    );
    const portalToken = status(
      await request("/auth/login", {
        method: "POST",
        body: { email: alternate, password },
      }),
      200,
    ).token;
    status(
      await request("/business/activate", {
        method: "POST",
        token: portalToken,
      }),
      409,
    );
    const output = resolve(frontend, "test-results/live");
    await mkdir(output, { recursive: true });
    await page.screenshot({
      path: join(output, "onboarding-sqlite.png"),
      fullPage: true,
      mask: [page.getByText("+14155550123", { exact: true })],
      maskColor: "#e2e8f0",
    });

    stage = "portal live appointment booking and calendar";
    await spaRoute("/app/appointments");
    await page
      .getByRole("button", { name: "Book appointment", exact: true })
      .click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Appointment date").fill(day);
    const time = dialog.getByLabel("Available time");
    await time.locator("option").nth(1).waitFor({ state: "attached" });
    await time.selectOption({ index: 1 });
    await dialog.getByLabel("Customer name").fill("Isolated customer");
    await dialog.getByLabel("Customer phone").fill("+14155550124");
    const bookedResponse = page.waitForResponse(
      (result) =>
        new URL(result.url()).pathname === "/api/appointments" &&
        result.request().method() === "POST",
    );
    await dialog.getByRole("button", { name: "Confirm booking" }).click();
    const booked = await bookedResponse;
    assert.equal(booked.status(), 201);
    const appointment = await booked.json();
    await page.getByText("Appointment booked.", { exact: true }).waitFor();
    const monthButton = page.getByRole("button", {
      name: new RegExp("^" + day + ","),
    });
    if ((await monthButton.count()) === 0)
      await page.getByRole("button", { name: "Next month" }).click();
    await monthButton.click();
    await page.screenshot({
      path: join(output, "calendar-sqlite.png"),
      fullPage: true,
    });
    const failedMove = await request(
      `/appointments/${appointment.id}/reschedule?start=${encodeURIComponent("2000-01-01T12:00:00Z")}`,
      { method: "POST", token: portalToken },
    );
    status(failedMove, 409);
    const originalRows = status(
      await request("/appointments", { token: portalToken }),
      200,
    );
    assert.equal(
      originalRows.find((row) => row.id === appointment.id)?.status,
      "booked",
    );

    stage = "portal live reschedule, dashboard, customer and cancellation";
    await page.getByRole("button", { name: "Reschedule", exact: true }).click();
    await dialog.getByLabel("Appointment date").fill(day);
    await time.locator("option").nth(1).waitFor({ state: "attached" });
    await time.selectOption({ index: 1 });
    const movedResponse = page.waitForResponse(
      (result) =>
        new URL(result.url()).pathname ===
        `/api/appointments/${appointment.id}/reschedule`,
    );
    await dialog.getByRole("button", { name: "Confirm reschedule" }).click();
    const moved = await movedResponse;
    assert.equal(moved.status(), 200);
    assert.notEqual((await moved.json()).id, appointment.id);
    await page.getByText("Appointment rescheduled.", { exact: true }).waitFor();
    await spaRoute("/app");
    await page.getByRole("region", { name: "Upcoming appointments" }).waitFor();
    await page.screenshot({
      path: join(output, "dashboard-sqlite.png"),
      fullPage: true,
      mask: [page.getByText(alternate, { exact: true })],
      maskColor: "#e2e8f0",
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page
      .getByRole("button", { name: "Open business navigation" })
      .click();
    await page
      .getByRole("dialog")
      .getByRole("link", { name: "Customers" })
      .click();
    await page.getByText("Isolated customer", { exact: true }).waitFor();
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      true,
    );
    await page.screenshot({
      path: join(output, "customers-mobile-sqlite.png"),
      fullPage: true,
      mask: [page.getByText("+14155550124", { exact: true })],
      maskColor: "#e2e8f0",
    });
    await spaRoute("/app/appointments");
    await page.getByRole("button", { name: "List", exact: true }).click();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await dialog
      .getByRole("button", { name: "Cancel appointment", exact: true })
      .click();
    await page.getByText("Appointment cancelled.", { exact: true }).waitFor();
    await spaRoute("/app/leads");
    await page.getByText("No leads or messages yet", { exact: true }).waitFor();
    console.log(
      "Passed: live portal profile, policies, hours, holiday, service, staff, knowledge entry, activation gate, no-SMS handling, booking, reschedule rollback, reschedule, cancellation, dashboard, customers and leads.",
    );
  }
  if (process.argv.includes("--final")) {
    const output = resolve(frontend, "test-results/live");
    await mkdir(output, { recursive: true });
    await page.setViewportSize({ width: 1440, height: 960 });
    if (
      await page
        .getByRole("heading", { name: "Sign in to VOXORA", exact: true })
        .isVisible()
    )
      await logIn(alternate, "Business workspace");
    const altToken = status(
      await request("/auth/login", {
        method: "POST",
        body: { email: alternate, password },
      }),
      200,
    ).token;
    const firstToken = status(
      await request("/auth/login", {
        method: "POST",
        body: { email: owner, password },
      }),
      200,
    ).token;
    const employeeToken = status(
      await request("/auth/login", {
        method: "POST",
        body: { email: employee, password },
      }),
      200,
    ).token;

    stage = "live knowledge upload, search, reindex and delete";
    await spaRoute("/app/knowledge");
    await heading("Business knowledge");
    await page.locator('input[type="file"]').setInputFiles({
      name: "isolation-reference.txt",
      mimeType: "text/plain",
      buffer: Buffer.from(
        "Cerulean aftercare instructions are available on request.",
      ),
    });
    await page
      .getByRole("button", { name: "Upload document", exact: true })
      .click();
    await page
      .getByText("Document uploaded and processed.", { exact: true })
      .waitFor();
    const docs = status(
      await request("/knowledge/docs", { token: altToken }),
      200,
    );
    const uploaded = docs.find(
      (doc) => doc.title === "isolation-reference.txt",
    );
    assert.equal(uploaded?.source, "upload");
    assert.ok(uploaded.chunks > 0);
    await page.getByLabel("Search text").fill("Cerulean aftercare");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await page
      .getByText("Cerulean aftercare instructions are available on request.", {
        exact: true,
      })
      .waitFor();
    const row = page.getByRole("row").filter({ hasText: uploaded.title });
    await row.getByRole("button", { name: "Reindex", exact: true }).click();
    await page.getByText("Document reindexed.", { exact: true }).waitFor();
    const afterIndex = status(
      await request("/knowledge/docs", { token: altToken }),
      200,
    );
    assert.equal(
      afterIndex.find((doc) => doc.id === uploaded.id).version,
      uploaded.version + 1,
    );
    await page.screenshot({
      path: join(output, "knowledge-sqlite.png"),
      fullPage: true,
    });
    status(
      await request(`/knowledge/docs/${uploaded.id}/reindex`, {
        method: "POST",
        token: firstToken,
      }),
      404,
    );
    status(
      await request("/knowledge/docs", {
        method: "POST",
        token: employeeToken,
        body: { title: "Restricted", text: "Restricted test" },
      }),
      403,
    );
    const otherDocs = status(
      await request("/knowledge/docs", { token: employeeToken }),
      200,
    );
    assert.ok(otherDocs.every((doc) => doc.id !== uploaded.id));
    await row.getByRole("button", { name: "Delete", exact: true }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Keep document" })
      .click();
    await row.getByRole("button", { name: "Delete", exact: true }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Delete document" })
      .click();
    await page.getByText("Document deleted.", { exact: true }).waitFor();
    const afterDelete = status(
      await request("/knowledge/docs", { token: altToken }),
      200,
    );
    assert.ok(afterDelete.every((doc) => doc.id !== uploaded.id));

    stage = "live receptionist simulation and persisted degraded transcript";
    await spaRoute("/app/studio");
    await heading("Receptionist Studio");
    const start = page.getByRole("button", {
      name: "Start test conversation",
      exact: true,
    });
    assert.equal(await start.isDisabled(), true);
    await page
      .getByRole("checkbox", {
        name: "I understand that a test conversation can change business records.",
      })
      .check();
    const startResponse = page.waitForResponse(
      (result) => new URL(result.url()).pathname === "/api/agent/calls",
    );
    await start.click();
    const created = await startResponse;
    assert.equal(created.status(), 201);
    const call = await created.json();
    stage = "live simulation greeting";
    await page
      .getByRole("region", { name: "Test conversation" })
      .getByText(call.greeting, { exact: true })
      .waitFor();
    for (const [index, message] of [
      "What are your business hours?",
      "Can you repeat that?",
    ].entries()) {
      stage = `live simulation send ${index + 1}`;
      await page.getByLabel("Message", { exact: true }).fill(message);
      const sent = page.waitForResponse(
        (result) => new URL(result.url()).pathname === "/api/agent/turn",
      );
      await page
        .getByRole("button", { name: "Send message", exact: true })
        .click();
      const result = await sent;
      assert.equal(result.status(), 200);
      const turn = await result.json();
      assert.equal(turn.engine, "degraded");
      assert.equal(turn.fallback, true);
      stage = `live simulation render ${index + 1}`;
      await page.getByText(message, { exact: true }).waitFor();
    }
    stage = "persisted transcript and cross-tenant restriction";
    const transcript = status(
      await request(`/calls/${call.call_id}`, { token: altToken }),
      200,
    );
    assert.equal(transcript.transcript.length, 4);
    assert.equal(
      transcript.transcript[0].text,
      "What are your business hours?",
    );
    assert.equal(transcript.transcript[2].text, "Can you repeat that?");
    status(await request(`/calls/${call.call_id}`, { token: firstToken }), 404);
    stage = "degraded transcript feedback";
    await page
      .getByText("This reply used a degraded backend path.")
      .last()
      .waitFor();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: join(output, "studio-sqlite.png"),
      fullPage: true,
    });
    stage = "call history and transcript navigation";
    await spaRoute("/app/calls");
    await page
      .getByRole("link", { name: `View call ${call.call_id}` })
      .waitFor();
    assert.equal(
      await page.getByText("Simulation", { exact: true }).count(),
      1,
    );
    await page.screenshot({
      path: join(output, "call-history-sqlite.png"),
      fullPage: true,
    });
    await page.getByRole("link", { name: `View call ${call.call_id}` }).click();
    await page.getByText("Can you repeat that?", { exact: true }).waitFor();
    await page.screenshot({
      path: join(output, "call-transcript-sqlite.png"),
      fullPage: true,
    });
    const summary = status(
      await request("/analytics/summary", { token: altToken }),
      200,
    );
    assert.ok(summary.total_calls >= 1);
    assert.ok(
      Array.isArray(
        status(
          await request("/analytics/knowledge-gaps", { token: altToken }),
          200,
        ),
      ),
    );
    await spaRoute("/app/analytics");
    await page.waitForFunction(
      (expected) =>
        [...document.querySelectorAll(".portal-metrics .card")].some(
          (card) =>
            card.querySelector(".portal-metric-label")?.textContent?.trim() ===
              "Total calls" &&
            card.querySelector(".portal-metric-value")?.textContent?.trim() ===
              expected,
        ),
      Number(summary.total_calls).toLocaleString(),
    );
    await page
      .getByText("Loading business data…", { exact: true })
      .first()
      .waitFor({ state: "hidden" });
    await page.screenshot({
      path: join(output, "analytics-sqlite.png"),
      fullPage: true,
    });

    stage = "responsive tenant routes";
    for (const width of [360, 390, 768, 1024, 1440, 1920]) {
      await page.setViewportSize({ width, height: 930 });
      for (const [path, title] of [
        ["/app/studio", "Receptionist Studio"],
        ["/app/knowledge", "Business knowledge"],
        ["/app/calls", "Call history"],
        ["/app/analytics", "Business analytics"],
        ["/app/integrations", "Integrations"],
      ]) {
        await spaRoute(path);
        await heading(title);
        assert.equal(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
          true,
        );
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page
      .getByRole("button", { name: "Open business navigation" })
      .click();
    await page
      .getByRole("dialog")
      .getByRole("link", { name: "Receptionist Studio" })
      .click();
    await heading("Receptionist Studio");
    await page.getByRole("button", { name: "Theme" }).click();
    await page.getByRole("menuitemradio", { name: "Dark" }).click();
    await page.screenshot({
      path: join(output, "studio-mobile-dark-sqlite.png"),
      fullPage: true,
    });
    await localLogout();

    stage = "live administrator directory, audit and protected access";
    await page.setViewportSize({ width: 1440, height: 960 });
    await spaRoute("/admin");
    await logIn(admin, "Platform workspace");
    await page.getByText("Businesses in directory", { exact: true }).waitFor();
    await page.screenshot({
      path: join(output, "platform-sqlite.png"),
      fullPage: true,
      mask: [page.getByText(admin, { exact: true })],
      maskColor: "#243044",
    });
    await spaRoute("/admin/businesses");
    await page.getByRole("region", { name: "Platform businesses" }).waitFor();
    await page
      .getByLabel("Filter businesses")
      .fill("Isolated live auth owner B");
    assert.equal(await page.getByRole("row").count(), 2);
    await spaRoute("/admin/audit");
    await page.getByRole("region", { name: "Audit logs" }).waitFor();
    await page.screenshot({
      path: join(output, "audit-sqlite.png"),
      fullPage: true,
    });
    const platformToken = status(
      await request("/admin/auth/login", {
        method: "POST",
        body: { email: admin, password },
      }),
      200,
    ).token;
    const audit = status(
      await request("/admin/audit", { token: platformToken }),
      200,
    );
    assert.ok(audit.length > 0 && audit.length <= 200);
    status(await request("/calls", { token: platformToken }), 403);
    status(await request("/admin/audit", { token: altToken }), 403);
    assert.equal(browserErrors, 0);
    console.log(
      "Passed: live upload, lexical search, reindex, deletion, persisted simulated turns, call history, transcripts, analytics, platform directory, audit, role restrictions, tenant isolation, and six tenant viewport widths. Provider deliberately disabled.",
    );
  }
} catch (error) {
  const diagnostic = /startup$/.test(stage)
    ? ": " + error.message
    : typeof error.actual === "number" && typeof error.expected === "number"
      ? ` (got ${error.actual}, expected ${error.expected})`
      : "";
  console.error(
    "Live authentication verification failed at: " + stage + diagnostic,
  );
  process.exitCode = 1;
} finally {
  await browser?.close();
  for (const child of children.toReversed()) {
    if (child.pid && child.exitCode === null) {
      if (windows)
        spawnSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        });
      else child.kill();
      await new Promise((resolve) => {
        if (child.exitCode !== null) resolve();
        else {
          child.once("exit", resolve);
          setTimeout(resolve, 1500).unref();
        }
      });
    }
  }
  for (const path of [
    database,
    database + "-wal",
    database + "-shm",
    database + "-journal",
  ]) {
    try {
      await unlink(path);
    } catch (error) {
      if (error.code !== "ENOENT") process.exitCode = 1;
    }
  }
  try {
    await rmdir(folder);
  } catch {
    console.error("Could not remove the isolated test artifacts.");
    process.exitCode = 1;
  }
}
