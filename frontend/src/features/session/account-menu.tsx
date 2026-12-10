import { useRef, useState } from "react";
import { LogOut, Shield, UserRound } from "lucide-react";
import { Dropdown, DropdownItem } from "@/components/ui/overlays";
import { ActionPopup } from "@/components/ui/popups";
import { normalizeApiError } from "@/services/api/errors";
import { useSession } from "./use-session";

export function LogoutConfirmation({
  everywhere,
  close,
  returnFocus,
}: {
  everywhere?: boolean;
  close: () => void;
  returnFocus?: () => HTMLElement | null;
}) {
  const { session } = useSession();
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function submit() {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setFailed(false);
    try {
      if (everywhere) await session.signOutEverywhere();
      else await session.signOutCurrent();
      close();
    } catch (failure) {
      if (normalizeApiError(failure).code === "cancelled") close();
      else setFailed(true);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  return (
    <ActionPopup
      close={close}
      returnFocus={returnFocus}
      popup={
        failed
          ? {
              tone: "error",
              title: "Could not confirm logout",
              description:
                "VOXORA could not confirm that your session ended. Try signing out again.",
              secondary: { label: "Close" },
              primary: {
                label: "Try again",
                stayOpen: true,
                run: () => void submit(),
              },
              busy,
            }
          : {
              tone: "warning",
              title: everywhere ? "Sign out everywhere?" : "Confirm logout",
              description: everywhere
                ? "This invalidates existing VOXORA sessions on all devices, including this browser."
                : "Are you sure you want to log out of your VOXORA account?",
              icon: everywhere ? <Shield /> : <LogOut />,
              secondary: { label: "Cancel" },
              primary: {
                label: everywhere ? "Sign out everywhere" : "Logout",
                icon: <LogOut size={16} aria-hidden />,
                stayOpen: true,
                run: () => void submit(),
              },
              busy,
            }
      }
    />
  );
}

export function AccountMenu() {
  const trigger = useRef<HTMLButtonElement>(null);
  const [mode, setMode] = useState<"current" | "everywhere">();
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
        <DropdownItem className="menu-item" onSelect={() => setMode("current")}>
          <LogOut size={16} aria-hidden /> Sign out
        </DropdownItem>
        <DropdownItem
          className="menu-item"
          onSelect={() => setMode("everywhere")}
        >
          <Shield size={16} aria-hidden /> Sign out everywhere
        </DropdownItem>
      </Dropdown>
      {mode && (
        <LogoutConfirmation
          everywhere={mode === "everywhere"}
          returnFocus={() => trigger.current}
          close={() => {
            setMode(undefined);
            trigger.current?.focus();
          }}
        />
      )}
    </>
  );
}
