import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import type { AxiosAdapter } from "axios";
import { AxiosError } from "axios";
import { describe, expect, it, vi } from "vitest";
import { App } from "@/app/app";
import { createSession } from "@/features/session/session";
import { validateKnowledgeFile } from "@/features/knowledge/knowledge";
import {
  admin,
  dashboardFixture,
  employee,
  jwt,
  owner,
  response,
} from "./auth-fixtures";

const audioFixture = vi.hoisted(() => ({
  create: vi.fn(),
  connect: vi.fn(),
  disconnect: vi.fn(),
  publish: vi.fn(),
  handlers: new Map<string, (...args: unknown[]) => void>(),
}));

vi.mock("livekit-client", async (importOriginal) => {
  const sdk = await importOriginal<typeof import("livekit-client")>();
  return {
    ...sdk,
    createLocalAudioTrack: audioFixture.create,
    Room: class {
      localParticipant = { publishTrack: audioFixture.publish };
      canPlaybackAudio = true;
      connect = audioFixture.connect;
      disconnect = audioFixture.disconnect;
      on(name: string, callback: (...args: unknown[]) => void) {
        audioFixture.handlers.set(name, callback);
      }
    },
  };
});

async function open(path: string, adapter: AxiosAdapter, identity = owner) {
  const platform = identity.role === "admin";
  const session = createSession(
    (config) =>
      config.url === (platform ? "/admin/auth/me" : "/auth/me")
        ? Promise.resolve(response(config, identity))
        : adapter(config),
    false,
    platform ? "platform" : "tenant",
  );
  await session.establish(jwt());
  const view = render(
    <MemoryRouter initialEntries={[path]}>
      <App session={session} />
    </MemoryRouter>,
  );
  return () => {
    view.unmount();
    session.signOut();
  };
}

async function beginSimulation() {
  const user = userEvent.setup();
  const button = await screen.findByRole("button", {
    name: "Start test conversation",
  });
  expect(button).toBeDisabled();
  await user.click(
    screen.getByRole("checkbox", {
      name: "I understand that a test conversation can change business records.",
    }),
  );
  await user.click(button);
  expect(await screen.findByText("Test greeting.")).toBeVisible();
  return user;
}

async function send(user: ReturnType<typeof userEvent.setup>, message: string) {
  await user.type(screen.getByLabelText("Message"), message);
  await user.click(screen.getByRole("button", { name: "Send message" }));
}

