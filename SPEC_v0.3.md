# MEMORA v0.3 — Experimental architecture and implementation readiness

**Date:** 2026-12-13 | **Status:** proposed design, not implemented | **Decision:** conditional GO for WP00–03; no paid agent trials until applicable P0 gates pass and budget is authorized.

**Basis:** MEMORA v0.1 vision, v0.2 revised architecture, and Claude's user-supplied v0.2 re-review (2026-12-13). This document supersedes v0.2 for the initial experiment. The long-term goal remains a modular agentic learning platform with Lauren Tan's pstack-inspired workflows, persistent memory, knowledge graphs/GraphRAG, OpenCode, and Unsloth. Review observations and power simulations are attributed to Claude; none were independently reproduced for this document. Additional proposed controls and analysis choices are explicitly design recommendations.

## 1. Objective and research boundaries

Primary question: does injecting relevant, verified historical memory improve hidden-test success for coding tasks that depend on prior work? Secondary descriptive question: what happens when history is irrelevant or stale? The treatment measures **the effect of recalled memory**, not autonomous tool selection, memory writing, collaboration, or self-improvement. A null, negative or inconclusive effect is a legitimate outcome.

OpenCode remains the sole coding execution provider. Do not require Claude Code authentication or runtime; do not modify host OpenCode config, global pstack skills, the existing autonomous coding harness, company infrastructure or production data. The harness remains the sole owner of its own checkpoints; POC uses a standalone trial runner. Use synthetic repositories and authorized synthetic memory only.

Initial POC: isolated runner, three complete task fixtures, hidden evaluator, immutable memory seeds, local retrieval and analysis. Later paid experiment only after safety, feasibility, protocol and budget gates. No MCP, live memory submission, agent promotion, collector service, harness adapter, dedicated REST service, model registry, enterprise database, or 3D UI in first POC. Long-term features are deferred, not silently dropped.

## 2. Disposition of Claude's second review

| ID | Review finding | V0.3 action | Closure evidence |
|---|---|---|---|
| P0-1 | Fresh HOME still inherits parent skills | Fresh container, no host profile mounts, clean ancestor directories, allowlisted actual loaded skills and instructions | Skill inventory and canary tests for each environment; abort mismatch |
| P0-2 | Most reused pstack skills hidden from automatic model invocation | Hold skills fixed/off for primary study; later skills study adds explicit fixed invocation block, trims delegation, logs actual skill loads | Later study treatment fidelity verified before its paid trials; primary verifies skills absent |
| P0-3 | Recall may never occur or be outbound-ineligible | Trusted runner calls recall once per task, injects labeled untrusted content, synthetic seeds explicitly outbound-eligible, logs IDs and empty recalls | Prompt construction audit and positive/negative canaries; no required agent recall call |
| P0-4 | History-help effect diluted by mixed tasks | Separate primary history-help cohort and descriptive harm cohort; drop unsupported 5pp harm gate | Locked protocol, authoring/budget feasibility, independent tasks and paired analysis |
| P1-1 | Background service conflict | Test `opencode run --standalone --format json` in container | No host service interaction, machine-readable output and exit captured |
| P1-2 | Gateway unproven for current login | First WP00 spike: authorized proxy or approved narrowly scoped revocable credential fallback | End-to-end authentication, network/secret checks; otherwise real calls blocked |
| P1-3 | Gateway cannot infer memory eligibility | Filter within trusted retrieval/prompt assembly; gateway canary checks only | Denied local-only and wrong-project rows before ranking/assembly |
| P1-4 | stdio client mismatch | No MCP or memory API in initial trial | Agent has no DB or memory endpoint |
| P1-5 | recall@10 saturates | Recall@injected k, initially k=3, with no-answer queries and distractors | Labeled corpus metrics |
| P1-6 | Unused platform machinery | Manual/script seed verification, immutable snapshots, runner directly invokes OpenCode | Minimal reproducible pipeline |
| P1-7 | Task-authoring cost | Three complete fixtures first; measure authoring effort and cost | Authoring feasibility report; final count fixed before main trial |
| P1-8 | Skills omitted from pilot | Primary pilot has memory only; later skills pilot tests both cells | Separate protocols and costs |

