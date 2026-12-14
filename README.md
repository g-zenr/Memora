# MEMORA

MEMORA is a local experimental platform for testing whether verified
cross-session memory improves coding-task success, together with a local
note-graph web app over the same notes and memories. The benchmark part
runs coding tasks in an isolated copy of a synthetic repository, injects
recalled memories into one arm, captures the resulting patch and scores it
against a hidden oracle. The graph part serves a browser view of Markdown
notes and stored memories on loopback and accepts uploaded files as new
notes.

## Status

This is an offline implementation. It is not a finished product and it
makes no efficacy claim.

- Work packages WP00-WP04 (store, retrieval, prompt, trial runner, offline
  readiness) are implemented and covered by tests. WP05-WP09 are gated.
- There is no live model adapter. `trial --mode live` is denied by the
  owner policy; even if every policy gate passed, the engine refuses
  because no approved live adapter is configured.
- Live trials, paid runs, training and the expansion work packages are
  owner-gated. `OWNER_AUTHORIZATION.json` has every allow flag false and
  every spending and request cap at 0. Only the owner edits that file.
- Fake and mock results are not evidence of model improvement. The fake
  adapter is a deterministic test double; the mock mode runs the real
  OpenCode CLI against a local mock provider. Both exercise the pipeline,
  not model quality.
- All benchmark data is synthetic. Trial scoring requires Docker; when
  Docker is unavailable, scoring is blocked rather than run on the host.

The current state is recorded in `GOAL_STATE.json` and
`state/ACCEPTANCE_MATRIX.json`.

## The graph app

`python -m memora graph` serves a React app from `web/dist` at
`http://127.0.0.1:8765/` (loopback only; `--port` changes the port).

- By default, nodes are Markdown sections under `docs/`, `spec/`, `work/`,
  `state/`, `uploads/` and the project root, plus memories from the SQLite
  store.
- Edges are explicit (section hierarchy, `name.md` references, memory
  links), lexical (shared rare identifiers), semantic (TF-IDF cosine, not
  neural embeddings) and weak (lower cosine). Ghost nodes represent
  referenced files that do not exist. Stale memories are marked.
- The default view is 2D with a dark full-screen canvas. Settings holds
  toggles for each edge type, nodes, arrows, 3D, motion, orphans and
  stale nodes, plus live counts and the group legend. 3D is opt-in and
  its chunk is lazy-loaded.
- Search matches node snippets locally and also searches the full text of
  every note section through `GET /api/search`.
- Files can be dropped or picked (`.txt`, `.md`, `.pdf`, `.docx`). Each is
  extracted, previewed and only written when saved. Saved uploads become
  Markdown sections under `uploads/<id>/`, appear in the next graph poll
  and can be removed from the app.
- Local-only memories never contribute their title, summary or body to
  the graph payload.

Details: `docs/GRAPH_APP.md` and `docs/UPLOAD.md`.

## Requirements

- Python 3.12 or newer.
- Node.js 18 or newer with npm (for the web app).
- Docker Desktop, running, to score trials and for the Docker agent test.
  The graph app and the Python tests that do not score patches work
  without it.
- The OpenCode CLI, for `trial --mode mock` and its tests. It must support
  `opencode run --standalone --format json`; `python -m memora doctor`
  reports what it finds. The repository was developed against OpenCode
  2.2.7.
- A Chromium build installed through Playwright, for the browser tests.

Installing dependencies downloads packages. The offline test suite makes
no paid model calls, starts no training and needs no credentials.

## Quick start (Windows PowerShell, fresh clone)

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -e ".[test]"
```

Build the frontend once (the server serves the build, not the sources):

```powershell
cd web
npm ci
npm run build
cd ..
```

Install the Chromium build used by the browser tests, then point later
test commands at the same directory:

```powershell
$env:PLAYWRIGHT_BROWSERS_PATH = "$PWD\.runtime\ms-playwright"
.\.venv\Scripts\python.exe -m playwright install chromium
```

Start the graph app:

```powershell
.\.venv\Scripts\python.exe -m memora graph
```

Open `http://127.0.0.1:8765/`. The first start creates
`.runtime/memory.db` and loads the fixture seeds. Use `--notes <folder> ...`
to index other folders, `--port` to change the port and `--db` to use
another database. `uploads/` is always indexed in addition to explicit
`--notes` folders.

Check the environment:

