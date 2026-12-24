import { useMemo } from "react";
import { randomSource, useCanvas, type Scene } from "./motion";

function constellation(): Scene {
  const random = randomSource(19);
  const nodes = Array.from({ length: 70 }, () => ({
    u: random(),
    v: random(),
    depth: random(),
    phase: random() * 6.28,
    x: 0,
    y: 0,
  }));
  return (ctx, w, h, t, _dt, q, px, py) => {
    const count = Math.round((w < 600 ? 26 : w < 950 ? 42 : 68) * q);
    const reach = Math.min(195, Math.sqrt((w * h) / count) * 1.48);
    const cursorX = ((px + 1) * w) / 2,
      cursorY = ((py + 1) * h) / 2;
    const active = px !== 0 || py !== 0;
    const dark = document.documentElement.dataset.theme === "dark";
    const ink = dark ? "#75ddff" : "#817aff";
    const violet = dark ? "#b58aff" : "#a472ff";
    for (let i = 0; i < count; i++) {
      const n = nodes[i]!;
      const drift = 10 + n.depth * 18;
      const x =
        n.u * w + Math.sin(t * 0.29 + n.phase) * drift + px * n.depth * 12;
      const y =
        n.v * h + Math.cos(t * 0.22 + n.phase) * drift + py * n.depth * 12;
      const distance = Math.hypot(x - cursorX, y - cursorY);
      const pull = active ? Math.max(0, 1 - distance / 180) * 0.28 : 0;
      n.x = Math.max(0, Math.min(w, x + (cursorX - x) * pull));
      n.y = Math.max(0, Math.min(h, y + (cursorY - y) * pull));
      ctx.fillStyle = i % 3 ? ink : violet;
      const fade = Math.min(1, 0.35 + n.x / w);
      ctx.globalAlpha = (0.28 + n.depth * 0.41) * fade;
      ctx.beginPath();
      ctx.arc(n.x, n.y, 1 + n.depth * 1.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = i % 3 ? ink : violet;
      ctx.lineWidth = 0.85;
      for (let j = 0; j < i; j++) {
        const b = nodes[j]!;
        const d = Math.hypot(n.x - b.x, n.y - b.y);
        if (d >= reach) continue;
        ctx.globalAlpha = (1 - d / reach) * (0.15 + n.depth * 0.24) * fade;
        ctx.beginPath();
        ctx.moveTo(n.x, n.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      if (pull) {
        ctx.globalAlpha = pull * 1.7;
        ctx.beginPath();
        ctx.moveTo(n.x, n.y);
        ctx.lineTo(cursorX, cursorY);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  };
}
export function NeuralCanvas({ paused }: { paused: boolean }) {
  const ref = useCanvas(
    useMemo(() => constellation(), []),
    paused,
    true,
    true,
  );
  return <canvas ref={ref} className="constellation" aria-hidden="true" />;
}
