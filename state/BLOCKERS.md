# Blockers

## B-01 — Live trials gated (WP05/WP06/E2E-06)
- Scope: all real-model smoke/pilot/main runs.
- Root cause: OWNER_AUTHORIZATION.json deny-by-default (allow_live_smoke,
  allow_paid_pilot, allow_paid_main all false; caps 0; provider/model/
  currency/credential path unset). Owner-edit-only; agents must not change.
- Attempts: policy gate implemented fail-closed (unknown cost, missing
  caps/credential path, protocol-hash mismatch all deny); live CLI mode
  verified to deny and record.
- Next action: owner sets flags/caps/provider/model + scoped credential
  path; then WP04 checklist in experiments/EXPERIMENT_PROTOCOL.md.
- Status: GATED (by design, not a defect).

## B-02 — Live gateway/auth path unproven (WP00 spike outcome)
- CORRECTION (owner-directed, 2026-12-12): an earlier assistant message
  implied editing OWNER_AUTHORIZATION.json would be enough to run the
  pilot. That was wrong: **no live adapter is built**. Editing the file is
  necessary but not sufficient — a gateway/credential implementation must
  additionally be built, validated (S03 live subpart, canary/egress), and
  approved. The owner has since explicitly confirmed: no live adapter is
  authorized and none must be built under the current authorization.
- Scope: any future live adapter (mock path is proven; live is not built).
- Root cause: no approved gateway or scoped-credential mechanism exists in
  authorization; host login proxying is not assumed compatible/authorized.
- Attempts: local mock-provider protocol proven end-to-end (host + Docker);
  live adapter intentionally gate-only (raises after gate).
- Next action: owner-approved gateway or scoped revocable credential +
  WP00 smoke criteria (S03 live subpart) before WP05.
- Status: BLOCKED pending owner decision; offline work unaffected.

## B-03 — Vector/embedding retrieval path (optional)
- Scope: all-MiniLM-L6-v2 / hybrid RRF comparison (S09 optional part).
- Root cause: allow_optional_model_download=false and no pre-approved local
  model cache verified; spec forbids silent vector substitution.
- Attempts: FTS5+exact-ID benchmarked (dev+holdout recall@3 1.0 on small
  corpus); embeddings table schema present but unused.
- Next action: owner approves download/cache + revision pinning, then
  benchmark vs FTS at same k; keep FTS if no measurable gain.
- Status: BLOCKED_OPTIONAL.

## B-04 — WP07–WP09 expansions gated
- Scope: pstack live study, graph expansion, training, MCP/harness/UI.
- Root cause: respective OWNER_AUTHORIZATION flags false.
- Attempts: design gates + interfaces only (docs/EXPANSION_NOTES.md);
  typed links exist; skill allowlist infrastructure exists.
- Status: GATED.

## B-05 — Docker-required evaluator (fail-closed)
- Scope: evaluator execution environment.
- Root cause: none on this host (Docker daemon verified; all evals run
  mode=docker). Reviewer P1: a host-subprocess fallback previously executed
  untrusted candidate code on the host when Docker was unavailable —
  **removed**. Docker daemon/image unavailable now returns
  `docker_unavailable_blocked` (passed=false) and scoring is refused.
- Status: RESOLVED (fail-closed); Docker is a hard prerequisite (RUNBOOK).

## B-06 — Host-run (non-Docker) agent variant is NOT isolated
- Scope: E2E-02 host variant (Public staging + clean env).
- Root cause (reviewer P1): the OpenCode child runs as the normal user
  with full host filesystem/network access; clean env/cwd do not isolate.
  Earlier docs overstated this ("unreachable by construction") — corrected
  in THREAT_MODEL/ARCHITECTURE/matrix: host variant is mechanism evidence
  only and is **excluded from S02 isolation evidence**.
- Mitigation: `external_directory: deny` in trial config (speed bump, not
  a boundary); HMAC-signed mock log + pre-run allowlist load raise the
  tamper bar but a same-user agent can still read host files.
- Status: documented residual; isolated configuration = Docker variant (PASS).
