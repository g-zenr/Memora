import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GraphPayload } from "../domain/types.js";
import { useGraphPolling } from "./useGraphPolling.js";

const payloadV1: GraphPayload = { version: "v1", nodes: [], edges: [] };
const payloadV2: GraphPayload = {
  version: "v2",
  nodes: [
    {
      id: "docs/a.md",
      title: "Alpha",
      source: "docs/a.md",
      group: "docs",
      snippet: "alpha",
      stale: false,
      ghost: false,
    },
  ],
  edges: [],
};

function jsonResponse(payload: GraphPayload, etag: string): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json", etag },
  });
}

type FetchMock = ReturnType<typeof vi.fn<typeof fetch>>;

function stubFetch(
  handler: (call: number, init: RequestInit | undefined) => Promise<Response>,
): FetchMock {
  let call = 0;
  const mock = vi.fn<typeof fetch>(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const index = call;
    call += 1;
    return handler(index, init);
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useGraphPolling", () => {
  it("200 loads, 304 keeps the payload, 500 keeps it too, retry reloads (finding 5)", async () => {
    const seenEtags: Array<string | null> = [];
    const fetchMock = stubFetch(async (call, init) => {
      const headers = new Headers(init?.headers);
      seenEtags.push(headers.get("If-None-Match"));
      if (call === 0) {
        return jsonResponse(payloadV1, '"v1"');
      }
      if (call === 1) {
        return new Response(null, { status: 304 });
      }
      if (call === 2) {
        return new Response("boom", { status: 500 });
      }
      return jsonResponse(payloadV2, '"v2"');
    });

    const { result } = renderHook(() => useGraphPolling());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.state).toEqual({ kind: "ready", payload: payloadV1 });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(seenEtags[1]).toBe('"v1"');
    expect(result.current.state).toEqual({ kind: "ready", payload: payloadV1 });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(result.current.state).toEqual({
      kind: "error",
      message: "Graph request failed (500)",
      payload: payloadV1,
    });

    await act(async () => {
      result.current.refresh();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.state).toEqual({ kind: "ready", payload: payloadV2 });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("refresh during a slow poll aborts it instead of silently no-opping (finding 5)", async () => {
    const signals: Array<AbortSignal | null> = [];
    let resolveFirst: ((response: Response) => void) | undefined;
    stubFetch(async (call, init) => {
      signals.push(init?.signal ?? null);
      if (call === 0) {
        return new Promise<Response>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return jsonResponse(payloadV2, '"v2"');
    });

    const { result } = renderHook(() => useGraphPolling());
    // First poll is still in flight; Retry must abort it and load afresh.
    await act(async () => {
      result.current.refresh();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(signals[0]?.aborted).toBe(true);
    expect(result.current.state).toEqual({ kind: "ready", payload: payloadV2 });

    // The aborted load resolving late must not clobber the fresh payload.
    await act(async () => {
      resolveFirst?.(jsonResponse(payloadV1, '"v1-late"'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.state).toEqual({ kind: "ready", payload: payloadV2 });
  });

  it("reports an error with no payload when the first load fails", async () => {
    stubFetch(async () => new Response("no", { status: 503 }));
    const { result } = renderHook(() => useGraphPolling());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.state).toEqual({
      kind: "error",
      message: "Graph request failed (503)",
      payload: null,
    });
  });
});
