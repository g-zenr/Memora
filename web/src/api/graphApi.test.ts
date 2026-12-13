import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchGraph } from "./graphApi.js";

const payload = {
  version: "v1",
  nodes: [
    {
      id: "docs/a.md",
      title: "Alpha",
      source: "docs/a.md",
      group: "docs",
      snippet: "hello",
      stale: false,
      ghost: false,
    },
  ],
  edges: [],
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchGraph", () => {
  it("parses a 200 response and returns its ETag", async () => {
    let seenInit: RequestInit | undefined;
    const fetchMock = vi.fn(async (_input: string, init?: RequestInit) => {
      seenInit = init;
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json", etag: '"v1"' },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchGraph({ etag: null, signal: new AbortController().signal });
    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      expect(result.payload.version).toBe("v1");
      expect(result.etag).toBe('"v1"');
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const headers = seenInit?.headers;
    expect(headers).toBeInstanceOf(Headers);
    if (headers instanceof Headers) {
      expect(headers.get("if-none-match")).toBeNull();
    }
  });

  it("sends If-None-Match and maps 304 to not-modified", async () => {
    let seenInit: RequestInit | undefined;
    const fetchMock = vi.fn(async (_input: string, init?: RequestInit) => {
      seenInit = init;
      return new Response(null, { status: 304 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchGraph({
      etag: '"v1"',
      signal: new AbortController().signal,
    });
    expect(result).toEqual({ kind: "not-modified" });
    const headers = seenInit?.headers;
    if (headers instanceof Headers) {
      expect(headers.get("if-none-match")).toBe('"v1"');
    } else {
      throw new Error("expected fetch init with Headers");
    }
  });

  it("throws on a non-304 error status", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("boom", { status: 500 })),
    );
    await expect(fetchGraph({ etag: null, signal: new AbortController().signal })).rejects.toThrow(
      /500/,
    );
  });

  it("throws when the payload shape is wrong", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ version: "v", nodes: "no", edges: [] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      ),
    );
    await expect(fetchGraph({ etag: null, signal: new AbortController().signal })).rejects.toThrow(
      /Invalid graph payload/,
    );
  });
});
