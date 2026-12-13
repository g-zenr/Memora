# MEMORA V0.3 final implementation report (WP00–WP04)

**Verdict: OFFLINE_COMPLETE_LIVE_GATED.** All authorized offline scope is
implemented and verified by execution. Live pilot/main (WP05–06), pstack
study (WP07), graph/training (WP08) and MCP/harness/UI (WP09) remain GATED
by owner authorization (all flags false, all caps 0, spend 0, live
requests 0). No efficacy claim is made from fake/mock results.

## Environment (measured WP00)
Windows 11, Python 3.12.10 (project `.venv`), OpenCode **2.2.7**
(`opencode run --help` confirms `--standalone` + `--format json`),
Docker 29.9.3 daemon OK, SQLite FTS5 OK, ~58 GiB free disk, 16 GiB RAM class
host. Global OpenCode config untouched (clean per-run env only; no host
files read for secrets). OWNER_AUTHORIZATION.json sha256 at intake and in
doctor output: `f54cc926…bbee0` (full hash in evidence).

## What was built
Layout per spec/03: `memora/{store,retrieval,policy,prompt}`,
`runner/{cli,adapters,engine,mock_provider,manifest,budget,fixture_logic}`,
`evaluator/core`, `fixtures/dev/` (3 fixtures), `oracle/` (hidden tests +
known-good, never staged), `experiments/{analysis,retrieval_config.json,
retrieval_cases.json,EXPERIMENT_PROTOCOL.md}`, `tests/{unit,integration,
security,e2e}`, `scripts/{verify.py,verify.ps1,author_fixtures.py,
docker_agent_e2e.py,mock_server_main.py}`, `docs/`, Dockerfiles
(evaluator pinned python:3.12-slim+pytest 9.2.0; agent node:22-slim+
`@opencode/cli@2.2.7`), pyproject (stdlib core, pytest test-only).

CLI: `python -m memora doctor|seed|recall|benchmark-retrieval|trial
(--mode fake|mock|live)|evaluate|report|verify` — all nonzero on failure;
live denies by policy with no fallback.

## Key findings during implementation (root causes, fixed + regression-tested)
1. Mock provider must speak streaming SSE (non-streaming → OpenAI
   "stream ended without finish_reason" retries). Implemented SSE chunks.
2. OpenCode `write` tool arg is `path`, not `file_path` (tool error → fix).
3. **P0-1 reproduced**: staging under the user profile let OpenCode ancestor
   discovery inherit host skills (48-skill class leak in system prompt).
   Fix: stage agent workdirs under `C:\Users\Public\memora-runtime` +
   frozen skill-inventory allowlist abort + planted-canary regression test.
4. Exact-identifier recall scored 0 < threshold (holdout miss). Exact ID is
   now first-class (score 10.0) per spec "exact identifier first".
5. Windows junctions report `is_symlink()=False`: patch capture now also
   rejects reparse points; tests use privilege-free junctions.
6. Read-only copied dirs + OneDrive locks broke cleanup/atomic replace:
   chmod-retry rmtree + bounded-retry atomic writes.
7. Independent review (ds-reviewer, fresh session) found a P0 scoring
   spoof (`sitecustomize.py` os._exit(0) forcing passed=true), unvalidated
   `deleted[]` paths (arbitrary host unlink), an overstated host-variant
   isolation claim, decorative budget ledger, and a host-execution
   evaluator fallback. All fixed + regression-tested: startup-hook patch
   rejection, post-site-init trusted wrapper, attested pytest summary,
   `deleted[]` validation + confinement, Docker-required fail-closed
   evaluator, ledger wired into engine, owner-file intake-manifest drift
   denial, honest host-variant (mechanism-only) documentation. Re-review
   verdict recorded in state/EVIDENCE.md.

## Retrieval results (measured, this machine)
Frozen config `experiments/retrieval_config.json`: threshold **0.433634**
(calibrated on dev cases only, F1-max), k=3, FTS5+exact-ID.
Dev (5 cases): recall@3 1.0, precision@3 0.333 (1 relevant of k=3),
no-answer FP 0.0, latency p50 0.37 ms / p95 0.39 ms.
Holdout (4 cases, untouched by calibration): recall@3 1.0, precision@3
0.333, no-answer FP 0.0, p50 0.37 ms / p95 0.58 ms.
Corpus: 10 seeded memories across 4 projects (+1 wrong-project canary doc) —
small-corpus numbers; not a scale claim. Vector/embedding path:
**BLOCKED_OPTIONAL** (no approved download/cache; `allow_optional_model_download`
false) — FTS-only selected; hybrid not claimed.

