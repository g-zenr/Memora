import type { GraphPayload } from "../domain/types.js";
import { parseGraphPayload } from "./parseGraphPayload.js";

export type GraphFetchResult =
  { kind: "ok"; payload: GraphPayload; etag: string | null } | { kind: "not-modified" };

/**
 * Fetch GET /api/graph, honouring the server ETag: a matching
 * If-None-Match returns 304, which the caller treats as "unchanged".
 */
export async function fetchGraph({
  etag,
  signal,
}: {
  etag: string | null;
  signal: AbortSignal;
}): Promise<GraphFetchResult> {
  const headers = new Headers();
  if (etag !== null && etag.length > 0) {
    headers.set("If-None-Match", etag);
  }
  const response: Response = await fetch("/api/graph", {
    headers,
    signal,
    credentials: "same-origin",
  });
  if (response.status === 304) {
    return { kind: "not-modified" };
  }
  if (!response.ok) {
    throw new Error(`Graph request failed (${response.status})`);
  }
  const raw: unknown = await response.json();
  return {
    kind: "ok",
    payload: parseGraphPayload(raw),
    etag: response.headers.get("etag"),
  };
}
