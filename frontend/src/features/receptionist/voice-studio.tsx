import { useCallback, useEffect, useRef, useState } from "react";
import type { Room, LocalAudioTrack, RemoteTrack } from "livekit-client";
import { Button } from "@/components/ui/fields";
import {
  usePortalQuery,
  useTenantSession,
  portalReads,
} from "@/features/portal/api";
import { privateQueryKey } from "@/features/session/session";
import { Panel, Feedback } from "@/features/portal/ui";
import { ApiError } from "@/services/api/errors";
import type { ApiClient } from "@/services/api/client";
import { conversationQueries } from "./api";
import { Transcript } from "./transcript";
import { VoiceOrb, type Stage } from "@/components/visual/VoiceOrb";
import type { ConversationEntry } from "./transcript";

type VoiceSession = { call_id: number; url: string; token: string };
type Attempt = {
  room?: Room;
  track?: LocalAudioTrack;
  callId?: number;
  timeout?: ReturnType<typeof setTimeout>;
};

const endCall = (api: ApiClient, id: number) =>
  api.request<void>(`/voice/sessions/${id}`, { method: "DELETE" });

export default function VoiceStudio() {
  const { api, scope, queryClient } = useTenantSession();
  const capabilities = usePortalQuery(
    "voice-capabilities",
    portalReads["voice-capabilities"],
  );
  const [acknowledged, setAcknowledged] = useState(false);
  const [stage, setStage] = useState<Stage>();
  const [entries, setEntries] = useState<ConversationEntry[]>([]);
  const [muted, setMuted] = useState(false);
  const [levels, setLevels] = useState<[number, number]>([0, 0]);
  const [disconnected, setDisconnected] = useState(false);
  const [playbackBlocked, setPlaybackBlocked] = useState(false);
  const [error, setError] = useState<unknown>();
  const attempt = useRef<Attempt>(null);
  const audioOutput = useRef<HTMLDivElement>(null);

  const finish = useCallback(
    async (id: number) => {
      try {
        await endCall(api, id);
      } finally {
        for (const key of conversationQueries)
          void queryClient.invalidateQueries({
            queryKey: privateQueryKey(scope, key),
          });
      }
    },
    [api, queryClient, scope],
  );

  useEffect(
    () => () => {
      const current = attempt.current;
      attempt.current = null;
      if (current) {
        clearTimeout(current.timeout);
        current.track?.stop();
        void current.room
          ?.disconnect()
          .catch(() => console.warn("Voice room disconnect failed."));
        if (current.callId)
          void finish(current.callId).catch(() =>
            console.warn("Voice session cleanup failed."),
          );
      }
    },
    [finish],
  );

  function end(current: Attempt, problem?: unknown) {
    if (attempt.current !== current) return;
    attempt.current = null;
    clearTimeout(current.timeout);
    current.track?.stop();
    void current.room
      ?.disconnect()
      .catch(() => console.warn("Voice room disconnect failed."));
    audioOutput.current?.replaceChildren();
    setLevels([0, 0]);
    setStage(undefined);
    setDisconnected(true);
    setMuted(false);
    setPlaybackBlocked(false);
    setAcknowledged(false);
    setError(problem);
    if (current.callId) {
      void finish(current.callId).catch(() => {
        if (!attempt.current)
          setError(
            new ApiError(
              "unexpected",
              "The microphone stopped. Check call history to confirm the session ended.",
            ),
          );
      });
    }
  }

  async function begin() {
    if (attempt.current || !acknowledged) return;
    const current: Attempt = {};
    attempt.current = current;
    const live = () => attempt.current === current;
    setStage("Connecting");
    setDisconnected(false);
    setEntries([]);
    setError(undefined);
    try {
      const { Room, RoomEvent, Track, createLocalAudioTrack, ParticipantKind } =
        await import("livekit-client");
      if (!live()) return;
      const room = new Room();
      current.room = room;
      room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => {
        if (live() && track.kind === Track.Kind.Audio)
          audioOutput.current?.append(track.attach());
      });
      room.on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
        track.detach().forEach((element) => element.remove());
      });
      room.on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
        if (!live()) return;
        setLevels([
          speakers.find((speaker) => speaker.isLocal)?.audioLevel ?? 0,
          speakers.find((speaker) => speaker.kind === ParticipantKind.AGENT)
            ?.audioLevel ?? 0,
        ]);
      });
      room.on(
        RoomEvent.ParticipantAttributesChanged,
        (changed, participant) => {
          if (!live() || participant.kind !== ParticipantKind.AGENT) return;
          const states: Record<string, Stage> = {
            listening: "Listening",
            thinking: "Thinking",
            speaking: "Speaking",
          };
          const state = changed["lk.agent.state"];
          if (state && Object.hasOwn(states, state)) setStage(states[state]);
        },
      );
      room.on(RoomEvent.AudioPlaybackStatusChanged, (canPlay) => {
        if (live()) setPlaybackBlocked(!canPlay);
      });
      room.on(RoomEvent.Reconnecting, () => {
        if (live()) {
          setStage("Reconnecting");
          setLevels([0, 0]);
        }
      });
      room.on(RoomEvent.Reconnected, () => {
        if (live()) setStage("Connected");
      });
      room.on(RoomEvent.Disconnected, () => end(current));
      room.on(RoomEvent.DataReceived, (data, sender, _kind, topic) => {
        if (
          !live() ||
          sender?.kind !== ParticipantKind.AGENT ||
          topic !== "voxora.voice"
        )
          return;
        try {
          const event = JSON.parse(new TextDecoder().decode(data));
          if (event?.event === "ready" && typeof event.greeting === "string") {
            clearTimeout(current.timeout);
            setEntries([{ role: "agent", text: event.greeting }]);
          } else if (
            event?.event === "turn" &&
            typeof event.caller === "string" &&
            typeof event.reply === "string"
          ) {
            setEntries((list) => [
              ...list,
              { role: "caller", text: event.caller },
              { role: "agent", text: event.reply },
            ]);
          } else if (event?.event === "failure") {
            end(
              current,
              new ApiError(
                "unexpected",
                "The voice provider could not continue this session.",
              ),
            );
          }
        } catch {
          // Ignore unrelated or invalid participant messages.
        }
      });
      const track = await createLocalAudioTrack({
        echoCancellation: true,
        noiseSuppression: true,
      });
      if (!live()) {
        track.stop();
        return;
      }
      current.track = track;
      const session = await api.request<VoiceSession, { acknowledged: true }>(
        "/voice/sessions",
        {
          method: "POST",
          data: { acknowledged: true },
        },
      );
      current.callId = session.call_id;
      if (!live()) {
        await finish(current.callId);
        return;
      }
      current.timeout = setTimeout(
        () =>
          end(
            current,
            new ApiError(
              "unexpected",
              "The receptionist did not connect. Try another voice session.",
            ),
          ),
        30_000,
      );
      await room.connect(session.url, session.token);
      if (!live()) {
        await room.disconnect();
        return;
      }
      setStage((previous) =>
        previous === "Connecting" ? "Connected" : previous,
      );
      await room.localParticipant.publishTrack(track, {
        source: Track.Source.Microphone,
      });
      if (live()) setPlaybackBlocked(!room.canPlaybackAudio);
    } catch (problem) {
      const denied =
        typeof problem === "object" &&
        problem !== null &&
        "name" in problem &&
        typeof problem.name === "string" &&
        ["NotAllowedError", "PermissionDeniedError"].includes(problem.name);
      end(
        current,
        denied
          ? new ApiError(
              "unexpected",
              "Microphone permission was denied. Allow microphone access and try again.",
            )
          : problem instanceof ApiError
            ? problem
            : new ApiError(
                "unexpected",
                "Could not connect audio. Check that a microphone is available.",
              ),
      );
    }
  }

  async function toggleMicrophone() {
    const current = attempt.current;
    const track = current?.track;
    if (!track || !current) return;
    try {
      if (track.isMuted) await track.unmute();
      else await track.mute();
      if (attempt.current === current) setMuted(track.isMuted);
    } catch {
      if (attempt.current === current)
        setError(
          new ApiError("unexpected", "Could not change microphone state."),
        );
    }
  }

  return (
    <Panel title="Voice testing">
      <div className="portal-stack">
        <div ref={audioOutput} />
        <VoiceOrb
          stage={stage}
          muted={muted}
          blocked={playbackBlocked}
          error={!!error || capabilities.isError}
          disconnected={disconnected}
          mic={muted ? 0 : levels[0]}
          agent={levels[1]}
        />
        {!stage ? (
          <>
            <label className="portal-inline">
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={(event) => setAcknowledged(event.target.checked)}
              />
              I agree to microphone processing and a saved transcript. This test
              can change real business appointments.
            </label>
            {capabilities.data && !capabilities.data.browser_configured && (
              <p className="muted">
                Browser voice is unavailable in this environment.
              </p>
            )}
            <Button
              disabled={!acknowledged || !capabilities.data?.browser_configured}
              onClick={() => void begin()}
            >
              Start voice session
            </Button>
          </>
        ) : (
          <>
            <div className="voice-meters">
              <label>
                Microphone activity{" "}
                <meter min={0} max={1} value={muted ? 0 : levels[0]} />
              </label>
              <label>
                Receptionist activity{" "}
                <meter min={0} max={1} value={levels[1]} />
              </label>
            </div>
            <div className="portal-inline">
              <Button
                variant="secondary"
                disabled={stage === "Connecting"}
                onClick={() => void toggleMicrophone()}
              >
                {muted ? "Unmute microphone" : "Mute microphone"}
              </Button>
              {playbackBlocked && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    void attempt.current?.room
                      ?.startAudio()
                      .catch(() => setPlaybackBlocked(true));
                  }}
                >
                  Enable audio playback
                </Button>
              )}
              <Button
                variant="secondary"
                onClick={() => {
                  if (attempt.current) end(attempt.current);
                }}
              >
                End voice session
              </Button>
            </div>
          </>
        )}
        {entries.length > 0 && <Transcript entries={entries} />}
        <Feedback error={error || capabilities.error} />
      </div>
    </Panel>
  );
}