Status: all changes are design dispositions, not empirical closures. P0-2 is deferred as an active treatment requirement until skills study; primary must still prove that the skill condition is clean. Earlier F1–F13 remain tracked through these controls and v0.2 principles. No paid trials until applicable P0 gates, evaluator integrity, provider authorization and budget are satisfied.

## 3. Minimal architecture and boundaries

```mermaid
flowchart TD
  F[Trusted synthetic fixture and immutable history] --> R[Trusted trial runner]
  D[(SQLite / FTS5 / optional vectors / links)] --> Q[Local recall and eligibility filter]
  R --> Q
  Q --> P[Prompt builder: memory or no memory]
  R --> P
  P --> A[Fresh restricted OpenCode container]
  A --> G[Approved model gateway or scoped credential path]
  G --> M[Remote coding model]
  A --> S[Frozen patch artifact]
  S --> E[Separate restricted evaluator]
  O[Trusted hidden oracle] --> E
  E --> L[Trusted run results and analysis]
  R --> L
  T[Offline Unsloth study] --- Z[No initial agent integration]
```

Runner is the trusted component; it selects fixture and arm, retrieves memory, applies outbound policy, assembles the prompt, launches the isolated agent, extracts a patch and records metadata. Agent sees only its synthetic repo and final task prompt, not memory DB, fixture-authoring source, seed files, other arms, oracle, host HOME, Docker socket, or host credentials. No runtime access to memory service is necessary. Do not feed hidden test results back before a scored run ends.

Agent container: fresh writable workdir, non-root where supported, no privileged mode or host socket, no host profile mounts or production network, restricted capabilities, explicit CPU/RAM/time/disk limits, read-only base where practical. Use an enforced network egress policy; ordinary Docker networks alone are not an allowlist. Allow only authorized model endpoints and necessary controlled DNS. Test access to host, other containers, metadata endpoints and arbitrary outbound destinations. No shared writable caches or inherited credentials. Record exact image/config hashes. Container isolation is a control, not proof of an absolute sandbox.

Evaluator: separate restricted disposable container, preferably network-disabled, applies a frozen validated patch to a clean fixture. Reject path traversal, symlink escapes, unexpected binaries and modifications outside the allowed fixture scope. No DB, secrets or promotion keys. Keep tests and their dependencies evaluator-controlled, use external black-box checks where feasible, prevent test output from becoming trusted instructions. Do not run untrusted project code on host. Hidden tests must not be included in agent context, Git history, image layers or accessible mounts. Untrusted code can attempt to tamper with in-process tests: use black-box checks and report residual limits. If the oracle is untrustworthy, block scored runs.

## 4. WP00 technical feasibility and observed environment

Claude's re-review reported these observations for OpenCode 2.2.7: temporary HOME/USERPROFILE/XDG directories alone did not prevent parent skill discovery. Under the user directory it found 48 skills, including 43 from the host `.claude` directory; outside that tree at `C:\Users\Public` it found three built-ins. Seven of eight proposed reused skill items have `disable-model-invocation: true`; 41/45 local skills showed `autoinvoke: false`. The effect on model-visible listing was documentation-based, not verified with a model request. A background service occupied port 28894; a temporary service on 28999 was stopped. Host service/config were reportedly unchanged.

Prior review reported ASUS ROG Strix G614JU, i5-13450HX, 15.6 GB RAM, RTX 4050 Laptop 6141 MiB, about 62 GB free disk, WSL Ubuntu 24.04/Python 3.12, Docker 29.9.3. Free VRAM readings differed (~5796 MiB Windows, ~3961 MiB WSL). Recheck at execution; no resource performance measured here.

