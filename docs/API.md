# HTTP API

`memora/graph_server.py` implements one loopback HTTP server. It serves
the built graph app from `web/dist` and four API families: the graph, the
upload list, full-text search and the upload write endpoints.

Start it with:

```powershell
python -m memora graph [--db PATH] [--notes [DIR ...]] [--port N]
```

Defaults: port 8765, database `.runtime/memory.db` (created on demand),
note folders `docs`, `spec`, `work`, `state`, `uploads` plus root-level
Markdown files. `--notes` replaces the default folders and `uploads/` is
always added. The server binds `127.0.0.1` only.

## Rules that apply to every request

- **Host check.** The `Host` header must be exactly `127.0.0.1:<port>` or
  `localhost:<port>` (case-insensitive). Anything else, including a
  missing header, is `403` before routing (an HTTP verb the server does not
  implement, sent without a `Host`, gets `501`). This blocks DNS rebinding.
- **Security headers.** Every response, including errors, carries
  `Content-Security-Policy: default-src 'self'; style-src 'self'
  'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self';
  worker-src 'self' blob:` and `X-Content-Type-Options: nosniff`, plus
  `Content-Length`.
- **No CORS.** No `Access-Control-*` header is ever sent.
- **API errors** use `{"error": "human readable message"}` with
  `Content-Type: application/json; charset=utf-8`. Static-file errors are
  `text/plain; charset=utf-8` with a short message such as `Not Found`.
- **Read methods.** `GET` and `HEAD` are supported on `/api/graph`,
  `/api/uploads`, `/api/search` and static paths. `HEAD` returns the same
  status and headers with no body.
- **Write methods.** `POST` exists only on the two upload routes and
  `DELETE` only on `/api/uploads/<id>`. Write requests must send all of:
  - `Host`: the bound loopback host, as above;
  - `Origin`: exactly `http://127.0.0.1:<port>` or
    `http://localhost:<port>` (missing or different is `403`);
  - `X-Memora-Request: 1` (exact value after trimming).

  The checks run before the body is read and before a token or id is
  looked up, so a rejected write changes nothing.
- **Method handling.**
  - `PUT`, `PATCH`, `OPTIONS`, `TRACE` and `CONNECT` on any path return
    `405` after the Host check, with an `Allow` header for that path.
  - `POST` or `DELETE` on a known API route that does not accept the
    method returns `405` with `Allow`. The exception is
    `DELETE /api/uploads/preview`, which is read as an upload id and returns
    `404`.
  - `POST` or `DELETE` on an unknown API route returns `404`.
  - `GET` or `HEAD` on the write-only routes returns `404`, not `405`.
  - A verb the standard library does not implement returns `501` with the
    security headers, or `403` when a present Host header is not allowed.
  - Unknown `/api/*` paths return `404`; unknown static paths return `404`.
- **Handler limits.** Each handler thread has a 10-second socket timeout.
  Rejected request bodies are drained up to 64 MiB for at most 1 second
  before the response; a larger claimed body closes the connection after
  the response.

## Routes

| Method | Path | Success | Purpose |
|---|---|---|---|
| `GET`, `HEAD` | `/api/graph` | `200`, or `304` with a matching ETag | Graph payload |
| `GET`, `HEAD` | `/api/uploads` | `200` | List saved uploads |
| `GET`, `HEAD` | `/api/search?q=...` | `200` | Full-text search over notes |
| `POST` | `/api/uploads/preview` | `200` | Extract and preview one file |
| `POST` | `/api/uploads/<token>/save` | `201`, or `200` for a duplicate | Save a previewed file |
| `DELETE` | `/api/uploads/<id>` | `200` | Delete a saved upload |
| `GET`, `HEAD` | `/` and any file under `web/dist` | `200` | Static app files |

## `GET /api/graph`

Parameters: none. Query strings are ignored.

Request headers: `Host` (required); `If-None-Match` (optional). The ETag
comparison accepts a comma-separated list, strips a `W/` prefix and treats
`*` as a match.

Response `200` with `Content-Type: application/json; charset=utf-8` and
`ETag: "<version>"`:

```ts
type EdgeType = "explicit" | "lexical" | "semantic" | "weak";

interface GraphNode {
  id: string;
  title: string;
  source: string;
  group: string;
  snippet: string;   // first 600 characters of the node text
  stale: boolean;
  ghost: boolean;
}

interface GraphPayload {
  version: string;   // SHA-256 over the canonical nodes and edges
  nodes: GraphNode[];
  edges: [sourceIndex: number, targetIndex: number, type: EdgeType][];
}
```

