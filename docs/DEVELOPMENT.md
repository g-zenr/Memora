# Development

## Setup

Requirements: Python 3.12+, Node.js 18+ with npm, Docker Desktop for
scoring, the OpenCode CLI for mock trials and their tests, and a Playwright
Chromium build for browser tests.

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -e ".[test]"
```

`.[test]` installs the runtime dependency (`pypdf`, pinned) and the test
dependencies (`pytest`, `playwright`, both pinned). Running from the
repository root also works without installing the package, because the
root is on `sys.path`; installing is the simplest way to get the pinned
dependencies.

Frontend:

```powershell
cd web
npm ci
npm run build
cd ..
```

`web/dist` is a build artifact and is not committed. The Python server
refuses to start without it and names the missing file.

Browser tests need a Chromium build in a directory that stays stable
between the install and the test run:

```powershell
$env:PLAYWRIGHT_BROWSERS_PATH = "$PWD\.runtime\ms-playwright"
.\.venv\Scripts\python.exe -m playwright install chromium
```

Set `PLAYWRIGHT_BROWSERS_PATH` in every shell that runs the browser tests.
Both browser test files default to the project's `.runtime\ms-playwright`
when the variable is unset.

Check the environment before debugging anything else:

```powershell
.\.venv\Scripts\python.exe -m memora doctor
```

`doctor` reports Python, SQLite FTS5, the OpenCode executable and whether
it supports `run --standalone --format json`, Docker, free disk, the owner
authorization file (and its hash), the fixture ids and the retrieval
config. It exits nonzero when a core check fails.

## Test suites

The suites live under `tests/` and are plain pytest, configured in
`pyproject.toml` (`testpaths = ["tests"]`). Tests generate their own
synthetic data; almost all of them use temporary directories. Some
end-to-end tests write runs and reports under `.runtime/`, which is
git-ignored and disposable.

| Suite | Files | What it covers | Extra requirements |
|---|---|---|---|
| `tests/unit/` | `test_store.py`, `test_retrieval.py`, `test_prompt_policy.py`, `test_analysis_patch.py`, `test_graph.py`, `test_uploads.py` | Schema, seeds, snapshots, hashes; eligibility, ranking, calibration; prompt envelope, budget, canaries, policy gates; patch validation and analysis; graph building, ghosts, staleness, privacy, limits; upload extraction, sectioning, storage, search. | None. |
| `tests/integration/` | `test_fake_e2e.py`, `test_graph_server.py`, `test_upload_server.py` | Seed to fake-adapter trial to Docker evaluation; graph HTTP routes, ETag, Host checks, static files, rebuild cache; upload endpoints, write safety and error statuses. | Docker for the scored fake E2E. Server tests use port 0 and temporary projects. |
| `tests/security/` | `test_security.py` | Host-skill canaries, clean environment, prompt containment, local-only and wrong-project leakage, patch rejection. | OpenCode and Docker for the mock/evaluator parts. |
| `tests/e2e/` | `test_e2e_mock.py`, `test_e2e_mock_docker.py`, `test_e2e_recovery.py`, `test_report_html.py`, `test_graph_app.py` | Real OpenCode CLI against the local mock provider on the host and in Docker; malicious patch and crash/resume recovery; static report and graph app in Chromium. | OpenCode, Docker, built `web/dist`, Playwright Chromium. |

Run everything:

```powershell
.\.venv\Scripts\python.exe -m pytest -q
.\.venv\Scripts\python.exe scripts\verify.py
```

Run one suite, file or test:

```powershell
.\.venv\Scripts\python.exe -m pytest -q tests/unit
.\.venv\Scripts\python.exe -m pytest -q tests/integration/test_upload_server.py
.\.venv\Scripts\python.exe -m pytest -q tests/unit/test_graph.py -k local_only
```

`scripts/verify.py` is the acceptance entry point. It:

- requires every mandatory suite file to exist (deleting a test makes it
  fail loudly);
- runs the `unit`, `integration`, `security` and `e2e` suites in separate
  pytest processes with a 30-minute timeout each;
- runs the retrieval benchmark without freezing the config, and fails if
  dev recall collapses;
- writes `.runtime/evidence/verify-<timestamp>.json`, a SHA-256 of the
  code packages, and updates `.runtime/evidence/SHA256SUMS`;
- exits nonzero if any suite fails or the benchmark collapses.

A narrowed run (`verify.py --suites unit`) still exits with `ok: false`
and prints `PARTIAL`: only the full set can pass, by design.

On the development host the unit, integration and security suites took
about five minutes, and the full verification about ten. Docker image
builds and the Playwright browser download happen once and are cached.

## Scripts

| Script | Use |
|---|---|
| `scripts/verify.py [--suites ...]` | Cross-platform wrapper for `python -m memora verify`. |
| `scripts/verify.ps1 [--suites ...]` | PowerShell wrapper around `scripts/verify.py`; falls back to `python` when `.venv` is absent. |
| `scripts/author_fixtures.py` | Regenerates fixture `manifest.json` and `seeds.json`, the wrong-project seed file, the oracle `known_good.json` files and `fixtures/dev/AUTHORING_REPORT.json`. Idempotent; run it only when you intentionally change fixture content. |
| `scripts/docker_agent_e2e.py --arm on\|off` | Runs the Docker agent variant of E2E-02 and writes `.runtime/docker-agent-e2e/<tag>/evidence.json`. The test builds `memora-agent:1` from `Dockerfile.agent` if it is missing. |
| `scripts/mock_server_main.py` | Container entry point for the mock provider; used by the Docker agent variant, not run directly. |
| `scripts/check_goal_pack.py` | Checks that the starter pack's files and JSON are present. It is a structure check, not a product test, and is not part of `verify`. It currently exits nonzero: it asserts a 19-gate acceptance matrix, while `state/ACCEPTANCE_MATRIX.json` now has 20 gates. |

The evaluator image `memora-evaluator:1` is built on demand from
`Dockerfile.evaluator` and rebuilt when `run_eval.py`, `trusted_plugin.py`
or the Dockerfile changes.

## Frontend scripts

Run from `web/`:

| Script | What it does |
|---|---|
| `npm run dev` | Vite dev server on `127.0.0.1:5173`, proxying `/api` to `http://127.0.0.1:8765`. Start the Python graph server too. |
| `npm run build` | `tsc --noEmit` for the app then `vite build` into `web/dist`. |
| `npm run preview` | Serves the build on `127.0.0.1:4173` with the same API proxy. |
| `npm run typecheck` | Type-checks the app and the Vite config. |
| `npm run lint` / `npm run lint:fix` | ESLint over the project. |
| `npm run format` / `npm run format:check` | Prettier write / check. |
| `npm test` | Vitest in jsdom over `src/**/*.{test,spec}.{ts,tsx}`. |