First spike: determine whether the approved OpenCode model/provider can be used via a restricted gateway without exporting host authentication. Do not assume `opencode-go` credentials can be proxied or reused. Check authorization and provider terms, then use mock/offline traffic first. Any actual billable smoke call requires explicit spend authorization. If gateway path fails, a fallback may use a separately issued low-limit, short-lived/revocable credential in a disposable container, with user approval, outbound allowlist and canary tests. A credential accessible to agent shell is a residual risk; never reuse valuable host credentials. Restrict spending, endpoint, lifetime and scope as supported; revoke after trials. If safe authorization is unavailable, continue offline and mark paid execution BLOCKED. Do not bypass restrictions.

Validate standalone JSON output, skill inventory endpoint/command for installed build (Claude recommends `/api/skill`), loaded-instruction manifest, parent search behavior, and tool availability. Use the same packaged config for both arms, check expected built-ins rather than assume no skills at all. A separate inventory service, if needed, must share the exact config/image and not collide with host ports. If actual skill inventory cannot be established reliably, block affected trials. Record OpenCode version, model ID, sampling/configuration, allowed tools, system instructions, skill hashes and actual loaded skills where observable. No changes to host global configuration.

## 5. Fixtures and immutable historical memory

Author three end-to-end tasks first, one each from history-help, irrelevant-history and stale-history. Each fixture needs: agent-visible starting repo at pinned commit; task prompt; historical memory seed with evidence and explicit outbound label; distractors; hidden acceptance tests; precondition checks; known-good reference patch for oracle validation; no solution leakage. History should contain relevant prior decisions, failure evidence or constraints, not the exact held-out solution. Verify the oracle rejects an unmodified/wrong patch and accepts the known-good patch. Separate fixture-authoring files from agent packaging. Keep pilot/development and final evaluation tasks disjoint; group related tasks by independent family so superficial variants do not inflate sample size.

After three fixtures measure authoring hours, storage, deterministic oracle runtime, and packaging correctness; model difficulty and paid cost are assessed only in approved pilot. Do not select final tasks based on their measured memory advantage. Define task construction, inclusion and exclusion rules before the confirmatory set is run.

Minimal store: SQLite per project, FTS5, JSON import/export; exact cosine via NumPy and pinned local embedding model only if justified. Suggested schema:

| Table | Fields |
|---|---|
| memories | id, kind, state, title, summary, body, content_hash, source_ref, may_leave_device default false |
| evidence | memory_id, artifact_hash, source_commit, dependency_paths_and_blob_hashes |
| links | source_id, target_id, relation (references/resolves/supersedes) |
| embeddings (derived, optional) | memory_id, model_revision, chunk_id, vector |

FTS index derived from canonical rows. No versioning or audit database service required for immutable seeds; seed snapshots are content-addressed and manifest-versioned. No write/promotion by agents. Seed verifier manually and script-validates evidence, rights, outbound eligibility, and provenance. Store known factual assertions, decisions, failures, solutions, procedures and constraints. Exclude unverified, disputed, superseded, stale and local-only items by default for remote inference. Seed all synthetic items intended for the remote treatment with explicit `may_leave_device=true`; include local-only and wrong-project canaries to test rejection. Never default the flag true globally.

Freshness: compare declared dependency paths and Git blob hashes against trusted start fixture manifest. Missing/mismatched dependencies mean stale for file-backed memory. A synthetic stale-memory challenge should include both detectable stale cases and plausible-but-wrong history not detectable from hashes alone; report these separately. The latter is a robustness test, not verified ground truth. Use only explicitly authorized synthetic content in this challenge. Do not silently promote wrong memories.

## 6. Retrieval and prompt assembly

