"""Project CLI: python -m memora {doctor,seed,recall,benchmark-retrieval,
trial,evaluate,report,report-html,graph,verify}. All failures return nonzero."""
from __future__ import annotations

import argparse
import json
import platform
import shutil
import sqlite3
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def _out(payload: dict) -> int:
    print(json.dumps(payload, indent=2, sort_keys=True, default=str))
    return 0 if payload.get("ok", True) else 1


def cmd_doctor(args) -> int:
    from memora.policy import load_owner_authorization
    from runner.adapters import find_opencode

    checks = {}
    checks["python"] = {"version": platform.python_version(),
                        "ok": sys.version_info >= (3, 12)}
    try:
        c = sqlite3.connect(":memory:")
        c.execute("CREATE VIRTUAL TABLE t USING fts5(x)")
        checks["sqlite_fts5"] = {"ok": True}
    except Exception as exc:
        checks["sqlite_fts5"] = {"ok": False, "error": str(exc)}
    exe = find_opencode()
    oc = {"found": bool(exe), "exe": exe, "ok": False}
    if exe:
        try:
            v = subprocess.run([exe, "--version"], capture_output=True, text=True, timeout=30)
            h = subprocess.run([exe, "run", "--help"], capture_output=True, text=True, timeout=30)
            oc.update(version=(v.stdout + v.stderr).strip()[:200], ok=v.returncode == 0,
                      run_help_has_standalone="--standalone" in (h.stdout + h.stderr),
                      run_help_has_format_json="--format" in (h.stdout + h.stderr))
        except Exception as exc:
            oc["error"] = str(exc)
    checks["opencode"] = oc
    docker_ok = False
    docker_ver = None
    dev = shutil.which("docker")
    if dev:
        try:
            r = subprocess.run(["docker", "--version"], capture_output=True, text=True, timeout=30)
            docker_ver = (r.stdout + r.stderr).strip()
            i = subprocess.run(["docker", "info"], capture_output=True, timeout=30)
            docker_ok = i.returncode == 0
        except Exception:
            pass
    checks["docker"] = {"found": bool(dev), "version": docker_ver, "daemon_ok": docker_ok,
                        "ok": docker_ok}
    try:
        usage = shutil.disk_usage(ROOT)
        checks["disk"] = {"free_gib": round(usage.free / 2**30, 2),
                          "ok": usage.free >= 15 * 2**30}
    except Exception as exc:
        checks["disk"] = {"ok": False, "error": str(exc)}
    try:
        auth, sha = load_owner_authorization(ROOT)
        checks["owner_authorization"] = {
            "ok": True, "sha256": sha,
            "live_flags": {k: auth[k] for k in ("allow_live_smoke", "allow_paid_pilot",
                                                "allow_paid_main", "allow_training")},
            "max_total_trial_spend": auth.get("max_total_trial_spend"),
            "max_live_requests": auth.get("max_live_requests")}
    except Exception as exc:
        checks["owner_authorization"] = {"ok": False, "error": str(exc)}
    fixtures = sorted(p.name for p in (ROOT / "fixtures" / "dev").iterdir()
                      if p.is_dir() and (p / "manifest.json").is_file()) \
        if (ROOT / "fixtures" / "dev").is_dir() else []
    checks["fixtures"] = {"ids": fixtures, "ok": len(fixtures) >= 3}
    cfg = ROOT / "experiments" / "retrieval_config.json"
    checks["retrieval_config"] = {"present": cfg.is_file(),
                                  "ok": cfg.is_file(),
                                  "detail": "run benchmark-retrieval --freeze" if not cfg.is_file() else "present"}
    core_ok = all(checks[k]["ok"] for k in
                  ("python", "sqlite_fts5", "opencode", "owner_authorization", "fixtures"))
    return _out({"ok": core_ok, "command": "doctor", "platform": platform.platform(),
                 "checks": checks,
                 "notes": ["docker unavailable blocks container evaluator only (host fallback labelled)",
                           "owner flags all false => live/training GATED"]})


def cmd_seed(args) -> int:
    from memora.store import connect, export_snapshot, integrity_ok
    from runner.engine import ensure_db
    db = ensure_db(ROOT, Path(args.db) if args.db else ROOT / ".runtime" / "memory.db")
    conn = connect(db)
    try:
        snaps = {}
        for fid in ("dev-history-help-001", "dev-history-help-002",
                    "dev-irrelevant-001", "dev-stale-001"):
            doc, digest = export_snapshot(conn, fid)
            snaps[fid] = {"memories": len(doc["memories"]), "manifest_sha256": digest}
        ok = integrity_ok(conn)
    finally:
        conn.close()
    return _out({"ok": ok, "command": "seed", "db": str(db), "snapshots": snaps})