- `id` is the note's project-relative posix path (or
  `<folder>~<n>/<path>` for a folder outside the project), `<path>#<i>` for
  a `##` or deeper section, a memory id, or `ghost:<name>`.
- `source` is the note path, `memory · <project>` for a memory, or
  `referenced but missing` for a ghost.
- `group` is the first path segment (`root` for a top-level file),
  `memory: <project>`, or `ghost`.
- Edges index into `nodes`, not ids.
- A memory with `may_leave_device = false` appears with the title
  `[withheld: local-only]`, an empty snippet and no contribution to
  similarity edges. Its real text is never in the payload.
- Sections that have a heading and a body shorter than 20 characters are
  skipped, as are headings inside fenced code blocks.

Statuses: `200`; `304` with no body when `If-None-Match` matches; `403`
bad Host; `500` plain text if the payload cannot be built.

Behaviour and limits:

- The payload is cached and rebuilt only when the source signature
  changes: note file stats, the database and its journal files, the set of
  existing note names used to decide ghosts, and fixture repo files behind
  staleness.
- At most 5,000 note nodes; memory and ghost nodes are added on top. Each
  note file is read up to 1,000,000 bytes.
- Lexical, semantic and weak edges are capped at 3 per type per node.
  `semantic` means TF-IDF cosine, not neural embeddings.
- Files that are symlinks or Windows reparse points, and paths resolving
  outside the note folder they were found under, are skipped. The memory
  database is opened read-only.

## `GET /api/uploads`

Parameters: none.

Response `200`:

```json
{
  "uploads": [
    {
      "id": "32 lowercase hex characters",
      "filename": "notes.md",
      "size": 1234,
      "sha256": "64 lowercase hex characters",
      "created_at": "2026-12-13T10:20:30.123456Z",
      "section_count": 3
    }
  ]
}
```

Uploads are sorted by `created_at`, then `id`. Directories without valid
metadata, non-directories, symlinks and non-32-hex names are ignored.

Statuses: `200`; `403` bad Host; `500` JSON error if listing fails.

## `GET /api/search?q=<text>`

Parameters: `q` is required. The first `q` value is used, URL-decoded by
normal query parsing, trimmed, and must not be blank.

Response `200`:

```json
{
  "q": "madeupdeepterm",
  "results": [
    {
      "id": "notes/deep.md#2",
      "title": "Deep note",
      "source": "notes/deep.md",
      "excerpt": "...context around the first match...",
      "match_count": 1
    }
  ]
}
```

- Matching is a case-insensitive literal substring search over the full
  text of each section (heading plus body), not a query language and not
  restricted to graph snippets.
- `id`, `title` and `source` follow the graph node naming above.
- `excerpt` is whitespace-collapsed text from 80 characters before to 160
  characters after the first match, with `...` where truncated.
- `match_count` counts all non-overlapping occurrences in that section.
- Results are in note-path and section order.

Limits: at most the first 1,000,000 bytes of each note file are searched;
at most 500 results are returned.

Statuses: `200`; `400` `{"error": "q is required"}` when `q` is missing or
blank; `403` bad Host; `500` JSON error if the search fails.

## `POST /api/uploads/preview`

Request headers:

| Header | Required | Meaning |
|---|---|---|
| `Host` | yes | Loopback host, as above |
| `Origin` | yes | The server's own origin |
| `X-Memora-Request` | yes | `1` |
| `X-Memora-Filename` | yes | URL-encoded client file name, display text only |
| `Content-Length` | yes | Exact raw body length |

The body is the raw file bytes. Chunked bodies are refused. Nothing is
written to disk.

Response `200`:

```json
{
  "token": "opaque-single-use-string",
  "filename": "notes.md",
  "size": 1234,
  "sha256": "64 lowercase hex characters",
  "section_count": 3,
  "duplicate": false,
  "duplicate_id": null,
  "preview_lines": ["# Title", "first non-empty lines"]
}
```

- `filename` is a sanitised base name, never used as a path.
- `preview_lines` holds up to 10 non-empty lines, trimmed and each cut to
  300 characters.
- `duplicate` and `duplicate_id` report an already-saved upload with the
  same SHA-256.
- The token is random, lives only in server memory, expires after 10
  minutes and is consumed by one save attempt. A restart forgets it.
