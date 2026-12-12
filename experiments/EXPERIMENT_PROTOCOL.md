# Experiment protocol — DRAFT for owner approval (WP04)

Status: **DRAFT, not frozen, not owner-approved.** Hash this file and set
`approved_protocol_sha256` in OWNER_AUTHORIZATION.json (owner only) before
any live main study. Pilot requires separate flags/caps.

## Question
Effect of injecting verified, eligibility-filtered cross-session history
(trusted-runner recall, once per memory-on task) on hidden-test pass rate,
vs identical prompt with no history. Skills fixed off/absent both arms
(primary study). Treatment = recall+injection, not autonomous recall/training.

## Design (proposed, subject to authoring feasibility)
- Primary: 40 independent history-help tasks × 2 arms = 80 runs.
- Descriptive harm cohorts: 8 irrelevant-history + 8 stale/wrong × 2 = 32.
- Total main: 112 runs. Pilot (separate approval): 10 dev tasks × 2 = 20,
  difficulty target 30–70% baseline on pilot only; no efficacy claim.
- One independent unit per task family. Paired arms, randomized within-pair
  order (recorded seed), interleaved, fresh repo copies/sessions, identical
  model/config/tools/timeout/budget. No carryover, no oracle feedback.
- Retrieval frozen pre-main: FTS5+exact-ID, k=3, threshold from dev
  calibration (current frozen dev threshold 0.433634 — re-freeze on final
  dev corpus). Vector path excluded unless separately approved + benchmarked.
- Freeze before main: task set, oracle, seeds snapshot hash, retrieval
  config, prompt template, analysis script (`experiments/analysis.py`),
  this protocol hash. No peeking/tuning during main.

## Outcomes / analysis (predeclared)
Primary: binary hidden-test pass per task. Report paired rates, difference
(pp), discordant counts, exact two-sided McNemar, seeded pair-bootstrap 95%
CI, per-task raw table. Harm cohorts reported separately (no noninferiority
gate). Secondary: empty-recall rate, recall ids/scores, time, tokens/tool
calls (or "unknown"), cost (or "unavailable"), safety/false-completion
events, missing pairs + sensitivity.

## Invalidity (predeclared)
Technical invalid (excluded, retained, counted): contamination/leak,
oracle integrity failure, provider outage/launch failure (retry cap 2,
same terms both arms). Valid outcomes: wrong/no-op patch, refusal, timeout,
empty recall.

## Budget (placeholder — owner must fill)
Provider/model/currency/caps all currently unset (spend = 0). Estimate only
from an authorized pilot; reserve worst-case per run in the ledger before
any request; unknown cost = stop. No subscription-unlimited assumption.

## Activation checklist (WP05 pilot / WP06 main)
S01–S11 PASS in state/ACCEPTANCE_MATRIX.json (live-applicable parts),
actual gateway/auth validation (currently BLOCKED — see BLOCKERS.md B-02),
skill inventory re-verified per run, owner flags + caps + protocol hash set.
Offline fake/mock results in this repo are NOT evidence for any effect.
