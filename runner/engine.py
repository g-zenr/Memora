"""Trial engine: stage -> (recall once) -> prompt -> adapter -> frozen
patch -> independent evaluation. Manifest transitions are atomic (S07/S08/S11)."""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import time
from pathlib import Path

from evaluator.core import capture_patch, evaluate
from memora import retrieval
from memora.policy import PolicyError, load_owner_authorization, live_gate
from memora.prompt import build_prompt
from memora.store import connect, import_seeds, integrity_ok
from runner.adapters import AdapterError, FakeAdapter, LiveAdapter, MockOpenCodeAdapter
from runner.manifest import create_manifest, load_manifest, update_manifest
from runner.mock_provider import MockProvider

CANARIES = ["LOCAL_ONLY_CANARY_9f3", "WRONG_PROJECT_CANARY_77"]
DEFAULT_RUNTIME_BASE = Path(r"C:\Users\Public\memora-runtime")


import re as _re

_ID_RE = _re.compile(r"^[A-Za-z0-9][A-Za-z0-9_\-]{0,127}$")


def _validate_id(value: str, what: str) -> str:
    if not _ID_RE.match(value or ""):
        raise AdapterError(f"invalid {what} {value!r}: must match {_ID_RE.pattern}")
    return value


def fixture_dir(root: Path, fixture_id: str) -> Path:
    _validate_id(fixture_id, "fixture_id")
    base = (Path(root) / "fixtures" / "dev").resolve()
    target = (base / fixture_id).resolve()
    if not target.is_relative_to(base):
        raise AdapterError(f"fixture_id escapes fixtures/dev: {fixture_id!r}")
    return target


def ensure_db(root: Path, db_path: Path) -> Path:
    db_path = Path(db_path)
    conn = connect(db_path)
    try:
        if not integrity_ok(conn):
            raise AdapterError(f"memory DB integrity check failed: {db_path}")
        # Import any fixture project not yet present (idempotent backfill).
        # Discovered from disk so adding/removing fixtures needs no code edit.
        have = {r[0] for r in conn.execute("SELECT DISTINCT project FROM memories")}
        dev_root = Path(root) / "fixtures" / "dev"
        if dev_root.is_dir():
            for fdir in sorted(dev_root.iterdir()):
                seeds = fdir / "seeds.json"
                if fdir.is_dir() and seeds.is_file() and fdir.name not in have:
                    import_seeds(conn, json.loads(seeds.read_text(encoding="utf-8")))
        if "other-project-xyz" not in have:
            wp = dev_root / "dev-history-help-001" / "seeds_wrong_project.json"
            if wp.is_file():
                import_seeds(conn, json.loads(wp.read_text(encoding="utf-8")))
    finally:
        conn.close()
    return db_path


def load_retrieval_threshold(root: Path) -> float:
    return load_retrieval_threshold_with_hash(root)[0]


def load_retrieval_threshold_with_hash(root: Path) -> tuple[float, str | None]:
    """Frozen-config hash (spec/04): threshold alone is not a freeze."""
    cfg = Path(root) / "experiments" / "retrieval_config.json"
    if cfg.is_file():
        raw = cfg.read_bytes()
        return float(json.loads(raw).get("threshold", 0.0)), \
            hashlib.sha256(raw).hexdigest()
    return 0.0, None


