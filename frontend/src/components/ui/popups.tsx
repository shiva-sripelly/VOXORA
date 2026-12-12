import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { Timer } from "lucide-react";
import { Button } from "./fields";
import { Dialog } from "./overlays";
import "./popups.css";

type Action = {
  label: string;
  icon?: ReactNode;
  run?: () => void;
  destructive?: boolean;
  stayOpen?: boolean;
};
export type PopupSpec = {
  title: string;
  description: string;
  tone: "success" | "warning" | "error" | "info";
  icon?: ReactNode;
  primary: Action;
  secondary?: Action;
  countdown?: number;
  dismiss?: () => void;
  busy?: boolean;
  error?: string;
};

export function ActionPopup({
  popup,
  close,
  returnFocus,
}: {
  popup: PopupSpec;
  close: () => void;
  returnFocus?: () => HTMLElement | null;
}) {
  const [open, setOpen] = useState(true);
  const [seconds, setSeconds] = useState(popup.countdown);
  const finished = useRef(false);
  const exit = useRef<number>(undefined);
  const secondary = useRef<HTMLButtonElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const callbacks = useRef({ popup, close });
  useEffect(() => {
    callbacks.current = { popup, close };
  }, [popup, close]);
  useEffect(() => () => window.clearTimeout(exit.current), []);
  const finish = useCallback((action?: () => void) => {
    if (finished.current || callbacks.current.popup.busy) return;
    finished.current = true;
    setOpen(false);
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    if (reduced) callbacks.current.close();
    else exit.current = window.setTimeout(() => callbacks.current.close(), 150);
    action?.();
  }, []);
  useEffect(() => {
    if (!popup.countdown) return;
    const deadline = Date.now() + popup.countdown * 1000;
    const tick = () => {
      const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setSeconds(left);
      if (!left) finish(callbacks.current.popup.primary.run);
    };
    const interval = window.setInterval(tick, 200);
    const timeout = window.setTimeout(tick, popup.countdown * 1000);
    return () => {
      window.clearInterval(interval);
      window.clearTimeout(timeout);
    };
  }, [finish, popup.countdown]);
  return (
    <Dialog
      open={open}
      title={popup.title}
      description={popup.description}
      tone={popup.tone}
      icon={popup.icon}
      actions={
        <div
          className={`popup-actions${popup.secondary ? " popup-actions--paired" : ""}`}
        >
          {popup.secondary && (
            <Button
              ref={secondary}
              variant="secondary"
              disabled={popup.busy}
              onClick={() => finish(popup.secondary?.run)}
            >
              {popup.secondary.icon}
              {popup.secondary.label}
            </Button>
          )}
          <Button
            className={
              popup.primary.destructive ? "popup-danger" : "popup-primary"
            }
            loading={popup.busy}
            onClick={() =>
              popup.primary.stayOpen
                ? popup.primary.run?.()
                : finish(popup.primary.run)
            }
          >
            {popup.primary.icon}
            {popup.primary.label}
          </Button>
        </div>
      }
      dismissible={!popup.busy}
      onOpenChange={(open) => {
        if (!open) finish(popup.dismiss);
      }}
      onOpenAutoFocus={(event) => {
        origin.current =
          document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
        if (secondary.current) {
          event.preventDefault();
          secondary.current.focus();
        }
      }}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        (
          returnFocus?.() ??
          (origin.current?.isConnected
            ? origin.current
            : document.getElementById("main-content"))
        )?.focus();
      }}
    >
      {seconds !== undefined && (
        <p
          className="popup-countdown"
          aria-label="Automatically redirects in three seconds"
        >
          <Timer size={15} aria-hidden /> Redirecting in {seconds}{" "}
          {seconds === 1 ? "second" : "seconds"}…
        </p>
      )}
      {popup.error && (
        <p role="alert" className="popup-error">
          {popup.error}
        </p>
      )}
    </Dialog>
  );
}

const PopupContext = createContext<(popup: PopupSpec) => void>(() => undefined);
export const usePopup = () => useContext(PopupContext);

export function PopupProvider({ children }: { children: ReactNode }) {
  const [queue, setQueue] = useState<{ id: number; popup: PopupSpec }[]>([]);
  const nextId = useRef(0);
  const show = useCallback((popup: PopupSpec) => {
    const id = nextId.current++;
    setQueue((current) => [...current, { id, popup }]);
  }, []);
  const close = useCallback(() => setQueue((current) => current.slice(1)), []);
  const current = queue[0];
  return (
    <PopupContext.Provider value={show}>
      {children}
      {current && (
        <ActionPopup key={current.id} popup={current.popup} close={close} />
      )}
    </PopupContext.Provider>
  );
}
