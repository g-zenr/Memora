import { describe, expect, it } from "vitest";
import {
  parseApiError,
  parseDeleteUploadResult,
  parseFullTextSearch,
  parseSaveUploadResult,
  parseUploadList,
  parseUploadPreview,
} from "./parseUploads.js";

const ID = "a".repeat(32);
const SHA = "b".repeat(64);

const preview = {
  token: "tok-1",
  filename: "notes.md",
  size: 1234,
  sha256: SHA,
  section_count: 3,
  duplicate: false,
  duplicate_id: null,
  preview_lines: ["# Top title", "intro made up text here"],
};

describe("parseUploadPreview", () => {
  it("parses a valid preview", () => {
    expect(parseUploadPreview(preview)).toEqual(preview);
  });

  it("accepts a duplicate id", () => {
    const parsed = parseUploadPreview({ ...preview, duplicate: true, duplicate_id: ID });
    expect(parsed.duplicate).toBe(true);
    expect(parsed.duplicate_id).toBe(ID);
  });

  it.each([
    ["bad sha256", { ...preview, sha256: "xyz" }],
    ["negative size", { ...preview, size: -1 }],
    ["fractional size", { ...preview, size: 1.5 }],
    ["missing token", { ...preview, token: "" }],
    ["non-boolean duplicate", { ...preview, duplicate: "yes" }],
    ["bad duplicate_id", { ...preview, duplicate_id: "nope" }],
    ["non-string preview line", { ...preview, preview_lines: ["ok", 3] }],
    ["preview_lines not array", { ...preview, preview_lines: "no" }],
    ["null", null],
    ["array", []],
  ])("rejects %s", (_label, value) => {
    expect(() => parseUploadPreview(value)).toThrow(/Invalid upload payload/);
  });
});

describe("parseSaveUploadResult / parseUploadList / parseDeleteUploadResult", () => {
  const saved = {
    id: ID,
    filename: "notes.md",
    size: 10,
    sha256: SHA,
    section_count: 2,
    created_at: "2026-12-13T10:20:30.123456Z",
  };

  it("parses a stored (201) and a duplicate (200) save", () => {
    expect(parseSaveUploadResult({ ...saved, duplicate: false })).toEqual({
      ...saved,
      duplicate: false,
    });
    expect(parseSaveUploadResult({ ...saved, duplicate: true }).duplicate).toBe(true);
  });

  it("rejects a malformed save id", () => {
    expect(() => parseSaveUploadResult({ ...saved, id: "short", duplicate: false })).toThrow(
      /32-hex/,
    );
  });

  it("parses the uploads list and rejects a non-array", () => {
    expect(parseUploadList({ uploads: [saved] })).toEqual([saved]);
    expect(parseUploadList({ uploads: [] })).toEqual([]);
    expect(() => parseUploadList({ uploads: {} })).toThrow(/uploads/);
    expect(() => parseUploadList(null)).toThrow(/Invalid upload payload/);
  });

  it("parses delete and requires deleted=true", () => {
    expect(parseDeleteUploadResult({ id: ID, deleted: true })).toEqual({
      id: ID,
      deleted: true,
    });
    expect(() => parseDeleteUploadResult({ id: ID, deleted: false })).toThrow(/deleted/);
  });
});

describe("parseFullTextSearch", () => {
  it("parses results with excerpts and match counts", () => {
    const payload = {
      q: "madeupdeepterm",
      results: [
        {
          id: "notes/deep.md",
          title: "Deep note",
          source: "notes/deep.md",
          excerpt: "…context around the first match…",
          match_count: 2,
        },
      ],
    };
    expect(parseFullTextSearch(payload)).toEqual(payload);
  });

  it.each([
    ["missing q", { results: [] }],
    ["results not array", { q: "x", results: {} }],
    [
      "negative match_count",
      { q: "x", results: [{ id: "a", title: "t", source: "s", excerpt: "e", match_count: -1 }] },
    ],
    [
      "empty id",
      { q: "x", results: [{ id: "", title: "t", source: "s", excerpt: "e", match_count: 0 }] },
    ],
    ["null", null],
  ])("rejects %s", (_label, value) => {
    expect(() => parseFullTextSearch(value)).toThrow(/Invalid upload payload/);
  });
});

describe("parseApiError", () => {
  it("reads the documented error shape and nothing else", () => {
    expect(parseApiError({ error: "file too large" })).toBe("file too large");
    expect(parseApiError({ error: "" })).toBeNull();
    expect(parseApiError({ error: 42 })).toBeNull();
    expect(parseApiError("boom")).toBeNull();
    expect(parseApiError(null)).toBeNull();
  });
});