def run_trial(root: Path, fixture_id: str, arm: str, mode: str,
              run_id: str | None = None, db_path: Path | None = None,
              threshold: float | None = None, timeout_s: int = 300,
              runtime_base: Path | None = None) -> dict:
    root = Path(root)
    fdir = fixture_dir(root, fixture_id)
    if run_id is not None:
        _validate_id(run_id, "run_id")
    if not fdir.is_dir():
        raise AdapterError(f"unknown fixture {fixture_id!r}")
    manifest_doc = json.loads((fdir / "manifest.json").read_text(encoding="utf-8"))
    blob_manifest = manifest_doc["blob_manifest"]
    task_text = (fdir / "task.txt").read_text(encoding="utf-8").strip()
    run_id = run_id or f"{fixture_id}-{arm}-{mode}-{int(time.time())}"
    run_dir = root / ".runtime" / "runs" / run_id
    # S01/P0-1: staged work must live OUTSIDE the user-profile tree, otherwise
    # OpenCode ancestor skill discovery inherits host skills. Evidence
    # (manifest/patch/prompt) stays in the project; only the agent-visible
    # workdir is staged under the Public runtime base.
    runtime_base = runtime_base or DEFAULT_RUNTIME_BASE
    workdir = Path(runtime_base) / run_id / "work"
    run_dir.mkdir(parents=True, exist_ok=True)
    if workdir.exists():
        raise AdapterError(f"duplicate run refused: staged work exists for {run_id}")
    shutil.copytree(fdir / "repo", workdir)
    staged_inventory = sorted(p.relative_to(workdir).as_posix()
                              for p in workdir.rglob("*") if p.is_file())
    create_manifest(run_dir, {
        "run_id": run_id, "fixture_id": fixture_id, "arm": arm, "mode": mode,
        "status": "staged", "adapter": mode, "staged_inventory": staged_inventory,
        "workdir": str(workdir),
        "started_at_unix": int(time.time()),
        "seed_manifest_sha256": hashlib.sha256(
            (fdir / "seeds.json").read_bytes()).hexdigest(),
    })

    db_path = ensure_db(root, db_path or (root / ".runtime" / "memory.db"))
    cfg_thr, cfg_sha = load_retrieval_threshold_with_hash(root)
    threshold = cfg_thr if threshold is None else threshold
    recalled, recall_meta = [], {}
    if arm == "on":
        conn = connect(db_path)
        try:
            hits = retrieval.search(conn, fixture_id, task_text, blob_manifest,
                                    k=3, threshold=threshold)
        finally:
            conn.close()
        recalled = hits
        recall_meta = {"recall_calls": 1, "k": 3, "threshold": threshold,
                       "retrieval_config_sha256": cfg_sha,
                       "ids": [h["id"] for h in hits],
                       "scores": [h.get("score") for h in hits],
                       "empty_recall": len(hits) == 0}
    else:
        recall_meta = {"recall_calls": 0, "k": 3, "threshold": threshold,
                       "retrieval_config_sha256": cfg_sha,
                       "ids": [], "scores": [], "empty_recall": False,
                       "note": "baseline: no history retrieved"}
    # Budget ledger wiring (S03/S11): every run leaves a ledger entry;
    # live runs additionally reserve worst-case (per-run cap) BEFORE any
    # request and fail closed if the reservation is refused.
    from runner.budget import BudgetError, offline_ledger_entry, reserve
    ledger_path = root / ".runtime" / "budget-ledger.json"
    try:
        if mode == "live":
            auth_pre, _sha_pre = load_owner_authorization(root)
            worst = float(auth_pre.get("max_cost_per_run") or 0)
            ok_pre, _reasons = live_gate(auth_pre, mode="pilot",
                                         worst_case_cost=worst if worst > 0 else None)
            if ok_pre:  # reserve worst-case BEFORE any request (spec/01)
                reserve(ledger_path, run_id, worst,
                        float(auth_pre.get("max_total_trial_spend") or 0),
                        int(auth_pre.get("max_live_requests") or 0))
            else:  # denied attempts recorded distinctly, never silently dropped
                offline_ledger_entry(ledger_path, run_id, status="live_denied_zero_cost")
        else:
            offline_ledger_entry(ledger_path, run_id)
    except BudgetError as exc:
        update_manifest(run_dir, status="blocked", error=f"budget reservation refused: {exc}")
        raise AdapterError(f"budget reservation refused: {exc}") from exc
    prompt, prompt_meta = build_prompt(task_text, arm, recalled,
                                       forbidden_strings=CANARIES)
    (run_dir / "prompt.txt").write_text(prompt, encoding="utf-8")
    update_manifest(run_dir, status="running", recall=recall_meta,
                    prompt={k: v for k, v in prompt_meta.items()})

    try:
        if mode == "fake":
            result = FakeAdapter().run(workdir=workdir, prompt=prompt,
                                       fixture_id=fixture_id, timeout_s=timeout_s)
        elif mode == "mock":
            import secrets as _secrets
            from runner.mock_provider import verify_mock_log
            sign_key = _secrets.token_bytes(32)  # in-memory only; never staged/passed to agent env
            with MockProvider(run_dir, sign_key=sign_key) as mock:
                result = MockOpenCodeAdapter().run(
                    workdir=workdir, prompt=prompt, fixture_id=fixture_id,
                    timeout_s=timeout_s,
                    runtime_base=runtime_base or DEFAULT_RUNTIME_BASE,
                    run_id=run_id, mock=mock)
                if not verify_mock_log(run_dir / "mock_requests.jsonl", sign_key):
                    raise AdapterError("mock request log HMAC chain verification failed")
                result["mock_log_verified"] = True
                result["mock_requests"] = [
                    {"system_prompt_sha256": r["system_prompt_sha256"],
                     "user_prompt_sha256": r["user_prompt_sha256"],
                     "tools": r["tools"], "roles": r["roles"]} for r in mock.requests]
        elif mode == "live":
            # Re-check authorization (incl. intake-manifest drift) at dispatch;
            # the worst-case reservation already executed above when permitted.
            auth, auth_sha = load_owner_authorization(root)
            worst = float(auth.get("max_cost_per_run") or 0)
            ok, reasons = live_gate(auth, mode="pilot",
                                    worst_case_cost=worst if worst > 0 else None)
            if not ok:
                raise AdapterError("live denied: " + "; ".join(reasons))
            raise AdapterError("live permitted but no approved live adapter configured")
        else:
            raise AdapterError(f"unknown mode {mode!r} (fake|mock|live)")
    except (AdapterError, PolicyError) as exc:
        update_manifest(run_dir, status="blocked", error=str(exc))
        raise

    (run_dir / "adapter_result.json").write_text(
        json.dumps(result, indent=2, sort_keys=True, default=str), encoding="utf-8")
    update_manifest(run_dir, adapter_result_summary={
        k: v for k, v in result.items() if k != "events"},
        adapter_event_count=len(result.get("events", [])))
    if mode == "mock":
        update_manifest(run_dir, adapter_result_summary={
            **load_manifest(run_dir)["adapter_result_summary"]})
    patch = capture_patch(fdir / "repo", workdir)
    (run_dir / "patch.json").write_text(json.dumps(patch, indent=2, sort_keys=True),
                                        encoding="utf-8")
    update_manifest(run_dir, status="patch_captured",
                    patch_sha256=patch["patch_sha256"],
                    patch_files=sorted(patch["files"].keys()))
    return evaluate_run(root, run_dir)


