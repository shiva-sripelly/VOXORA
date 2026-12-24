import { useMemo } from "react";
import { randomSource, useCanvas, type Scene } from "./motion";

const tau = 2 * Math.PI;
const colors = ["#45eeff", "#478dff", "#7658ff", "#c16aff", "#f582ff"];
function createVortex() {
  const random = randomSource(642);
  const dust = Array.from({ length: 2400 }, (_, i) => ({
    angle: random() * tau,
    offset: (random() + random() + random() - 1.5) * 0.19,
    depth: random() * 2 - 1,
    size: random() ** 4 * 1.7 + 0.45,
    layer: i % 3,
  }));
  let amplitude = 0.65;
  return {
    draw(
      ctx: CanvasRenderingContext2D,
      w: number,
      h: number,
      t: number,
      dt: number,
      q: number,
      x: number,
      y: number,
      level: number,
    ) {
      const r = Math.min(w, h) * 0.339;
      const scale = r / 160;
      amplitude += (level - amplitude) * (dt ? 1 - Math.exp(-dt * 4) : 1);
      ctx.save();
      ctx.translate(w / 2, h / 2);
      ctx.rotate(-0.23 + x * 0.07);
      ctx.scale(1, 0.93 + y * 0.055);
      const pulse = 1 + 0.017 * Math.sin(t * 1.6) + amplitude * 0.027;
      const count = Math.floor((w < 400 ? 1050 : dust.length) * q);
      for (let i = 0; i < count; i++) {
        const p = dust[i]!;
        const angle =
          p.angle +
          t * (p.layer === 2 ? -0.22 : 0.31 + p.layer * 0.12) +
          p.offset * 6;
        const z = Math.sin(angle * 2 + t * 0.7) * 0.36 + p.depth * 0.64;
        const perspective = 1 / (1 - z * 0.115);
        const radius =
          r *
          (pulse +
            p.offset +
            (p.layer - 1) * 0.11 +
            Math.sin(angle * 3 + t + p.depth) * 0.045) *
          perspective;
        const cx = Math.cos(angle) * radius + z * x * r * 0.13;
        const cy = Math.sin(angle) * radius + z * y * r * 0.14;
        const size = p.size * scale * perspective * (1 + z * 0.4);
        ctx.fillStyle =
          colors[
            Math.floor(
              (0.5 + 0.499 * Math.cos(angle * 2 + t * 0.42 + p.layer)) * 5,
            )
          ]!;
        ctx.globalAlpha = (0.52 + 0.42 * z) * (1 - Math.abs(p.offset) * 1.9);
        ctx.fillRect(cx, cy, size, size);
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "lighter";
      const ribbon = ctx.createLinearGradient(-r, -r, r, r);
      ribbon.addColorStop(0, "#9360ff");
      ribbon.addColorStop(0.28, "#fd85ff");
      ribbon.addColorStop(0.5, "#46f6ff");
      ribbon.addColorStop(0.78, "#8f66ff");
      ribbon.addColorStop(1, "#fc74fc");
      for (let k = 0; k < 4; k++) {
        ctx.beginPath();
        const samples = Math.ceil(160 * q);
        for (let i = 0; i <= samples; i++) {
          const a = (tau * i) / samples;
          const rad =
            r *
            (pulse -
              0.09 +
              k * 0.054 +
              0.034 * Math.sin(3 * a + t * (k % 2 ? 1 : -1) + k) +
              0.022 * Math.cos(5 * a - t * 0.6));
          const z = Math.sin(2 * a + t * 0.7 + k) * 0.5;
          ctx.lineTo(
            (Math.cos(a) * rad + z * x * r * 0.13) / (1 - z * 0.115),
            (Math.sin(a) * rad + z * y * r * 0.14) / (1 - z * 0.115),
          );
        }
        ctx.closePath();
        ctx.strokeStyle = ribbon;
        ctx.globalAlpha = 0.17;
        ctx.lineWidth = scale * 8;
        ctx.stroke();
        ctx.globalAlpha = k % 2 ? 0.55 : 0.87;
        ctx.lineWidth = scale * (k % 2 ? 1 : 2);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      const line = ctx.createLinearGradient(-r * 1.44, 0, r * 1.44, 0);
      line.addColorStop(0, "#23def600");
      line.addColorStop(0.15, "#30e2ff");
      line.addColorStop(0.46, "#a363ff");
      line.addColorStop(0.65, "#fc9dff");
      line.addColorStop(0.87, "#41dfff");
      line.addColorStop(1, "#43e7ff00");
      ctx.strokeStyle = line;
      ctx.lineWidth = scale * 1.45;
      ctx.beginPath();
      for (let i = -100; i <= 100; i++) {
        const u = i / 100;
        const shape =
          0.12 +
          0.45 * Math.sin(u * 6 - t * 0.85) ** 2 +
          0.38 * Math.cos(10 * u + t * 0.9) ** 4;
        const peak =
          r *
          shape *
          (0.13 + 0.62 * amplitude) *
          (0.48 + 0.52 * Math.sin(i * 1.71 + t * 5) ** 2);
        ctx.moveTo(u * r * 1.46, -peak);
        ctx.lineTo(u * r * 1.46, peak);
      }
      ctx.stroke();
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(-r * 1.46, 0);
      ctx.lineTo(r * 1.46, 0);
      ctx.stroke();
      ctx.restore();
    },
  };
}

export function VoiceSignalVortex({
  paused,
  level,
}: {
  paused: boolean;
  level: number;
}) {
  const vortex = useMemo(() => createVortex(), []);
  const scene: Scene = (ctx, w, h, t, dt, q, x, y) =>
    vortex.draw(ctx, w, h, t, dt, q, x, y, level);
  const ref = useCanvas(scene, paused, true);
  return (
    <div className="vortex" aria-hidden="true">
      <canvas ref={ref} />
    </div>
  );
}
