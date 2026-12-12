"""E2E-02: ACTUAL isolated OpenCode CLI + local mock provider (no fake).

Labels are explicit: this proves CLI integration, streaming tool execution,
treatment observation and independent evaluation. It is NOT real-model
evidence (E2E-06, gated).
"""
import json

from runner.engine import run_trial
from tests.conftest import uniq


def test_real_opencode_mock_both_arms(root):
    on = run_trial(root, "dev-history-help-001", "on", "mock",
                   run_id=uniq("e2e02-on"), timeout_s=600)
    off = run_trial(root, "dev-history-help-001", "off", "mock",
                    run_id=uniq("e2e02-off"), timeout_s=600)
    assert on["passed"] is True, on
    assert off["passed"] is False, off

    for run, expect_history in ((on, True), (off, False)):
        base = root / ".runtime" / "runs" / run["run_id"]
        adapter = json.loads((base / "adapter_result.json").read_text())
        assert adapter["adapter"] == "mock-opencode"
        types = [e.get("type") for e in adapter["events"]]
        assert "step_start" in types  # parsed standalone JSON events
        assert adapter["exit_code"] == 0
        # treatment actually observed at the mock provider boundary
        reqs = [json.loads(l) for l in (base / "mock_requests.jsonl").read_text().splitlines()]
        main_reqs = [r for r in reqs if r["tools"]]
        assert main_reqs
        joined = "\n".join(r["user_prompt"] for r in main_reqs)
        if expect_history:
            assert "mem-help-001" in joined and "memora-history" in joined
            assert "LOCAL_ONLY_CANARY_9f3" not in joined
            assert "WRONG_PROJECT_CANARY_77" not in joined
        else:
            assert "memora-history" not in joined
        # S01 exact skill inventory observed
        inv = adapter["observed_skill_inventories"]
        assert inv and all(i == ["opencode", "report"] for i in inv)
        assert run["evaluation"]["mode"] == "docker"
