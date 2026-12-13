import { afterEach, describe, expect, it, vi } from "vitest";
import {
  UploadApiError,
  deleteUpload,
  listUploads,
  previewUpload,
  saveUpload,
  searchFullText,
} from "./uploadApi.js";

const ID = "a".repeat(32);
const SHA = "b".repeat(64);

type SeenCall = { url: string; init: RequestInit | undefined };

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(handler: (call: SeenCall) => Promise<Response>): SeenCall[] {
  const calls: SeenCall[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const call = { url: String(input), init };
      calls.push(call);
      return handler(call);
    }),
  );
  return calls;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("previewUpload", () => {
  it("POSTs raw bytes with the write-safety and filename headers", async () => {
    const calls = stubFetch(async () =>
      jsonResponse({
        token: "tok-1",
        filename: "my notes (final).md",
        size: 5,
        sha256: SHA,
        section_count: 1,
        duplicate: false,
        duplicate_id: null,
        preview_lines: ["hello"],
      }),
    );
    const file = new File(["hello"], "my notes (final).md", { type: "text/markdown" });
    const preview = await previewUpload({ file });
    expect(preview.token).toBe("tok-1");
    const call = calls[0];
    if (call === undefined || call.init === undefined) {
      throw new Error("expected a fetch call");
    }
    expect(call.url).toBe("/api/uploads/preview");
    expect(call.init.method).toBe("POST");
    expect(call.init.body).toBeInstanceOf(ArrayBuffer);
    expect((call.init.body as ArrayBuffer).byteLength).toBe(5);
    const headers = call.init.headers;
    if (!(headers instanceof Headers)) {
      throw new Error("expected Headers");
    }
    expect(headers.get("x-memora-request")).toBe("1");
    expect(headers.get("x-memora-filename")).toBe(encodeURIComponent("my notes (final).md"));
    expect(call.init.credentials).toBe("same-origin");
  });

  it("maps a documented error body to UploadApiError with its message", async () => {
    stubFetch(async () =>
      jsonResponse({ error: "unsupported file type: .png; allowed types are .md" }, 415),
    );
    const file = new File(["x"], "pic.png");
    await expect(previewUpload({ file })).rejects.toMatchObject({
      name: "UploadApiError",
      status: 415,
      message: "unsupported file type: .png; allowed types are .md",
    });
  });

  it("rejects a 200 with the wrong shape", async () => {
    stubFetch(async () => jsonResponse({ nope: true }));
    const file = new File(["x"], "a.md");
    await expect(previewUpload({ file })).rejects.toThrow(/Invalid upload payload/);
  });
});

describe("saveUpload / listUploads / deleteUpload", () => {
  it("save POSTs the token URL with the write header and parses a duplicate 200", async () => {
    const calls = stubFetch(async () =>
      jsonResponse(
        {
          id: ID,
          filename: "notes.md",
          size: 3,
          sha256: SHA,
          section_count: 1,
          created_at: "2026-12-13T10:20:30Z",
          duplicate: true,
        },
        200,
      ),
    );
    const result = await saveUpload({ token: "tok/with slash" });
    expect(result.duplicate).toBe(true);
    const call = calls[0];
    if (call === undefined || call.init === undefined) {
      throw new Error("expected a fetch call");
    }
    expect(call.url).toBe("/api/uploads/tok%2Fwith%20slash/save");
    expect(call.init.method).toBe("POST");
    expect(call.init.headers).toBeInstanceOf(Headers);
  });

  it("list parses the saved uploads", async () => {
    stubFetch(async () =>
      jsonResponse({
        uploads: [
          {
            id: ID,
            filename: "notes.md",
            size: 3,
            sha256: SHA,
            created_at: "2026-12-13T10:20:30Z",
            section_count: 1,
          },
        ],
      }),
    );
    await expect(listUploads()).resolves.toHaveLength(1);
  });

  it("delete sends DELETE with the write header and parses the result", async () => {
    const calls = stubFetch(async () => jsonResponse({ id: ID, deleted: true }));
    await expect(deleteUpload({ id: ID })).resolves.toEqual({ id: ID, deleted: true });
    const call = calls[0];
    if (call === undefined || call.init === undefined) {
      throw new Error("expected a fetch call");
    }
    expect(call.url).toBe(`/api/uploads/${ID}`);
    expect(call.init.method).toBe("DELETE");
    const headers = call.init.headers;
    if (!(headers instanceof Headers)) {
      throw new Error("expected Headers");
    }
    expect(headers.get("x-memora-request")).toBe("1");
  });

  it("delete 404 surfaces the server message", async () => {
    stubFetch(async () => jsonResponse({ error: "unknown upload id" }, 404));
    await expect(deleteUpload({ id: ID })).rejects.toBeInstanceOf(UploadApiError);
    await expect(deleteUpload({ id: ID })).rejects.toThrow("unknown upload id");
  });
});

describe("searchFullText", () => {
  it("GETs with an encoded q and parses results", async () => {
    const calls = stubFetch(async () =>
      jsonResponse({
        q: "deep term",
        results: [
          {
            id: "notes/deep.md",
            title: "Deep",
            source: "notes/deep.md",
            excerpt: "…deep term here…",
            match_count: 1,
          },
        ],
      }),
    );
    const payload = await searchFullText({ query: "deep term" });
    expect(payload.results[0]?.excerpt).toContain("deep term");
    expect(calls[0]?.url).toBe("/api/search?q=deep%20term");
  });
});
