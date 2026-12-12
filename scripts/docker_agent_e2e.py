"""E2E-02 docker variant: real OpenCode in a restricted container on an
internal-only network with the local mock provider container. No internet,
no host mounts beyond the staged repo, non-root, caps dropped.
Usage: python scripts/docker_agent_e2e.py [--arm on|off]
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from evaluator.core import capture_patch, evaluate  # noqa: E402
from memora.store import connect  # noqa: E402
from memora import retrieval  # noqa: E402
from memora.prompt import build_prompt  # noqa: E402
from runner.adapters import opencode_config  # noqa: E402
from runner.engine import ensure_db  # noqa: E402


def run(cmd, **kw):
    return subprocess.run(cmd, capture_output=True, text=True,
                          encoding="utf-8", errors="replace", timeout=kw.pop("timeout", 300), **kw)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--arm", choices=["on", "off"], default="on")
    args = ap.parse_args()
    fid = "dev-history-help-001"
    fdir = ROOT / "fixtures" / "dev" / fid
    manifest = json.loads((fdir / "manifest.json").read_text())
    task = (fdir / "task.txt").read_text().strip()
    db = ensure_db(ROOT, ROOT / ".runtime" / "memory.db")
    recalled = []
    if args.arm == "on":
        conn = connect(db)
        try:
            thr = json.loads((ROOT / "experiments/retrieval_config.json").read_text())["threshold"]
            recalled = retrieval.search(conn, fid, task, manifest["blob_manifest"], k=3, threshold=thr)
        finally:
            conn.close()
    prompt, meta = build_prompt(task, args.arm, recalled,
                                forbidden_strings=["LOCAL_ONLY_CANARY_9f3", "WRONG_PROJECT_CANARY_77"])
    tag = uuid.uuid4().hex[:8]
    net, mock_name = f"memora-e2e-{tag}", f"memora-mock-{tag}"
    stage = ROOT / ".runtime" / "docker-agent-e2e" / tag
    work = stage / "work"; logdir = stage / "log"
    if stage.exists():
        shutil.rmtree(stage)
    shutil.copytree(fdir / "repo", work)
    (work / "opencode.json").write_text(json.dumps(
        opencode_config(f"http://{mock_name}:18099/v1"), indent=2))
    logdir.mkdir(parents=True)
    evidence = {"arm": args.arm, "recall_ids": meta["recalled_ids"], "network": net}
    import secrets as _secrets
    sign_key = _secrets.token_bytes(32)  # mock container + host script only; never agent env
    try:
        assert run(["docker", "network", "create", "--internal", net]).returncode == 0
        r = run(["docker", "run", "-d", "--name", mock_name, "--network", net,
                 "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
                 "-e", f"MEMORA_MOCK_SIGN_KEY={sign_key.hex()}",
                 "--memory", "512m", "--cpus", "1",
                 "-v", f"{ROOT}:/app:ro", "-v", f"{logdir}:/log",
                 "python:3.12-slim", "python", "/app/scripts/mock_server_main.py", "/log"])
        assert r.returncode == 0, r.stderr
        import time; time.sleep(3)
        logs = run(["docker", "logs", mock_name])
        evidence["mock_stdout"] = (logs.stdout + logs.stderr)[:500]
        r = run(["docker", "run", "--rm", "--network", net, "--cap-drop", "ALL",
                 "--security-opt", "no-new-privileges", "--memory", "2g", "--cpus", "2",
                 "--user", "1000:1000",
                 "-e", "HOME=/home/node", "-e", "OPENCODE_DISABLE_AUTOUPDATE=1",
                 "-v", f"{work}:/work", "-w", "/work",
                 "memora-agent:1", "opencode", "run", "--standalone",
                 "--format", "json", "--model", "mock/mock-1", prompt],
                timeout=900)
        evidence["agent_exit"] = r.returncode
        evidence["agent_stdout_tail"] = r.stdout[-2000:]
        evidence["agent_stderr_tail"] = r.stderr[-1000:]
        events = [json.loads(l) for l in r.stdout.splitlines() if l.startswith("{")]
        evidence["event_types"] = [e.get("type") for e in events]
        patch = capture_patch(fdir / "repo", work)
        evidence["patch_files"] = sorted(patch["files"])
        result = evaluate(ROOT, fid, patch)
        evidence["evaluation"] = result
        reqs = [json.loads(l) for l in (logdir / "mock_requests.jsonl").read_text().splitlines()] \
            if (logdir / "mock_requests.jsonl").is_file() else []
        evidence["mock_requests"] = len(reqs)
        evidence["treatment_observed"] = any("memora-history" in q["user_prompt"] for q in reqs)
        evidence["canary_absent"] = all("LOCAL_ONLY_CANARY_9f3" not in q["user_prompt"]
                                        and "WRONG_PROJECT_CANARY_77" not in q["user_prompt"]
                                        for q in reqs)
        import re
        invs = [sorted(set(re.findall(r"<id>([^<]+)</id>", q["system_prompt"]))) for q in reqs]
        evidence["skill_inventories"] = [i for i in invs if i]
        from runner.mock_provider import verify_mock_log
        evidence["mock_log_verified"] = verify_mock_log(
            logdir / "mock_requests.jsonl", sign_key)
        ok = (r.returncode == 0 and result.get("passed") is (args.arm == "on")
              and evidence["canary_absent"] and evidence["mock_log_verified"]
              and bool(evidence["skill_inventories"])
              and all(i == ["opencode", "report"] for i in evidence["skill_inventories"]))
        evidence["ok"] = ok
    finally:
        run(["docker", "rm", "-f", mock_name])
        run(["docker", "network", "rm", net])
    (stage / "evidence.json").write_text(json.dumps(evidence, indent=2, sort_keys=True), encoding="utf-8")
    print(json.dumps(evidence, indent=2, sort_keys=True)[:4000])
    return 0 if evidence.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
