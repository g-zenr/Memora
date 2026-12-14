# Architecture

MEMORA has two halves that share one local data store:

1. An offline benchmark that runs a coding task in a copy of a synthetic
   repository, optionally injects retrieved memories, captures the patch
   and scores it against hidden tests. Only the `fake` and `mock` adapters
   exist; `live` is denied by policy and has no implementation.
2. A loopback graph app that renders Markdown notes and stored memories
   as a force-directed graph and accepts uploaded files as new notes.

Both are driven by Python 3.12. The benchmark core uses the standard
library plus `pypdf` (PDF text extraction). The web app is React 18 with
TypeScript, built by Vite.

## Python packages

### `memora/` - memory, retrieval, notes and the graph

| Module | Responsibility |
|---|---|
| `__main__.py` | Entry point for `python -m memora`; calls `runner.cli.main`. |
| `store.py` | SQLite schema v1 and migrations, canonical content hashes, git-blob dependency hashes, seed verification, transactional import, snapshot export/import with a manifest SHA-256, FTS5 triggers, integrity checks. |
| `policy.py` | Loads `OWNER_AUTHORIZATION.json` deny-by-default, hashes it, compares it with the intake `MANIFEST.sha256` entry when present, validates required flags and caps, and implements `live_gate` for smoke/pilot/main modes. Also provides atomic JSON writes. |
| `retrieval.py` | Eligibility filtering (project, `verified`, `may_leave_device`, evidence freshness against a blob manifest) before ranking; parameterised FTS5 queries with quoted terms; exact-identifier first-class matches; `-bm25` scores; dev-calibrated abstention threshold; deterministic tie-break by id. |
| `prompt.py` | Fixed common instructions for both arms; history rendered as labelled untrusted JSON in a fenced block with delimiter escaping; a 1,500-token budget (conservative `chars/4` estimate) that drops the lowest-ranked tail; canary-string guard. |
| `graph.py` | Builds the graph payload from Markdown notes and the memory database. Section splitting, `name.md` references, ghost nodes, stale detection, TF-IDF similarity, privacy withholding, node/edge caps, content-hash version and a stat-based source signature. |
| `graph_server.py` | Threaded loopback HTTP server: graph, uploads and search APIs plus static files from `web/dist`; Host, Origin and custom-header checks; CSP and `nosniff` on every response; ETag/304; graph payload cache; upload store. |
| `note_search.py` | Case-insensitive phrase search over the full text of every note section, with bounded file reads and a result cap. |
| `upload_extract.py` | Validates and extracts `.txt`, `.md`, `.pdf` and `.docx`, enforces size/page/section limits, refuses DTDs and binary data, sanitises the display name and splits text into sections. |
| `upload_store.py` | In-memory single-use preview tokens with a 10-minute TTL, bounded preview retention, atomic on-disk writes into `uploads/<id>/`, listing, SHA-256 duplicate detection and deletion. |

### `runner/` - trial execution

| Module | Responsibility |
|---|---|
| `cli.py` | Command-line parser and the ten commands (`doctor`, `seed`, `recall`, `benchmark-retrieval`, `trial`, `evaluate`, `report`, `report-html`, `graph`, `verify`). Commands print a JSON result and return a nonzero exit code on failure; some unexpected errors surface as a traceback. |
| `engine.py` | One trial: validate ids, stage the fixture repo, ensure/import the database, recall once for the `on` arm, build and freeze the prompt, write the budget entry, dispatch the adapter, capture the patch, update the manifest, evaluate once. Also `evaluate_run`, `cleanup_owned`, `list_runs`, `ensure_db`, threshold loading. |
| `adapters.py` | `FakeAdapter` (deterministic test double), `MockOpenCodeAdapter` (real OpenCode CLI against the local mock provider with a clean allowlisted environment and a fail-closed skill-inventory check) and `LiveAdapter` (always raises; no live path). |
| `mock_provider.py` | Loopback OpenAI-compatible streaming (SSE) mock server, one response per request, deterministic tool actions, request logging with an HMAC chain for tamper evidence. |
| `fixture_logic.py` | Shared deterministic rules that map prompt content to the edits used by the fake adapter and the mock provider: correct edits, a plausible-wrong edit, otherwise no change. |
| `manifest.py` | Per-run `manifest.json`: race-free creation (fails if the run exists), atomic updates with bounded retries, load. |
| `budget.py` | Atomic reservation ledger. Offline runs record zero cost; live reservations would be taken before dispatch and fail closed. |
| `report_html.py` | Generates the static HTML report from the database and run manifests; escapes all content, withholds local-only memory text and labels fake/mock results as not evidence. |

