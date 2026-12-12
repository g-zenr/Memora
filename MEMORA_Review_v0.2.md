# MEMORA v0.2: re-review

Reviewed: `MEMORA_V0.2_Revised_Architecture.md`. Date: 2026-12-13. No POC code was written and your OpenCode config was not changed.

## Verdict

**CONDITIONAL GO.** v0.2 is a large improvement. Work packages 00-03 can start now. Paid agent trials (05 onward) should wait until the four P0 items below are closed.

## Status of the earlier findings

| Finding | Status | Note |
|---|---|---|
| F1 contaminated baseline | Partly | A fresh HOME is not enough. See P0-1. |
| F2 factorial | Partly | The design is now valid. The skills treatment may not reach the model. See P0-2. |
| F3 trust boundary | Fixed on paper | Gateway and containers are untested. |
| F4 sample size | Open | The strata dilute the effect. See P0-4. |
| F5 scope, F6 graph | Fixed | Can be cut further. |
| F7 privacy | Partly | The default blocks all recall. See P0-3. |
| F8-F13 | Fixed in design | None tested yet. |

## P0: close before paid trials

### P0-1. A temporary home folder does not remove your skills *(observed)*

I ran OpenCode 2.2.7 with `HOME`, `USERPROFILE` and all `XDG_*` variables pointing at an empty temporary folder, then listed the skills it loaded.

| Project folder | Skills listed | From `C:\Users\renzr\.claude` |
|---|---|---|
| Under your user folder (the temp folder is there) | 48 | 43, plus 2 test copies that override the other two |
| `C:\Users\Public` | 3 built-ins | 0 |

OpenCode searches from the project folder up to the drive root, so any trial folder under `C:\Users\renzr` inherits your skills. This repo is under it.

**Change:** run trials in a container, or at least from a folder outside the user profile. Before each run, list `/api/skill` and abort if the list differs from the cell's expected list.

### P0-2. The reused skills are hidden from the model *(observed flag, documented effect)*

- Seven of the eight items v0.2 reuses carry `disable-model-invocation: true`: `how`, `why`, `blast-radius`, `tdd`, both principles and `poteto-mode`. Only `verify-this` does not.
- OpenCode reports `autoinvoke: false` for 41 of your 45 skills. Its docs say such skills are left out of the list the model sees, though they can still be loaded by ID.
- v0.2 also requires identical base instructions in all cells. Then nothing tells the skills-on agent to load them, and cells B and D would mostly equal A and C.
- `poteto-mode` also expects subagents and models that a trial container will not have.

**Change:** define the treatment as "skill files plus one fixed instruction block that names them". Trim out delegation. Record which skills each run actually loaded.

### P0-3. The memory treatment may never happen

- `may_leave_device` defaults to false, and recall requires outbound permission. With a remote model, nothing is recalled unless every seed is explicitly set to true.
- Nothing says who calls `memory_recall`. The agent may never call it.
- There is no check that a memory-on run received any memory.

**Change:** for the POC, have the runner call recall once per task and put the result in the prompt as labeled untrusted data. Set `may_leave_device=true` on synthetic seeds. Log the returned IDs for every run. Keep runs with empty recall in the results and report their count.

This removes the MCP server, trial tokens, `codemode` settings and `memory_submit` from the trial. It also measures "does recalled memory help", not "will the agent ask for it". Test MCP after that answer.

### P0-4. The strata dilute the effect *(simulated)*

Memory should help on the 16 history-help tasks. Averaging over all 40 tasks mixes in 24 where no gain is expected. My earlier three-kind, 40-task suggestion had this flaw, because my power table assumed the effect applied to every task.

| Memory effect on history-help tasks | All 40 pooled | The 16 help tasks only | 40 help tasks |
|---|---|---|---|
| +15 points | 7% | 12% | 36% |
| +30 points | 22% | 52% | 95% |

Assumptions: baseline 50%, two runs per task per memory level (skills off and on), independent outcomes, exact sign test, 20,000 simulations.

The 5-point harm margin also cannot be checked. Zero harms in 24 tasks only shows the harm rate is below about 12% (95%).

**Change:** make the primary question memory on vs. off, on history-help tasks only. Report the irrelevant and stale tasks separately, as description. Run skills as a later study.

| Block | Tasks | Cells | Runs |
|---|---|---|---|
| Primary: history helps | 40 | 2 | 80 |
| Harm check: irrelevant and stale | 16 | 2 | 32 |
| **Total** | **56** | | **112** |

This is fewer than 160 runs. With one run per cell, baseline 60% and a +30 point effect, my earlier simulation gave about 84% power for 40 tasks. The cost moves to writing 56 tasks instead of 40.

## P1: fix in the design

1. **OpenCode runs a background service by default.** Yours holds port 28894, and a second service under a temporary home failed to start for that reason. Use `opencode run --standalone --format json` inside the trial environment.
2. **The model gateway is unproven.** I do not know that your `opencode-go` login can be proxied. Make this the first spike in WP00. The fallback is a low-limit, revocable key inside the container with an outbound allowlist and a key-leak canary.
3. **A gateway cannot enforce memory eligibility.** It cannot recognize memory text, apart from canaries. Enforce eligibility at recall and use the gateway only to detect leaks.
4. **The stdio "thin client" does not work as written.** SQLite has no credentials, and the database is outside the agent container, so MCP would need HTTP. This is moot if the runner does recall.
5. **recall@10 will saturate.** Per-project corpora are small. Measure recall at the number of memories actually injected, for example 3, and keep the corpus much larger than that.
6. **Cut what the trial does not use.** With immutable seeds and no promotion during tests, verify seeds by hand and by script. Defer the collector, promotion flow and harness adapter. The runner can call `opencode run` directly.
7. **Budget the authoring.** Each task needs a repo, hidden tests, a history seed and a check that the baseline neither always passes nor always fails. This is likely the largest cost. Build 3 complete tasks before committing to a count.
8. **The pilot skips skills cells.** If skills stay in the main trial, pilot them too, or their cost is unknown.

## Paste this back for v0.3

> Revise v0.2 as follows.
> 1. Trials run in a container, or outside the user profile. A fresh HOME is not sufficient, because OpenCode loads skills from parent folders. Abort a run if the loaded skill list differs from the expected list.
> 2. The primary study is memory on vs. off, two cells: 40 history-help tasks, plus 16 irrelevant or stale tasks reported separately. Defer the skills comparison to a second study.
> 3. The runner performs recall once per task and injects the results as labeled untrusted data. Synthetic seeds set may_leave_device=true. Log returned IDs per run. Defer MCP, memory_submit, trial tokens, the collector and the harness adapter.
> 4. Remove the 5-point harm margin as a pass/fail gate. Report harm counts and intervals.
> 5. In the later skills study, the treatment is skill files plus one fixed instruction block, because most pstack skills set disable-model-invocation and are not offered to the model. Remove delegation requirements.
> 6. Use `opencode run --standalone`. Make the model-gateway spike the first task of WP00.
> 7. Replace recall@10 with recall at the injected limit.
> 8. Build 3 complete tasks before fixing the task count.

## What I did and did not test

- **Observed:** OpenCode skill loading from two locations, the `autoinvoke` flags, the port conflict, the command options, and the flags in your skill files.
- **Simulated:** the power figures.
- **Documentation only:** that `autoinvoke: false` hides a skill from the model. I made no model call.
- **Not tested:** containers, the gateway, MCP, retrieval, evaluator isolation and costs.
- **Side effects:** I started a temporary OpenCode service on port 28999 and stopped it. Your service and `service.json` are unchanged. Temporary files are in the session scratch folder.
- One reviewer, no second model.
