import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { Button, Input, Label } from "@/components/ui/fields";
import { Dialog } from "@/components/ui/overlays";

describe("accessible primitives", () => {
  it("connects labels to controls and exposes disabled loading behavior", () => {
    render(
      <>
        <Label htmlFor="contact">Contact</Label>
        <Input id="contact" />
        <Button loading>Save</Button>
      </>,
    );
    expect(screen.getByRole("textbox", { name: "Contact" })).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Save", busy: true }),
    ).toBeDisabled();
  });

  it("moves focus into a modal and restores it on Escape", async () => {
    const user = userEvent.setup();
    render(
      <Dialog
        trigger={<Button>Open settings</Button>}
        title="Settings"
        description="Configure this page."
      >
        <Input aria-label="Name" />
      </Dialog>,
    );
    const trigger = screen.getByRole("button", { name: "Open settings" });
    await user.click(trigger);
    const dialog = screen.getByRole("dialog", {
      name: "Settings",
      description: "Configure this page.",
    });
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
});
