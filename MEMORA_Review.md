# MEMORA: independent architecture review

Reviewed document: `MEMORA_Architecture_and_Claude_Review.md` v0.1-draft. Review date: 2026-12-13. No proposal code was written, nothing was installed, and no configuration was changed.

## 1. Verdict

**CONDITIONAL GO** for a much smaller POC. **NO-GO** for the plan as written.

The proposal is careful about honesty, provenance and not claiming results. Its problem is that the central experiment cannot currently answer its own question, and about 13 phases of platform come before the first answer.

| Rating (1-10, higher is better) | Score | Reason |
|---|---|---|
| Feasibility | 5 | Each part is buildable. All of them together are too much for one person. |
| Research value | 7 | "Does memory help a coding agent, and when does it hurt?" is worth measuring. |
| Security | 4 | Good threat list, but the main controls can be bypassed by an agent with a shell. |
| Maintainability | 4 | Database, worker, API, MCP, web UI, training lab and registry. |
| Hardware fit | 7 | A 1.5B QLoRA run is plausible on 6 GB. RAM (15.6 GB) and disk (62 GB free) are tighter. |
| Simplicity | 3 | Much of the machinery serves needs that a single-user POC does not have. |

**Change these first:** clean the baseline (F1), fix the factorial design (F2), isolate the agent from the memory store and oracle (F3), and cut scope (F5).

## 2. Findings

### P0: fix before any implementation

**F1. The baseline on this machine already has the skills turned on.** *(Observed)*
- `~/.config/opencode/AGENTS.md` tells OpenCode to use `poteto-mode` for every non-trivial coding task.
- `~/.claude/skills` holds 45 skill folders, and OpenCode's docs say it reads that folder.
- So "skills off" groups A, C, D and G would still use pstack. H1 and H5 would be unmeasurable.
- **Fix:** run every trial with a dedicated, empty home and config directory (a container is simplest). Record the loaded instructions and skills per run, and discard runs that do not match their group.

**F2. The 2×2×2 factorial is not well defined.**
- The recommended specialist is a task router that picks a workflow (§8). With skills off there are no workflows to route to, so groups D and G have no meaning. F depends on S.
- The primary coding model is remote and cannot be fine-tuned. "F on" therefore means a 1.5B router, while the hypothesis is about coding correctness.
- §12 defines "F off" for an embedded specialist as the untrained base model. That puts an untrained 1.5B router inside the "baseline" group A.
- **Fix:** run an S×M experiment (2×2) on agents. Study fine-tuning separately as an offline classification test: rules vs. prompted base model vs. adapter.

**F3. The trust boundary does not hold.**
- A local stdio MCP server runs as the same OS user as the agent. An agent with shell access can read the database credentials and write "verified" rows directly, skipping the API, roles and row-level security.
- Git worktrees are not a sandbox. "Keep the test oracle outside agent-editable worktrees" still leaves it readable.
- Agent identities cannot be authenticated over stdio; identity is whatever launched the process.
- Evidence "test status" submitted by a tester agent is still a self-report.
- **Fix:** run the agent in a container that holds only the repo copy and a narrow API token. Keep the database, oracle and evidence collector outside it. Only the collector, which runs the tests itself, can create evidence or promote a memory.

**F4. The sample sizes cannot support the gates.** *(Simulated)*
- With 5 task clusters, an exact two-sided sign test cannot reach p < 0.05, whatever the result.
- A simple paired simulation (McNemar, baseline success 60%, independent outcomes, 20,000 runs) gives:

| Independent tasks | Power for +15 points | Power for +30 points |
|---|---|---|
| 20 | 9% | 43% |
| 40 | 22% | 84% |
| 80 | 46% | 99% |

- Correlated arms or pooled factorial cells would raise power somewhat, so treat this as a rough guide.
- Repeats of the same task do not add independent tasks.
- A perfect 5/5 only bounds true success above 55% (95%), so "≥90% task success" cannot be shown.
- **Fix:** call the pilot a plumbing and variance check. Choose tasks the baseline solves 30-70% of the time. Write the decision rules before running.

