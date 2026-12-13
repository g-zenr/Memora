import { useEffect, useState } from "react";
import { searchFullText } from "../api/uploadApi.js";
import type { FullTextSearchResult } from "../domain/types.js";

export type FullTextSearchState =
  | { kind: "idle" }
  | { kind: "loading"; query: string }
  | { kind: "ready"; query: string; results: FullTextSearchResult[] }
  | { kind: "error"; query: string; message: string };

const DEBOUNCE_MS = 250;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error while searching";
}

/**
 * Debounced GET /api/search for the current query. Results are keyed by the
 * query they belong to, so a slow earlier response can never overwrite a
 * newer query's results; the previous request is aborted on change.
 */
export function useFullTextSearch({ query }: { query: string }): FullTextSearchState {
  const [state, setState] = useState<FullTextSearchState>({ kind: "idle" });
  const trimmed = query.trim();

  useEffect(() => {
    if (trimmed.length === 0) {
      setState({ kind: "idle" });
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setState({ kind: "loading", query: trimmed });
      void (async (): Promise<void> => {
        try {
          const payload = await searchFullText({ query: trimmed, signal: controller.signal });
          if (controller.signal.aborted) {
            return;
          }
          setState({ kind: "ready", query: trimmed, results: payload.results });
        } catch (error: unknown) {
          if (controller.signal.aborted) {
            return;
          }
          setState({ kind: "error", query: trimmed, message: errorMessage(error) });
        }
      })();
    }, DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [trimmed]);

  return state;
}