## Test evidence (clean-environment rerun)
Command: `.\.venv\Scripts\python.exe scripts\verify.py` →
**83 passed** (unit 50, integration 6, security 14, e2e 13 incl. 6 Playwright report tests), exit 0, after
deleting owned `.runtime` DBs/runs (full clean rebuild). Evidence JSON
`.runtime/evidence/verify-<timestamp>.json` (see state/EVIDENCE.md).
Suites include: E2E-01 fake both arms ×4 fixtures (two history-help
families with positive outcomes); **E2E-02 real OpenCode host-run
(mechanism-only, NOT isolated) AND Docker internal-network (isolated)
variants** (parsed standalone JSON, HMAC-signed mock-boundary treatment
log, skill inventory exact, Docker evaluator pass-on/fail-off); E2E-03
malicious symlink/junction/escape + sitecustomize spoof; E2E-04
crash-resume incl. crash-window adoption/no-duplicate-scoring/cleanup;
E2E-05 clean rerun.
S01–S11 each map to named tests in `state/ACCEPTANCE_MATRIX.json`.
Skipped/xfailed mandatory tests: **none**. Blocked: live subparts only
(E2E-06, S12, S13, vector path) — reported GATED/BLOCKED, never PASS.

## Security posture
See docs/THREAT_MODEL.md. Highlights proven by tests: ancestor-canary
abort; evaluator `--network none` (network-probe patch passes only if
egress denied) with anti-spoof attestation; agent **Docker** container
internal-only network + mock container, cap-drop ALL, non-root,
no-new-privileges (host-run variant is explicitly not isolation);
patch validation (traversal/symlink-junction/binary/oversize/`deleted[]`/
startup-hook tamper); canaries excluded pre-rank, at prompt, and at the
HMAC-signed mock boundary; allowlisted trial env (injected secret keys
asserted absent); fail-closed live/budget gates with intake-manifest
owner-hash drift detection.

## Costs / resources
Offline spend **0**, live requests **0**. Docker images pulled once
(python/node + pytest/opencode) — build-time network only; runtime agent
network is internal-only, evaluator network-none. Proposed live budget: see
experiments/EXPERIMENT_PROTOCOL.md (owner must set caps; estimate only from
an authorized pilot — none performed, so no cost figure is claimed).

## Offline paired report (NOT evidence)
`python -m memora report` over recorded fake/mock runs (chronologically
last run per fixture×mode pair; 5 pairs): on 0.6 vs off 0.0, McNemar
p=0.25, bootstrap 95% CI [20,100] pp — labelled non-empirical in output.
This deterministic mock behaviour must not be cited as model improvement.

## Remaining gated work / first next authorized action
Owner (only) may: (1) decide live gateway/credential path (currently
BLOCKED B-02), (2) set provider/model/currency/caps in
OWNER_AUTHORIZATION.json, (3) approve pilot, then freeze protocol hash for
main. WP07–09 gates in docs/EXPANSION_NOTES.md. First safe next step:
approve-or-defer pilot decision; offline work is complete.

**Correction (2026-12-12, owner-directed):** an earlier assistant summary
implied that editing `OWNER_AUTHORIZATION.json` would by itself enable a
pilot run. That claim is retracted: **no live adapter is built**, and the
owner has confirmed none is authorized. A live gateway/credential
implementation plus WP05 validation would have to be built and approved
first; the authorization file alone enables nothing executable.

## Post-spec addition: static HTML report (owner-approved)
`python -m memora report-html` generates `.runtime/report.html` (static,
no server/CDN): memories with state/project/`may_leave_device`
(local-only text withheld), per-run recall results, pass/fail per
fixture×arm×mode — every fake/mock result labelled NOT EVIDENCE, all
content escaped, hidden tests/known-good patches never read. Covered by
Playwright/Chromium tests in `tests/e2e/test_report_html.py` (in the
verify suite): no console errors, counts vs source data, filters,
warning visibility, script-payload-as-text, local-only canary absence,
loopback/file-only network. Screenshot: `.runtime/report-screenshot.png`.

## Reproduce
`docs/RUNBOOK.md`. No credentials or network needed (after one-time image
builds). Git: local history only if initialized by owner process; no remote
push performed or authorized.
