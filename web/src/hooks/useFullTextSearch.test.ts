import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useFullTextSearch } from "./useFullTextSearch.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubSearch(results: unknown[], status = 200, error?: string) {
  const fetchMock = vi.fn(async (input: string) => {
    void input;
    return new Response(
      JSON.stringify(status === 200 ? { q: "q", results } : { error: error ?? "failed" }),
      { status, headers: { "content-type": "application/json" } },
    );
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("useFullTextSearch", () => {
  it("stays idle and never fetches for an empty query", async () => {
    const fetchMock = stubSearch([]);
    const { result } = renderHook(() => useFullTextSearch({ query: "   " }));
    expect(result.current.kind).toBe("idle");
    await waitFor(() => {
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it("fetches and returns results for a query", async () => {
    const results = [
      {
        id: "notes/deep.md",
        title: "Deep",
        source: "notes/deep.md",
        excerpt: "…deepterm here…",
        match_count: 1,
      },
    ];
    const fetchMock = stubSearch(results);
    const { result } = renderHook(() => useFullTextSearch({ query: "deepterm" }));
    await waitFor(() => {
      expect(result.current.kind).toBe("ready");
    });
    if (result.current.kind === "ready") {
      expect(result.current.query).toBe("deepterm");
      expect(result.current.results).toEqual(results);
    }
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/api/search?q=deepterm");
  });

  it("reports an error state instead of throwing", async () => {
    stubSearch([], 500, "search exploded");
    const { result } = renderHook(() => useFullTextSearch({ query: "boom" }));
    await waitFor(() => {
      expect(result.current.kind).toBe("error");
    });
    if (result.current.kind === "error") {
      expect(result.current.message).toContain("search exploded");
    }
  });
});