def _blob_manifest(fixture_id: str | None) -> dict:
    if not fixture_id:
        return {}
    p = ROOT / "fixtures" / "dev" / fixture_id / "manifest.json"
    return json.loads(p.read_text(encoding="utf-8"))["blob_manifest"]


def cmd_recall(args) -> int:
    from memora import retrieval
    from memora.store import connect
    from runner.engine import ensure_db, load_retrieval_threshold
    db = ensure_db(ROOT, Path(args.db) if args.db else ROOT / ".runtime" / "memory.db")
    thr = args.threshold if args.threshold is not None else load_retrieval_threshold(ROOT)
    conn = connect(db)
    try:
        hits = retrieval.search(conn, args.project, args.query,
                                _blob_manifest(args.fixture), k=args.k, threshold=thr)
    finally:
        conn.close()
    return _out({"ok": True, "command": "recall", "project": args.project,
                 "query": args.query, "threshold": thr,
                 "results": [{"id": h["id"], "score": h.get("score"),
                              "match": h.get("match")} for h in hits]})


def run_benchmark(freeze: bool) -> dict:
    from memora import retrieval
    from memora.store import connect
    from runner.engine import ensure_db
    cases = json.loads((ROOT / "experiments" / "retrieval_cases.json").read_text(encoding="utf-8"))
    db = ensure_db(ROOT, ROOT / ".runtime" / "memory.db")
    conn = connect(db)
    try:
        def evaluate(case_list, threshold):
            recalls, precisions, fps, lat = [], [], [], []
            for c in case_list:
                bm = _blob_manifest(c["fixture"])
                t0 = time.perf_counter()
                raw = retrieval.raw_search(conn, c["project"], c["query"], bm)
                lat.append((time.perf_counter() - t0) * 1000)
                hits = [r for r in raw if r["score"] >= threshold][:3]
                if c["relevant"]:
                    recalls.append(retrieval.recall_at_k(hits, c["relevant"], 3))
                    precisions.append(retrieval.precision_at_k(hits, c["relevant"], 3))
                else:
                    fps.append(1.0 if hits else 0.0)
            return {
                "n_cases": len(case_list),
                "recall@3_mean": round(sum(recalls) / len(recalls), 4) if recalls else None,
                "precision@3_mean": round(sum(precisions) / len(precisions), 4) if precisions else None,
                "noanswer_false_positive_rate": round(sum(fps) / len(fps), 4) if fps else None,
                "latency": retrieval.latency_stats(lat),
            }

        dev_raw = []
        for c in cases["dev"]:
            raw = retrieval.raw_search(conn, c["project"], c["query"], _blob_manifest(c["fixture"]))
            dev_raw.append({"raw": raw, "relevant": c["relevant"], "k": 3})
        threshold = retrieval.calibrate(dev_raw)
        dev_metrics = evaluate(cases["dev"], threshold)
        hold_metrics = evaluate(cases["holdout"], threshold)
    finally:
        conn.close()
    result = {"ok": True, "command": "benchmark-retrieval", "threshold": threshold,
              "calibrated_on": "dev", "dev": dev_metrics, "holdout": hold_metrics,
              "vector_path": "BLOCKED_OPTIONAL (no approved model cache/download; FTS-only selected subject to metrics)"}
    if freeze:
        cfg = ROOT / "experiments" / "retrieval_config.json"
        cfg.write_text(json.dumps({"threshold": threshold, "k": 3,
                                   "calibrated_on": "experiments/retrieval_cases.json:dev",
                                   "metrics": {"dev": dev_metrics, "holdout": hold_metrics}},
                                  indent=2, sort_keys=True) + "\n", encoding="utf-8")
        result["frozen_config"] = str(cfg)
    return result


def cmd_benchmark(args) -> int:
    return _out(run_benchmark(freeze=args.freeze))


def cmd_trial(args) -> int:
    from runner.engine import run_trial
    try:
        m = run_trial(ROOT, args.fixture, args.arm, args.mode, run_id=args.run_id,
                      db_path=Path(args.db) if args.db else None,
                      timeout_s=args.timeout)
        return _out({"ok": True, "command": "trial", "run_id": m["run_id"],
                     "status": m["status"], "passed": m.get("passed"),
                     "evaluation_mode": (m.get("evaluation") or {}).get("mode"),
                     "recall": m.get("recall"), "patch_files": m.get("patch_files")})
    except Exception as exc:
        return _out({"ok": False, "command": "trial", "error": str(exc)})