describe("remaining frontend modules", () => {
  it("handles microphone denial before allocating a voice session and cleans up a connected test", async () => {
    audioFixture.handlers.clear();
    audioFixture.connect.mockResolvedValue(undefined);
    audioFixture.disconnect.mockResolvedValue(undefined);
    audioFixture.publish.mockResolvedValue(undefined);
    const stop = vi.fn();
    audioFixture.create
      .mockRejectedValueOnce(
        new DOMException("Permission denied", "NotAllowedError"),
      )
      .mockResolvedValueOnce({ stop });
    let allocated = 0;
    let ended = 0;
    const close = await open("/app/studio", async (config) => {
      if (config.url === "/knowledge/docs") return response(config, []);
      if (config.url === "/voice/capabilities")
        return response(config, {
          browser_configured: true,
          sip_configured: false,
        });
      if (config.url === "/voice/sessions" && config.method === "post") {
        allocated++;
        return response(
          config,
          { call_id: 89, url: "wss://rtc.example.com", token: "fixture-token" },
          201,
        );
      }
      if (config.url === "/voice/sessions/89" && config.method === "delete") {
        ended++;
        return response(config, undefined, 204);
      }
      return dashboardFixture(config) ?? response(config, null, 404);
    });
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Voice testing" }),
    );
    const start = await screen.findByRole("button", {
      name: "Start voice session",
    });
    const consent = screen.getByRole("checkbox", {
      name: /microphone processing/i,
    });
    expect(start).toBeDisabled();
    await user.click(consent);
    await waitFor(() => expect(start).toBeEnabled());
    await user.click(start);
    expect(
      await screen.findByText(/Microphone permission was denied/),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: /^Close$/ }));
    expect(allocated).toBe(0);
    await user.click(
      screen.getByRole("checkbox", { name: /microphone processing/i }),
    );
    await user.click(
      screen.getByRole("button", { name: "Start voice session" }),
    );
    await waitFor(() => expect(audioFixture.publish).toHaveBeenCalledTimes(1));
    const { ParticipantKind, RoomEvent } = await import("livekit-client");
    act(() =>
      audioFixture.handlers.get(RoomEvent.ParticipantAttributesChanged)?.(
        { "lk.agent.state": "speaking" },
        { kind: ParticipantKind.AGENT },
      ),
    );
    expect(await screen.findByText("Speaking")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "End voice session" }));
    await waitFor(() => expect(ended).toBe(1));
    expect(allocated).toBe(1);
    expect(stop).toHaveBeenCalledOnce();
    close();
  });

  it("validates supported extensions and uses only the supplied upload limit", () => {
    expect(
      validateKnowledgeFile(new File(["text"], "guide.MD"), 9),
    ).toBeUndefined();
    expect(validateKnowledgeFile(new File(["text"], "guide.exe"), 9)).toMatch(
      /Choose/,
    );
    expect(validateKnowledgeFile(new File([], "guide.txt"), 9)).toMatch(
      /empty/,
    );
    expect(validateKnowledgeFile(new File(["text"], "guide.txt"), 2)).toMatch(
      /limit/,
    );
  });

  it("maintains the returned call ID and renders untrusted replies as plain text", async () => {
    let starts = 0;
    const messages: string[] = [];
    const close = await open("/app/studio", async (config) => {
      if (config.url === "/knowledge/docs") return response(config, []);
      if (config.url === "/agent/calls") {
        starts++;
        return response(
          config,
          { call_id: 15, greeting: "Test greeting." },
          201,
        );
      }
      if (config.url === "/agent/turn") {
        const data = JSON.parse(config.data);
        expect(data.call_id).toBe(15);
        messages.push(data.text);
        return response(config, {
          reply:
            messages.length === 1
              ? "<strong>Literal reply</strong>"
              : "Degraded reply",
          action:
            messages.length === 1
              ? "check_availability"
              : "internal_diagnostic",
          engine: messages.length === 1 ? "llm" : "degraded",
          sources: [
            { document_id: 18, title: "<strong>Voucher policy</strong>" },
          ],
          state: { secret: "protected state" },
        });
      }
      return dashboardFixture(config) ?? response(config, null, 404);
    });
    const user = await beginSimulation();
    expect(starts).toBe(1);
    await send(user, "Hello");
    const reply = await screen.findByText("<strong>Literal reply</strong>");
    expect(reply.querySelector("strong")).toBeNull();
    expect(screen.getByText("Availability checked")).toBeVisible();
    expect(
      screen
        .getByText("Sources consulted · <strong>Voucher policy</strong>")
        .querySelector("strong"),
    ).toBeNull();
    await send(user, "Follow up");
    expect(await screen.findByText("Degraded reply")).toBeVisible();
    expect(
      screen.getByText("This reply used a degraded backend path."),
    ).toBeVisible();
    expect(screen.queryByText("protected state")).not.toBeInTheDocument();
    expect(messages).toEqual(["Hello", "Follow up"]);
    close();
  });

  it("pauses unresolved sends, then reconciles a timed-out turn from saved history", async () => {
    let reads = 0;
    let sends = 0;
    const close = await open("/app/studio", async (config) => {
      if (config.url === "/knowledge/docs") return response(config, []);
      if (config.url === "/agent/calls")
        return response(
          config,
          { call_id: 15, greeting: "Test greeting." },
          201,
        );
      if (config.url === "/agent/turn") {
        sends++;
        throw new AxiosError("Private diagnostic", "ECONNABORTED", config);
      }
      if (config.url === "/calls/15") {
        reads++;
        return response(config, {
          id: 15,
          status: "started",
          summary: null,
          transcript:
            reads === 1
              ? []
              : [
                  { role: "caller", text: "Can I reschedule?" },
                  { role: "agent", text: "Saved reply" },
                ],
        });
      }
      return dashboardFixture(config) ?? response(config, null, 404);
    });
    const user = await beginSimulation();
    await send(user, "Can I reschedule?");
    expect(await screen.findByText("Turn outcome uncertain")).toBeVisible();
    const failure = screen.queryByRole("button", {
      name: /^Close$/,
    });
    if (failure) await user.click(failure);
    expect(screen.getByLabelText("Message")).toBeDisabled();
    await user.click(
      await screen.findByRole("button", { name: "Recheck call history" }),
    );
    expect(await screen.findByText("Saved reply")).toBeVisible();
    expect(
      screen.getByText("The saved reply was recovered from call history."),
    ).toBeVisible();
    expect(sends).toBe(1);
    close();
  });

  it("allows knowledge search but hides owner writes from employees", async () => {
    const methods: string[] = [];
    const close = await open(
      "/app/knowledge",
      async (config) => {
        methods.push(config.method ?? "get");
        if (config.url === "/knowledge/retrieval")
          return response(config, {
            engine: "semantic",
            max_upload_bytes: 4096,
          });
        if (config.url === "/knowledge/docs")
          return response(config, [
            {
              id: 1,
              title: "Hours reference",
              source: "manual",
              chunks: 2,
              version: 1,
              index_status: "needs_reindex",
            },
          ]);
        if (config.url === "/knowledge/search") {
          expect(config.params).toEqual({ q: "hours" });
          return response(config, [
            {
              source: "Hours reference",
              text: "Opening hours are Monday to Friday.",
              score: 0.7,
              chunk_id: 42,
            },
          ]);
        }
        return dashboardFixture(config) ?? response(config, null, 404);
      },
      employee,
    );
    expect(await screen.findByText("Hours reference")).toBeVisible();
    expect(await screen.findByText("Semantic retrieval")).toBeVisible();
    expect(screen.getByText("Needs reindex")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Upload document" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Delete" }),
    ).not.toBeInTheDocument();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Search text"), "hours");
    await user.click(screen.getByRole("button", { name: /^Search$/ }));
    expect(
      await screen.findByText("Opening hours are Monday to Friday."),
    ).toBeVisible();
    expect(methods.every((method) => method === "get")).toBe(true);
    close();
  });

  it("does not delete a document before confirmation", async () => {
    let deleted = 0;
    const close = await open("/app/knowledge", async (config) => {
      if (config.url === "/knowledge/docs")
        return response(
          config,
          deleted
            ? []
            : [
                {
                  id: 61,
                  title: "Owner file",
                  source: "upload",
                  version: 2,
                  chunks: 5,
                },
              ],
        );
      if (config.url === "/knowledge/docs/61" && config.method === "delete") {
        deleted++;
        return response(config, undefined, 204);
      }
      return dashboardFixture(config) ?? response(config, null, 404);
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^Delete$/ }));
    expect(deleted).toBe(0);
    const dialog = screen.getByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "Delete document" }),
    );
    expect(await screen.findByText("Document deleted.")).toBeVisible();
    expect(deleted).toBe(1);
    close();
  });

  it("requests call pages and identifies simulated sessions from the verified marker", async () => {
    const close = await open("/app/calls", async (config) => {
      if (config.url === "/calls") {
        const { offset, limit, simulations_only } = config.params;
        const items = Array.from({ length: 16 }, (_, index) => ({
          id: index + 1,
          status: "completed",
          outcome: null,
          from: index === 15 ? "web-test" : null,
          turns: 4,
        })).filter((row) => !simulations_only || row.from === "web-test");
        return response(config, {
          total: items.length,
          items: items.slice(offset, offset + limit),
        });
      }
      return dashboardFixture(config) ?? response(config, null, 404);
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Next" }));
    expect(await screen.findByText("Simulation")).toBeVisible();
    expect(screen.getByRole("link", { name: "View call 16" })).toHaveAttribute(
      "href",
      "/app/calls/16",
    );
    await user.click(
      screen.getByRole("checkbox", { name: "Simulations only" }),
    );
    expect(await screen.findByText("1 record · Page 1 of 1")).toBeVisible();
    close();
  });

  it("uses platform-scoped audit data and keeps tenant users from its endpoint", async () => {
    let calls = 0;
    const adapter: AxiosAdapter = async (config) => {
      if (config.url === "/admin/audit") {
        calls++;
        return response(config, [
          {
            action: "business.activate",
            business_id: 7,
            user_id: 2,
            actor_type: "owner",
            admin_id: null,
            legacy_user_id: null,
            at: "2026-12-10T12:34:00",
          },
        ]);
      }
      return dashboardFixture(config) ?? response(config, null, 404);
    };
    const close = await open("/admin/audit", adapter, admin);
    expect(await screen.findByText("business.activate")).toBeVisible();
    expect(calls).toBe(1);
    close();
    const closeTenant = await open("/admin/audit", adapter, owner);
    expect(
      await screen.findByRole("heading", { name: "Access denied" }),
    ).toBeVisible();
    expect(calls).toBe(1);
    closeTenant();
  });
});
