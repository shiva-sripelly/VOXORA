import { useMemo, useState } from "react";
import { Pause, Play } from "lucide-react";
import { useCanvas, useReducedMotion, type Scene } from "./motion";

export type Stage =
  | "Connecting"
  | "Connected"
  | "Listening"
  | "Thinking"
  | "Speaking"
  | "Reconnecting";
interface VoiceState {
  stage?: Stage;
  muted: boolean;
  blocked: boolean;
  error: boolean;
  disconnected: boolean;
  mic: number;
  agent: number;
}
export function normalizeLevel(level: number) {
  return Number.isFinite(level)
    ? Math.sqrt(Math.min(1, Math.max(0, (level - 0.018) * 1.7)))
    : 0;
}
export function voiceSignal({
  stage,
  muted,
  blocked,
  error,
  disconnected,
  mic,
  agent,
}: VoiceState) {
  const status = error
    ? "Voice error"
    : !stage
      ? disconnected
        ? "Disconnected"
        : "Idle"
      : blocked
        ? "Playback blocked"
        : stage === "Thinking"
          ? "Processing"
          : stage;
  const quiet = error || blocked || disconnected || (!stage && muted);
  const level = quiet
    ? 0
    : normalizeLevel(
        stage === "Speaking"
          ? agent
          : stage === "Listening" && !muted
            ? mic
            : 0,
      );
  const speed =
    quiet || (muted && stage !== "Speaking")
      ? 0.18
      : stage === "Thinking"
        ? 1.9
        : stage === "Connecting" || stage === "Reconnecting"
          ? 1.3
          : 0.65;
  return {
    status,
    level,
    speed,
    light: quiet
      ? 0.3
      : stage === "Listening"
        ? 0.95
        : stage === "Speaking"
          ? 0.15
          : 0.52,
  };
}

function liquid() {
  let energy = 0,
    phase = 0,
    speed = 0.65,
    light = 0.5;
  return (
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    t: number,
    dt: number,
    q: number,
    signal: ReturnType<typeof voiceSignal>,
  ) => {
    energy +=
      (signal.level - energy) *
      (1 - Math.exp(-dt * (signal.level > energy ? 16 : 5)));
    speed += (signal.speed - speed) * (1 - Math.exp(-dt * 4));
    light += (signal.light - light) * (dt ? 1 - Math.exp(-dt * 4) : 1);
    phase += dt * (speed + energy * 1.8);
    const r =
      Math.min(h * 0.345, w * 0.34) *
      (1 + 0.018 * Math.sin(phase * 2) + energy * 0.075);
    ctx.save();
    ctx.translate(w / 2, h * 0.44);
    ctx.scale(r, r);
    const glow = ctx.createRadialGradient(0, 0, 0.6, 0, 0, 1.38);
    glow.addColorStop(0, "#5c5cf3a0");
    glow.addColorStop(0.5, "#3c99ff33");
    glow.addColorStop(1, "#5028ed00");
    ctx.fillStyle = glow;
    ctx.fillRect(-1.4, -1.4, 2.8, 2.8);
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, Math.PI * 2);
    ctx.save();
    ctx.clip();
    const glass = ctx.createRadialGradient(-0.25, -0.31, 0.1, 0, 0, 1.04);
    glass.addColorStop(0, "#3733be");
    glass.addColorStop(0.6, "#10136e");
    glass.addColorStop(0.92, "#2f71de");
    glass.addColorStop(1, "#a8faff");
    ctx.fillStyle = glass;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.globalCompositeOperation = "lighter";
    for (let i = 0; i < 5; i++) {
      ctx.save();
      ctx.rotate(phase * (i % 2 ? -0.36 : 0.28) + i * 1.13);
      const gradient = ctx.createLinearGradient(0, -0.8, 0, 0.8);
      gradient.addColorStop(0, "#39ddff00");
      gradient.addColorStop(0.28, "#42e7ff71");
      gradient.addColorStop(0.48, "#7256ff08");
      gradient.addColorStop(0.68, "#d855ff91");
      gradient.addColorStop(1, "#8153ff00");
      ctx.fillStyle = gradient;
      ctx.strokeStyle = i % 2 ? "#95faff" : "#fcaaff";
      ctx.lineWidth = 0.008;
      ctx.globalAlpha = 0.36 + light * 0.23;
      ctx.beginPath();
      const points = Math.round(q * 96);
      for (let j = 0; j <= points; j++) {
        const angle = (j * 2 * Math.PI) / points;
        const wave =
          Math.sin(3 * angle + phase * 1.4 + i) * (0.1 + energy * 0.18);
        const radius = 0.83 + wave + 0.06 * Math.cos(5 * angle - phase);
        ctx.lineTo(
          Math.cos(angle) * radius,
          Math.sin(angle) * radius * (0.49 + 0.26 * Math.sin(phase + i)) +
            0.18 * Math.sin(phase + i),
        );
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
    const rim = ctx.createLinearGradient(-1, -1, 1, 1);
    rim.addColorStop(0, "#e8ffff");
    rim.addColorStop(0.35, "#2ed8ff");
    rim.addColorStop(0.7, "#a066ff");
    rim.addColorStop(1, "#fbe3ff");
    ctx.strokeStyle = rim;
    ctx.lineWidth = 0.024;
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 0.46;
    ctx.lineWidth = 0.009;
    ctx.beginPath();
    ctx.ellipse(0, 0, 1.16, 1.06, phase, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    ctx.strokeStyle = "#97e5ff";
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = -20; i <= 20; i++) {
      const peak =
        1 +
        energy *
          10 *
          (1 - Math.abs(i) / 23) *
          (0.45 + 0.55 * Math.cos(i * 0.86 + t * 6) ** 2);
      ctx.moveTo(w / 2 + i * 3.5, h * 0.9 - peak);
      ctx.lineTo(w / 2 + i * 3.5, h * 0.9 + peak);
    }
    ctx.stroke();
  };
}

export function VoiceOrb(props: VoiceState) {
  const [paused, setPaused] = useState(false);
  const reduced = useReducedMotion();
  const signal = voiceSignal(props);
  const draw = useMemo(() => liquid(), []);
  const scene: Scene = (ctx, w, h, t, dt, q) =>
    draw(ctx, w, h, t, dt, q, signal);
  const ref = useCanvas(scene, paused);
  return (
    <div className="voice-visual">
      <canvas ref={ref} aria-hidden="true" />
      <p role="status">
        {signal.status}
        {props.muted && " · Microphone muted"}
      </p>
      {!reduced && (
        <button
          className="icon-button"
          type="button"
          aria-label={paused ? "Play orb animation" : "Pause orb animation"}
          onClick={() => setPaused(!paused)}
        >
          {paused ? (
            <Play size={16} aria-hidden />
          ) : (
            <Pause size={16} aria-hidden />
          )}
        </button>
      )}
    </div>
  );
}
