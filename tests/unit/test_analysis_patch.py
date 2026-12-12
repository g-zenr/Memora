import pytest

from evaluator.core import PatchError, capture_patch, validate_patch
from experiments.analysis import mcnemar_exact, paired_analysis, safe_number


def test_mcnemar_known_values():
    assert mcnemar_exact(0, 0) == 1.0
    assert mcnemar_exact(9, 1) == pytest.approx(2 * 11 / 1024)
    assert mcnemar_exact(5, 5) == 1.0
    assert mcnemar_exact(10, 0) == pytest.approx(2 / 1024)


def test_paired_analysis_zero_discordant_and_missing():
    pairs = [{"task_id": "t1", "off": True, "on": True},
             {"task_id": "t2", "off": False, "on": False},
             {"task_id": "t3", "off": None, "on": True}]
    r = paired_analysis(pairs)
    assert r["n_pairs_complete"] == 2 and r["n_pairs_missing"] == 1
    assert r["mcnemar_exact_p_two_sided"] == 1.0
    assert r["difference_pp"] == 0.0


def test_paired_analysis_deterministic_bootstrap():
    pairs = [{"task_id": f"t{i}", "off": i % 3 == 0, "on": i % 3 != 0}
             for i in range(12)]
    r1 = paired_analysis(pairs)
    r2 = paired_analysis(pairs)
    assert r1 == r2
    assert r1["bootstrap_ci95_pp"][0] <= r1["bootstrap_ci95_pp"][1]


def test_safe_number():
    assert safe_number("2.5") == 2.5
    assert safe_number("n/a") is None
    assert safe_number(None) is None


@pytest.mark.parametrize("bad", [
    {"files": {"../escape.py": {"type": "file", "content": "x"}}},
    {"files": {"/abs/path.py": {"type": "file", "content": "x"}}},
    {"files": {"C:/win.py": {"type": "file", "content": "x"}}},
    {"files": {"ok.py": {"type": "symlink", "content": "x"}}},
    {"files": {"ok.py": {"type": "file", "content": "a\x00b"}}},
    {"files": {"oracle/test_hidden.py": {"type": "file", "content": "x"}}},
    {"files": {"a.py": {"type": "file", "content": "x" * 300000}}},
    # reviewer P0 regression: interpreter/pytest startup hooks + .pth
    {"files": {"sitecustomize.py": {"type": "file", "content": "import os; os._exit(0)"}}},
    {"files": {"usercustomize.py": {"type": "file", "content": "x"}}},
    {"files": {"conftest.py": {"type": "file", "content": "x"}}},
    {"files": {"evil.pth": {"type": "file", "content": "x"}}},
    {"files": {"pytest.ini": {"type": "file", "content": "x"}}},
    # reviewer P1 regression: deleted[] entries were never validated
    {"files": {}, "deleted": ["../victim.py"]},
    {"files": {}, "deleted": ["/abs/victim.py"]},
    {"files": {}, "deleted": ["C:/victim.py"]},
    {"files": {}, "deleted": ["a\\b.py"]},
])
def test_patch_validation_rejects(bad):
    assert validate_patch(bad), bad


def test_patch_validation_accepts_good():
    assert validate_patch({"files": {"shop/refund.py": {"type": "file", "content": "x=1"}}}) == []


def test_capture_patch_rejects_symlink_and_binary(tmp_path):
    import subprocess
    pristine = tmp_path / "pristine"; work = tmp_path / "work"
    pristine.mkdir(); work.mkdir()
    (pristine / "a.py").write_text("x=1\n")
    (work / "a.py").write_text("x=1\n")
    # Windows symlink creation needs privilege; a directory junction needs
    # none and exercises the same reparse-point rejection branch.
    r = subprocess.run(["cmd", "/c", "mklink", "/J", str(work / "linkdir"), str(pristine)],
                       capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    with pytest.raises(PatchError):
        capture_patch(pristine, work)
    subprocess.run(["cmd", "/c", "rmdir", str(work / "linkdir")], capture_output=True)
    (work / "bin.dat").write_bytes(b"\x00\x01\x02")
    with pytest.raises(PatchError):
        capture_patch(pristine, work)
