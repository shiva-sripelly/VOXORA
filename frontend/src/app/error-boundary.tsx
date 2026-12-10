import { Component } from "react";
import type { ReactNode } from "react";
import { ErrorState } from "@/components/common/states";

export class ErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? (
      <main>
        <ErrorState onRetry={() => window.location.reload()} />
      </main>
    ) : (
      this.props.children
    );
  }
}
