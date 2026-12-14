# Graph app: design and contract

A local, live view of project notes and memories. It is served by the
Python process itself; there is no separate frontend server in production
and no graph-export command.

## Shape

Chosen: React owns the controls and panel; a force-graph library
(react-force-graph-3d / -2d) owns the canvas and physics. Rejected: React
rendering SVG nodes from state (re-renders at 60 fps), and keeping the
hand-written canvas engine (more code to own than a proven library).

State has one owner: server data (polling hook), view options (one
reducer), selection (the reducer). Derived values (visible nodes and
edges, matches) are pure functions, never stored.

## Layout and ownership

- Backend: `memora/graph.py` (payload), `memora/graph_server.py` (HTTP and
  cache), `memora/note_search.py` (full-text search),
  `memora/upload_extract.py` and `memora/upload_store.py` (uploads).
  `runner/cli.py` wires the `graph` command.
- Frontend: `web/` only (Vite, React 18, TypeScript strict). Build output
  `web/dist` is not committed.
- Tests: `tests/unit/test_graph.py`,
  `tests/integration/test_graph_server.py`,
  `tests/integration/test_upload_server.py`,
  `tests/e2e/test_graph_app.py`.

## Server

```powershell
python -m memora graph [--notes <folder> ...] [--port 8765] [--db <path>]
```

- Binds 127.0.0.1 only. Rejects any `Host` header other than
  `127.0.0.1:<port>` or `localhost:<port>` with 403.
- `GET`/`HEAD` for the graph, upload list, search and static files.
  `POST`/`DELETE` exist only for the upload endpoints in `docs/UPLOAD.md`
  and require, besides the Host check, `Origin` equal to the server's own
  origin and `X-Memora-Request: 1`; no CORS headers are ever sent.
  Unknown API paths are 404; `PUT`/`PATCH`/`OPTIONS`/`TRACE`/`CONNECT` are
  405 with `Allow`; `GET`/`HEAD` on a write-only route is 404. Static
  files come from `web/dist` and path traversal is refused. The exact
  method and status rules are in `docs/API.md`.
- `uploads/` (saved upload sections) is a default note folder and is
  always included by the server, even when `--notes` folders are given
  explicitly, so saved uploads appear on the next graph poll.
  `GET /api/search?q=` searches the full text of notes; see
  `docs/UPLOAD.md` for the upload and search request/response shapes.
- Responses carry `Content-Security-Policy: default-src 'self'; style-src
  'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src
  'self'; worker-src 'self' blob:` and `X-Content-Type-Options: nosniff`.
- Fails with a clear message if `web/dist/index.html` is missing.
- Rebuilds the graph only when the source signature changes: note file
  stats, the database and its journal files, the existing-note-name scan
  that decides ghosts, and fixture repo files behind stale detection.

## GET /api/graph

```ts
type EdgeType = "explicit" | "lexical" | "semantic" | "weak";
interface GraphNode { id: string; title: string; source: string; group: string;
  snippet: string; stale: boolean; ghost: boolean; }
interface GraphPayload { version: string; nodes: GraphNode[];
  edges: [sourceIndex: number, targetIndex: number, type: EdgeType][]; }
```

`version` is a content hash. Response has `ETag: "<version>"`; a matching
`If-None-Match` returns 304. Local-only memory text is never present: such
a memory carries the `[withheld: local-only]` title and an empty snippet.
Edges are indices into `nodes`. Limits and node naming are in
`docs/API.md`.

## UI behaviour

- Light first: the default view is the 2D canvas. 3D is an opt-in toggle in
  Settings. Both renderers are lazy-loaded chunks; the three.js chunk is
  requested only when 3D is first chosen. Nodes keep gently moving forever
  while Motion is on (the bounded drift force), can be dragged, and 3D
  auto-rotates while Motion is on.
- The animation loop is capped at about 30 fps (simulation tick + redraw
  are stepped together) and stops entirely while the tab is hidden or the
  window is unfocused; it resumes on visibility/focus returning. With
  `prefers-reduced-motion` the app starts with Motion off.
- Rendering is plain: filled circles and thin lines in 2D (three top-degree
  labels plus the focus node's); in 3D, low-resolution spheres and plain GL
  lines (link width 0) at pixel ratio 1. No link particles, halo sprites or
  fog.
- Polls every 3 s with ETag revalidation; changes appear without reload and
  existing nodes keep their positions. A failed poll keeps the last good
  graph on screen.
- Dark full screen. Colour by group, size by degree. The resting screen is
  the graph, a top bar with search + Add files + one Settings button, and
  zoom/Fit. The settings panel (closed by default) holds the toggles -
  Explicit, Lexical, Semantic, Weak (off by default), Arrows, 3D, Motion,
  Ghosts, Orphans, Stale, Hide orphans - with counts where they apply, the
  group legend, a footer with the visible node and edge counts, and the
  semantic-edge note. Lexical, semantic and weak links are dashed.
  "Orphans" shows only orphans; "Hide orphans" hides them, and the two
  clear each other when enabled.
- Search has Ctrl+K/Cmd+K, a match count and a result list; snippets match
  locally, full-text results come from `GET /api/search` and show the
  server excerpt. Clicking a result selects the node and frames it; the
  side panel lists neighbours.
- The UI states that "semantic" is TF-IDF word vectors, not neural
  embeddings.
- Original styling. No external network requests (no CDN, no web fonts).
  Note, upload and memory text is rendered as text only, never as HTML.

## Test hooks

`data-testid`: `search-input`, `match-count`, `search-results` (container for match buttons, at most 50),
`search-result-fulltext`, `search-error`, `btn-add-files`, `btn-settings` (opens the
closed-by-default settings panel; toggles below live inside it and stay
mounted while it is hidden),
`toggle-explicit|lexical|semantic|weak|ghosts|arrows|3d|motion|orphans|stale|hide-orphans`,
`btn-fit`, `btn-zoom-in`, `btn-zoom-out`, `visible-nodes`, `visible-edges`
(numbers only), `node-panel`, `node-panel-title`, `node-panel-text`,
`node-links`, `group-legend`, `graph-empty`, `graph-webgl-fallback`,
`graph-render-error`, `drop-overlay`.

The upload drawer and its states expose `upload-drawer`,
`upload-drawer-title`, `btn-choose-files`, `upload-input`, `upload-items`,
`upload-item`, `upload-filename`, `upload-size`, `upload-sections`,
`upload-preview-lines`, `upload-duplicate`, `upload-error`,
`upload-status`, `btn-save-upload`, `btn-cancel-upload`,
`btn-save-all-uploads`, `btn-cancel-uploads`, `saved-uploads-list`,
`saved-upload-item`, `saved-upload-filename`, `saved-upload-date`,
`saved-uploads-empty`, `saved-uploads-error`, `btn-retry-saved-uploads`,
`btn-remove-upload`, `btn-confirm-remove-upload`,
`btn-cancel-remove-upload`, `upload-remove-confirm`,
`upload-remove-error`.

Toggles are buttons with `aria-pressed`. `window.memoraDebug.positions()`
returns `Record<nodeId, {x:number;y:number;z:number}>`;
`window.memoraDebug.screenPositions()` returns canvas-relative CSS-pixel
positions for the 2D view (empty in 3D), and
`window.memoraDebug.mainClusterIds()` lists the nodes Fit frames.
