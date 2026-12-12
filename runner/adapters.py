"""Trial adapters: fake (labelled test double), mock-OpenCode (real CLI),
and live (policy-gated, fail-closed). No silent fallback between modes."""
from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

from runner.fixture_logic import FACT_RULES, WRONG_RULES


class AdapterError(Exception):
    pass


def find_opencode() -> str | None:
    shim = shutil.which("opencode")
    if shim:
        exe = Path(shim).parent / "node_modules" / "@opencode" / "cli" / "bin" / "opencode.exe"
        if exe.is_file():
            return str(exe)
        return shim
    return None


class FakeAdapter:
    """Deterministic labelled test double. Never accepted as real integration."""

    name = "fake"

    def run(self, *, workdir: Path, prompt: str, fixture_id: str, timeout_s: int) -> dict:
        changed = []
        for rules in (FACT_RULES, WRONG_RULES):
            for needle, fid, relpath, content in rules:
                if fid == fixture_id and needle in prompt:
                    target = Path(workdir) / relpath
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_text(content, encoding="utf-8")
                    changed.append(relpath)
        return {"adapter": "fake", "changed_files": changed,
                "events": [{"type": "fake_run", "changed_files": changed}]}


def clean_env(runtime_home: Path, tmp_dir: Path, base_env: dict | None = None) -> dict:
    """Allowlisted environment: no inherited credentials/config/skills."""
    home = Path(runtime_home)
    for sub in ("xdg-config", "xdg-data", "xdg-cache", "AppData/Roaming", "AppData/Local"):
        (home / sub).mkdir(parents=True, exist_ok=True)
    src = base_env or os.environ
    env = {
        "PATH": src.get("PATH", ""),
        "SystemRoot": src.get("SystemRoot", r"C:\Windows"),
        "windir": src.get("windir", r"C:\Windows"),
        "TEMP": str(tmp_dir), "TMP": str(tmp_dir),
        "HOME": str(home), "USERPROFILE": str(home),
        "XDG_CONFIG_HOME": str(home / "xdg-config"),
        "XDG_DATA_HOME": str(home / "xdg-data"),
        "XDG_CACHE_HOME": str(home / "xdg-cache"),
        "APPDATA": str(home / "AppData" / "Roaming"),
        "LOCALAPPDATA": str(home / "AppData" / "Local"),
        "OPENCODE_DISABLE_AUTOUPDATE": "1",
        "CI": "true",
    }
    return env


def opencode_config(base_url: str) -> dict:
    return {
        "$schema": "https://opencode.ai/config.json",
        "permission": {"external_directory": "deny"},
        "provider": {"mock": {
            "npm": "@ai-sdk/openai-compatible",
            "name": "Local Mock",
            "options": {"baseURL": base_url, "apiKey": "mock-local-key"},
            "models": {"mock-1": {"name": "Mock 1"}},
        }},
    }


class MockOpenCodeAdapter:
    """Actual isolated OpenCode CLI against the local mock provider (E2E-02)."""

    name = "mock-opencode"

    def run(self, *, workdir: Path, prompt: str, fixture_id: str, timeout_s: int,
            runtime_base: Path, run_id: str, mock) -> dict:
        exe = find_opencode()
        if not exe:
            raise AdapterError("opencode executable not found; real integration blocked")
        workdir = Path(workdir)
        (workdir / "opencode.json").write_text(
            json.dumps(opencode_config(mock.base_url()), indent=2), encoding="utf-8")
        # Load the expected skill inventory BEFORE the run (never after it,
        # when a same-user agent could have rewritten the file).
        allow_path = Path(__file__).resolve().parents[1] / "experiments" / "skill_allowlist.json"
        expected_ids = None
        if allow_path.is_file():
            expected_ids = set(json.loads(allow_path.read_text(encoding="utf-8"))["expected_skill_ids"])
        home = Path(runtime_base) / run_id / "home"
        tmp = Path(runtime_base) / run_id / "tmp"
        tmp.mkdir(parents=True, exist_ok=True)
        env = clean_env(home, tmp)
        cmd = [exe, "run", "--standalone", "--format", "json",
               "--model", "mock/mock-1", prompt]
        proc = subprocess.Popen(cmd, cwd=str(workdir), env=env,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                text=True, encoding="utf-8", errors="replace")
        try:
            stdout, stderr = proc.communicate(timeout=timeout_s)
            exit_code = proc.returncode
        except subprocess.TimeoutExpired:
            proc.kill()
            stdout, stderr = proc.communicate()
            exit_code = -9
            raise AdapterError(f"opencode mock run timed out after {timeout_s}s; "
                               f"stdout_tail={stdout[-500:]!r}")
        events = []
        for line in stdout.splitlines():
            line = line.strip()
            if line.startswith("{"):
                try:
                    events.append(json.loads(line))
                except Exception:
                    pass
        # Skill-canary + exact inventory check on every observed prompt (S01).
        # Fail CLOSED: with an allowlist present, a request with no readable
        # inventory is a mismatch, not a pass.
        import re as _re
        canaries = ("memora-canary-skill", ".claude\\skills", ".claude/skills")
        observed_inventories = []
        for rec in mock.requests:
            sp = rec.get("system_prompt", "")
            for c in canaries:
                if c in sp:
                    raise AdapterError(f"host skill canary {c!r} leaked into trial system prompt")
            # Title-generation requests carry no tools/skills by design; the
            # inventory gate applies to tool-bearing agent requests, and at
            # least one such request must be observed (fail closed).
            if not rec.get("tools"):
                continue
            ids = set(_re.findall(r"<id>([^<]+)</id>", sp))
            if ids:
                observed_inventories.append(sorted(ids))
            if expected_ids is not None and ids != expected_ids:
                raise AdapterError(
                    f"skill inventory mismatch: observed={sorted(ids)} expected={sorted(expected_ids)}")
        if expected_ids is not None and not observed_inventories:
            raise AdapterError("no skill inventory observed in any agent request; fail closed")
        return {"adapter": "mock-opencode", "exit_code": exit_code,
                "events": events, "stderr_tail": stderr[-1000:],
                "observed_system_prompt_sha256":
                    [r["system_prompt_sha256"] for r in mock.requests],
                "observed_skill_inventories": observed_inventories,
                "opencode_exe": exe}


class LiveAdapter:
    """Real-model path. Denied unless every policy gate passes (spec/01)."""

    name = "live"

    def run(self, **kw):
        raise AdapterError("live mode denied: see memora.policy.live_gate reasons")
