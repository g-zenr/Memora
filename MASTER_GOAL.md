# Canonical goal — MEMORA V0.3
Implement a reproducible local experimental platform testing whether verified cross-session memory improves OpenCode coding task success. Build actual persistent SQLite memory, retrieval, trusted prompt assembly, isolated trial execution, hidden oracle, test fixtures, evaluation, recovery, documentation and evidence. Preserve the full future vision (pstack, knowledge graph/GraphRAG, Unsloth, MCP, multi-agent, 3D) without prematurely introducing it into the primary trial.

## Mandatory read order (also on resume)
1. AGENTS.md; MASTER_GOAL.md; OWNER_AUTHORIZATION.json; GOAL_STATE.json.
2. spec/01_AUTHORIZATION.md; spec/02_EXECUTION_LOOP.md; spec/03_ARCHITECTURE_SECURITY.md; spec/04_MEMORY_RETRIEVAL.md; spec/05_EXPERIMENT_PROTOCOL.md; spec/06_TEST_ACCEPTANCE.md; spec/07_EVIDENCE_DELIVERY.md.
3. reference/MEMORA_V0.3_Experimental_Architecture.md and reference/REVIEW_FINDINGS.md.
4. work/00_PREFLIGHT.md; work/01_RUNNER_FIXTURES.md; work/02_MEMORY.md; work/03_RETRIEVAL_E2E.md; work/04_READINESS.md; work/05_06_LIVE_STUDY.md; work/07_09_EXPANSION.md.
5. state/EVIDENCE.md; state/BLOCKERS.md; state/REVIEW_DISPOSITION.md; state/ACCEPTANCE_MATRIX.json. Review code and last checkpoints before proceeding.

## Scope and priority
WP00–03 plus offline readiness WP04 are authorized. Build all feasible core code and run the entire offline suite, including actual isolated OpenCode with a synthetic mock provider if supported, and a separately labeled fake-adapter E2E. Do not substitute fake execution for actual OpenCode integration. If Docker/provider compatibility is blocked, continue independent code/tests and mark real integration BLOCKED. WP05–06 live runs are conditional on explicit owner approval, verified gates and locked protocol. WP07–09 have distinct opt-in activation gates; planning and interfaces only, not premature full implementations. No real training by default. All offline work should continue even when live work is blocked. Final readiness may be conditional; never call empirical research completed from mock results.

## Completion
Implement the repository layout and CLI contracts in spec/03; every applicable gate in spec/06 has reproducible evidence from current code. Run independent final rerun from clean disposable fixture and clean environment; record exact commands/exit codes and results. Produce final report and runbook, matrix, sanitized logs, checksums and durable state. Review diff for security, unrelated changes and test tampering. Mark only actually verified items PASS. A valid terminal state is OFFLINE_COMPLETE_LIVE_GATED, COMPLETE_AUTHORIZED_SCOPE, or BLOCKED_WITH_EVIDENCE (only after exhausting independent work). Do not stop at a plan, a scaffold, test stubs, or an intermediate success. Do not loop indefinitely after a genuine terminal state. When goal reviewer requests proof, provide file paths and actual evidence, not assertions.