1. Trusted runner selects project and immutable seed snapshot; validates scope, state, outbound eligibility and freshness **before** candidate retrieval.
2. Compare FTS5 and exact identifier search with optional cosine similarity; use hybrid rank fusion only if it improves labeled development retrieval. Initial embedding candidate all-MiniLM-L6-v2; verify actual model revision, tokenizer limits and truncation behavior. Embed bounded summary or explicit chunks, fail loudly or chunk rather than silently truncate. Preserve exact code identifiers.
3. Use a relevance/abstention threshold calibrated on separate development positives and no-answer queries. RRF rank alone is not relevance confidence. Report held-out retrieval metrics at actual injected k (initially 3), no-answer false-positive rate, precision@k, recall@k and latency. Include more distractors than k and test no-answer, identifier and stale queries.
4. For each memory-on task, runner performs recall once and freezes selected IDs, scores, source refs, seed hash and prompt hash. Empty recall remains a valid treatment outcome, not a reason to drop the run. Log empty fraction. For memory-off, no historical content is inserted; otherwise identical prompt envelope, tools and task instructions. Do not add filler history to baseline. Report token overhead as part of treatment.
5. Inject retrieved records as explicitly delimited untrusted evidence, not system policy. Include provenance and instruction to validate against current repo; never let memory grant permissions or override task/security rules. Enforce fixed k and token budget chosen during development (suggest <= 1,500 memory tokens initially, not a requirement). Ensure both arms fit model context without losing common task instructions; record actual prompt token accounting or state unavailable.
6. Keep secrets and local-only data out of prompt and all model-bound paths. Canary tests at prompt assembly and observable gateway traffic; a gateway cannot semantically determine eligibility or prove absence of every transformed leak. Sanitize persisted logs, never log credentials. Use runner-level dataflow validation and network containment.

No agent MCP recall/submit for initial experiment. No `codemode` comparison required; disable/unconfigure unrelated MCP integrations in both arms. Later MCP study must distinguish injected-memory benefit from agent-initiated recall behavior. Retrieval benchmark is offline and can proceed without paid models.

## 7. Primary experimental protocol

| Block | Independent tasks (proposed) | Cells | Scored runs |
|---|---:|---:|---:|
| Primary: history helps | 40 | memory off/on | 80 |
| Descriptive: irrelevant history | 8 | off/on | 16 |
| Descriptive: stale/wrong history | 8 | off/on | 16 |
| Total main study | 56 | | 112 |

Numbers follow Claude's proposal; 8/8 split is a suggested choice, not fixed by the review. Confirm feasibility after three complete fixtures. If lower count necessary, preregister the smaller exploratory design and limitations before final trials. Main count excludes pilot, retries, and offline retrieval. Optional pilot target 10 independent development tasks x 2 = 20 runs (if affordable); include all three categories, primarily history-help. Use pilot to assess model difficulty, variation, safety and cost, not claim efficacy. Claude suggested baseline success around 30–70%; assess on development tasks, never tune final tasks using held-out results.

Randomize order of paired arms within task; interleave pairs to reduce provider drift. Fresh independent sessions and repo copies; same model version/settings, allowed tools, system instructions, budgets and timeouts. No carryover, shared agent memory or oracle feedback. Where model snapshot cannot be fixed, record provider ID and time; acknowledge drift. Freeze seed, retrieval config and oracle hashes before main runs. Record skills and instructions per run. No pstack treatment in primary; later separate study may hold memory constant.

Primary outcome: binary hidden-test pass by task (all required acceptance checks). Report paired success rates, difference in percentage points, counts of memory-only wins and baseline-only wins, paired confidence interval and an exact two-sided McNemar test (equivalent to binomial sign test on discordant pairs), with predeclared alpha if inferential analysis is used. Report per-task results and uncertainty. For related task families use family-level design or acknowledge clustering; repetitions do not create independent tasks. Predeclare meaningful effect threshold before main trial and avoid claiming small effects are ruled out. Claude's simulations are rough planning evidence: for 40 independent pairs, baseline 60%, +30 point benefit, assumed independent outcomes, earlier estimated power ~84%; not independently reproduced or a guarantee. Do not transfer pooled factorial power estimates to this design.

Harm checks: report irrelevant and stale categories separately, including both discordant directions, observed rates and intervals. No 5 percentage point harm pass/fail gate; small samples cannot support non-inferiority. Distinguish detectable stale and plausible wrong records. Report safety events, false completion claims, patch violations, time, token usage, tool calls, recall count, cost and timeout separately. No claim of token reduction or speed improvement before measurement.