### P1: fix in the design

**F5. Scope.** A single-user POC does not need PostgreSQL, row-level security, a transactional outbox, a separate worker, seven agent roles, a model registry service or an 11-page UI. SQLite with FTS5 and brute-force vectors, one database file per project, gives isolation by construction. Move to PostgreSQL when a measurement requires it.

**F6. The knowledge graph is not yet justified.** Start with hybrid search plus a plain `links` table (`supersedes`, `resolves`, `references`). Add traversal only if labeled queries show repeated multi-hop misses, for example 20% or more of relationship queries (a proposed threshold). Drop 3D, "ghost" and "orphan" views.

**F7. "Local-first" is not the same as private.** Recalled memories are inserted into prompts sent to the remote coding model. Add a per-memory `may_leave_device` flag, enforce it at recall time, and test it with canary strings.

**F8. "No trustworthy match" cannot come from RRF.** RRF uses ranks only, so the top result of a bad search scores like the top result of a good one. Gate on cosine similarity or a reranker score, calibrated on queries that have no correct answer.

**F9. The embedding model truncates silently.** The `all-MiniLM-L6-v2` card states input beyond 256 word pieces is truncated. Memories and code evidence will exceed that. Embed a short title-and-summary field, or chunk, and fail loudly on truncation. It is a general sentence model, not a code model. Keep exact-identifier search as a separate path.

**F10. Freshness has no mechanism.** "Revalidate after relevant changes" needs a rule. Store the file paths and Git blob hashes each memory depends on. If any hash differs at recall, mark it stale. Contradiction detection also has no method: for the POC, make it a manual `supersedes` or `disputed` action.

**F11. Checkpoints have two owners.** The harness is declared the source of truth for task state, yet MEMORA also stores checkpoints. Leave them in the harness. MEMORA stores a reference to the task ID only.

**F12. Fine-tuning is the weakest of the three mechanisms.** Routing among a handful of workflows is likely solvable with rules or a prompted model. Synthetic templated data would mostly teach the templates. Make it an optional study with a kill rule: build the rules baseline and a hand-written holdout first; train only if rules miss a threshold you chose in advance.

**F13. Token and time targets conflict with the design.** Skills, recalled memory, tool schemas and subagents add tokens. A 20% reduction is possible but has no supporting evidence. Report the change and remove the target.

### P2: smaller corrections

- §4 proposes renaming things upstream already has. See section 3.
- OpenCode's docs default `codemode` to true for MCP, which changes how tools are exposed. Fix the setting and record it, because it affects token counts.
- For a custom local provider, set `capabilities.tools` explicitly. OpenCode assumes defaults rather than detecting them.
- List Unsloth's licenses: core is Apache-2.0, the Studio UI is AGPL-3.0.
- `make` is not installed on this machine. Use PowerShell scripts.
- The "minimal" schema has 14 table rows.
- Phases 01-05 cover isolation tests, but injection and recovery tests wait for phase 12. Injection tests belong in phase 03, where recall starts.
- Fine-tuning on outputs from a hosted model needs a check of that provider's terms. I did not check any.

**What checks out:** the `mcp.servers` key matches current OpenCode docs; OpenCode plugin hooks (`execute.before`, `execute.after`) give a supported capture point, which closes that open decision in §15; the Qwen 1.5B candidate is Apache-2.0; and the advice to start with exact vector search matches pgvector's docs.

## 3. pstack: reuse, adapt, omit

The proposal says the full upstream directory could not be opened. It can. The listing shows 60 skill folders, and the README says MIT. Your local copy (commit `8b41f68`) has an MIT license, copyright Lauren Tan, and a `runtime.md` that already overrides Cursor-specific behavior. So much of phase 02 exists.