```powershell
.\.venv\Scripts\python.exe -m memora doctor
```

## CLI

Commands print a JSON result to stdout and exit nonzero on failure (some
unexpected errors end in a Python traceback instead);
`graph` also prints a listening line while it serves. Run
`python -m memora <command> --help` for the authoritative flags.

| Command | Purpose |
|---|---|
| `doctor` | Check Python, SQLite FTS5, OpenCode, Docker, disk, owner authorization, fixtures and the retrieval config. |
| `seed [--db PATH]` | Create/backfill the memory database from the fixture seeds and report snapshot hashes. |
| `recall --project ID --query TEXT [--fixture ID] [--db PATH] [--k N] [--threshold F]` | Run retrieval for one project and query. |
| `benchmark-retrieval [--freeze]` | Calibrate the abstention threshold on the dev cases, report dev/holdout metrics, optionally write `experiments/retrieval_config.json`. |
| `trial --fixture ID --arm on\|off --mode fake\|mock\|live [--run-id ID] [--db PATH] [--timeout S]` | Run one trial end to end and evaluate it. `live` is denied. |
| `evaluate --run-id ID` | Finish an interrupted run after the patch was captured; duplicate scoring is refused. |
| `report` | Pair recorded runs by fixture and mode, compute exact McNemar plus a seeded bootstrap interval, write `.runtime/report.json`. |
| `report-html [--db PATH] [--runs-dir DIR] [--out PATH]` | Write the static HTML report to `.runtime/report.html`. |
| `graph [--db PATH] [--notes [DIR ...]] [--port N]` | Serve the graph app from `web/dist` on 127.0.0.1 (default port 8765). |
| `verify [--suites [NAME ...]]` | Run the full offline verification and write evidence to `.runtime/evidence/`. |

`python scripts/verify.py` is the same as `python -m memora verify`.

`graph --notes` takes one or more existing folders; a bare `--notes` means
no extra folders, so only `uploads/` (and memories) are shown.

Example trial:

```powershell
.\.venv\Scripts\python.exe -m memora trial --fixture dev-history-help-001 --arm on --mode mock --run-id demo-1 --timeout 600
```

## Tests

From the project root, with the venv and Chromium installed:

```powershell
.\.venv\Scripts\python.exe -m pytest -q tests/unit tests/integration tests/security
.\.venv\Scripts\python.exe -m pytest -q tests/e2e
.\.venv\Scripts\python.exe scripts\verify.py
```

`scripts\verify.py` runs all four suites plus the retrieval benchmark and
writes `.runtime/evidence/verify-<timestamp>.json` and `SHA256SUMS`. It
takes about ten minutes on the development host. The end-to-end suite
needs Docker, OpenCode and the built frontend; browser tests additionally
need Chromium.

Frontend checks:

```powershell
cd web
npm test
npm run typecheck
npm run lint
```

## Repository layout

```
memora/          memory store, retrieval, prompt, graph, graph server,
                 note search, upload extraction and storage
runner/          CLI, trial engine, adapters, mock provider, manifests,
                 budget ledger, static HTML report
evaluator/       patch validation/capture/apply and the in-container
                 oracle runner
experiments/     retrieval cases/config, analysis, skill allowlist,
                 draft protocol
web/             React + TypeScript graph app (Vite); web/dist is built
fixtures/dev/    synthetic fixture repos, tasks, seeds and manifests
oracle/          hidden tests and known-good patches
tests/           unit, integration, security and end-to-end suites
scripts/         verification, fixture authoring, Docker agent E2E
docs/            documentation (start at docs/README.md)
spec/, work/     normative specification and work packages
reference/       reviewed architecture and review notes
state/           acceptance matrix, evidence, blockers, review disposition
.runtime/        generated databases, runs, reports and evidence (ignored)
uploads/         saved uploads (ignored, created by the app)
```

## Documentation

- `docs/README.md` - index of every document.
- `docs/ARCHITECTURE.md` - modules, data flow, storage, trust boundaries.
- `docs/DEVELOPMENT.md` - setup, tests, scripts, conventions, problems.
- `docs/API.md` - every HTTP route of the graph server.
- `docs/GRAPH_APP.md` - graph app design and contract.
- `docs/UPLOAD.md` - upload and full-text search contract.
- `docs/RUNBOOK.md` - operational commands and recovery.
- `docs/THREAT_MODEL.md` - threats and controls.
