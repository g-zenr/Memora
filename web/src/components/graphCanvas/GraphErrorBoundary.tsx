import { Component } from "react";
import type { ReactNode } from "react";

export type GraphErrorBoundaryProps = {
  children: ReactNode;
  fallback: ReactNode;
};

type GraphErrorBoundaryState = {
  error: unknown;
};

/**
 * Catches renderer failures (e.g. WebGL unavailable, fix c) so a canvas
 * crash cannot blank the whole app: controls/search live outside the
 * boundary and keep working, and the fallback is rendered instead.
 * Remount by changing the parent `key` to retry with fresh state.
 */
export class GraphErrorBoundary extends Component<
  GraphErrorBoundaryProps,
  GraphErrorBoundaryState
> {
  override state: GraphErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): GraphErrorBoundaryState {
    return { error };
  }

  override render(): ReactNode {
    if (this.state.error !== null) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}
