import type {
  DeleteUploadResult,
  FullTextSearchPayload,
  SavedUpload,
  SaveUploadResult,
  UploadPreview,
} from "../domain/types.js";
import {
  parseApiError,
  parseDeleteUploadResult,
  parseFullTextSearch,
  parseSaveUploadResult,
  parseUploadList,
  parseUploadPreview,
} from "./parseUploads.js";

/**
 * Client for the upload/search endpoints (docs/UPLOAD.md).
 *
 * Write requests send `X-Memora-Request: 1` and rely on the browser's
 * same-origin Host/Origin headers (both are forbidden headers and cannot be
 * set from script). No CORS is expected: pages are served by this origin.
 * Every response is runtime-validated; error bodies use the documented
 * `{"error": "..."}` shape and become UploadApiError with that message.
 */
export class UploadApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "UploadApiError";
    this.status = status;
  }
}

async function readJson(response: Response, fallback: string): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new UploadApiError(`${fallback} (${response.status})`, response.status);
  }
}

async function requireOk(response: Response, fallback: string): Promise<unknown> {
  const raw: unknown = await readJson(response, fallback);
  if (!response.ok) {
    const message = parseApiError(raw) ?? `${fallback} (${response.status})`;
    throw new UploadApiError(message, response.status);
  }
  return raw;
}

/** Read a picked/dropped file's bytes; FileReader covers environments whose File lacks arrayBuffer(). */
async function fileBytes(file: File): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === "function") {
    return file.arrayBuffer();
  }
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (): void => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(reader.result);
      } else {
        reject(new Error("Could not read the selected file"));
      }
    };
    reader.onerror = (): void => {
      reject(reader.error ?? new Error("Could not read the selected file"));
    };
    reader.readAsArrayBuffer(file);
  });
}

function writeHeaders(extra?: Record<string, string>): Headers {
  const headers = new Headers(extra);
  headers.set("X-Memora-Request", "1");
  return headers;
}

export async function previewUpload({
  file,
  signal,
}: {
  file: File;
  signal?: AbortSignal;
}): Promise<UploadPreview> {
  const body = await fileBytes(file);
  const response: Response = await fetch("/api/uploads/preview", {
    method: "POST",
    headers: writeHeaders({ "X-Memora-Filename": encodeURIComponent(file.name) }),
    body,
    credentials: "same-origin",
    signal,
  });
  return parseUploadPreview(await requireOk(response, "Upload preview failed"));
}

export async function saveUpload({
  token,
  signal,
}: {
  token: string;
  signal?: AbortSignal;
}): Promise<SaveUploadResult> {
  const response: Response = await fetch(`/api/uploads/${encodeURIComponent(token)}/save`, {
    method: "POST",
    headers: writeHeaders(),
    credentials: "same-origin",
    signal,
  });
  return parseSaveUploadResult(await requireOk(response, "Upload save failed"));
}

export async function listUploads({ signal }: { signal?: AbortSignal } = {}): Promise<
  SavedUpload[]
> {
  const response: Response = await fetch("/api/uploads", {
    credentials: "same-origin",
    signal,
  });
  return parseUploadList(await requireOk(response, "Listing uploads failed"));
}

export async function deleteUpload({
  id,
  signal,
}: {
  id: string;
  signal?: AbortSignal;
}): Promise<DeleteUploadResult> {
  const response: Response = await fetch(`/api/uploads/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: writeHeaders(),
    credentials: "same-origin",
    signal,
  });
  return parseDeleteUploadResult(await requireOk(response, "Removing upload failed"));
}

export async function searchFullText({
  query,
  signal,
}: {
  query: string;
  signal?: AbortSignal;
}): Promise<FullTextSearchPayload> {
  const response: Response = await fetch(`/api/search?q=${encodeURIComponent(query)}`, {
    credentials: "same-origin",
    signal,
  });
  return parseFullTextSearch(await requireOk(response, "Full-text search failed"));
}