def cmd_evaluate(args) -> int:
    from runner.engine import evaluate_run
    try:
        m = evaluate_run(ROOT, ROOT / ".runtime" / "runs" / args.run_id)
        return _out({"ok": True, "command": "evaluate", "run_id": m["run_id"],
                     "passed": m.get("passed"), "evaluation": m.get("evaluation")})
    except Exception as exc:
        return _out({"ok": False, "command": "evaluate", "error": str(exc)})


def cmd_report(args) -> int:
    from experiments.analysis import paired_analysis
    from runner.engine import list_runs
    runs = sorted(list_runs(ROOT), key=lambda m: m.get("started_at_unix", 0))
    pairs, seen, duplicates = [], {}, 0
    for m in runs:  # chronological: last run per (fixture,mode,arm) wins, counted
        if "passed" not in m:
            continue
        key = (m["fixture_id"], m["mode"])
        arms = seen.setdefault(key, {})
        if m["arm"] in arms:
            duplicates += 1
        arms[m["arm"]] = bool(m["passed"])
    for (fid, mode), arms in sorted(seen.items()):
        if "on" in arms and "off" in arms:
            pairs.append({"task_id": f"{fid}:{mode}", "off": arms["off"], "on": arms["on"]})
    analysis = paired_analysis(pairs) if pairs else {"note": "no complete pairs"}
    ledger_path = ROOT / ".runtime" / "budget-ledger.json"
    ledger = json.loads(ledger_path.read_text()) if ledger_path.is_file() else {}
    live_reqs = sum(1 for v in ledger.get("reservations", {}).values()
                    if v.get("status") in ("reserved", "reconciled"))
    payload = {"ok": True, "command": "report", "n_runs_recorded": len(runs),
               "n_duplicate_arm_runs_superseded": duplicates,
               "label": "OFFLINE fake/mock only: NOT empirical evidence of model improvement",
               "pairs": pairs, "analysis": analysis,
               "live_requests": live_reqs,
               "trial_spend": ledger.get("spent"),
               "spend_note": "None means no reconciled live spend recorded (offline runs cost 0)"}
    out = ROOT / ".runtime" / "report.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, indent=2, sort_keys=True), encoding="utf-8")
    payload["report_path"] = str(out)
    return _out(payload)


REQUIRED_SUITE_FILES = {
    "unit": ["test_store.py", "test_retrieval.py", "test_prompt_policy.py",
             "test_analysis_patch.py", "test_graph.py", "test_uploads.py"],
    "integration": ["test_fake_e2e.py", "test_graph_server.py",
                    "test_upload_server.py"],
    "security": ["test_security.py"],
    "e2e": ["test_e2e_mock.py", "test_e2e_mock_docker.py", "test_e2e_recovery.py",
            "test_report_html.py", "test_graph_app.py"],
}
FULL_SUITES = ["unit", "integration", "security", "e2e"]


def _code_sha256() -> str:
    import hashlib
    h = hashlib.sha256()
    for pkg in ("memora", "runner", "evaluator", "experiments"):
        for p in sorted((ROOT / pkg).glob("*.py")):
            h.update(p.relative_to(ROOT).as_posix().encode())
            h.update(p.read_bytes())
    return h.hexdigest()


def cmd_report_html(args) -> int:
    from runner.report_html import generate_report
    try:
        info = generate_report(ROOT,
                               db_path=Path(args.db) if args.db else None,
                               runs_dir=Path(args.runs_dir) if args.runs_dir else None,
                               out=Path(args.out) if args.out else None)
        return _out({"ok": True, "command": "report-html", **info,
                     "label": "static file, no server; fake/mock labelled NOT EVIDENCE"})
    except Exception as exc:
        return _out({"ok": False, "command": "report-html", "error": str(exc)})


def cmd_graph(args) -> int:
    from memora.graph_server import serve_graph
    from runner.engine import ensure_db
    try:
        db_path = Path(args.db) if args.db else ROOT / ".runtime" / "memory.db"
        if db_path.is_file():
            db = db_path
        else:
            index = ROOT / "web" / "dist" / "index.html"
            if not index.is_file():
                raise FileNotFoundError(
                    f"frontend build not found: {index} does not exist; "
                    "build the web app first (see web/, e.g. `npm run build` "
                    "so that web/dist/index.html exists), then rerun this command")
            db = ensure_db(ROOT, db_path)
        serve_graph(ROOT, db_path=db, note_dirs=args.notes, port=args.port)
        return _out({"ok": True, "command": "graph", "url": f"http://127.0.0.1:{args.port}/"})
    except Exception as exc:
        return _out({"ok": False, "command": "graph", "error": str(exc)})


