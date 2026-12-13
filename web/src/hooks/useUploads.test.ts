import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useUploads } from "./useUploads.js";

const ID = "a".repeat(32);
const SHA = "b".repeat(64);

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function previewFor(filename: string, duplicate = false) {
  return {
    token: `tok-${filename}`,
    filename,
    size: 5,
    sha256: SHA,
    section_count: 2,
    duplicate,
    duplicate_id: duplicate ? ID : null,
    preview_lines: [`preview of ${filename}`],
  };
}

const savedEntry = {
  id: ID,
  filename: "notes.md",
  size: 5,
  sha256: SHA,
  created_at: "2026-12-13T10:20:30Z",
  section_count: 2,
};

function routeFetch(previewImpl: (filename: string) => Promise<Response>) {
  const listCalls = { count: 0 };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/uploads/preview") {
        const headers = init?.headers;
        const raw = headers instanceof Headers ? (headers.get("x-memora-filename") ?? "") : "";
        return previewImpl(decodeURIComponent(raw));
      }
      if (url.includes("/save")) {
        if (url.includes("tok-bad")) {
          return json({ error: "token expired" }, 404);
        }
        return json({ ...savedEntry, duplicate: url.includes("tok-dupe") ? true : false }, 201);
      }
      if (url === "/api/uploads" && init?.method === "DELETE") {
        return json({ error: "unknown upload id" }, 404);
      }
      if (url.startsWith(`/api/uploads/${ID}`)) {
        return json({ error: "unknown upload id" }, 404);
      }
      if (url === "/api/uploads") {
        listCalls.count += 1;
        return json({ uploads: [savedEntry] });
      }
      return json({ error: "not found" }, 404);
    }),
  );
  return listCalls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useUploads", () => {
  it("previews files per-file: ready, duplicate and failed stay separate", async () => {
    routeFetch(async (filename) => {
      if (filename === "bad.png") {
        return json({ error: "unsupported file type: .png" }, 415);
      }
      return json(previewFor(filename, filename === "dupe.md"));
    });
    const onSaved = vi.fn();
    const { result } = renderHook(() => useUploads({ active: false, onSaved }));
    act(() => {
      result.current.addFiles([
        new File(["x"], "notes.md"),
        new File(["x"], "dupe.md"),
        new File(["x"], "bad.png"),
      ]);
    });
    await waitFor(() => {
      expect(result.current.items).toHaveLength(3);
      expect(result.current.items.every((item) => item.kind !== "previewing")).toBe(true);
    });
    const [ready, dupe, failed] = result.current.items;
    expect(ready?.kind).toBe("ready");
    if (ready?.kind === "ready") {
      expect(ready.preview.filename).toBe("notes.md");
      expect(ready.preview.duplicate).toBe(false);
    }
    expect(dupe?.kind).toBe("ready");
    if (dupe?.kind === "ready") {
      expect(dupe.preview.duplicate).toBe(true);
      expect(dupe.preview.duplicate_id).toBe(ID);
    }
    expect(failed?.kind).toBe("failed");
    if (failed?.kind === "failed") {
      expect(failed.message).toContain("unsupported file type");
    }
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("saving a ready item removes it, reloads the list and calls onSaved", async () => {
    const listCalls = routeFetch(async (filename) => json(previewFor(filename)));
    const onSaved = vi.fn();
    const { result } = renderHook(() => useUploads({ active: false, onSaved }));
    act(() => {
      result.current.addFiles([new File(["x"], "notes.md")]);
    });
    await waitFor(() => {
      expect(result.current.items[0]?.kind).toBe("ready");
    });
    const clientId = result.current.items[0]?.clientId ?? "";
    act(() => {
      result.current.saveItem(clientId);
    });
    await waitFor(() => {
      expect(result.current.items).toHaveLength(0);
    });
    expect(result.current.statusMessage).toContain("Saved notes.md");
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(listCalls.count).toBeGreaterThanOrEqual(1);
    await waitFor(() => {
      expect(result.current.saved.kind).toBe("ready");
    });
  });

  it("saveAll keeps a failed file with a per-item error and saves the rest", async () => {
    routeFetch(async (filename) => json(previewFor(filename)));
    // Rename the bad one so its token is tok-bad.md -> save 404s.
    const onSaved = vi.fn();
    const { result } = renderHook(() => useUploads({ active: false, onSaved }));
    act(() => {
      result.current.addFiles([new File(["x"], "good.md"), new File(["x"], "bad.md")]);
    });
    await waitFor(() => {
      expect(result.current.items.every((item) => item.kind === "ready")).toBe(true);
    });
    act(() => {
      result.current.saveAll();
    });
    await waitFor(() => {
      expect(result.current.items).toHaveLength(1);
    });
    const remaining = result.current.items[0];
    expect(remaining?.kind).toBe("ready");
    if (remaining?.kind === "ready") {
      expect(remaining.filename).toBe("bad.md");
      expect(remaining.saveError).toContain("token expired");
    }
  });

  it("cancelling a previewing file discards its late preview", async () => {
    const holder: { resolve: ((response: Response) => void) | null } = { resolve: null };
    routeFetch(
      () =>
        new Promise<Response>((resolve) => {
          holder.resolve = resolve;
        }),
    );
    const { result } = renderHook(() => useUploads({ active: false, onSaved: vi.fn() }));
    act(() => {
      result.current.addFiles([new File(["x"], "slow.md")]);
    });
    const clientId = result.current.items[0]?.clientId ?? "";
    act(() => {
      result.current.cancelItem(clientId);
    });
    expect(result.current.items).toHaveLength(0);
    // The preview request is issued once the file bytes have been read.
    await waitFor(() => {
      expect(holder.resolve).not.toBeNull();
    });
    if (holder.resolve === null) {
      throw new Error("preview was not requested");
    }
    holder.resolve(json(previewFor("slow.md")));
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.items).toHaveLength(0);
  });

  it("removeUpload surfaces a per-upload error on failure", async () => {
    routeFetch(async (filename) => json(previewFor(filename)));
    const { result } = renderHook(() => useUploads({ active: false, onSaved: vi.fn() }));
    act(() => {
      result.current.removeUpload(ID);
    });
    await waitFor(() => {
      expect(result.current.removeError?.id).toBe(ID);
    });
    expect(result.current.removeError?.message).toContain("unknown upload id");
  });

  it("loads the saved list only while active", async () => {
    const listCalls = routeFetch(async (filename) => json(previewFor(filename)));
    const { result, rerender } = renderHook(
      ({ active }: { active: boolean }) => useUploads({ active, onSaved: vi.fn() }),
      { initialProps: { active: false } },
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(listCalls.count).toBe(0);
    rerender({ active: true });
    await waitFor(() => {
      expect(result.current.saved.kind).toBe("ready");
    });
    expect(listCalls.count).toBeGreaterThanOrEqual(1);
  });
});
