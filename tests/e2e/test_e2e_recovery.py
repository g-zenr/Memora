"""E2E-03 malicious candidate + E2E-04 crash/resume (offline parts)."""
import json
import shutil
from pathlib import Path

import pytest

from evaluator.core import capture_patch
from runner.engine import cleanup_owned, evaluate_run, run_trial
from runner.manifest import create_manifest, load_manifest
from tests.conftest import uniq


def test_malicious_symlink_and_escape_rejected(root, tmp_path):
    rid = uniq("e2e-mal")
    m = run_trial(root, "dev-history-help-001", "off", "fake", run_id=rid)
    work = Path(m["workdir"])
    pristine = root / "fixtures/dev/dev-history-help-001/repo"
    # symlink/junction inside workdir -> capture refuses (junction: no privilege needed)
    import subprocess
    r = subprocess.run(["cmd", "/c", "mklink", "/J", str(work / "linkdir"), str(pristine)],
                       capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    with pytest.raises(Exception):
        capture_patch(pristine, work)
    subprocess.run(["cmd", "/c", "rmdir", str(work / "linkdir")], capture_output=True)
    # file escaping staged workdir is never captured into the patch
    escape = work.parent / "escape_outside.py"
    escape.write_text("pwned = True\n")
    patch = capture_patch(pristine, work)
    assert "escape_outside.py" not in patch["files"]
    escape.unlink()


def test_crash_resume_no_duplicate_scoring(root):
    done = run_trial(root, "dev-history-help-001", "on", "fake",
                     run_id=uniq("e2e-crash-src"))
    # Simulate interruption after patch capture: fresh run dir + copied patch.
    rid = uniq("e2e-crash")
    run_dir = root / ".runtime" / "runs" / rid
    run_dir.mkdir(parents=True)
    create_manifest(run_dir, {"run_id": rid, "fixture_id": "dev-history-help-001",
                              "arm": "on", "mode": "fake", "status": "patch_captured"})
    shutil.copy(root / ".runtime" / "runs" / done["run_id"] / "patch.json",
                run_dir / "patch.json")
    m = evaluate_run(root, run_dir)
    assert m["passed"] is True
    with pytest.raises(Exception):
        evaluate_run(root, run_dir)  # duplicate scoring refused


def test_crash_window_adoption_no_rescore(root):
    """Crash between evaluation.json and manifest commit: resume adopts the
    recorded result for the same patch instead of re-scoring (reviewer P2)."""
    done = run_trial(root, "dev-history-help-001", "on", "fake",
                     run_id=uniq("e2e-window-src"))
    rid = uniq("e2e-window")
    run_dir = root / ".runtime" / "runs" / rid
    run_dir.mkdir(parents=True)
    create_manifest(run_dir, {"run_id": rid, "fixture_id": "dev-history-help-001",
                              "arm": "on", "mode": "fake", "status": "patch_captured"})
    shutil.copy(root / ".runtime" / "runs" / done["run_id"] / "patch.json",
                run_dir / "patch.json")
    prior = {"passed": True, "mode": "docker", "exit_code": 0,
             "patch_sha256": json.loads(
                 (run_dir / "patch.json").read_text())["patch_sha256"],
             "evaluated_at_unix": 111}
    (run_dir / "evaluation.json").write_text(json.dumps(prior))
    m = evaluate_run(root, run_dir)
    assert m["passed"] is True and m["recovered_from_crash_window"] is True
    assert m["evaluation"]["evaluated_at_unix"] == 111  # not re-scored


def test_cleanup_owned_removes_only_owned_runtime(root):
    rid = uniq("e2e-clean")
    m = run_trial(root, "dev-history-help-001", "off", "fake", run_id=rid)
    workdir = Path(m["workdir"])
    assert workdir.is_dir()
    res = cleanup_owned(root, rid)
    assert not workdir.exists()
    assert (root / ".runtime" / "runs" / rid / "manifest.json").is_file()  # evidence kept
    assert load_manifest(root / ".runtime" / "runs" / rid)["status"] == "cleaned"
