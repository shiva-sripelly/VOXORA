import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { FormEvent, ReactNode } from "react";
import {
  UNSAFE_DataRouterContext,
  useBeforeUnload,
  useBlocker,
  useLocation,
  useNavigate,
  useNavigationType,
} from "react-router";
import { ArrowLeft, Save } from "lucide-react";
import { ActionPopup } from "@/components/ui/popups";
import { Button } from "@/components/ui/fields";
import { useSession } from "@/features/session/use-session";
import { safeReturnPath } from "./return-path";

const tenantRoutes = new Set([
  "/app",
  ...[
    "onboarding",
    "appointments",
    "studio",
    "calls",
    "analytics",
    "integrations",
    "customers",
    "leads",
    "escalations",
    "services",
    "staff",
    "hours",
    "knowledge",
    "settings",
  ].map((route) => "/app/" + route),
]);
const adminRoutes = new Set(["/admin", "/admin/businesses", "/admin/audit"]);

function fallback(path: string) {
  if (/^\/app\/calls\/[^/]+$/.test(path)) return "/app/calls";
  if (path === "/app/hours") return "/app/settings";
  if (tenantRoutes.has(path) && path !== "/app") return "/app";
  if (adminRoutes.has(path) && path !== "/admin") return "/admin";
}

const NavigationContext = createContext<{
  available: boolean;
  back: () => void;
  track: (key: symbol, dirty: boolean) => void;
}>({
  available: false,
  back: () => {},
  track: () => {},
});

function Discard({ keep, leave }: { keep: () => void; leave: () => void }) {
  return (
    <ActionPopup
      close={() => undefined}
      popup={{
        tone: "warning",
        title: "Unsaved changes",
        description:
          "You have unsaved changes. Are you sure you want to leave this page?",
        secondary: { label: "Continue editing", run: keep },
        primary: { label: "Discard changes", destructive: true, run: leave },
        dismiss: keep,
      }}
    />
  );
}

function RouterBlocker({ dirty }: { dirty: boolean }) {
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty &&
      currentLocation.pathname !== nextLocation.pathname &&
      nextLocation.pathname !== "/login" &&
      nextLocation.pathname !== "/unauthorized",
  );
  return blocker.state === "blocked" ? (
    <Discard keep={blocker.reset} leave={blocker.proceed} />
  ) : null;
}

export function WorkspaceNavigation({ children }: { children: ReactNode }) {
  const location = useLocation();
  const action = useNavigationType();
  const navigate = useNavigate();
  const dataRouter = useContext(UNSAFE_DataRouterContext);
  const { snapshot } = useSession();
  const owner =
    snapshot.status === "authenticated" && snapshot.identity.role === "owner";
  const memory = useRef<{
    previous?: typeof location;
    generation?: number;
    from: Set<string>;
  }>({ from: new Set() });
  const edits = useRef(new Set<symbol>());
  const [dirty, setDirty] = useState(false);
  const [deferred, setDeferred] = useState<() => void>();
  const track = useCallback((key: symbol, value: boolean) => {
    if (value) edits.current.add(key);
    else edits.current.delete(key);
    setDirty(edits.current.size > 0);
  }, []);
  const path = location.pathname.replace(/\/$/, "") || "/";
  const parent = fallback(path);
  const sameScope = (target: string) =>
    (path.startsWith("/admin") && adminRoutes.has(target)) ||
    (path.startsWith("/app") &&
      (tenantRoutes.has(target) || /^\/app\/calls\/\d+$/.test(target)) &&
      (target !== "/app/onboarding" || owner));
  useLayoutEffect(() => {
    const history = memory.current;
    if (history.generation !== snapshot.generation) {
      history.from.clear();
      history.previous = undefined;
      history.generation = snapshot.generation;
    }
    const previous = history.previous;
    if (
      action === "PUSH" &&
      previous &&
      previous.key !== location.key &&
      safeReturnPath(previous.pathname) &&
      sameScope(previous.pathname.replace(/\/$/, ""))
    )
      history.from.add(location.key);
    else if (action === "REPLACE" && previous && history.from.has(previous.key))
      history.from.add(location.key);
    history.previous = location;
  });
  useBeforeUnload(
    useCallback((event) => {
      if (edits.current.size) {
        event.preventDefault();
        event.returnValue = "";
      }
    }, []),
  );
  const back = () => {
    if (!parent) return;
    const leave = () => {
      if (memory.current.from.has(location.key)) void navigate(-1);
      else void navigate(parent, { replace: true });
    };
    if (!dataRouter && edits.current.size) setDeferred(() => leave);
    else leave();
  };
  useEffect(() => {
    if (dataRouter || !dirty) return;
    const intercept = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const link =
        event.target instanceof Element
          ? event.target.closest("a[href]")
          : null;
      if (
        !(link instanceof HTMLAnchorElement) ||
        link.target ||
        !["/app", "/admin"].some(
          (scope) =>
            link.pathname === scope || link.pathname.startsWith(scope + "/"),
        ) ||
        link.origin !== window.location.origin ||
        link.pathname === location.pathname
      )
        return;
      event.preventDefault();
      const to = link.pathname + link.search + link.hash;
      setDeferred(() => () => {
        void navigate(to);
      });
    };
    document.addEventListener("click", intercept, true);
    return () => document.removeEventListener("click", intercept, true);
  }, [dataRouter, dirty, location.pathname, navigate]);
  return (
    <NavigationContext.Provider
      value={{ available: Boolean(parent), back, track }}
    >
      {children}
      {dataRouter ? (
        <RouterBlocker dirty={dirty} />
      ) : (
        deferred && (
          <Discard
            keep={() => setDeferred(undefined)}
            leave={() => {
              setDeferred(undefined);
              deferred();
            }}
          />
        )
      )}
    </NavigationContext.Provider>
  );
}

export const useWorkspaceBack = () => useContext(NavigationContext);

export function useUnsavedChanges(dirty: boolean) {
  const { track } = useWorkspaceBack();
  const key = useRef(Symbol());
  useLayoutEffect(() => {
    const identity = key.current;
    track(identity, dirty);
    return () => track(identity, false);
  }, [track, dirty]);
}

export function useFormDraft() {
  const [dirty, setDirty] = useState(false);
  const initial = useRef("");
  const attach = useCallback((form: HTMLFormElement | null) => {
    if (form) initial.current = JSON.stringify([...new FormData(form)]);
  }, []);
  useUnsavedChanges(dirty);
  return {
    dirty,
    props: {
      ref: attach,
      onChange: (event: FormEvent<HTMLFormElement>) =>
        setDirty(
          JSON.stringify([...new FormData(event.currentTarget)]) !==
            initial.current,
        ),
      onReset: () => setDirty(false),
    },
  };
}

export function BackButton({ onBack }: { onBack?: () => void } = {}) {
  const { available, back } = useWorkspaceBack();
  if (!available && !onBack) return null;
  return (
    <Button
      variant="secondary"
      className="workspace-back"
      onClick={onBack ?? back}
    >
      <ArrowLeft size={16} aria-hidden /> Back
    </Button>
  );
}

export function FormActions({
  dirty = true,
  busy,
  label = "Save changes",
  sticky,
  onBack,
}: {
  dirty?: boolean;
  busy?: boolean;
  label?: string;
  sticky?: boolean;
  onBack?: () => void;
}) {
  return (
    <div className={`form-actions${sticky ? " form-actions--sticky" : ""}`}>
      <BackButton onBack={onBack} />
      <Button type="submit" loading={busy} disabled={!dirty}>
        <Save size={16} aria-hidden /> {label}
      </Button>
    </div>
  );
}
