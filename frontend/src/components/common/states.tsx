import type { ReactNode } from "react";
import { Button, Spinner } from "../ui/fields";

export function PageContainer({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={`page-container ${className}`}>{children}</div>;
}

export function LoadingState({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="page-container route-state" role="status">
      <Spinner /> {label}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <section className="route-state">
      <h1>{title}</h1>
      <p className="muted">{description}</p>
      {children}
    </section>
  );
}

export function ErrorState({
  title = "Something went wrong",
  onRetry,
}: {
  title?: string;
  onRetry?: () => void;
}) {
  return (
    <section className="page-container route-state">
      <div role="alert">
        <h1>{title}</h1>
        <p className="muted">Reload this page to try again.</p>
      </div>
      {onRetry && <Button onClick={onRetry}>Reload page</Button>}
    </section>
  );
}