### `evaluator/` - patch handling and scoring

| Module | Responsibility |
|---|---|
| `core.py` | Patch validation (paths, sizes, encodings, forbidden startup/config files, oracle test tampering), capture by diffing the pristine repo against the staged workdir, apply into a disposable copy, and scoring in a Docker container. Docker is required; there is no host-execution fallback. Pass requires exit 0 plus an attested pytest summary and trusted-plugin marker. |
| `run_eval.py` | Trusted in-container entry point: imports pytest before the candidate repo is appended to `sys.path`, pins `--confcutdir` to the oracle directory, loads the trusted plugin. |
| `trusted_plugin.py` | Pytest plugin baked into the image that counts real runtest calls, checks each test object comes from `/oracle/test_hidden.py`, detects monkeypatched `runtest` implementations, and prints the `MEMORA_TRUSTED` line the host requires. |

### `experiments/`

- `analysis.py` - two-sided exact McNemar test and a seeded paired percentile bootstrap for the difference in percentage points.
- `retrieval_cases.json` - dev and holdout retrieval cases with relevance labels.
- `retrieval_config.json` - the frozen threshold and the metrics it was calibrated with.
- `skill_allowlist.json` - the expected OpenCode skill inventory used by the mock adapter.
- `EXPERIMENT_PROTOCOL.md` - the draft live-study protocol; not frozen, not owner-approved.

### `scripts/`

- `verify.py` / `verify.ps1` - run the `verify` command.
- `author_fixtures.py` - trusted author-time generator for fixture manifests, seeds, wrong-project seeds and known-good patches. Idempotent.
- `docker_agent_e2e.py` - the Docker agent variant of E2E-02 (`--arm on|off`), using an internal-only network and the mock provider container.
- `mock_server_main.py` - container entry point for that mock provider; not for direct use.
- `check_goal_pack.py` - validates the starter pack structure and JSON
  only, not the product. It currently fails its own 19-gate assertion
  because the acceptance matrix has 20 gates; it is not part of `verify`.

### `fixtures/` and `oracle/`

`fixtures/dev/<id>/` holds a synthetic repo, `task.txt`, `seeds.json`,
`manifest.json` (including the git-blob manifest used for freshness) and,
for one fixture, a wrong-project seed document. `oracle/<id>/` holds
`test_hidden.py` and `known_good.json`. In the Docker agent variant the
agent sees only a staged copy of `repo/`; the oracle and seeds are not
mounted. The host-run mock variant is not isolated (see Trust boundaries).

## The web app (`web/`)

Vite + React 18 + TypeScript, strict mode. `npm run build` runs
`tsc --noEmit` and writes `web/dist/`, which the Python server serves.
`web/dist` is not committed.

| Area | Files | Role |
|---|---|---|
| Root | `App.tsx`, `main.tsx` | State ownership: server data comes from the polling hook, view options and selection live in one reducer, everything displayed is derived by pure functions. Keyboard shortcuts, drag and drop, upload drawer wiring, debug hook. |
| API | `api/graphApi.ts`, `api/uploadApi.ts`, `api/parse*.ts` | Typed clients for `GET /api/graph`, the upload endpoints and `GET /api/search`; runtime validation of every response. Writes send `X-Memora-Request: 1`. |
| Domain | `domain/graph.ts`, `domain/types.ts` | Pure derivations: visible nodes/edges, counts, degrees, neighbour lookup, search matching, group colours, deduplication. |
| State | `state/viewState.ts` | The single reducer for toggles, 3D/motion, filters, query and selection; initial state honours `prefers-reduced-motion`. |
| Hooks | `hooks/useGraphPolling.ts`, `hooks/useFullTextSearch.ts`, `hooks/useUploads.ts` | 3-second ETag polling, debounced full-text search, upload preview/save/list/delete state. |
| Components | `components/*.tsx` | Top bar, search box, settings/zoom controls, node panel, upload drawer. |
| Canvas | `components/graphCanvas/` | 2D and 3D renderers, layout/camera/fit/motion helpers, animation cap, WebGL detection, error boundary. Both renderers are lazy-loaded; the three.js chunk downloads only when 3D is first selected. |

