import { act, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ActionPopup } from "@/components/ui/popups";

it("redirects once after exactly three seconds and cancels a dismissed countdown", () => {
  vi.useFakeTimers();
  try {
    const run = vi.fn();
    const close = vi.fn();
    const renderPopup = () =>
      render(
        <ActionPopup
          close={close}
          popup={{
            tone: "success",
            title: "Login successful!",
            description: "Welcome back.",
            countdown: 3,
            primary: { label: "Go to dashboard", run },
          }}
        />,
      );
    const view = renderPopup();
    expect(screen.getByText(/Redirecting in 3 seconds/)).toBeVisible();
    act(() => vi.advanceTimersByTime(2999));
    expect(run).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(run).toHaveBeenCalledOnce();
    act(() => vi.advanceTimersByTime(4000));
    expect(run).toHaveBeenCalledOnce();
    view.unmount();
    renderPopup().unmount();
    act(() => vi.advanceTimersByTime(4000));
    expect(run).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