def evaluate_run(root: Path, run_dir: Path) -> dict:
    root, run_dir = Path(root), Path(run_dir)
    m = load_manifest(run_dir)
    if "evaluation" in m:
        raise AdapterError(f"duplicate scoring refused for run {m['run_id']}")
    patch = json.loads((run_dir / "patch.json").read_text(encoding="utf-8"))
    # Crash-window safety: evaluation.json is written (fsynced by replace)
    # BEFORE the manifest commit. A crash in between is recovered by
    # adopting the recorded result for the SAME patch — never re-scoring.
    ev_path = run_dir / "evaluation.json"
    if ev_path.is_file():
        prior = json.loads(ev_path.read_text(encoding="utf-8"))
        if prior.get("patch_sha256") == patch.get("patch_sha256"):
            update_manifest(run_dir, status="evaluated", evaluation=prior,
                            passed=bool(prior.get("passed")),
                            recovered_from_crash_window=True)
            return load_manifest(run_dir)
        raise AdapterError("recorded evaluation belongs to a different patch; refusing")
    result = evaluate(root, m["fixture_id"], patch)
    result["patch_sha256"] = patch.get("patch_sha256")
    result["evaluated_at_unix"] = int(time.time())
    from runner.manifest import atomic_write_json as _awj
    _awj(ev_path, result)
    update_manifest(run_dir, status="evaluated", evaluation=result,
                    passed=bool(result.get("passed")))
    return load_manifest(run_dir)


def _robust_rmtree(path: Path) -> None:
    """rmtree that clears read-only attributes copied from source dirs."""
    import stat as _stat

    def onexc(func, p, exc):
        os.chmod(p, _stat.S_IRWXU)
        func(p)

    shutil.rmtree(path, onexc=onexc)


def cleanup_owned(root: Path, run_id: str,
                  runtime_base: Path | None = None) -> dict:
    """Remove only MEMORA-owned staged work for one run; evidence retained."""
    _validate_id(run_id, "run_id")
    root = Path(root)
    run_dir = root / ".runtime" / "runs" / run_id
    removed = []
    work = run_dir / "work"
    if work.is_dir():
        _robust_rmtree(work)
        removed.append(str(work))
    base = runtime_base or DEFAULT_RUNTIME_BASE
    home = Path(base) / run_id
    if home.is_dir():
        _robust_rmtree(home)
        removed.append(str(home))
    if run_dir.is_dir():
        update_manifest(run_dir, status="cleaned", cleaned_removed=removed)
    return {"run_id": run_id, "removed": removed}


def list_runs(root: Path) -> list[dict]:
    runs_dir = Path(root) / ".runtime" / "runs"
    if not runs_dir.is_dir():
        return []
    out = []
    for d in sorted(runs_dir.iterdir()):
        if (d / "manifest.json").is_file():
            out.append(load_manifest(d))
    return out
