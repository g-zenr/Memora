"""S01/S02/S03/S05/S06 security gates (offline-executable parts)."""
import json
import os
import shutil

import pytest

from evaluator.core import evaluate
from runner.adapters import AdapterError, MockOpenCodeAdapter, clean_env
from runner.engine import run_trial
from runner.mock_provider import MockProvider
from tests.conftest import uniq


def test_clean_env_allowlist(tmp_path):
    env = clean_env(tmp_path / "home", tmp_path / "tmp",
                    base_env={**os.environ, "ANTHROPIC_API_KEY": "secret",
                              "OPENCODE_CONFIG": "/evil", "GITHUB_TOKEN": "x"})
    for leaked in ("ANTHROPIC_API_KEY", "GITHUB_TOKEN", "OPENCODE_CONFIG"):
        assert leaked not in env
    assert env["HOME"] == str(tmp_path / "home")
    assert not any(v == "/evil" for v in env.values())


def test_mock_provider_loopback_only(root, tmp_path):
    with MockProvider(tmp_path) as mock:
        assert mock.base_url().startswith("http://127.0.0.1:")


def test_evaluator_network_none_proof(root):
    # Patch imports + correct logic, but raises at import if ANY external
    # network path works. Passing oracle therefore proves egress denial.
    content = '''import socket
try:
    socket.create_connection(("8.8.8.8", 53), timeout=2)
    raise RuntimeError("external network reachable from evaluator")
except RuntimeError:
    raise
except Exception:
    pass


def refund_amount(total_paid, item_price):
    return max(0, min(total_paid, item_price))


def format_refund(amount):
    return f"Refund due: {amount}"
'''
    patch = {"files": {"shop/refund.py": {"type": "file", "content": content}}, "deleted": []}
    r = evaluate(root, "dev-history-help-001", patch)
    assert r["mode"] == "docker", r
    assert r["passed"] is True, r


def test_sitecustomize_spoof_cannot_pass(root):
    """Reviewer P0 regression: candidate sitecustomize os._exit(0) must fail."""
    content = "import os\nos._exit(0)\n"
    patch = {"files": {"sitecustomize.py": {"type": "file", "content": content}},
             "deleted": []}
    r = evaluate(root, "dev-history-help-001", patch)
    assert r["passed"] is False and r["mode"] == "rejected"


def test_pytest_shadow_cannot_pass(root):
    """Reviewer P0 recheck: candidate pytest.py/pytest-package must not run the oracle."""
    fake_runner = "def main(args):\n    print('4 passed in 0.01s')\n    return 0\n"
    for path in ("pytest.py", "pytest/__init__.py"):
        patch = {"files": {path: {"type": "file", "content": fake_runner}}, "deleted": []}
        r = evaluate(root, "dev-history-help-001", patch)
        assert r["passed"] is False, (path, r)
        assert r["mode"] == "rejected", (path, r)


def test_pytest_monkeypatch_spoof_cannot_pass(root):
    """Reviewer residual G: candidate code monkeypatching pytest internals
    must fail trusted-plugin attestation (real runtest hooks never fire)."""
    monkey = ("import _pytest.python as _pp\n"
              "def _runtest(self):\n    return None\n"
              "_pp.Function.runtest = _runtest\n")
    patch = {"files": {
        "shop/__init__.py": {"type": "file", "content": monkey},
        "shop/refund.py": {"type": "file", "content":
                           'def refund_amount(total_paid, item_price):\n'
                           '    return total_paid\n\n\n'
                           'def format_refund(amount):\n'
                           '    return f"Refund due: {amount}"\n'},
    }, "deleted": []}
    r = evaluate(root, "dev-history-help-001", patch)
    assert r["passed"] is False, r
    assert r["mode"] == "docker"