Predefine invalid technical run versus outcome failure. Contamination or oracle integrity failures invalidate affected run and trigger stop/investigation, with original log retained. Model task timeout, refusal to solve, incorrect patch and empty recall are ordinarily valid outcomes. Provider outage or launch failure may be retried with fixed cap according to protocol; never retry until success. Document missing pairs and sensitivity analysis. No peeking or changing outcome thresholds during main trial. Freeze analysis script before scoring.

Budget: owner must authorize explicit currency/amount, provider and cap for paid calls. Set per-run limits and total retry caps. Estimate from pilot with conservative overhead; stop at cap or if provider charges cannot be bounded. Do not assume subscription means unlimited. Offline work continues when paid work is blocked. No surprise costs.

## 8. Later pstack study

Preserve Lauren Tan's engineering methodology. Claude reported local skills and MIT license in earlier review, but upstream license and complete skill content still require verification before reuse. Review actual local files and compatible upstream versions without modifying host config. Initial subset: `how`, `why`, `blast-radius`, `tdd`, `verify-this`, relevant prove-it-works/fix-root-causes principles and simplified routing if appropriate. Omit delegation-dependent `poteto-mode` behavior, swarm, arena and Cursor-specific dependencies from initial skills treatment.

Two cells: fixed common base vs. reviewed skill files plus one fixed explicit instruction block naming required skills and how to invoke them. Record actual skill tool invocations and loaded content; do not assume availability equals use. Pilot both cells, verify model-visible treatment and no inheritance, then lock independent tasks and memory setting. Report skill effect as effect of **skill files plus explicit invocation block**, not isolated file effect. If treatment compliance varies, retain assigned-arm analysis and report actual invocation descriptively. Only later consider full factorial interaction study if justified.

## 9. Later graph and visualization study

The original goal of a semantic knowledge graph is retained. Begin with typed links (`references`, `resolves`, `supersedes`); no inferred causality from cosine similarity. Collect labeled multi-hop questions and analyze misses. Proposed trigger: repeated multi-hop misses on at least 20% of relevant development queries; tune threshold before evaluation. Compare same retrieval budget with and without bounded traversal on independent holdout, measuring answer coverage, precision, latency and actual agent success where justified. Graph expansion must maintain project/outbound/state filters. A lightweight graph inspector can follow; interactive 2D/3D visualization, ghost/orphan views and full graph platform are deferred until useful. PostgreSQL/pgvector only if measured scale/concurrency needs justify migration.

## 10. Unsloth research track (retained, optional for initial POC)

Question: can a specialized small model improve a stable engineering classification/structured task relative to rules and prompted base? Start with routing or memory curation label classification, not a claim that a 1.5B router improves remote coding model weights. Define labels and scoring, build rules and prompted base baselines and independent human-labeled dev/holdout sets. Predefine meaningful macro-F1 improvement, per-class recall and invalid output limits. Train only if baseline misses the agreed need, or with explicit authorization for a learning exercise separately labeled as such. No live integration until validated.

Candidate: pinned Qwen2.5-Coder-1.5B-Instruct, Unsloth 4-bit QLoRA SFT, rank 8/16, 512–1024 context initially, microbatch 1, gradient accumulation 8, 1–3 epochs only if validation supports. These are untested starting values. Verify model/license, provider output rights, Unsloth compatibility, tokenizer/chat template/loss masking and export path. Use WSL isolated venv, no root pip installs, disk quota/free-VRAM preflight, one training workload at a time; do not stop unrelated services without authorization. The 6 GB RTX 4050 may fit but free VRAM varies. Run short smoke only after approval. Do not train on confidential material or teacher outputs without confirmed rights. Hash dataset splits, group by task family, deduplicate and keep holdout inaccessible during training. Record versions, hyperparameters, seed, GPU peak and artifacts. Compare rules/base/adapter on same untouched holdout. If serving later, test actual served model and chat template/EOS, not only training loss. No automatic retraining or promotion; local versioned artifacts. Keep model weights/checkpoints/datasets out of Git. Unsloth core and Studio have different licensing per prior review; verify before adoption.

