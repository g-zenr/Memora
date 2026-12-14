# Documentation index

All documentation in the repository, one line each. Start with the project
README and the runbook; the rest is reference material.

## Start here

- [`../README.md`](../README.md) - what MEMORA is, honest status, quick start, CLI and test summary.
- [`RUNBOOK.md`](RUNBOOK.md) - Windows commands for setup, verification, individual trials, recovery and the graph app.
- This index.

## Using

- [`GRAPH_APP.md`](GRAPH_APP.md) - graph app design, HTTP contract of the read endpoints, UI behaviour and test hooks.
- [`UPLOAD.md`](UPLOAD.md) - supported file types, extraction, limits, storage layout and the upload/search API shapes.
- [`API.md`](API.md) - every HTTP route of `memora/graph_server.py`: methods, headers, parameters, limits, responses and errors.

## Developing

- [`ARCHITECTURE.md`](ARCHITECTURE.md) - the Python packages module by module, the web app, data flow, where data lives and trust boundaries.
- [`DEVELOPMENT.md`](DEVELOPMENT.md) - setup, every test suite and script, frontend scripts, conventions and common problems.
- [`THREAT_MODEL.md`](THREAT_MODEL.md) - assets, boundaries, threats and controls for the offline scope, plus what is not claimed.

## Specification and governance

- [`../MASTER_GOAL.md`](../MASTER_GOAL.md) - canonical goal, mandatory read order, scope and completion rules.
- [`../README_START_HERE.md`](../README_START_HERE.md) - how the implementation run was started and what the owner authorization boundary means.
- [`../AGENTS.md`](../AGENTS.md) - repository agent instructions and safety boundaries.
- [`../SPEC_v0.3.md`](../SPEC_v0.3.md) - the proposed v0.3 experimental architecture and readiness criteria.
- [`../BUILD_PROMPT.md`](../BUILD_PROMPT.md) - the build brief that changed parts of the spec; it wins where the two differ.
- [`../spec/01_AUTHORIZATION.md`](../spec/01_AUTHORIZATION.md) - owner authorization, budgets, resource and credential policy.
- [`../spec/02_EXECUTION_LOOP.md`](../spec/02_EXECUTION_LOOP.md) - the non-stop execution protocol used to build the project.
- [`../spec/03_ARCHITECTURE_SECURITY.md`](../spec/03_ARCHITECTURE_SECURITY.md) - repository layout, CLI contracts, isolation and security requirements.
- [`../spec/04_MEMORY_RETRIEVAL.md`](../spec/04_MEMORY_RETRIEVAL.md) - memory schema, eligibility, retrieval, prompt envelope and freshness rules.
- [`../spec/05_EXPERIMENT_PROTOCOL.md`](../spec/05_EXPERIMENT_PROTOCOL.md) - research protocol, arms, fixtures, analysis and power.
- [`../spec/06_TEST_ACCEPTANCE.md`](../spec/06_TEST_ACCEPTANCE.md) - mandatory gates and acceptance criteria.
- [`../spec/07_EVIDENCE_DELIVERY.md`](../spec/07_EVIDENCE_DELIVERY.md) - evidence format, final report and durability requirements.
- [`../work/00_PREFLIGHT.md`](../work/00_PREFLIGHT.md) - WP00: feasibility, environment and model gateway.
- [`../work/01_RUNNER_FIXTURES.md`](../work/01_RUNNER_FIXTURES.md) - WP01: isolated execution, oracle and fixtures.
- [`../work/02_MEMORY.md`](../work/02_MEMORY.md) - WP02: persistent store, recall policy and prompts.
- [`../work/03_RETRIEVAL_E2E.md`](../work/03_RETRIEVAL_E2E.md) - WP03: offline benchmarks, full end-to-end runs and remediation.
- [`../work/04_READINESS.md`](../work/04_READINESS.md) - WP04: readiness and the owner gate.
- [`../work/05_06_LIVE_STUDY.md`](../work/05_06_LIVE_STUDY.md) - WP05-WP06: the conditional live pilot and main study (gated).
- [`../work/07_09_EXPANSION.md`](../work/07_09_EXPANSION.md) - WP07-WP09: the long-term vision and its activation rules (gated).
- [`../reference/MEMORA_V0.3_Experimental_Architecture.md`](../reference/MEMORA_V0.3_Experimental_Architecture.md) - the reviewed architecture this implementation follows.
- [`../reference/REVIEW_FINDINGS.md`](../reference/REVIEW_FINDINGS.md) - findings that drove the review disposition.
- [`../reference/Claude_First_Review.txt`](../reference/Claude_First_Review.txt) - the first independent review of the original proposal.
- [`../experiments/EXPERIMENT_PROTOCOL.md`](../experiments/EXPERIMENT_PROTOCOL.md) - the draft live-study protocol; not frozen and not owner-approved.
- [`EXPANSION_NOTES.md`](EXPANSION_NOTES.md) - design gates and interfaces for WP07-WP09; nothing is activated.
- [`../OWNER_AUTHORIZATION.json`](../OWNER_AUTHORIZATION.json) - the deny-by-default owner policy; owner-edit only, read by the runner.
- [`../GOAL_STATE.json`](../GOAL_STATE.json) - the implementation ledger and current terminal status.
- [`../state/ACCEPTANCE_MATRIX.json`](../state/ACCEPTANCE_MATRIX.json) - every acceptance gate with its status and evidence.
- [`../state/EVIDENCE.md`](../state/EVIDENCE.md) - append-only record of executed checks and their results.
- [`../state/BLOCKERS.md`](../state/BLOCKERS.md) - open blockers and their root causes.
- [`../state/REVIEW_DISPOSITION.md`](../state/REVIEW_DISPOSITION.md) - review findings and how each was closed.

## Historical reports

- [`../MEMORA_Review.md`](../MEMORA_Review.md) - independent architecture review of the v0.1 draft.
- [`../MEMORA_Review_v0.2.md`](../MEMORA_Review_v0.2.md) - re-review of the v0.2 architecture.
- [`FINAL_IMPLEMENTATION_REPORT.md`](FINAL_IMPLEMENTATION_REPORT.md) - the WP00-WP04 final report and its measured environment.
- [`FIXTURE_AUTHORING_REPORT.md`](FIXTURE_AUTHORING_REPORT.md) - what the four development fixtures contain and how they were generated.
- [`../START_GOAL.txt`](../START_GOAL.txt) - the goal prompt used for the implementation run.
