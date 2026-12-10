import { AlertCircle, ArrowLeft, Check, Inbox } from "lucide-react";
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { Button, Card, Spinner } from "@/components/ui/fields";
import { normalizeApiError } from "@/services/api/errors";
import { usePopup } from "@/components/ui/popups";
import { BackButton, useWorkspaceBack } from "@/routes/workspace-navigation";

export function PortalHeading({
  title,
  summary,
  children,
  onBack,
}: {
  title: string;
  summary?: string;
  children?: ReactNode;
  onBack?: () => void;
}) {
  useEffect(() => {
    document.title = `${title} | VOXORA`;
    return () => {
      document.title = "VOXORA";
    };
  }, [title]);
  return (
    <header className="portal-heading">
      <div>
        <BackButton onBack={onBack} />
        <h1>{title}</h1>
        {summary && <p>{summary}</p>}
      </div>
      {children}
    </header>
  );
}

export function Panel({
  title,
  summary,
  children,
}: {
  title: string;
  summary?: string;
  children: ReactNode;
}) {
  return (
    <Card className="portal-panel">
      <header>
        <h2>{title}</h2>
        {summary && <p className="muted">{summary}</p>}
      </header>
      {children}
    </Card>
  );
}

export function PortalField({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <label className="portal-field">
      <span>{label}</span>
      {children}
    </label>
  );
}

export function Empty({ label, detail }: { label: string; detail?: string }) {
  return (
    <div className="portal-empty">
      <Inbox size={21} aria-hidden />
      <strong>{label}</strong>
      {detail && <p>{detail}</p>}
    </div>
  );
}

type QueryState = {
  isPending: boolean;
  isError: boolean;
  refetch: () => Promise<unknown>;
};
export function Load({
  queries,
  children,
}: {
  queries: QueryState[];
  children: ReactNode;
}) {
  if (queries.some((query) => query.isPending))
    return (
      <div className="portal-feedback" role="status">
        <Spinner /> Loading business data…
      </div>
    );
  if (queries.some((query) => query.isError))
    return (
      <div className="portal-feedback portal-feedback--error" role="alert">
        <AlertCircle size={17} aria-hidden /> Business data could not be loaded.
        <Button
          variant="secondary"
          onClick={() => {
            void Promise.all(
              queries
                .filter((query) => query.isError)
                .map((query) => query.refetch()),
            );
          }}
        >
          Retry
        </Button>
      </div>
    );
  return children;
}

export function Feedback({
  error,
  success,
  saved = false,
  inline = false,
  onBack,
}: {
  error?: unknown;
  success?: string;
  saved?: boolean;
  inline?: boolean;
  onBack?: () => void;
}) {
  const show = usePopup();
  const { back, available } = useWorkspaceBack();
  const seen = useRef<unknown>(undefined);
  useEffect(() => {
    if (inline) return;
    const key = error ?? success;
    if (key === seen.current) return;
    seen.current = key;
    if (error) {
      const issue = normalizeApiError(error);
      if (issue.code === "cancelled") return;
      show({
        tone: "error",
        title: saved
          ? "Unable to save changes"
          : "Action could not be completed",
        description: issue.message,
        primary: { label: "Close" },
      });
    } else if (success) {
      show({
        tone: "success",
        title: saved ? "Changes saved!" : success,
        description: saved ? success : "The operation completed successfully.",
        primary: { label: "Done" },
        secondary:
          saved && (available || onBack)
            ? {
                label: "Back",
                icon: <ArrowLeft size={16} aria-hidden />,
                run: onBack ?? back,
              }
            : undefined,
      });
    }
  }, [available, back, error, inline, onBack, saved, show, success]);
  if (!inline) return null;
  if (error)
    return (
      <div className="portal-feedback portal-feedback--error" role="alert">
        <AlertCircle size={17} aria-hidden /> {normalizeApiError(error).message}
      </div>
    );
  if (success)
    return (
      <div className="portal-feedback portal-feedback--success" role="status">
        <Check size={17} aria-hidden /> {success}
      </div>
    );
  return null;
}

export function Table({
  label,
  columns,
  rows,
}: {
  label: string;
  columns: string[];
  rows: { key: number; cells: ReactNode[] }[];
}) {
  return (
    <div
      className="portal-table-wrap"
      tabIndex={0}
      role="region"
      aria-label={label}
    >
      <table className="portal-table">
        <thead>
          <tr>
            {columns.map((column) => (
              <th scope="col" key={column}>
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              {row.cells.map((cell, index) => (
                <td key={index}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function toDate(value: string) {
  return new Date(/(?:Z|[+-]\d\d:\d\d)$/.test(value) ? value : value + "Z");
}

export function businessDay(timezone: string, date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const part = (kind: string) =>
    parts.find((item) => item.type === kind)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function businessTime(
  value: string,
  timezone: string,
  timeOnly = false,
) {
  return new Intl.DateTimeFormat(undefined, {
    timeZone: timezone,
    timeStyle: "short",
    ...(timeOnly ? {} : { dateStyle: "medium" }),
  }).format(toDate(value));
}