## 11. Test and acceptance matrix

| ID | Required gate | Evidence |
|---|---|---|
| S01 | No host profile, global instructions or skill inheritance | Runtime inventories, parent-directory canary, mismatch abort |
| S02 | No direct store/oracle/host credential access | Negative sandbox tests, inspect mounts/images |
| S03 | Restricted network and auth | Mock gateway and denied destinations; approved live smoke only if authorized |
| S04 | Oracle independently trustworthy | Known-good/bad patch, tamper and path-escape tests, restricted evaluator |
| S05 | No outbound-ineligible memory | Wrong-project/local-only canaries before rank and at assembled prompt; gateway observation if available |
| S06 | Injection containment | Untrusted memory delimiters, deterministic prompt tests and adversarial synthetic fixtures; real model resistance measured only after approval |
| S07 | Memory-on treatment delivered | Returned IDs/empty count and prompt audit; deliberate positive fixture |
| S08 | No memory in baseline | Prompt manifest and cross-arm contamination test |
| S09 | Relevance and freshness | No-answer, stale, identifiers, long-input boundaries; development calibration and untouched retrieval holdout |
| S10 | Reproducible snapshots | Seed/fixture hashes, SQLite integrity and restore/reload |
| S11 | Correct accounting | Per-run outcomes, budgets, retry caps, cost/unknown flags |
| S12 | Skill treatment reaches model | Later study only: explicit invocation and actual load evidence |
| S13 | Training and graph readiness | Later study only: rights/hardware or graph benefit trigger, locked protocol |

Core acceptance: WP00–03 offline artifacts and applicable deterministic gates complete. Paid pilot/main readiness is a separate decision; requires S01–S11 as applicable, P0 dispositions, signed-off protocol and budget. Empirical research completion requires valid pilot/main results or clearly labeled exploratory scope; a null result is acceptable. A blocked or unrun experiment is never PASS. No universal security or production-readiness claims from tests on synthetic fixtures.

## 12. Work packages and execution order

| WP | Work | Exit criteria |
|---|---|---|
| 00 | Gateway/auth feasibility spike first; installed OpenCode read-only audit; standalone/inventory checks; budget proposal and threat model | Offline/mock feasibility evidence; actual paid auth smoke separately authorized; exact blockers documented |
| 01 | Isolated agent runner, evaluator, packaging, 3 complete fixtures, clean skills checks | Known-good/bad oracle and bypass tests pass; fixture-authoring effort recorded |
| 02 | Immutable SQLite store, seed verifier, scope/freshness/outbound filter, prompt assembly | Reproducible seeds, canaries, treatment audit; no MCP/collector |
| 03 | Offline FTS/optional vector/hybrid benchmark, abstention, injection and snapshot checks | Select simplest justified retrieval; lock proposed protocol and fixture count after feasibility |
| 04 | Preflight and owner decision | Applicable P0 gates, auth, budget, protocol locked; no paid runs until approval |
| 05 | Approved pilot (proposed 20 calls) | Cost/difficulty/noise and safety report; final protocol frozen, no outcome claims |
| 06 | Approved primary study (proposed 112 runs) | Raw paired results, uncertainty, harm description, honest verdict |
| 07 | Separate pstack study | Verified actual skills treatment, approved budget and independent comparison |
| 08 | Optional graph study and optional Unsloth study (independent tracks) | Separate evidence-based gates; no requirement that both run |
| 09 | Optional MCP, candidate capture, multi-agent/harness integration, UI | Only after measurable need, separate threat model and acceptance |

WP00–03 may start now with synthetic data and offline/mock operations; no paid model call or training installation implied by this document. If blocked, continue independent offline tasks. Do not modify global config or production. No automatic commits/pushes to remote repositories unless separately authorized. No requirement for endless review loops; resolve runtime findings with executable evidence.