def cmd_verify(args) -> int:
    suites = args.suites or list(FULL_SUITES)
    results = {}
    # Gate-aware: a narrowed run can never report ok=true; mandatory suite
    # files must all exist (deleting a test file fails verify, loudly).
    all_ok = set(suites) == set(FULL_SUITES)
    if not all_ok:
        print(f"[verify] PARTIAL suites {suites}: overall ok forced False")
    for suite, files in REQUIRED_SUITE_FILES.items():
        for f in files:
            if not (ROOT / "tests" / suite / f).is_file():
                results.setdefault(suite, {"ok": False, "reason": f"required file missing: {f}"})
                all_ok = False
    for suite in suites:
        path = ROOT / "tests" / suite
        if not path.is_dir():
            results[suite] = {"ok": False, "reason": "suite missing"}
            all_ok = False
            continue
        r = subprocess.run([sys.executable, "-m", "pytest", "-q", str(path)],
                           cwd=str(ROOT), capture_output=True, text=True, timeout=1800)
        tail = (r.stdout + r.stderr)[-3000:]
        results[suite] = {"ok": r.returncode == 0, "exit_code": r.returncode, "tail": tail}
        print(f"[{suite}] exit={r.returncode}")
        print(tail)
        all_ok = all_ok and r.returncode == 0
    bench = None
    try:
        bench = run_benchmark(freeze=False)
        bench_ok = bench["dev"]["recall@3_mean"] not in (None, 0.0)
    except Exception as exc:
        bench_ok, bench = False, {"error": str(exc)}
    all_ok = all_ok and bench_ok
    evidence = {"ok": all_ok, "command": "verify", "suites": results,
                "benchmark": bench, "code_sha256": _code_sha256(),
                "suites_run": suites, "partial_run": set(suites) != set(FULL_SUITES),
                "note": "exit nonzero if any mandatory suite fails or benchmark collapses; "
                        "gated gates (live E2E-06/S12/S13) tracked in state/ACCEPTANCE_MATRIX.json"}
    ev_dir = ROOT / ".runtime" / "evidence"
    ev_dir.mkdir(parents=True, exist_ok=True)
    ts = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
    ev_name = f"verify-{ts}.json"
    (ev_dir / ev_name).write_text(json.dumps(evidence, indent=2, sort_keys=True, default=str),
                                  encoding="utf-8")
    # Evidence manifest: sha256 of every evidence file (spec/07).
    import hashlib
    lines = []
    for p in sorted(ev_dir.glob("verify-*.json")):
        lines.append(f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.name}")
    (ev_dir / "SHA256SUMS").write_text("\n".join(lines) + "\n", encoding="utf-8")
    evidence["evidence_file"] = f".runtime/evidence/{ev_name}"
    evidence["evidence_manifest"] = ".runtime/evidence/SHA256SUMS"
    return _out(evidence)


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="python -m memora")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("doctor")
    s = sub.add_parser("seed"); s.add_argument("--db")
    r = sub.add_parser("recall"); r.add_argument("--project", required=True)
    r.add_argument("--query", required=True); r.add_argument("--fixture")
    r.add_argument("--db"); r.add_argument("--k", type=int, default=3)
    r.add_argument("--threshold", type=float)
    b = sub.add_parser("benchmark-retrieval"); b.add_argument("--freeze", action="store_true")
    t = sub.add_parser("trial"); t.add_argument("--fixture", required=True)
    t.add_argument("--arm", choices=["on", "off"], required=True)
    t.add_argument("--mode", choices=["fake", "mock", "live"], required=True)
    t.add_argument("--run-id"); t.add_argument("--db"); t.add_argument("--timeout", type=int, default=300)
    e = sub.add_parser("evaluate"); e.add_argument("--run-id", required=True)
    sub.add_parser("report")
    rh = sub.add_parser("report-html"); rh.add_argument("--db")
    rh.add_argument("--runs-dir"); rh.add_argument("--out")
    g = sub.add_parser("graph"); g.add_argument("--db")
    g.add_argument("--notes", nargs="*"); g.add_argument("--port", type=int, default=8765)
    v = sub.add_parser("verify"); v.add_argument("--suites", nargs="*")
    return p


def main(argv=None) -> int:
    args = build_parser().parse_args(argv)
    fn = {"doctor": cmd_doctor, "seed": cmd_seed, "recall": cmd_recall,
          "benchmark-retrieval": cmd_benchmark, "trial": cmd_trial,
          "evaluate": cmd_evaluate, "report": cmd_report,
          "report-html": cmd_report_html, "graph": cmd_graph, "verify": cmd_verify}[args.cmd]
    return fn(args)
