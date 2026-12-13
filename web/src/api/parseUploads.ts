import type {
  DeleteUploadResult,
  FullTextSearchPayload,
  FullTextSearchResult,
  SavedUpload,
  SaveUploadResult,
  UploadPreview,
} from "../domain/types.js";

/**
 * Runtime validation for the upload/search API (docs/UPLOAD.md "Implemented
 * API shapes"): external JSON arrives as `unknown` and is parsed into named
 * domain types here, mirroring parseGraphPayload for GET /api/graph.
 * Uploaded/extracted text is data: parsers only check types, never markup.
 */

const UPLOAD_ID = /^[0-9a-f]{32}$/;
const SHA256 = /^[0-9a-f]{64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(path: string, detail: string): never {
  throw new Error(`Invalid upload payload: ${path} ${detail}`);
}

function requireRecord(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) {
    fail(path, "must be an object");
  }
  return value;
}

function requireString(record: Record<string, unknown>, field: string, path: string): string {
  const value: unknown = record[field];
  if (typeof value !== "string") {
    fail(path, `${field} must be a string`);
  }
  return value;
}

function requireNonEmptyString(
  record: Record<string, unknown>,
  field: string,
  path: string,
): string {
  const value = requireString(record, field, path);
  if (value.length === 0) {
    fail(path, `${field} must not be empty`);
  }
  return value;
}

function requireBoolean(record: Record<string, unknown>, field: string, path: string): boolean {
  const value: unknown = record[field];
  if (typeof value !== "boolean") {
    fail(path, `${field} must be a boolean`);
  }
  return value;
}

function requireNonNegativeInt(
  record: Record<string, unknown>,
  field: string,
  path: string,
): number {
  const value: unknown = record[field];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    fail(path, `${field} must be a non-negative integer`);
  }
  return value;
}

function requireSha256(record: Record<string, unknown>, field: string, path: string): string {
  const value = requireString(record, field, path);
  if (!SHA256.test(value)) {
    fail(path, `${field} must be 64 lowercase hex characters`);
  }
  return value;
}

function requireUploadId(record: Record<string, unknown>, field: string, path: string): string {
  const value = requireString(record, field, path);
  if (!UPLOAD_ID.test(value)) {
    fail(path, `${field} must be a 32-hex server-generated id`);
  }
  return value;
}

/** Every error on the upload/search endpoints: `{"error": "message"}` or null. */
export function parseApiError(value: unknown): string | null {
  if (!isRecord(value)) {
    return null;
  }
  const message: unknown = value["error"];
  return typeof message === "string" && message.length > 0 ? message : null;
}

export function parseUploadPreview(value: unknown): UploadPreview {
  const path = "preview";
  const record = requireRecord(value, path);
  const rawLines: unknown = record["preview_lines"];
  if (!Array.isArray(rawLines) || rawLines.some((line: unknown) => typeof line !== "string")) {
    fail(path, "preview_lines must be an array of strings");
  }
  const duplicateId: unknown = record["duplicate_id"];
  if (duplicateId !== null && (typeof duplicateId !== "string" || !UPLOAD_ID.test(duplicateId))) {
    fail(path, "duplicate_id must be null or a 32-hex upload id");
  }
  return {
    token: requireNonEmptyString(record, "token", path),
    filename: requireString(record, "filename", path),
    size: requireNonNegativeInt(record, "size", path),
    sha256: requireSha256(record, "sha256", path),
    section_count: requireNonNegativeInt(record, "section_count", path),
    duplicate: requireBoolean(record, "duplicate", path),
    duplicate_id: duplicateId,
    preview_lines: [...rawLines],
  };
}

function parseSavedFields(record: Record<string, unknown>, path: string) {
  return {
    id: requireUploadId(record, "id", path),
    filename: requireString(record, "filename", path),
    size: requireNonNegativeInt(record, "size", path),
    sha256: requireSha256(record, "sha256", path),
    section_count: requireNonNegativeInt(record, "section_count", path),
    created_at: requireNonEmptyString(record, "created_at", path),
  };
}

export function parseSaveUploadResult(value: unknown): SaveUploadResult {
  const path = "save";
  const record = requireRecord(value, path);
  return {
    ...parseSavedFields(record, path),
    duplicate: requireBoolean(record, "duplicate", path),
  };
}

export function parseSavedUpload(value: unknown, index: number): SavedUpload {
  const path = `uploads[${index}]`;
  return parseSavedFields(requireRecord(value, path), path);
}

export function parseUploadList(value: unknown): SavedUpload[] {
  const record = requireRecord(value, "uploads-response");
  const raw: unknown = record["uploads"];
  if (!Array.isArray(raw)) {
    fail("uploads-response", "uploads must be an array");
  }
  return raw.map((entry: unknown, index: number) => parseSavedUpload(entry, index));
}

export function parseDeleteUploadResult(value: unknown): DeleteUploadResult {
  const path = "delete";
  const record = requireRecord(value, path);
  const deleted = requireBoolean(record, "deleted", path);
  if (!deleted) {
    fail(path, "deleted must be true");
  }
  return { id: requireUploadId(record, "id", path), deleted };
}

function parseFullTextResult(value: unknown, index: number): FullTextSearchResult {
  const path = `results[${index}]`;
  const record = requireRecord(value, path);
  return {
    id: requireNonEmptyString(record, "id", path),
    title: requireString(record, "title", path),
    source: requireString(record, "source", path),
    excerpt: requireString(record, "excerpt", path),
    match_count: requireNonNegativeInt(record, "match_count", path),
  };
}

export function parseFullTextSearch(value: unknown): FullTextSearchPayload {
  const record = requireRecord(value, "search-response");
  const raw: unknown = record["results"];
  if (!Array.isArray(raw)) {
    fail("search-response", "results must be an array");
  }
  return {
    q: requireString(record, "q", "search-response"),
    results: raw.map((entry: unknown, index: number) => parseFullTextResult(entry, index)),
  };
}
