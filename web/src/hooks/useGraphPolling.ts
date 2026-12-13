import { useCallback, useEffect, useRef, useState } from "react";
import { fetchGraph } from "../api/graphApi.js";
import type { GraphPayload } from "../domain/types.js";

export type GraphPollingState =
  | { kind: "loading" }
  | { kind: "ready"; payload: GraphPayload }
  | { kind: "error"; message: string; payload: GraphPayload | null };

export type UseGraphPollingResult = {
  state: GraphPollingState;
  refresh: () => void;
};

const POLL_INTERVAL_MS = 3000;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error while loading the graph";
}

/**
 * Polls GET /api/graph every 3 s with ETag revalidation. A failed poll keeps
 * the last good payload so the graph stays on screen.
 */
export function useGraphPolling(): UseGraphPollingResult {
  const [state, setState] = useState<GraphPollingState>({ kind: "loading" });
  const etagRef = useRef<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);

  const load = useCallback(async (): Promise<void> => {
    // Finding 5: never drop a load because another is in flight (that left
    // StrictMode's remount, and Retry during a slow poll, doing nothing for
    // seconds). Abort the previous request and start a fresh one; the
    // identity-checked `finally` below stops the aborted load from clearing
    // the new load's controller.
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      const result = await fetchGraph({ etag: etagRef.current, signal: controller.signal });
      if (controller.signal.aborted) {
        return;
      }
      if (result.kind === "ok") {
        etagRef.current = result.etag;
        const payload = result.payload;
        setState({ kind: "ready", payload });
      } else {
        setState((previous) => {
          if (previous.kind === "ready") {
            return previous;
          }
          if (previous.kind === "error" && previous.payload !== null) {
            return { kind: "ready", payload: previous.payload };
          }
          return previous;
        });
      }
    } catch (error: unknown) {
      if (controller.signal.aborted) {
        return;
      }
      const message = errorMessage(error);
      setState((previous) => {
        if (previous.kind === "ready") {
          return { kind: "error", message, payload: previous.payload };
        }
        if (previous.kind === "error") {
          return { kind: "error", message, payload: previous.payload };
        }
        return { kind: "error", message, payload: null };
      });
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    }
  }, []);

  useEffect(() => {
    void load();
    const interval = setInterval(() => {
      void load();
    }, POLL_INTERVAL_MS);
    return () => {
      clearInterval(interval);
      controllerRef.current?.abort();
    };
  }, [load]);

  const refresh = useCallback(() => {
    void load();
  }, [load]);

  return { state, refresh };
}