The app makes no external network requests: no CDN, no web fonts, no
third-party scripts. Note and upload text is rendered as React text, never
as HTML.

## Data flow

### Trial

1. `ensure_db` opens `.runtime/memory.db`, runs migrations and imports any
   fixture project not yet present (plus the wrong-project seed document).
2. `run_trial` copies `fixtures/dev/<id>/repo` to a staging directory and
   records the staged inventory in a new manifest.
3. For the `on` arm only, retrieval runs once: eligibility first, then
   FTS5 ranking, then threshold and `k`. The `off` arm records zero recall
   calls.
4. `build_prompt` produces the same envelope for both arms; only the `on`
   arm contains the labelled history block. The prompt and its SHA-256 are
   stored in the run directory.
5. The adapter runs in the staged workdir. `fake` writes deterministic
   fixture edits; `mock` starts the local mock provider, writes
   `opencode.json` for it, and runs the real OpenCode CLI with a clean
   environment. The mock request log is verified against its HMAC chain.
6. `capture_patch` diffs the staged workdir against the pristine repo,
   validates the patch and freezes it with a SHA-256.
7. `evaluate` applies the patch to a disposable copy and runs the hidden
   tests in a network-disabled, non-root, capability-dropped container.
   The result is written before the manifest commit; a crash in between is
   recovered without re-scoring.
8. `report` pairs recorded runs by fixture and mode and computes the
   analysis; `report-html` renders the static report.

### Graph app

```mermaid
flowchart LR
    N["Markdown notes<br/>docs, spec, work, state, root, uploads"] --> G["memora.graph.build_graph"]
    D[(".runtime/memory.db<br/>read-only")] --> G
    G --> C["payload cache<br/>source signature + content hash"]
    C --> S["memora.graph_server<br/>127.0.0.1:8765"]
    S -->|"GET /api/graph (ETag, 3 s poll)"| R["React app<br/>web/dist"]
    S -->|"GET /api/search"| R
    U["Browser upload"] -->|"POST preview, then save"| S
    S -->|"write uploads section files"| N
```

1. `build_graph` reads note files (default folders plus root-level `*.md`,
   or the explicit `--notes` folders plus `uploads/`) and the memory
   database opened read-only. It produces nodes, edges and a content-hash
   `version`.
2. The server caches the payload and rebuilds it only when the source
   signature changes (note file stats, database files, the set of existing
   note names that decides ghosts, and fixture repo files behind staleness).
3. `GET /api/graph` returns the payload with an ETag; the app polls every
   3 seconds with `If-None-Match`, so unchanged graphs cost a 304.
4. Search runs on demand over the note files, not over the truncated
   snippets in the payload.

### Upload

1. The browser sends the raw file bytes to `POST /api/uploads/preview`
   with the URL-encoded name in `X-Memora-Filename`.
2. `extract_document` validates type and size, extracts text, rejects
   binary/invalid/empty content, and `section_text` splits it on headings
   or about 2,000-character paragraph chunks.
3. The server keeps the sections in memory under a random single-use token
   and returns a preview. Nothing is written yet.
4. `POST /api/uploads/<token>/save` writes one Markdown file per section
   and `metadata.json` into a staging directory beside `uploads/`, then
   renames it to `uploads/<id>/` atomically. A duplicate SHA-256 is
   reported instead of stored again.
5. The next graph build and the next full-text search include the new
   sections. `DELETE /api/uploads/<id>` removes the directory.

## Where data is stored