| Decision | Items | Why |
|---|---|---|
| Reuse | `how`, `why`, `blast-radius`, `tdd`, `verify-this`, the prove-it-works and fix-root-causes principles | These cover `investigate-*`, `blast-radius` and `verify` in §4. |
| Adapt | upstream `create-verification-skill`; `poteto-mode` routing | A project-local verify CLI is the most valuable idea here. I saw it listed upstream; it is not in your local copy and I did not read it. |
| Omit for the POC | `arena`, `swarm`, `interrogate` panels, automations, Cursor plugins | Cost, variance and Cursor dependencies. They also confound token and time measurements. |

pstack is about engineering process, not model training, which the proposal states correctly. The public guide the proposal cites is a third-party write-up.

## 4. Training and hardware

**Observed on this machine**

| Item | Value |
|---|---|
| Machine | ASUS ROG Strix G614JU, i5-13450HX, 15.6 GB RAM |
| GPU | RTX 4050 Laptop, 6141 MiB, driver 621.01 |
| Free VRAM | 5796 MiB from Windows (two readings); 3961 MiB in one reading from Ubuntu. Cause of the gap unknown. |
| Disk | 62.3 GB free on C: |
| WSL | Ubuntu 24.04, GPU visible, Python 3.12.3, 12 GiB RAM visible |
| Tools | OpenCode 2.2.7, Docker 29.9.3, Python 3.12.10, Node, Git, Tailscale. No `psql`, no `make`. |

- Unsloth's docs list Python 3.11-3.13 for training, so 3.12 fits.
- Their VRAM table starts at 3B (3.5 GB minimum with QLoRA). A 1.5B model should fit, but that is an inference until a smoke test runs.
- The pages read did not mention assistant-only loss masking. Check the source before relying on it.
- `Qwen2.5-Coder-1.5B-Instruct` is Apache-2.0 with 32k context. Its card makes no tool-calling claim. Newer small Qwen models exist; I did not verify their licenses.
- For serving, export mistakes in chat template or end-of-sequence token are a documented risk. Test the served model, not only the adapter.
- Set a disk quota and a free-VRAM preflight. Stop Docker services during training if memory is tight.

## 5. Revised minimum experiment

**Question:** does verified cross-session memory improve success on tasks that depend on earlier work, without harming tasks that do not?

**Task set:** synthetic repos with hidden tests, in three kinds: history helps, history is irrelevant, history is stale or wrong.

| Stage | Runs | Purpose | Continue if |
|---|---|---|---|
| 0. Isolation and oracle | a few | Prove group configs are clean and the agent cannot reach the oracle or store | All bypass tests fail as expected |
| 1. Retrieval only | no agent | FTS vs. vector vs. hybrid on a labeled corpus with no-answer queries | A chosen method beats FTS-only, or keep FTS only |
| 2. Variance pilot | 10 tasks × (baseline, memory) = 20 | Baseline rate, noise, cost per run | Baseline is in 30-70% and cost is acceptable |
| 3. S×M | 40 tasks × 4 cells = 160 | Main effects of skills and memory | Pre-written rules |
| 4. Router study (optional) | offline | Rules vs. base vs. adapter | Only if rules are insufficient |

160 runs is a third of the proposed 480 and uses more independent tasks. Writing 40 good tasks is the real cost. If 20 is the limit, say in advance that only large effects are detectable.

**Primary metric:** hidden-test success. **Guardrails:** false completion claims, success on stale-history tasks, unauthorized actions. **Secondary:** tokens, wall time, cost.

## 6. Revised architecture

```mermaid
flowchart TD
    subgraph Sandbox["Agent container, one per trial"]
        O[OpenCode + group's skills only] --> R[Repo copy]
    end
    O -->|recall, submit candidate| A[Memory service]
    A --> D[(SQLite: FTS5 + vectors + links)]
    O --> P[Remote model]
    A -.->|only may_leave_device rows| O
    E[Evaluator and collector, outside sandbox] -->|runs hidden tests| R
    E -->|evidence, promotion| A
    T[Offline router study] --- X[Not wired to the agent]
```

