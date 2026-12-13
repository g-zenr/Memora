# Runbook (Windows, this host)

Prereqs: Python 3.12, Docker Desktop running, OpenCode 2.2.7 installed.
No network, paid model, GPU, or credentials required for the offline suite
(Docker image builds pull pinned base images + pytest / `@opencode/cli`
once; cached thereafter).

## Setup (once)
```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install pytest==9.2.0 playwright==1.66.0
$env:PLAYWRIGHT_BROWSERS_PATH="$PWD\.runtime\ms-playwright"
.\.venv\Scripts\python.exe -m playwright install chromium
.\.venv\Scripts\python.exe scripts\author_fixtures.py   # regenerate blob manifests/seeds (idempotent)
```

## Static HTML report (no server)
```powershell
.\.venv\Scripts\python.exe -m memora report-html        # writes .runtime\report.html
```
Open the file in a browser. Local-only memory text is withheld, all
content escaped, fake/mock labelled NOT EVIDENCE. Playwright tests
(Chromium, project browsers path above) live in
`tests/e2e/test_report_html.py` and run as part of `scripts\verify.py`.

## Verify everything (final acceptance)
```powershell
.\.venv\Scripts\python.exe scripts\verify.py
# or: powershell -File scripts\verify.ps1
```
Runs doctor-backed benchmark + pytest suites unit/integration/security/e2e
(58 tests incl. real OpenCode host + Docker variants and Docker evaluator).
Exit nonzero if any suite fails. Evidence JSON lands in `.runtime/evidence/`.

## Individual commands
```powershell
.\.venv\Scripts\python.exe -m memora doctor
.\.venv\Scripts\python.exe -m memora seed
.\.venv\Scripts\python.exe -m memora benchmark-retrieval --freeze
.\.venv\Scripts\python.exe -m memora recall --project dev-history-help-001 --fixture dev-history-help-001 --query "refund amount capped item price"
.\.venv\Scripts\python.exe -m memora trial --fixture dev-history-help-001 --arm on --mode fake --run-id demo-1
.\.venv\Scripts\python.exe -m memora trial --fixture dev-history-help-001 --arm on --mode mock --run-id demo-2 --timeout 600
.\.venv\Scripts\python.exe scripts\docker_agent_e2e.py --arm on
.\.venv\Scripts\python.exe -m memora report
.\.venv\Scripts\python.exe -m memora trial --fixture dev-history-help-001 --arm on --mode live   # denied by policy (expected)
```

## Resume / recovery
Run state is on disk: `.runtime/runs/<run-id>/manifest.json` (+patch.json,
evaluation.json). To finish an interrupted run after `patch_captured`:
`python -m memora evaluate --run-id <id>` (duplicate scoring is refused).
Cleanup of one run's staged work (evidence retained):
`runner.engine.cleanup_owned(ROOT, run_id)`.

## Clean-environment rerun
Delete `.runtime/memory.db`, `.runtime/test-memory.db`, `.runtime/runs`
(owned disposable artifacts only), then run `scripts\verify.py`. First run
rebuilds DBs from fixture seeds, images from Dockerfiles if absent.

## Notes
- Agent workdirs stage under `C:\Users\Public\memora-runtime\<run-id>` —
  required so OpenCode ancestor discovery cannot inherit host skills (S01).
- Live/training flags in OWNER_AUTHORIZATION.json are owner-edit-only;
  agents must not modify them. WP05–WP09 stay GATED until owner approves.

## Note graph

Build the frontend into `web\dist` first (see `web\`; the server fails with a
clear message naming `web/dist/index.html` when it is missing), then:

```powershell
.\.venv\Scripts\python.exe -m memora graph [--notes <folder> ...] [--port 8765] [--db <path>]
```

Serves the graph app at `http://127.0.0.1:8765/` (127.0.0.1 only). The page
polls `GET /api/graph` every 3 s; the payload rebuilds only when a note file
or the database changes. "Semantic" links are TF-IDF word vectors, not neural
embeddings.

Uploaded files (`.txt`, `.md`, `.pdf`, `.docx`; limits and exact API shapes
in `docs/UPLOAD.md`) are stored as Markdown sections under `uploads/<id>/`
(git-ignored) and appear in the graph on its next poll; each saved upload
can be listed and deleted from the UI. PDF extraction needs the pinned
`pypdf` dependency (see `pyproject.toml`).