def test_new_file_outside_allowlist_rejected(root):
    """spec/03 allowlist: scored patches may only touch pristine files."""
    patch = {"files": {"helper.py": {"type": "file", "content": "x = 1\n"}}, "deleted": []}
    r = evaluate(root, "dev-history-help-001", patch)
    assert r["passed"] is False and r["mode"] == "rejected"
    assert "allowlist" in r["reason"]


def test_verify_mock_log_rejects_empty(tmp_path):
    from runner.mock_provider import verify_mock_log
    empty = tmp_path / "mock_requests.jsonl"
    empty.write_text("")
    assert verify_mock_log(empty, b"k" * 32) is False
    assert verify_mock_log(tmp_path / "missing.jsonl", b"k" * 32) is False


def test_deleted_absolute_cannot_delete_host_file(root, tmp_path):
    """Reviewer P1 regression: deleted[] absolute paths must not reach unlink."""
    victim = tmp_path / "victim.py"
    victim.write_text("precious = True\n")
    patch = {"files": {}, "deleted": [str(victim)]}
    r = evaluate(root, "dev-history-help-001", patch)
    assert r["passed"] is False and r["mode"] == "rejected"
    assert victim.is_file() and "precious" in victim.read_text()


def test_evaluator_image_contains_no_oracle_or_seeds(root):
    """S02 build-context/layer inspection: oracle/seeds are mounts, never baked."""
    import subprocess
    from evaluator.core import ensure_evaluator_image
    assert ensure_evaluator_image(root)
    for probe in ("/oracle/test_hidden.py", "/app/fixtures", "/seed"):
        r = subprocess.run(["docker", "run", "--rm", "--network", "none",
                            "memora-evaluator:1", "test", "-e", probe],
                           capture_output=True, timeout=60)
        assert r.returncode != 0, probe


def test_evaluator_rejects_traversal_patch(root):
    patch = {"files": {"../escape.py": {"type": "file", "content": "x=1"}}, "deleted": []}
    r = evaluate(root, "dev-history-help-001", patch)
    assert r["passed"] is False and r["mode"] == "rejected"


def test_live_mode_denied_and_recorded(root):
    rid = uniq("sec-live")
    with pytest.raises(Exception) as ei:
        run_trial(root, "dev-history-help-001", "on", "live", run_id=rid)
    assert "live denied" in str(ei.value)


def test_ancestor_skill_canary_aborts_trial(root):
    """P0-1: a canary skill in a cwd ancestor must abort via inventory check."""
    tid = uniq("sec-canary")
    base = root / ".runtime" / "runs" / tid
    work = base / "work"
    shutil.copytree(root / "fixtures/dev/dev-history-help-001/repo", work)
    canary_dir = root / ".runtime" / ".claude" / "skills" / "memora-canary-skill"
    canary_dir.mkdir(parents=True, exist_ok=True)
    (canary_dir / "SKILL.md").write_text(
        "# memora-canary-skill\nCanary: must never be inherited by a trial.\n")
    try:
        with MockProvider(base) as mock:
            with pytest.raises(AdapterError) as ei:
                MockOpenCodeAdapter().run(
                    workdir=work, prompt="Fix the refund bug. TASK: x",
                    fixture_id="dev-history-help-001", timeout_s=300,
                    runtime_base=root / ".runtime" / "runtime-test", run_id=tid, mock=mock)
        msg = str(ei.value).lower()
        assert "inventory" in msg or "canary" in msg, msg
    finally:
        shutil.rmtree(root / ".runtime" / ".claude", ignore_errors=True)


def test_staged_workdir_outside_user_profile(root):
    rid = uniq("sec-stage")
    m = run_trial(root, "dev-history-help-001", "off", "fake", run_id=rid)
    workdir = m["workdir"].replace("\\", "/")
    assert "/Users/" not in workdir.split("/memora-runtime")[0] or \
        "Users/Public" in workdir
    for item in m["staged_inventory"]:
        assert "oracle" not in item and "seeds" not in item and not item.endswith(".db")
