# Graph app: design and contract

A local, live view of project notes and memories. Replaces the static `graph-html` page.

## Shape

Chosen: React owns the controls and panel; a force-graph library (react-force-graph-3d / -2d)
owns the canvas and physics. Rejected: React rendering SVG nodes from state (re-renders at 60 fps),
and keeping the hand-written canvas engine (more code to own than a proven library).

State has one owner: server data (polling hook), view options (one reducer), selection (the reducer).
Derived values (visible nodes and edges, matches) are pure functions, never stored.

## Layout and ownership

- Backend: `memora/graph.py`, `memora/graph_server.py`, `runner/cli.py`, `tests/`, `scripts/`
- Frontend: `web/` only (Vite, React 18+, TypeScript strict). Build output `web/dist` is not committed.

## Server

`python -m memora graph [--notes DIR ...] [--port 8765] [--db PATH]`

- Binds 127.0.0.1 only. Rejects any Host header other than `127.0.0.1:<port>` or `localhost:<port>` with 403.
- GET/HEAD for the graph, upload list, search and static files. POST/DELETE exist only for the
  upload endpoints in `docs/UPLOAD.md` and require, besides the Host check, `Origin` equal to the
  server's own origin and `X-Memora-Request: 1`; no CORS headers are ever sent. Unknown paths 404.
  Static files from `web/dist` with path traversal refused.
- `uploads/` (saved upload sections) is a default note folder and is always included by the
  server, even when `--notes` folders are given explicitly, so saved uploads appear on the
  next graph poll. `GET /api/search?q=` searches the full text of notes (see `docs/UPLOAD.md`
  for the exact request/response shapes of the upload and search endpoints).
- Responses carry `Content-Security-Policy: default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self' blob:`
  and `X-Content-Type-Options: nosniff`.
- Fails with a clear message if `web/dist/index.html` is missing.
- Rebuilds the graph only when a note file or the database changes.

## GET /api/graph

```ts
type EdgeType = "explicit" | "lexical" | "semantic" | "weak";
interface GraphNode { id: string; title: string; source: string; group: string;
  snippet: string; stale: boolean; ghost: boolean; }
interface GraphPayload { version: string; nodes: GraphNode[];
  edges: [sourceIndex: number, targetIndex: number, type: EdgeType][]; }
```

`version` is a content hash. Response has `ETag: "<version>"`; a matching `If-None-Match` returns 304.
Local-only memory text is never present.

## UI behaviour

- Light first: the default view is the 2D canvas. 3D is an opt-in toggle in Settings and its
  chunk (three.js) is lazy-loaded only when first chosen. Nodes keep gently moving forever
  while Motion is on (the bounded drift force), can be dragged, and 3D auto-rotates.
- The animation loop is capped at about 30 fps (simulation tick + redraw are stepped together)
  and stops entirely while the tab is hidden or the window is unfocused; it resumes on
  visibility/focus returning. With `prefers-reduced-motion` the app starts with Motion off.
- Rendering is plain: filled circles and thin lines in 2D (a handful of top-degree labels plus
  the focus node's); in 3D, low-resolution spheres and plain GL lines (link width 0) at pixel
  ratio 1. No link particles, halo sprites or fog.
- Polls every 3 s; changes appear without reload and existing nodes keep their positions.
- Dark full screen. Colour by group, size by degree. The resting screen is the graph, a top bar
  with search + Add files + one Settings button, and zoom/Fit; the settings panel (closed by
  default) holds the toggles — Explicit, Lexical, Semantic (dashed), Weak (off by default),
  Ghosts, Arrows, 3D, Motion, Orphans, Stale, Hide orphans — with live counts, the group
  legend, and a short footer with the visible counts. Search has Ctrl+K and a result list;
  click opens a side panel with neighbours.
- Say in the UI that "semantic" is TF-IDF word vectors, not neural embeddings.
- Original styling. No external network requests (no CDN, no web fonts). Note text is rendered as text only.

## Test hooks

`data-testid`: `search-input`, `match-count`, `search-results` (buttons, one per match),
`btn-add-files`, `btn-settings` (opens the closed-by-default settings panel; toggles below live
inside it and stay mounted while it is hidden),
`toggle-explicit|lexical|semantic|weak|ghosts|arrows|3d|motion|orphans|stale|hide-orphans`,
`btn-fit`, `btn-zoom-in`, `btn-zoom-out`, `visible-nodes`, `visible-edges` (numbers only),
`node-panel`, `node-panel-title`, `node-panel-text`, `node-links`.
Toggles are buttons with `aria-pressed`.
`window.memoraDebug.positions()` returns `Record<nodeId, {x:number;y:number;z:number}>`.
