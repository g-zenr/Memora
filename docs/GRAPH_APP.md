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

- Nodes keep gently moving (never freeze), can be dragged, 3D auto-rotates, a Motion toggle stops it all.
- Polls every 3 s; changes appear without reload and existing nodes keep their positions.
- Dark full screen. Colour by group, size by degree. Toggles with live counts: Explicit, Lexical,
  Semantic (dashed), Weak (off by default), Ghosts, Arrows, 3D, Motion, Orphans, Stale, Hide orphans;
  zoom and Fit; search with Ctrl+K and a result list; click opens a side panel with neighbours.
- Say in the UI that "semantic" is TF-IDF word vectors, not neural embeddings.
- Original styling. No external network requests (no CDN, no web fonts). Note text is rendered as text only.

## Test hooks

`data-testid`: `search-input`, `match-count`, `search-results` (buttons, one per match),
`toggle-explicit|lexical|semantic|weak|ghosts|arrows|3d|motion|orphans|stale|hide-orphans`,
`btn-fit`, `btn-zoom-in`, `btn-zoom-out`, `visible-nodes`, `visible-edges` (numbers only),
`node-panel`, `node-panel-title`, `node-panel-text`, `node-links`.
Toggles are buttons with `aria-pressed`.
`window.memoraDebug.positions()` returns `Record<nodeId, {x:number;y:number;z:number}>`.
