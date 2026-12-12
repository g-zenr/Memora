"""E2E-02 docker variant: real OpenCode inside a restricted container on an
internal-only network + mock provider container; no internet egress."""
import json
import subprocess
import sys

import pytest


def _ensure_agent_image(root):
    r = subprocess.run(["docker", "image", "inspect", "memora-agent:1"],
                       capture_output=True)
    if r.returncode != 0:
        b = subprocess.run(["docker", "build", "-t", "memora-agent:1",
                            "-f", str(root / "Dockerfile.agent"), str(root)],
                           capture_output=True, timeout=1200)
        assert b.returncode == 0, "agent image build failed"


@pytest.mark.parametrize("arm", ["on", "off"])
def test_docker_agent_mock_e2e(root, arm):
    _ensure_agent_image(root)
    r = subprocess.run([sys.executable, str(root / "scripts/docker_agent_e2e.py"),
                        "--arm", arm], cwd=str(root), capture_output=True,
                       text=True, encoding="utf-8", errors="replace", timeout=1200)
    assert r.returncode == 0, r.stdout[-3000:] + r.stderr[-1000:]
    # latest evidence file
    stages = sorted((root / ".runtime/docker-agent-e2e").glob("*/evidence.json"),
                    key=lambda p: p.stat().st_mtime)
    ev = json.loads(stages[-1].read_text())
    assert ev["ok"] is True and ev["arm"] == arm
    assert ev["evaluation"]["mode"] == "docker"
    assert ev["canary_absent"] is True
    assert all(i == ["opencode", "report"] for i in ev["skill_inventories"])