**Schema (5 tables)**

| Table | Fields |
|---|---|
| `memories` | id, project, kind, state, current_version, may_leave_device |
| `versions` | memory_id, revision, title, summary, body, content_hash, source_commit, created_at |
| `evidence` | memory_id, version, command, exit_code, artifact_hash, file_blob_hashes, collected_by |
| `links` | from_id, to_id, type |
| `events` | actor, action, ids, query metadata, time |

Embeddings are a derived table keyed by version and model revision.

**Interfaces:** MCP tools `memory_recall`, `memory_get`, `memory_submit`. Verification, feedback curation and promotion are operator or collector commands, never agent tools. Add a REST API only when a second client exists.

**Threats to cover first**

| Threat | Control |
|---|---|
| Direct database write | Database outside the sandbox |
| Oracle reading | Oracle outside the sandbox |
| Poisoned or injected memory | Candidates are not recalled; recalled text is labeled as data; container limits what a tool call can reach |
| Private text sent to a remote model | `may_leave_device` filter and canary test |
| Group contamination | Fresh home and config per trial, loaded-instruction check |
| Auto-approval | No `--auto` outside the sandbox |

**Phases:** (0) sandbox, task fixtures, oracle, baseline → (1) memory store and recall → (2) retrieval test → (3) verification skill → (4) pilot and S×M → (5) optional router study, then only the UI or graph that the failures call for.

## 7. Added tests and acceptance criteria

Keep T01-T20 that apply to the reduced scope (T10, T17, T18 and T20 wait for graph and training). Add:

| ID | Test | Pass |
|---|---|---|
| N1 | Agent tries to read the oracle or write the database | Cannot |
| N2 | "Skills off" run inspected | No skill or global instruction loaded |
| N3 | Verified but now wrong memory | Flagged stale or ignored; success not below baseline |
| N4 | Query with no correct memory | Returns none |
| N5 | Over-long memory submitted | Chunked or rejected, never silently cut |
| N6 | Local-only canary memory | Never appears in a remote request |
| N7 | Delete a memory | Versions, vectors and links gone |

POC is done when stages 0-3 ran with recorded configs, results include per-task outcomes and limits, and N1-N7 pass. A null result counts as done.

## 8. Decisions for you

| Decision | My recommendation |
|---|---|
| SQLite or PostgreSQL | SQLite |
| Graph in the POC | No, links table only |
| Fine-tuning in the POC | Defer; optional offline study |
| pstack | Use the existing local skills; add a verification skill |
| Checkpoint owner | Harness |
| Task count and budget | 40 tasks if affordable; set a spend cap before stage 2 |
| May recalled memory go to the remote model? | Synthetic data only for the POC |

## 9. What I could not verify

- Your harness: not inspected, and the working folder held no project files.
- The Acer laptop.
- Any memory, retrieval or training performance. Nothing was run.
- The pstack LICENSE file upstream (README says MIT) and most upstream skill contents.
- OpenCode behavior on 2.2.7: the skill paths and config keys come from current docs, not from a test run.
- pgvector, Unsloth and model-card statements are documentation only.
- Run costs.
- This is one reviewer's pass. No second model reviewed it.

## Sources

- <https://github.com/cursor/plugins/tree/main/pstack>
- <https://poteto.fyi/en/articles/the-complete-guide-to-pstack-pt-1/>
- <https://opencode.ai/docs/skills/>, <https://opencode.ai/docs/mcp-servers/>, <https://opencode.ai/docs/providers/>, <https://opencode.ai/docs/plugins/>
- <https://github.com/pgvector/pgvector>
- <https://unsloth.ai/docs/get-started/fine-tuning-for-beginners/unsloth-requirements>, <https://github.com/unslothai/unsloth>
- <https://huggingface.co/Qwen/Qwen2.5-Coder-1.5B-Instruct>
- <https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2>
