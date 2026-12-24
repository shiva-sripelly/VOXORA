import { render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Reveal, useCanvas } from "@/components/visual/motion";
import {
  VoiceOrb,
  voiceSignal,
  normalizeLevel,
} from "@/components/visual/VoiceOrb";

const idle = {
  muted: false,
  blocked: false,
  error: false,
  disconnected: false,
  mic: 0,
  agent: 0,
};
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps the status and content accessible without a drawing surface or observer", () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  render(
    <>
      <VoiceOrb {...idle} stage="Connected" blocked />
      <Reveal>Product details</Reveal>
    </>,
  );
  expect(screen.getByRole("status")).toHaveTextContent("Playback blocked");
  expect(screen.getByText("Product details")).toBeVisible();
  expect(document.querySelector("canvas")).not.toHaveAttribute("data-ready");
});
it("uses only the relevant input and bounds invalid levels", () => {
  expect(normalizeLevel(NaN)).toBe(0);
  expect(normalizeLevel(0.01)).toBe(0);
  expect(normalizeLevel(5)).toBe(1);
  expect(
    voiceSignal({ ...idle, stage: "Listening", mic: 0.2 }).level,
  ).toBeGreaterThan(0);
  expect(
    voiceSignal({ ...idle, stage: "Listening", mic: 0.2, muted: true }).level,
  ).toBe(0);
  expect(voiceSignal({ ...idle, stage: "Speaking", agent: 0.8 }).level).toBe(1);
  expect(voiceSignal({ ...idle, stage: "Thinking", agent: 0.8 }).status).toBe(
    "Processing",
  );
  expect(voiceSignal({ ...idle, disconnected: true }).status).toBe(
    "Disconnected",
  );
  expect(voiceSignal({ ...idle, error: true }).status).toBe("Voice error");
});

it.each([false, true])(
  "manages canvas lifetime with reduced motion %s",
  (reduced) => {
    const media = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockReturnValue({
      ...media,
      matches: reduced,
    });
    const draw = vi.fn();
    function Scene() {
      const ref = useCanvas(draw, false, true);
      return <canvas ref={ref} />;
    }
    let callback: FrameRequestCallback | undefined;
    const stop = vi.fn();
    vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
      callback = fn;
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {
      callback = undefined;
      stop();
    });
    let intersect!: (entries: { isIntersecting: boolean }[]) => void;
    let resize!: () => void;
    const disconnect = vi.fn();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(fn: typeof intersect) {
          intersect = fn;
        }
        observe() {}
        disconnect = disconnect;
      },
    );
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(fn: typeof resize) {
          resize = fn;
        }
        observe() {}
        disconnect = disconnect;
      },
    );
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      setTransform: vi.fn(),
      clearRect: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(
      HTMLCanvasElement.prototype,
      "getBoundingClientRect",
    ).mockReturnValue(new DOMRect(0, 0, 300, 150));
    let hidden = false;
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    const { container, unmount } = render(<Scene />);
    const remove = vi.spyOn(container, "removeEventListener");
    function tick(time: number) {
      const fn = callback;
      callback = undefined;
      fn!(time);
    }
    intersect([{ isIntersecting: true }]);
    tick(1);
    expect(draw).toHaveBeenCalledTimes(1);
    expect(!!callback).toBe(!reduced);
    resize();
    tick(2);
    intersect([{ isIntersecting: false }]);
    expect(callback).toBeUndefined();
    intersect([{ isIntersecting: true }]);
    hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(callback).toBeUndefined();
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    tick(5000);
    expect(draw.mock.lastCall?.[4]).toBe(0);
    if (!reduced) {
      for (let i = 1; i <= 40; i++) tick(5000 + i * 30);
      expect(draw.mock.lastCall?.[5]).toBeLessThan(1);
    }
    unmount();
    expect(callback).toBeUndefined();
    expect(disconnect).toHaveBeenCalledTimes(2);
    expect(remove).toHaveBeenCalledWith("pointermove", expect.any(Function));
    expect(stop).toHaveBeenCalled();
  },
);