- At most 20 preview records and 20 MB of retained section characters are
  kept; the oldest is evicted first. A single record is always kept even
  if it alone exceeds the character cap.

Statuses: `200`; `400` missing/invalid `Content-Length`, chunked body,
incomplete body or missing `X-Memora-Filename`; `403` write safety; `413`
over a limit; `415` unsupported extension; `422` unreadable, encrypted,
DTD-containing, invalid-UTF-8 or text-free file.

## `POST /api/uploads/<token>/save`

Request headers: `Host`, `Origin`, `X-Memora-Request`. No body is needed;
any body is drained and ignored.

Response `201` when stored:

```json
{
  "id": "32 lowercase hex characters",
  "filename": "notes.md",
  "size": 1234,
  "sha256": "64 lowercase hex characters",
  "section_count": 3,
  "created_at": "2026-12-13T10:20:30.123456Z",
  "duplicate": false
}
```

Response `200` with `duplicate: true` and the existing upload's `id` and
`created_at` when the same SHA-256 was saved in the meantime; nothing is
stored again. A successful save writes `uploads/<id>/section-0001.md`,
`section-0002.md`, ... and `uploads/<id>/metadata.json` via a staging
directory and an atomic rename.

Statuses: `201` new; `200` duplicate; `403` write safety; `404` unknown,
expired or already-used token; `500` if the upload cannot be written.

## `DELETE /api/uploads/<id>`

Request headers: `Host`, `Origin`, `X-Memora-Request`. No body.

Response `200`: `{"id": "<id>", "deleted": true}`.

Statuses: `200`; `403` write safety; `404` for a malformed id, an unknown
id, a symlink or a path that resolves outside `uploads/`; `500` if the
directory cannot be removed. Ids are the 32 lowercase hex values returned
by save and list.

## Static files

`GET`/`HEAD` for `/` returns `web/dist/index.html`. Any other path is
resolved relative to `web/dist` and must resolve inside it and be a
regular file; otherwise the response is `404`. Paths containing a NUL byte
are `404`. There is no directory listing. Content types come from a small
map (`.css`, `.html`, `.js`, `.json`, `.svg`, `.wasm`) and otherwise from
`mimetypes`, defaulting to `application/octet-stream`. A bad Host is
`403`.

## Status summary

| Status | When |
|---|---|
| `200` | Successful read, delete, preview or duplicate save |
| `201` | New upload stored |
| `304` | `GET /api/graph` with a matching `If-None-Match` |
| `400` | Malformed request: missing/blank search `q`, missing or invalid `Content-Length`, chunked or incomplete body, missing filename header |
| `403` | Host, `Origin` or `X-Memora-Request` check failed; static path with a bad Host |
| `404` | Unknown API/static path; unknown, expired or used preview token; unknown or malformed upload id; read of a write-only route |
| `405` | Known route with an unsupported method; `PUT`/`PATCH`/`OPTIONS`/`TRACE`/`CONNECT` (`Allow` header set) |
| `413` | Over a limit: 20 MB file, 500 PDF pages, 50 MB uncompressed DOCX, 2,000,000 DOCX XML elements, 20 MB extracted text, 500 sections |
| `415` | Unsupported file extension |
| `422` | Invalid, encrypted, DTD-containing, binary, invalid-UTF-8 or text-free content |
| `500` | Internal failure building the graph (plain text), listing uploads, searching, saving or deleting |
| `501` | HTTP verb not implemented by the standard library (security headers still sent) |

## Limits

| Limit | Value | Where enforced |
|---|---|---|
| File size | 20 MB (20,971,520 bytes) | preview body read and extraction |
| PDF pages | 500 | extraction |
| DOCX uncompressed size | 50 MB (52,428,800 bytes) | extraction |
| Extracted text | 20 MB of extracted characters | PDF and DOCX extraction |
| Sections per file | 500 | sectioning |
| Section target size | about 2,000 characters | sectioning |
| Preview TTL | 10 minutes | upload store |
| Retained previews | 20 records / 20 MB of section characters | upload store |
| Preview lines | 10 lines, 300 characters each | upload store |
| Search per-file read | 1,000,000 bytes | note search |
| Search results | 500 | note search |
| Graph note nodes | 5,000 (memory and ghost nodes not counted) | graph builder |
| DOCX XML elements | 2,000,000 | extraction |
| Note file read | 1,000,000 bytes | graph builder |
| Graph snippet | 600 characters | graph payload |
| Similarity edges | 3 per type per node | graph builder |