| Path | Contents |
|---|---|
| `.runtime/memory.db` | SQLite store: `meta`, `memories`, `evidence`, `links`, `embeddings` (unused), `memories_fts` with triggers. Created on demand. |
| `.runtime/runs/<run-id>/` | `manifest.json`, `prompt.txt`, `adapter_result.json`, `patch.json`, `evaluation.json`, and `mock_requests.jsonl` for mock runs. |
| `.runtime/budget-ledger.json` | Reservation/spend ledger; offline entries cost 0. |
| `.runtime/report.json`, `.runtime/report.html` | Analysis output and the static report. |
| `.runtime/evidence/` | `verify-<timestamp>.json` and a `SHA256SUMS` manifest. |
| `.runtime/docker-agent-e2e/<tag>/` | Staged work, mock log and `evidence.json` for the Docker agent variant. |
| `.runtime/test-memory.db`, `.runtime/ms-playwright/` | Test database and optional Playwright browser path. |
| `uploads/<id>/` | `section-NNNN.md` per section and `metadata.json`. Git-ignored, created by the app. |
| `.upload-staging-<id>/` | Short-lived staging directory beside `uploads/` during a save. |
| `C:\Users\Public\memora-runtime\<run-id>/` | Agent-visible staging (`work/`, `home/`, `tmp/`), outside the user profile so ancestor skill discovery cannot inherit host skills. Removed by `cleanup_owned`. |
| OS temp `memora-eval-*` | Disposable evaluator repository; deleted after scoring. |

The `.runtime/` and `uploads/` trees are git-ignored. The SQLite schema
is version 1 and uses foreign keys, transactions, an FTS5 external-content
table and integrity checks.

## Trust boundaries

**Loopback server.** The server binds `127.0.0.1` only and rejects any
`Host` other than `127.0.0.1:<port>` or `localhost:<port>`. This blocks
DNS rebinding from a browser page, not other local processes: there is no
authentication, so any local process can read the graph and search the
notes. Do not expose the port through a proxy or port forward.

**Write endpoints.** Upload writes additionally require an `Origin` equal
to the server's own origin and `X-Memora-Request: 1`, and no CORS headers
are ever sent. This stops a page on another origin from writing through
the user's browser; it does not stop a local process that can send those
headers. Upload paths are built from server-generated 32-hex ids; the
client file name is display text only. Symbolic links, reparse points and
paths that resolve outside the intended directory are refused or skipped.

**Note and upload content is untrusted data.** The graph payload truncates
text to a 600-character snippet; the UI renders it as text, never as HTML;
search excerpts are text; the server never treats note content as
instructions. The memory graph never includes the title, summary or body
of a memory with `may_leave_device = false`; it appears only with the
`[withheld: local-only]` marker.

**Agent execution.** The staged work is outside the user profile and gets
a clean allowlisted environment with `HOME`, `XDG_*`, `APPDATA` and temp
directories inside the run directory. The host-run mock variant is
mechanism evidence only and is explicitly not an isolation boundary: the
OpenCode process still runs as the user with host filesystem and network
access. The Docker agent variant is the isolated configuration (internal
network, dropped capabilities, non-root, no host mounts beyond the staged
repo and no Docker socket) and is tested separately.

**Evaluation.** Candidate code is never scored on the host. Docker is
required; if the daemon or image is unavailable, scoring returns
`docker_unavailable_blocked` and the run fails closed. The evaluator runs
with `--network none`, `--cap-drop ALL`, `no-new-privileges`, a read-only
root filesystem, a non-root user, memory/CPU limits and the oracle mounted
read-only. Only paths that exist in the pristine fixture repo may be
modified, and startup hooks, test-runner shadows, `conftest.py`, pytest
configuration and oracle test files are rejected. Passing needs the
trusted-plugin attestation, not just exit 0.

**Owner policy.** `OWNER_AUTHORIZATION.json` is deny-by-default and
owner-edit only. Every required flag must be boolean and every cap
numeric. When `MANIFEST.sha256` contains an entry for it, any drift denies. `live_gate`
fails closed on missing provider, model, currency, credential path,
protocol hash for the main study, unknown worst-case cost, or any cap of
zero. Even a passing gate reaches no live adapter, because none exists.

**Data separation.** In the Docker agent variant, trial agents never see
`oracle/`, `fixtures/*/seeds.json`, the database, known-good patches,
other runs or host credentials. The host-run mock variant is mechanism
evidence only: the process shares the user account and is not an
isolation boundary, so it must only ever run the benign local mock against
synthetic fixtures. Fixture repos are synthetic. Uploads are out of scope
for trial retrieval: the runner reads the SQLite store only.
