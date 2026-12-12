# WP07–WP09 expansion notes (design gates only — nothing activated)

All three remain GATED by OWNER_AUTHORIZATION.json (all flags false).
Interfaces exist where cheap (typed `links` table; frozen skill allowlist;
policy flags); no placeholder apps are presented as working features.

## WP07 pstack skills study (gate: allow_pstack_live_study + live budget)
- Verify upstream licence + actual contents of how/why/blast-radius/tdd/
  verify-this beforehand; reuse reviewed subset only, no delegation deps.
- Treatment = skill files + ONE fixed explicit invocation block (models do
  not auto-invoke `disable-model-invocation` skills). Log actual loads via
  skill-tool events; compare vs fixed base, same memory setting.
- Primary study proves skills absent (allowlist `["opencode","report"]`);
  WP07 needs its own inventory allowlist + pilot in both cells.

## WP08a graph/GraphRAG (gate: allow_graph_expansion)
Trigger first: ≥20% of labelled dev multi-hop queries missed by FTS at same
k/budget. Then bounded traversal over typed links (references/resolves/
supersedes) with eligibility re-checked at every edge; compare on untouched
holdout. No Neo4j/Postgres/3D viewer until measured need.

## WP08b Unsloth training (gate: allow_training)
Separate offline classification study (rules vs prompted base vs adapter,
macro-F1 on grouped holdout). Candidate pinned Qwen2.5-Coder-1.5B 4-bit
QLoRA rank 8/16, 512–1024 ctx — untested starting values. Requires dataset
rights, WSL venv, VRAM/disk preflight, licence verification. No training
performed in V0.3 offline scope.

## WP09 MCP/harness/multi-agent/UI (gate: allow_mcp_harness_integration)
New threat model required (agent-initiated recall vs injected memory is a
different treatment). Scoped identities, candidate-vs-promotion separation,
deletion/restore. Deferred ≠ cancelled.