`npm test` does not need the Python server, Docker or a browser.

## Conventions

- Python is 3.12+, fully typed with modern syntax (`from __future__ import
  annotations`, `X | None`, dataclasses, `TypedDict`). The runtime core is
  standard library only; `pypdf` is the single third-party runtime
  dependency and is imported only when a PDF is extracted.
- The CLI prints JSON to stdout, including handled errors
  (`{"ok": false, ...}`), and returns a nonzero exit code on failure. Some
  commands let unexpected exceptions surface as a traceback. No command silently falls
  back to another mode or provider.
- Safety checks fail closed: unknown cost, missing caps, missing files,
  unreadable fixtures, missing Docker and unattested evaluator output all
  deny or block rather than degrade.
- Anything fake or mocked is labelled as such in output, reports and
  documentation. Mock results are never described as empirical evidence.
- Data is synthetic unless a user uploads their own local file. Trial code
  writes only to owned locations (`.runtime/`, the staging base, temp
  directories) and refuses duplicate runs.
- JSON state is written atomically with a temporary file plus replace, and
  a bounded retry for transient Windows/OneDrive locks.
- TypeScript is strict, tests sit beside the code they test, imports use
  `.js` suffixes, and the app has no external assets or network calls.
- Fixtures and oracle files are byte-sensitive. `.gitattributes` marks
  `fixtures/**` and `oracle/**` as `-text` so Git never converts line
  endings; the blob hashes in manifests and seed evidence are computed
  over exact bytes.

## Common problems

**`frontend build not found: ...web/dist/index.html does not exist`** -
run `npm ci` and `npm run build` in `web/`, then start the server again.

**Trials finish with `mode: docker_unavailable_blocked`** - Docker Desktop
is not running or the image could not be built. Start Docker and rerun;
scoring never falls back to host execution.

**`opencode executable not found; real integration blocked`** - install
the OpenCode CLI so `opencode --version` works, and confirm `opencode run
--help` lists `--standalone` and `--format`. `memora doctor` checks both.

**Browser tests cannot find Chromium** - set `PLAYWRIGHT_BROWSERS_PATH` to
the same directory used for `playwright install chromium`, or install the
browser into the default path for the current user.

**`duplicate run refused: staged work exists for <run-id>`** - a previous
run with that id left its staging directory. Use a new `--run-id`, or
remove that run's owned staging directory with
`runner.engine.cleanup_owned(ROOT, run_id)`; the run's evidence in
`.runtime/runs/<run-id>/` is kept.

**Port 8765 is already in use** - pass `--port` with another value. The
Host and Origin checks follow the bound port automatically.

**`--notes` with no folder** - a bare `--notes` means "no extra note
folders"; only `uploads/` is then indexed. Pass at least one directory, or
omit the flag to use the defaults (`docs`, `spec`, `work`, `state`,
`uploads` and root-level Markdown files).

**Freshness tests fail after editing a fixture** - the manifests and seed
evidence hold git-blob hashes of the exact bytes. Restore the files from
Git (`git checkout -- fixtures oracle`) or, if the change is intended, run
`scripts\author_fixtures.py` and commit the regenerated manifests, seeds
and known-good files together. Do not let an editor or Git convert line
endings in `fixtures/` or `oracle/`.

**Upload rejected** - `413` is a size/page/section/extracted-text limit,
`415` an unsupported extension, `422` unreadable, encrypted, DTD,
invalid-UTF-8 or text-free content, `400` a malformed request. The exact
limits are in `docs/UPLOAD.md` and `docs/API.md`.

**Tests leave state behind** - `.runtime/` is disposable. To start clean,
remove `.runtime/memory.db`, `.runtime/test-memory.db` and
`.runtime/runs`, then rerun the suite; databases are rebuilt from the
fixture seeds.
