# MEMORA build brief (end to end, unattended)

You are building MEMORA in this folder. Work through every phase below in order without stopping to ask. The spec is `SPEC_v0.3.md`. Background is in `MEMORA_Review.md` and `MEMORA_Review_v0.2.md`. Where this brief and the spec differ, this brief wins.

"End to end" means: everything that can be built and verified for free, plus everything prepared so the paid experiment can start with one approval.

## Changes to the spec

1. Add a third arm on history-help tasks: the same history, distractors included, as a plain notes file in the repo, with no retrieval. The primary comparison is MEMORA injection against the notes file. Memory off stays as a sanity check. Update the protocol, run counts and power estimate to match.
2. In a history-help task the history must not state the solution, and a competent agent must be able to solve the task without it at least sometimes.
3. Compute seed dependency hashes against the fixture's starting commit. Fixture validation fails if the intended memory is filtered out.
4. The skill inventory check passes only when the expected built-in skills are present and nothing else is. An empty list is a failure. A newly started server can return an empty list at first, so retry for up to 30 seconds.

## Permissions

You may, without asking:
- Create and edit files inside this folder.
- Run `git init` and make local commits in this folder and in synthetic fixture repos.
- Create a Python virtual environment at `%LOCALAPPDATA%\memora\venv` and install packages the spec needs into it.
- Build and run local Docker containers for this project, and pull official base images.
- Download the pinned embedding model. Keep total downloads under 10 GB and stop if free disk on C: drops below 20 GB.

You must not:
- Make any paid experiment trial or billable smoke call outside the models you are using to build. The experiment budget is 0.
- Install training dependencies, download training models or run training.
- Change anything under `~/.config/opencode`, `~/.claude`, or any global setting. Do not stop or restart the OpenCode background service.
- Stop or delete any container, volume or process you did not create.
- Push, publish, deploy, open a pull request, or send data anywhere.
- Put real secrets, credentials or non-synthetic data in files, fixtures, images or prompts. Do not read credential files.

If a step needs something outside these permissions, record it as BLOCKED in `GOAL_STATE.json` with the reason and the exact action the owner must take, then continue with work that does not depend on it.

## How to work

- You coordinate. Build with `ds-builder`. Review each phase with a fresh `ds-reviewer`. Use `glm-reviewer` as well for the sandbox, evaluator, memory filtering and anything touching secrets. Use `kimi-architect` for hard design or when the same cause has failed twice. Use `mimo-builder` if DeepSeek is unavailable.
- Give every subagent a self-contained brief: goal, paths, constraints, how to verify. One writer per set of files.
- Write tests first for security boundaries and filtering.
- A phase is VERIFIED only when you ran its checks and saved the command, exit code and output in `EVIDENCE.md`. A subagent saying "done" is not evidence.
- After three failed attempts on the same cause, mark it BLOCKED or FAILED, write what you tried, and move on. Never weaken a test or gate to make it pass.
- Update `GOAL_STATE.json` after every phase. If you are restarted, read it first and resume. Do not redo VERIFIED work unless a later change affects it.

## Phases

**Phase 0. Set up and audit.** `git init`, `.gitignore`, `AGENTS.md`, `MASTER_GOAL.md`, `GOAL_STATE.json`, `README.md`. Read-only audit of OpenCode, Docker, Python, disk and GPU. Write `docs/AUDIT.md`.

**Phase 1. Model access spike.** Find out from documentation how the model could be reached from a restricted container without exporting host authentication. Build a mock OpenAI-compatible model server and use it for all testing. Write `docs/GATEWAY.md` with the options, risks and what the owner must approve.

**Phase 2. Documents.** `docs/ARCHITECTURE.md`, `docs/THREAT_MODEL.md`, `docs/REVIEW_DISPOSITION.md`, `experiments/EXPERIMENT_PROTOCOL.md` (three arms, stopping rules, invalid-run rules, analysis plan, budget field left blank).

**Phase 3. Isolation.** Agent container, separate network-disabled evaluator container, egress restriction, patch validation. Negative tests for spec items S01 to S04. Run the skill inventory check inside the container.

**Phase 4. Fixtures.** Three complete tasks: history helps, history irrelevant, history stale. For each: start repo, prompt, seeds with evidence, distractors, notes-file version, hidden tests, known-good and known-bad patches. Write `docs/FIXTURE_AUTHORING_REPORT.md` with measured effort and the projected cost of the full task set. Do not author the full set.

**Phase 5. Memory.** SQLite store, seed verifier, scope, freshness and outbound filters before retrieval, prompt builder for all three arms. Tests for S05 to S08 and S10.

**Phase 6. Retrieval.** A labeled synthetic query set with distractors and no-answer queries, split into development and holdout. Compare FTS5 with exact identifiers, vector and hybrid at k=3. Choose the simplest justified method and record the numbers. Cover S09. Label results from a small corpus as such.

**Phase 7. Runner and analysis.** A runner that does select, retrieve, assemble, launch `opencode run --standalone --format json` in the container, extract the patch, evaluate and record. Run all three fixtures through every arm against the mock model. Add budget and retry caps (S11). Write the analysis script and test it on clearly labeled fake data.

**Phase 8. Later tracks, preparation only.** Protocol documents for the pstack study, graph study and Unsloth study. For Unsloth, only label definitions and a rules baseline. Verify any claim you make about upstream pstack or cite it as unverified. Do not install or train.

**Phase 9. Final check.** Run the whole test suite from a clean checkout. Get a fresh review of the full diff from `ds-reviewer` and `glm-reviewer`, fix confirmed findings and rerun. Write `docs/FINAL_REPORT.md`: what is VERIFIED, BLOCKED, FAILED and NOT RUN, evidence for each, which models ran, what is unverified, and the exact steps and estimated cost to start the paid pilot.

## Definition of done

The goal is met only when all of these are true:
1. Every phase from 0 to 9 is VERIFIED, or is BLOCKED or FAILED with evidence and a next action.
2. The test suite has been run and its real result is recorded in `EVIDENCE.md`.
3. Every S01 to S11 gate has a recorded PASS, FAIL or BLOCKED. Nothing unrun is marked PASS.
4. `docs/FINAL_REPORT.md` exists and agrees with `GOAL_STATE.json`.
5. No paid experiment call, training run, push or global config change happened.

Stop when the goal is met. Do not start the paid pilot and do not open another round of architecture review.