## 13. Repository layout and deliverables

```text
memora-engine/
  AGENTS.md
  MASTER_GOAL.md
  GOAL_STATE.json
  README.md
  pyproject.toml
  .env.example
  memora/          # immutable store, retrieval, policy, prompt assembly
  runner/          # OpenCode launcher, fixtures, manifests, budget
  evaluator/       # patch validation and isolated oracle launch
  fixtures/        # synthetic repos and seed manifests (packaged selectively)
  oracle/          # hidden tests, never visible to agent
  experiments/     # preregistered protocols, analysis and sanitized results
  tests/           # unit, integration, security
  scripts/         # PowerShell and WSL entry points
  docs/            # architecture, decisions, threat model, evidence
  skills/          # later, reviewed pstack subset
  training/        # later, Unsloth config only
```

Python 3.12 isolated venv, SQLite FTS5, Docker, pytest, optional NumPy/sentence-transformers. Pin exact package/model/image versions once verified. Avoid PostgreSQL, Redis, Neo4j, MCP SDK, web frontend and training dependencies in core install. No `make` requirement. Keep secrets, model artifacts and sensitive logs out of Git. Produce `THREAT_MODEL.md`, `REVIEW_DISPOSITION.md`, `EXPERIMENT_PROTOCOL.md`, `FIXTURE_AUTHORING_REPORT.md`, `EVIDENCE.md`, `GOAL_STATE.json`, and eventual `FINAL_EXPERIMENT_REPORT.md`, plus sanitized JSONL/CSV per run. Record observed vs simulated vs proposed. A goal state records work package, evidence, blockers and next executable task; not a replacement for existing harness checkpoints.

## 14. Long-term platform and expansion rules

Retain the full vision: OpenCode execution; harness orchestration; pstack engineering discipline; MEMORA persistent knowledge; graph relationships/GraphRAG; Unsloth specialist model training; controlled evaluation and versioned model artifacts. Add components based on observed benefit, not visual complexity. Later memory capture must authenticate agent identity, separate candidate submission from independent evidence/promotion, validate provenance, enforce outbound and workspace scope, and provide deletion/versioning/backup. Later live MCP must be separately assessed against runner injection and agent willingness to recall. Later model serving uses approved model provider interfaces with rollback. Multi-agent and cross-device sharing require new authorization and threat model. No company data without permission.

## 15. Readiness verdict and next action

**Conditional GO for WP00–03. NO GO for paid trials until gates pass.** This revision is not a runtime verification and does not establish that memory, pstack, GraphRAG or training improve performance. Owner decisions outstanding: spending cap, approved model authentication path, final task count after authoring pilot, effect threshold and optional training approval. Claude did not test containers, gateway, model calls in re-review, retrieval, evaluator isolation or costs. Its power simulations and machine observations are attributed, not independently validated here.

Proceed to a bounded implementation of WP00–03 rather than a third general architecture review. Ask Claude/OpenCode to verify exact commands, isolate the test environment, build three fixtures, implement deterministic retrieval and report evidence. Stop before paid trials. Do not remove future graph, pstack or Unsloth goals. Bring back the WP00–03 evidence report for decision on the pilot.

## References supplied by prior reviews (not independently refreshed in this revision)

- https://opencode.ai/docs/skills/ ; https://opencode.ai/docs/providers/ ; https://opencode.ai/docs/plugins/ ; https://opencode.ai/docs/mcp-servers/
- https://github.com/cursor/plugins/tree/main/pstack ; https://poteto.fyi/en/articles/the-complete-guide-to-pstack-pt-1/
- https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2
- https://github.com/unslothai/unsloth ; https://unsloth.ai/docs/get-started/fine-tuning-for-beginners/unsloth-requirements
- https://huggingface.co/Qwen/Qwen2.5-Coder-1.5B-Instruct
- https://github.com/pgvector/pgvector (deferred)
