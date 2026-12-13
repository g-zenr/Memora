# Evidence ledger
Append-only. All entries are actual executions on this host (Windows 11,
Python 3.12.10 venv, OpenCode 2.2.7, Docker 29.9.3). Sanitized; no secrets.

## 2026-12-12 — Intake + preflight (WP00)
- Read mandatory order: AGENTS.md, MASTER_GOAL.md, OWNER_AUTHORIZATION.json
  (sha256 f54cc9266fb81705ca9f357e6a8978e19026b861cf8b9e2d5d43797dfe2bbee0,
  all live/training flags false, caps 0), GOAL_STATE.json (NOT_STARTED),
  spec/01–07, reference architecture + findings, work/00–07_09, state/*.
- Env: python 3.12.10, opencode v2.2.7 (`run --help` shows --standalone,
  --format json), docker 29.9.3 daemon OK, FTS5 OK, ~58 GiB free disk.
- Spike: clean HOME under C:\Users\Public + local mock provider — OpenCode
  connects, requires streaming SSE (root cause of initial retries).

## 2026-12-12 — WP00–WP03 implementation + iterative fixes
- Built store/policy/retrieval/prompt, runner (fake/mock/live-gated),
  Docker evaluator, 3 fixtures + oracle, CLI, analysis.
- Fixes with regression tests: SSE streaming; write-tool `path` arg;
  P0-1 ancestor skill leak (chosen staging under C:\Users\Public +
  inventory allowlist abort; reproduced leak first under user profile);
  exact-identifier scoring; Windows junction reparse rejection;
  read-only-dir cleanup; OneDrive atomic-replace retry.

## 2026-12-12 — Retrieval benchmark (measured)
- `python -m memora benchmark-retrieval --freeze` → threshold 0.433634
  (dev-calibrated). Dev: recall@3 1.0, precision@3 0.333, no-answer FP 0.0,
  latency p50 ~0.4ms p95 ~0.5ms. Holdout: recall@3 1.0, precision@3 0.333,
  FP 0.0. Vector path BLOCKED_OPTIONAL (B-03).

## 2026-12-12 — Suite runs (targeted, then full)
- tests/unit: 40 passed. tests/integration: 5 passed (~91s).
  tests/security: 7 passed (incl. ancestor-canary abort, network-none proof).
  tests/e2e: 6 passed incl. real OpenCode host + Docker variants.
- Docker-agent variant: `scripts/docker_agent_e2e.py --arm on|off` —
  internal-only network, mock container, skill inventories [opencode,
  report], canaries absent, evaluator docker PASS(on)/FAIL(off).

## 2026-12-12 — Clean-environment final verification (WP04)
- Deleted owned .runtime/memory.db, test-memory.db, runs/,
  docker-agent-e2e/ (regenerable artifacts only), then:
  `.\.venv\Scripts\python.exe scripts\verify.py` → **58 passed, exit 0**
  (unit 40 / integration 5 / security 7 / e2e 6).
- Evidence JSON: `.runtime/evidence/verify-20261212T213704Z.json`
  (superseded by the post-review final rerun entry below).
- `python -m memora report` → 4 fake/mock pairs, on 0.5/off 0.0,
  McNemar p=0.5 — labelled NOT empirical (`.runtime/report.json`).
- Live requests 0, trial spend 0 throughout. OWNER_AUTHORIZATION.json
  unchanged (hash re-verified by doctor in verify evidence).

## 2026-12-12 — Independent review rounds (ds-reviewer, fresh sessions)
- Round 1: REQUEST CHANGES — P0 sitecustomize spoof (candidate file forced
  passed=true), P1 deleted[] unlink, host-variant overclaim, decorative
  ledger/no owner-drift check, host evaluator fallback; 12 P2. Independently
  reproduced 58 passed; specs/oracle untouched; owner hash intact.
- Fixes: startup-hook/runner-shadow patch rejection, pristine-file
  allowlist, trusted wrapper importing pytest before candidate path,
  attested summary, deleted[] validation+confinement, Docker-required
  fail-closed evaluator, ledger wired in engine, MANIFEST drift denial,
  honest host-variant docs, signed mock log, crash-window adoption,
  gate-aware verify (+code_sha256, SHA256SUMS), 4th fixture (pagination).
- Round 2: P1-2/3/4/5 + P2-6/8/11 RESOLVED; P0 half — pytest.py shadow
  bypass found. Fixed (import-before-path + allowlist + shadow bans).
- Round 3: P0 vector RESOLVED (all shadow payloads rejected, known-good
  passes, no-op fails). Residual in-process monkeypatch (Function.runtest
  replacement) closed further with trusted-plugin hook/snapshot
  attestation (regression test passes); residual documented in THREAT_MODEL.
- Also fixed en route: parallel-request race corrupting signed mock log
  (lock added; docker E2E green after).

## 2026-12-12 — FINAL clean verification (terminal checkpoint)
- Deleted owned .runtime DBs/ledger/runs/docker-agent-e2e, then:
  `.\.venv\Scripts\python.exe scripts\verify.py` → **77 passed, exit 0**
  (unit 50 / integration 6 / security 14 / e2e 7; no skips).
- Evidence: `.runtime/evidence/verify-20261212T224512Z.json`
  (sha256 in `.runtime/evidence/SHA256SUMS`),
  code_sha256 `e6f7d7b6d1877c5e3a510d02159dd4c7ed28505991f5888f2ce1e9c314ad3098`.
  Benchmark in evidence: dev recall@3 1.0 prec@3 0.333 FP 0.0 p95 0.39ms;
  holdout recall@3 1.0 prec@3 0.333 FP 0.0 p95 0.58ms; threshold 0.433634.
- `memora report`: 5 fake/mock pairs, on 0.6/off 0.0, McNemar p=0.25 —
  labelled NOT empirical (`.runtime/report.json`).
- Terminal state: OFFLINE_COMPLETE_LIVE_GATED (GOAL_STATE.json).
  Live requests 0, spend 0, OWNER_AUTHORIZATION.json unchanged.
  WP05–WP09 GATED (B-01/B-02/B-04). First next action: owner pilot decision.

## 2026-12-13 — Owner-approved addition: static HTML report + Playwright
- Owner explicitly confirmed: NO live adapter authorized/built;
  OWNER_AUTHORIZATION.json untouched. Earlier assistant claim that editing
  it would enable a pilot RETRACTED (no live adapter exists; see
  docs/FINAL_IMPLEMENTATION_REPORT.md correction + BLOCKERS B-02).
- Added `python -m memora report-html` (runner/report_html.py): static
  file, no server/CDN; memories w/ state/project/may_leave_device
  (local-only text withheld), per-run recall, pass/fail per fixture×arm;
  fake/mock labelled NOT EVIDENCE; all content escaped.
- Playwright 1.66.0 (project .venv) + Chromium (.runtime/ms-playwright):
  tests/e2e/test_report_html.py (6 tests) — no console errors, counts vs
  source DB/manifests, filters, warning visible, script-payload memory
  rendered as text (window.__pwned unset), local-only canary absent,
  file://-only requests. Screenshot: .runtime/report-screenshot.png.
- Clean rerun `scripts\verify.py` → **83 passed, exit 0**
  (unit 50 / integration 6 / security 14 / e2e 13);
  evidence verify-20261213T052913Z.json, code_sha256
  a2b6408574fa4aec3d040617c40d759a227bdde8ccea7cca87d87987ca1cf04f.
- Terminal state unchanged: OFFLINE_COMPLETE_LIVE_GATED; live 0 / spend 0.
