import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

const preference = "(prefers-reduced-motion: reduce)";
export function useReducedMotion() {
  const [reduced, setReduced] = useState(
    () => window.matchMedia(preference).matches,
  );
  useEffect(() => {
    const media = window.matchMedia(preference);
    const update = () => setReduced(media.matches);
    media.addEventListener("change", update);
    update();
    return () => media.removeEventListener("change", update);
  }, []);
  return reduced;
}

// One clock for visible scenes. Static draws and resize work use the same queue.
const pending = new Set<FrameRequestCallback>();
let frame = 0;
function flush(now: number) {
  frame = 0;
  const callbacks = [...pending];
  pending.clear();
  for (const draw of callbacks) draw(now);
}
function schedule(draw: FrameRequestCallback) {
  pending.add(draw);
  if (!frame) frame = requestAnimationFrame(flush);
}
function cancel(draw: FrameRequestCallback) {
  pending.delete(draw);
  if (!pending.size && frame) {
    cancelAnimationFrame(frame);
    frame = 0;
  }
}

export type Scene = (
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  time: number,
  dt: number,
  quality: number,
  x: number,
  y: number,
) => void;
export function useCanvas(
  scene: Scene,
  paused: boolean,
  pointer = false,
  background = false,
) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const paint = useRef(scene);
  const elapsed = useRef(0);
  const reduced = useReducedMotion();
  const still = paused || reduced;
  const refresh = useRef<() => void>(undefined);
  useLayoutEffect(() => {
    paint.current = scene;
    if (still) refresh.current?.();
  }, [scene, still]);
  useEffect(() => {
    const el = canvas.current!;
    let ctx: CanvasRenderingContext2D | null;
    try {
      ctx = el.getContext("2d");
    } catch {
      return;
    }
    if (!ctx) return;
    el.dataset.ready = "true";
    const surface = ctx;
    const host = el.parentElement!;
    const fine = window.matchMedia("(hover: hover) and (pointer: fine)");
    let visible = !window.IntersectionObserver,
      dirty = true,
      last = 0,
      width = 0,
      height = 0,
      x = 0,
      y = 0,
      px = 0,
      py = 0,
      slow = 0,
      quality = 1;
    const tick = (now: number) => {
      if (!visible || document.hidden) return;
      if (dirty) {
        const bounds = el.getBoundingClientRect();
        width = bounds.width;
        height = bounds.height;
        if (!width || !height) return;
        const ratio = Math.min(
          devicePixelRatio || 1,
          background ? 0.75 : width < 600 ? 1.5 : 2,
          Math.sqrt(3000000 / (width * height)),
        );
        el.width = Math.ceil(width * ratio);
        el.height = Math.ceil(height * ratio);
        surface.setTransform(ratio, 0, 0, ratio, 0, 0);
        dirty = false;
      }
      const delta = last ? now - last : 0;
      if (
        delta < (background ? 45 : quality === 0.45 ? 31 : 0) &&
        last &&
        !still
      ) {
        schedule(tick);
        return;
      }
      last = now;
      if (delta > (background ? 65 : 24) && delta < 250) slow++;
      else slow = Math.max(0, slow - 2);
      if (slow >= 16) {
        quality = quality === 1 ? 0.7 : 0.45;
        slow = 0;
      }
      const dt = still ? 0 : Math.min(delta / 1000, 0.1);
      elapsed.current += dt;
      const blend = 1 - Math.exp(-dt * 6);
      x += (px - x) * blend;
      y += (py - y) * blend;
      surface.clearRect(0, 0, width, height);
      try {
        paint.current(
          surface,
          width,
          height,
          elapsed.current,
          dt,
          quality,
          x,
          y,
        );
      } catch {
        // A failed renderer must leave the CSS fallback and session controls usable.
        delete el.dataset.ready;
        el.width = 0;
        observer?.disconnect();
        sizing?.disconnect();
        return;
      }
      if (!still) schedule(tick);
    };
    const sync = () => {
      if (!el.dataset.ready) return;
      last = 0;
      if (visible && !document.hidden) schedule(tick);
      else cancel(tick);
    };
    refresh.current = sync;
    const resize = () => {
      dirty = true;
      sync();
    };
    const observer = window.IntersectionObserver
      ? new IntersectionObserver(([entry]) => {
          visible = !!entry?.isIntersecting;
          sync();
        })
      : undefined;
    const sizing = window.ResizeObserver
      ? new ResizeObserver(resize)
      : undefined;
    observer?.observe(el);
    sizing?.observe(el);
    const move = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || !fine.matches) return;
      const bounds = el.getBoundingClientRect();
      px = ((event.clientX - bounds.left) / bounds.width) * 2 - 1;
      py = ((event.clientY - bounds.top) / bounds.height) * 2 - 1;
    };
    const leave = () => {
      px = py = 0;
    };
    if (pointer && !still) {
      host.addEventListener("pointermove", move);
      host.addEventListener("pointerleave", leave);
    }
    window.addEventListener("resize", resize);
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => {
      refresh.current = undefined;
      delete el.dataset.ready;
      cancel(tick);
      observer?.disconnect();
      sizing?.disconnect();
      host.removeEventListener("pointermove", move);
      host.removeEventListener("pointerleave", leave);
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [still, pointer, background]);
  return canvas;
}

export function Reveal({
  children,
  enabled = true,
}: {
  children: ReactNode;
  enabled?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  useEffect(() => {
    const el = ref.current!;
    if (!enabled || reduced || !window.IntersectionObserver) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {
        el.classList.add("revealed");
        observer.disconnect();
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [enabled, reduced]);
  return <div ref={ref}>{children}</div>;
}

export function randomSource(seed: number) {
  return () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
}
