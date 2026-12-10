import { useRef, useState } from "react";
import { LogOut, Shield, UserRound } from "lucide-react";
import { Button } from "@/components/ui/fields";
import { Dialog, Dropdown, DropdownItem } from "@/components/ui/overlays";
import { normalizeApiError } from "@/services/api/errors";
import { useSession } from "./use-session";

export function AccountMenu() {
  const { session } = useSession();
  const trigger = useRef<HTMLButtonElement>(null);
  const submitting = useRef(false);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState("");

  async function signOutCurrent() {
    if (submitting.current) return;
    submitting.current = true;
    setLocalError("");
    try {
      await session.signOutCurrent();
    } catch {
      setLocalError("VOXORA could not confirm sign-out. Try again.");
    } finally {
      submitting.current = false;
    }
  }

  async function revoke() {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      await session.signOutEverywhere();
    } catch (failure) {
      const normalized = normalizeApiError(failure);
      if (normalized.code !== "cancelled") {
        setError(
          "VOXORA could not confirm sign-out everywhere. You can still sign out of this browser.",
        );
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      <Dropdown
        trigger={
          <button
            ref={trigger}
            className="icon-button account-button"
            aria-label="Account menu"
            type="button"
          >
            <UserRound size={18} aria-hidden />
          </button>
        }
      >
        <DropdownItem
          className="menu-item"
          onSelect={() => void signOutCurrent()}
        >
          <LogOut size={16} aria-hidden /> Sign out
        </DropdownItem>
        <DropdownItem
          className="menu-item"
          onSelect={() => {
            setError("");
            setOpen(true);
          }}
        >
          <Shield size={16} aria-hidden /> Sign out everywhere
        </DropdownItem>
      </Dropdown>
      {localError && (
        <p role="alert" className="workspace-error">
          {localError}
        </p>
      )}
      <Dialog
        title="Sign out everywhere?"
        description="This invalidates existing VOXORA sessions on all devices, including this browser."
        open={open}
        onOpenChange={(value) => {
          if (!submitting.current) setOpen(value);
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          trigger.current?.focus();
        }}
      >
        {error && (
          <p className="workspace-error" role="alert">
            {error}
          </p>
        )}
        <div className="logout-actions">
          {error && (
            <Button variant="ghost" onClick={() => void signOutCurrent()}>
              Sign out of this browser
            </Button>
          )}
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => setOpen(false)}
          >
            Cancel
          </Button>
          <Button loading={busy} onClick={() => void revoke()}>
            Sign out everywhere
          </Button>
        </div>
      </Dialog>
    </>
  );
}
