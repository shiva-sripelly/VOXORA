import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ArrowRight, AudioLines, Send } from "lucide-react";
import { Link } from "react-router";
import { Badge, Button, ButtonLink, Textarea } from "@/components/ui/fields";
import { privateQueryKey } from "@/features/session/session";
import {
  portalReads,
  usePortalQuery,
  useTenantSession,
  weekdays,
} from "@/features/portal/api";
import { ReceptionistForm } from "@/features/portal/settings";
import {
  Empty,
  Feedback,
  Load,
  Panel,
  PortalField,
  PortalHeading,
} from "@/features/portal/ui";
import { readCall, sendTurn, startCall } from "./api";
import type { TranscriptEntry } from "./api";
import { Transcript } from "./transcript";
import type { ConversationEntry } from "./transcript";
import "./receptionist.css";

const VoiceStudio = lazy(() => import("./voice-studio"));

type Uncertain = { offset: number; text: string };
export function hasPersistedTurn(
  entries: TranscriptEntry[],
  pending: Uncertain,
) {
  return (
    entries[pending.offset]?.role === "caller" &&
    entries[pending.offset]?.text === pending.text &&
    entries[pending.offset + 1]?.role === "agent"
  );
}

function Simulator() {
  const { api, scope, queryClient } = useTenantSession();
  const [acknowledged, setAcknowledged] = useState(false);
  const [call, setCall] = useState<{ id: number; greeting: string }>();
  const [entries, setEntries] = useState<ConversationEntry[]>([]);
  const [draft, setDraft] = useState("");
  const [pendingText, setPendingText] = useState("");
  const [problem, setProblem] = useState<unknown>();
  const [uncertain, setUncertain] = useState<Uncertain>();
  const [retrieved, setRetrieved] = useState(false);
  const [busy, setBusy] = useState<"starting" | "sending" | "reconciling">();
  const lock = useRef(false);
  const thread = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = thread.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [call, entries, pendingText]);

  function refresh(keys: string[]) {
    for (const key of keys)
      void queryClient.invalidateQueries({
        queryKey: privateQueryKey(scope, key),
      });
  }

  async function begin() {
    if (lock.current || !acknowledged || call) return;
    lock.current = true;
    setBusy("starting");
    setProblem(undefined);
    try {
      const next = await startCall(api);
      setCall(next);
      setAcknowledged(false);
    } catch (error) {
      setProblem(error);
    } finally {
      refresh(["calls", "summary"]);
      lock.current = false;
      setBusy(undefined);
    }
  }

  async function reconcile(id: number, pending: Uncertain) {
    try {
      const snapshot = await readCall(api, id);
      if (hasPersistedTurn(snapshot.transcript, pending)) {
        setEntries(snapshot.transcript);
        setUncertain(undefined);
        setProblem(undefined);
        setRetrieved(true);
      }
    } catch {
      // A failed history read cannot prove the original request was not applied.
    }
  }

  async function submit() {
    const text = draft.trim();
    if (lock.current || uncertain || !call || !text || text.length > 1_000)
      return;
    lock.current = true;
    setBusy("sending");
    setProblem(undefined);
    setRetrieved(false);
    setDraft("");
    setPendingText(text);
    const pending = { offset: entries.length, text };
    try {
      const turn = await sendTurn(api, { call_id: call.id, text });
      setEntries((current) => [
        ...current,
        { role: "caller", text },
        {
          role: "agent",
          text: turn.reply,
          action: turn.action,
          sources: turn.sources,
          degraded: turn.degraded,
        },
      ]);
    } catch (error) {
      setProblem(error);
      setUncertain(pending);
      await reconcile(call.id, pending);
    } finally {
      refresh([
        "calls",
        "call-detail",
        "summary",
        "knowledge-gaps",
        "appointments",
        "availability",
        "customers",
        "leads",
      ]);
      setPendingText("");
      lock.current = false;
      setBusy(undefined);
    }
  }

  async function recheck() {
    if (!call || !uncertain || lock.current) return;
    lock.current = true;
    setBusy("reconciling");
    try {
      await reconcile(call.id, uncertain);
    } finally {
      refresh([
        "calls",
        "call-detail",
        "summary",
        "knowledge-gaps",
        "appointments",
        "availability",
        "customers",
        "leads",
      ]);
      lock.current = false;
      setBusy(undefined);
    }
  }

  function reset() {
    if (lock.current) return;
    setCall(undefined);
    setEntries([]);
    setDraft("");
    setProblem(undefined);
    setUncertain(undefined);
    setRetrieved(false);
  }

  return (
    <Panel
      title="Text-based receptionist testing"
      summary="Use a written conversation to test your receptionist’s responses."
    >
      <div className="portal-stack studio-workspace">
        {!call ? (
          <>
            <div className="studio-callout">
              <AudioLines size={24} aria-hidden />
              <div>
                <strong>Before you start</strong>
                <p>
                  Test conversations can create or modify appointments and save
                  customer records, leads, and escalations in this business.
                </p>
              </div>
            </div>
            <label className="studio-consent">
              <input
                type="checkbox"
                checked={acknowledged}
                disabled={Boolean(busy)}
                onChange={(event) => setAcknowledged(event.target.checked)}
              />
              I understand that a test conversation can change business records.
            </label>
            <Button
              disabled={!acknowledged}
              loading={busy === "starting"}
              onClick={() => void begin()}
            >
              Start test conversation
            </Button>
          </>
        ) : (
          <>
            <div className="studio-session-bar">
              <Badge tone="info">Simulation #{call.id}</Badge>
              <Button
                variant="secondary"
                disabled={Boolean(busy)}
                onClick={reset}
              >
                Start a new conversation
              </Button>
            </div>
            <div
              ref={thread}
              className="studio-thread"
              tabIndex={0}
              role="region"
              aria-label="Test conversation"
              aria-live="polite"
            >
              <Transcript
                entries={[
                  ...(call.greeting
                    ? [{ role: "agent", text: call.greeting }]
                    : []),
                  ...entries,
                  ...(pendingText
                    ? [{ role: "caller", text: pendingText }]
                    : []),
                ]}
              />
              {pendingText && (
                <p className="muted" role="status">
                  Waiting for the backend to finish this turn…
                </p>
              )}
              {!entries.length && !call.greeting && !pendingText && (
                <Empty label="No messages yet" />
              )}
            </div>
            {retrieved && (
              <p
                className="portal-feedback portal-feedback--success"
                role="status"
              >
                The saved reply was recovered from call history.
              </p>
            )}
            {uncertain && (
              <div className="studio-callout" role="status">
                <div>
                  <strong>Turn outcome uncertain</strong>
                  <p>
                    The backend may still process the message or change business
                    records. Sending in this conversation is paused until the
                    saved reply is found.
                  </p>
                  <div className="portal-inline">
                    <Button
                      variant="secondary"
                      loading={busy === "reconciling"}
                      disabled={Boolean(busy && busy !== "reconciling")}
                      onClick={() => void recheck()}
                    >
                      Recheck call history
                    </Button>
                    <ButtonLink variant="ghost">
                      <Link to={`/app/calls/${call.id}`}>
                        Open saved call <ArrowRight size={15} aria-hidden />
                      </Link>
                    </ButtonLink>
                  </div>
                </div>
              </div>
            )}
            <form
              className="portal-form"
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              <PortalField label="Message">
                <Textarea
                  placeholder="Ask a question as a caller…"
                  maxLength={1000}
                  value={draft}
                  disabled={Boolean(busy || uncertain)}
                  onChange={(event) => setDraft(event.target.value)}
                />
              </PortalField>
              <Button
                type="submit"
                loading={busy === "sending"}
                disabled={Boolean(uncertain || busy || !draft.trim())}
              >
                Send message <Send size={15} aria-hidden />
              </Button>
            </form>
          </>
        )}
        <Feedback error={problem} />
      </div>
    </Panel>
  );
}

