# Architecture (as built, WP00–WP04)

Trusted runner (Python 3.12, stdlib only in core) → per-project SQLite store
(FTS5) → eligibility/freshness filter → retrieval (exactly once per
memory-on trial) → deterministic prompt envelope → agent (fake adapter |
real OpenCode CLI + local mock provider — Docker internal-network
container = isolated configuration; host-run under `C:\Users\Public` =
mechanism-only, NOT isolated) → frozen patch (JSON + sha256 manifest) →
separate evaluator (Docker `memora-evaluator:1` REQUIRED, network none,
non-root, caps dropped, trusted wrapper + output attestation; Docker
unavailable ⇒ scoring blocked fail-closed) → results/analysis.

## Modules
- `memora/store.py` — schema v1 migrations, canonical content hashes, seed
  verifier, transactional import, snapshot export/import w/ manifest sha256,
  FTS5 external-content triggers, embeddings table (derived, unused: vector
  path BLOCKED_OPTIONAL, no approved model/download).
- `memora/policy.py` — deny-by-default owner authorization loader + hash,
  live_gate fail-closed logic, atomic JSON writes.
- `memora/retrieval.py` — pre-rank eligibility (project/verified/
  may_leave_device/freshness via git-blob manifest), parameterized FTS5
  (quoted terms), exact-identifier first-class match, bm25 scores,
  dev-calibrated abstention threshold (frozen in
  `experiments/retrieval_config.json`), deterministic tie-break by id.
- `memora/prompt.py` — fixed common instructions both arms; history as
  labeled untrusted fenced JSON with delimiter escaping; 1500-token budget
  (chars/4 conservative estimate, flagged unverified) dropping lowest-ranked
  tail; canary guard.
- `runner/engine.py` — staging (Public runtime base, outside user-profile
  ancestors), one recall, prompt freeze, adapter dispatch, patch capture,
  single evaluation, manifest transitions, owned cleanup.
- `runner/adapters.py` — `FakeAdapter` (labelled test double),
  `MockOpenCodeAdapter` (real `opencode run --standalone --format json`,
  clean allowlisted env, skill-inventory abort), `LiveAdapter` (gate-only).
- `runner/mock_provider.py` — loopback OpenAI-compatible streaming (SSE)
  mock server; deterministic tool actions via `runner/fixture_logic.py`.
- `runner/budget.py` — atomic reservation ledger (offline = zero cost).
- `evaluator/core.py` — patch validation/capture/apply + Docker evaluator.
- `experiments/analysis.py` — exact McNemar, seeded pair-bootstrap CI.
- `scripts/docker_agent_e2e.py` — Docker-agent E2E-02 variant runner.

## CLI contract (`python -m memora …`)
doctor, seed, recall, benchmark-retrieval [--freeze], trial --mode
fake|mock|live, evaluate --run-id, report, verify. Live denies by policy;
no mode ever falls back to another. See docs/RUNBOOK.md.

## Data
All data synthetic. Seeds carry provenance (`synthetic://`), explicit
boolean `may_leave_device`, evidence with git-blob dependency hashes.
Fixture repos/oracle/seeds separated; agent staging inventory asserted.
No MCP/REST/Postgres/Redis in primary trial.
