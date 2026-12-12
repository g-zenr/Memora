# Review closure ledger
Design dispositions from Claude reviews (reference/REVIEW_FINDINGS.md);
status below reflects V0.3 *offline* implementation evidence. Empirical
closure for live-model items requires WP05+ (gated) and is NOT claimed.

| ID | Status | Evidence (offline) |
|---|---|---|
| F1 | DESIGN+TESTED (offline) | Ancestor-skill inheritance reproduced and blocked: Public staging + inventory allowlist abort (security canary test, E2E-02 host+docker) |
| F2 | DESIGN+TESTED (offline) | Skills fixed absent in primary: observed inventories exactly ["opencode","report"] in all mock runs |
| F3 | DESIGN+TESTED (offline) | Trusted runner recalls once per memory-on task; eligible synthetic seeds outbound=true; empty recall recorded (integration/E2E tests) |
| F4 | DESIGN (protocol) | Cohort split 40 primary + 8/8 descriptive in experiments/EXPERIMENT_PROTOCOL.md (draft, owner approval pending) |
| F5 | UNVERIFIED-LIVE | Live-model behaviour items await WP05/E2E-06 (gated); offline deterministic parts tested |
| F6 | DESIGN+TESTED (offline) | Immutable seeds, snapshot sha256, no collector/MCP in primary (store tests) |
| F7 | DESIGN+TESTED (offline) | Eligibility before ranking at runner; canary tests pre-rank/prompt/mock-boundary |
| F8 | DESIGN+TESTED (offline) | Evaluator independence: known-good/bad/no-op + tamper tests, Docker network-none |
| F9 | DESIGN+TESTED (offline) | recall@k at injected k=3 with no-answer + distractors; dev/holdout metrics measured |
| F10 | DESIGN+TESTED (offline) | Author 3 fixtures first; effort measured in docs/FIXTURE_AUTHORING_REPORT.md |
| F11 | DESIGN (deferred) | Skills pilot both cells — WP07 gated, notes in docs/EXPANSION_NOTES.md |
| F12 | DESIGN+TESTED (offline) | Mock gateway protocol proven locally (host+docker); live gateway B-02 |
| F13 | UNVERIFIED-LIVE | Any real-model efficacy/injection-resistance claim — requires WP05/06, none made |
| P0-1 | TESTED (offline) | Canary ancestor abort test; Public staging; docker variant clean |
| P0-2 | DEFERRED-BY-DESIGN | Primary proves clean skill condition; WP07 explicit-invocation study gated |
| P0-3 | TESTED (offline) | Runner-injected recall; outbound-eligible synthetic seeds; empty-recall logging |
| P0-4 | DESIGN (protocol) | Separate cohorts; count subject to owner-approved feasibility (draft protocol) |
| P1-1 | TESTED | `opencode run --standalone --format json` verified (doctor + E2E-02 parsed events) |
| P1-2 | BLOCKED (B-02) | Gateway unproven for live; mock-only proven; no host-login proxying assumed |
| P1-3 | TESTED (offline) | Eligibility inside runner before rank/assembly; gateway leak-check n/a offline |
| P1-4 | TESTED (offline) | No MCP/memory endpoint in agent env (staged inventory + docker runs) |
| P1-5 | TESTED | recall@3 + no-answer FP + latency reported (benchmark evidence) |
| P1-6 | TESTED (offline) | Immutable snapshots; runner invokes OpenCode directly; no unused platform machinery in core |
| P1-7 | TESTED | 3 fixtures authored; effort/storage/runtime measured (authoring report) |
| P1-8 | DEFERRED-BY-DESIGN | Primary pilot = memory-only; WP07 separate skills pilot gated |

Independent ds-reviewer passes (fresh sessions, own probes in temp copies):
- Round 1: REQUEST CHANGES — 1 P0 (sitecustomize spoof), 4 P1 (deleted[]
  unlink, host-variant overclaim, decorative ledger/no drift check, host
  evaluator fallback), 12 P2. Verified: no fake green (58 passed reproduced
  independently), specs/oracle unmodified, owner hash intact.
- Round 2 (fix verification): P1-2/P1-3/P1-4/P1-5/P2-6/P2-8/P2-11 RESOLVED;
  P0-1 partially — sitecustomize family dead but candidate pytest.py could
  shadow the test runner inside the wrapper.
- Round 3 (P0 recheck): import-before-path + pristine path allowlist +
  pytest-shadow bans; verdict recorded in state/EVIDENCE.md final block.
S04 stays not-PASS until round 3 confirms; see matrix.