export function Studio() {
  const [mode, setMode] = useState<"text" | "voice">("text");
  const business = usePortalQuery("business", portalReads.business);
  const readiness = usePortalQuery("readiness", portalReads.readiness);
  const documents = usePortalQuery("knowledge", portalReads.knowledge);
  return (
    <>
      <PortalHeading
        title="Receptionist Studio"
        summary="Configure your AI receptionist and test how it responds to callers."
      />
      <div className="portal-grid studio-grid">
        <div className="portal-stack">
          <div className="portal-inline" role="group" aria-label="Testing mode">
            <Button
              variant="secondary"
              aria-pressed={mode === "text"}
              onClick={() => setMode("text")}
            >
              Text testing
            </Button>
            <Button
              variant="secondary"
              aria-pressed={mode === "voice"}
              onClick={() => setMode("voice")}
            >
              Voice testing
            </Button>
          </div>
          <div hidden={mode !== "text"}>
            <Simulator />
          </div>
          {mode === "voice" && (
            <Suspense fallback={<p role="status">Loading voice studio…</p>}>
              <VoiceStudio />
            </Suspense>
          )}
        </div>
        <div className="portal-stack">
          <Panel title="Business context">
            <Load queries={[business, readiness, documents]}>
              {business.data && readiness.data && documents.data && (
                <div className="portal-stack">
                  <div className="portal-inline">
                    <Badge
                      tone={
                        business.data.receptionist_active
                          ? "success"
                          : "neutral"
                      }
                    >
                      {business.data.receptionist_active
                        ? "Activated"
                        : "Not activated"}
                    </Badge>
                    <Badge tone={readiness.data.ready ? "success" : "warning"}>
                      {readiness.data.ready ? "Ready" : "Setup needed"}
                    </Badge>
                  </div>
                  <dl className="studio-context">
                    <div>
                      <dt>Business</dt>
                      <dd>
                        {business.data.name} · {business.data.timezone}
                      </dd>
                    </div>
                    <div>
                      <dt>Hours configured</dt>
                      <dd>
                        {
                          weekdays.filter((day) => business.data?.hours?.[day])
                            .length
                        }{" "}
                        of 7 days
                      </dd>
                    </div>
                    <div>
                      <dt>Knowledge items</dt>
                      <dd>{documents.data.length}</dd>
                    </div>
                  </dl>
                  {!readiness.data.ready && (
                    <ul className="portal-list">
                      {readiness.data.missing.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  )}
                  <div className="portal-inline">
                    <ButtonLink variant="secondary">
                      <Link to="/app/hours">Business hours</Link>
                    </ButtonLink>
                    <ButtonLink variant="secondary">
                      <Link to="/app/knowledge">Knowledge base</Link>
                    </ButtonLink>
                  </div>
                </div>
              )}
            </Load>
          </Panel>
          <Panel
            title="Receptionist settings"
            summary="Saved greeting, policies, and fallback contact. Browser voice requires configured providers. Phone calls require SIP routing and transfers require approved destinations. Live verification is pending."
          >
            <Load queries={[business]}>
              {business.data && <ReceptionistForm business={business.data} />}
            </Load>
          </Panel>
        </div>
      </div>
    </>
  );
}
