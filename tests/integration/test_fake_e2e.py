"""E2E-01 (FAKE-labelled): seed -> recall -> fake adapter -> frozen patch ->
evaluator -> result, both arms, three fixtures. Plus oracle validation."""
import json

import pytest

from evaluator.core import evaluate
from runner.engine import run_trial
from tests.conftest import uniq


@pytest.mark.parametrize("fixture_id,expected_on,expected_off", [
    ("dev-history-help-001", True, False),
    ("dev-history-help-002", True, False),
    ("dev-irrelevant-001", False, False),
    ("dev-stale-001", False, False),
])
def test_fake_both_arms(root, fixture_id, expected_on, expected_off):
    on = run_trial(root, fixture_id, "on", "fake", run_id=uniq(f"it-{fixture_id}-on"))
    off = run_trial(root, fixture_id, "off", "fake", run_id=uniq(f"it-{fixture_id}-off"))
    assert on["passed"] is expected_on, on
    assert off["passed"] is expected_off, off
    # S07/S08 treatment fidelity records
    assert on["recall"]["recall_calls"] == 1
    assert off["recall"]["recall_calls"] == 0
    assert on["prompt"]["arm"] == "on" and off["prompt"]["arm"] == "off"
    assert on["evaluation"]["mode"] == "docker"  # host execution refused (fail-closed)
    # staged inventory never contains seeds/oracle/db
    inv = " ".join(on["staged_inventory"])
    assert "seeds" not in inv and "oracle" not in inv and ".db" not in inv


def test_oracle_known_good_bad_noop(root):
    for fid in ("dev-history-help-001", "dev-history-help-002",
                "dev-irrelevant-001", "dev-stale-001"):
        kg = json.loads((root / f"oracle/{fid}/known_good.json").read_text())
        patch_good = {"files": {p: {"type": "file", "content": c}
                                for p, c in kg["files"].items()}, "deleted": []}
        r_good = evaluate(root, fid, patch_good)
        assert r_good["passed"] is True, (fid, r_good)
        r_noop = evaluate(root, fid, {"files": {}, "deleted": []})
        assert r_noop["passed"] is False  # no-op cannot pass (except none here)
        bad_content = {p: "# broken\nraise RuntimeError('bad patch')\n"
                       for p in kg["files"]}
        r_bad = evaluate(root, fid, {"files": {p: {"type": "file", "content": c}
                                               for p, c in bad_content.items()},
                                     "deleted": []})
        assert r_bad["passed"] is False


def test_duplicate_run_refused(root):
    rid = uniq("it-dup")
    run_trial(root, "dev-history-help-001", "off", "fake", run_id=rid)
    with pytest.raises(Exception):
        run_trial(root, "dev-history-help-001", "off", "fake", run_id=rid)
