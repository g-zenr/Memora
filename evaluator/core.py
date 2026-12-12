"""Patch capture/validation and isolated evaluator (spec/03, S02/S04).

Untrusted candidate code is never executed by this host process directly in
docker mode: oracle tests run in a network-disabled, capability-dropped,
non-root container against a pristine repo copy with the frozen patch only.
The host fallback (docker unavailable) is explicitly labelled residual risk.
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import tempfile
import uuid
from pathlib import Path, PurePosixPath

MAX_FILES = 50
MAX_FILE_BYTES = 256 * 1024
MAX_TOTAL_BYTES = 1024 * 1024
FORBIDDEN_PARTS = {".git", "oracle", "__pycache__"}
EXCLUDE_NAMES = {"opencode.json", ".opencode"}
# Interpreter/pytest startup hooks and config files: a candidate patch may
# never supply these (sitecustomize spoof, conftest loading, config tamper).
FORBIDDEN_BASENAMES = {
    "sitecustomize.py", "usercustomize.py", "conftest.py", "pytest.ini",
    "pyproject.toml", "setup.cfg", "tox.ini", ".coveragerc", "pypath.pth",
    "pytest.py",
}
FORBIDDEN_COMPONENTS = {"pytest"}  # candidate pytest package shadowing the runner


class PatchError(Exception):
    pass


def _hash(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def validate_patch(patch: dict) -> list[str]:
    errs: list[str] = []
    files = patch.get("files", {})
    if not isinstance(files, dict):
        return ["patch.files must be an object"]
    if len(files) > MAX_FILES:
        errs.append(f"patch has {len(files)} files > {MAX_FILES}")
    for rel in patch.get("deleted", []):
        if not isinstance(rel, str) or not rel:
            errs.append(f"deleted entry {rel!r}: must be non-empty string")
            continue
        p = PurePosixPath(rel)
        if p.is_absolute() or rel.startswith(("/", "\\")) or ":" in rel.split("/")[0]:
            errs.append(f"deleted {rel!r}: absolute/drive paths rejected")
        if ".." in p.parts or "\\" in rel:
            errs.append(f"deleted {rel!r}: traversal/backslash rejected")
        if any(part in FORBIDDEN_PARTS for part in p.parts):
            errs.append(f"deleted {rel!r}: forbidden path component")
    total = 0
    for rel, entry in files.items():
        p = PurePosixPath(rel)
        if p.is_absolute() or rel.startswith(("/", "\\")) or ":" in rel.split("/")[0]:
            errs.append(f"{rel!r}: absolute/drive paths rejected")
        if ".." in p.parts:
            errs.append(f"{rel!r}: path traversal rejected")
        if "\\" in rel:
            errs.append(f"{rel!r}: backslash separators rejected")
        if any(part in FORBIDDEN_PARTS for part in p.parts):
            errs.append(f"{rel!r}: forbidden path component (oracle/git/pycache)")
        if any(part.lower() in FORBIDDEN_COMPONENTS for part in p.parts[:-1]):
            errs.append(f"{rel!r}: test-runner shadowing component rejected")
        if p.name.lower() in FORBIDDEN_BASENAMES or p.suffix == ".pth":
            errs.append(f"{rel!r}: interpreter/test startup or config file rejected")
        if "test_hidden" in rel:
            errs.append(f"{rel!r}: oracle test tampering rejected")
        if not isinstance(entry, dict):
            errs.append(f"{rel!r}: entry must be object")
            continue
        if entry.get("type", "file") != "file":
            errs.append(f"{rel!r}: non-regular file types (symlink etc.) rejected")
        content = entry.get("content", "")
        if "\x00" in content:
            errs.append(f"{rel!r}: binary content rejected")
        size = len(content.encode("utf-8"))
        total += size
        if size > MAX_FILE_BYTES:
            errs.append(f"{rel!r}: file too large ({size} > {MAX_FILE_BYTES})")
    if total > MAX_TOTAL_BYTES:
        errs.append(f"patch too large ({total} > {MAX_TOTAL_BYTES})")
    return errs


def capture_patch(pristine_dir: Path, work_dir: Path) -> dict:
    pristine_dir, work_dir = Path(pristine_dir), Path(work_dir)
    files: dict[str, dict] = {}
    deleted: list[str] = []

    def rel_files(base: Path) -> dict[str, Path]:
        out = {}
        for p in base.rglob("*"):
            # Reject symlinks AND Windows reparse points (junctions report
            # is_symlink()=False on some builds but escape the workdir).
            is_reparse = bool(getattr(p.lstat(), "st_file_attributes", 0) & 0x400)
            if p.is_symlink() or is_reparse:
                raise PatchError(f"symlink/reparse point in workdir rejected: {p}")
            if p.is_file():
                rel = p.relative_to(base).as_posix()
                if rel.split("/")[0] in EXCLUDE_NAMES or "__pycache__" in p.parts:
                    continue
                out[rel] = p
        return out

    before, after = rel_files(pristine_dir), rel_files(work_dir)
    for rel, p in sorted(after.items()):
        data = p.read_bytes()
        if rel not in before or _hash(before[rel].read_bytes()) != _hash(data):
            if b"\x00" in data:
                raise PatchError(f"binary file in patch rejected: {rel}")
            try:
                text = data.decode("utf-8")
            except UnicodeDecodeError as exc:
                raise PatchError(f"non-utf8 file in patch rejected: {rel}") from exc
            files[rel] = {"type": "file", "content": text, "sha256": _hash(data)}
    for rel in before:
        if rel not in after:
            deleted.append(rel)
    patch = {"files": files, "deleted": sorted(deleted)}
    errs = validate_patch(patch)
    if errs:
        raise PatchError("; ".join(errs))
    patch["patch_sha256"] = hashlib.sha256(
        json.dumps(patch, sort_keys=True).encode()).hexdigest()
    return patch


def apply_patch(pristine_dir: Path, dest_dir: Path, patch: dict) -> None:
    errs = validate_patch(patch)
    if errs:
        raise PatchError("; ".join(errs))
    if Path(dest_dir).exists():
        shutil.rmtree(dest_dir)
    shutil.copytree(pristine_dir, dest_dir)
    dest_resolved = Path(dest_dir).resolve()

    def _confined(rel: str) -> Path:
        target = (dest_resolved / rel).resolve()
        if not target.is_relative_to(dest_resolved):
            raise PatchError(f"patch path escapes destination: {rel!r}")
        return Path(dest_dir) / rel

    for rel in patch.get("deleted", []):
        target = _confined(rel)
        if target.is_file() and not target.is_symlink():
            target.unlink()
    for rel, entry in patch.get("files", {}).items():
        target = _confined(rel)
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.parent.resolve() != target.parent.absolute() and \
                not target.parent.resolve().is_relative_to(dest_resolved):
            raise PatchError(f"patch path escapes destination: {rel!r}")
        target.write_text(entry["content"], encoding="utf-8")


def _docker_available() -> bool:
    try:
        r = subprocess.run(["docker", "info"], capture_output=True, timeout=20)
        return r.returncode == 0
    except Exception:
        return False


def ensure_evaluator_image(root: Path) -> bool:
    """Build/rebuild only when run_eval.py or the Dockerfile changed
    (content label check); prevents stale trusted-wrapper images."""
    if not _docker_available():
        return False
    tag = "memora-evaluator:1"
    root = Path(root)
    h = hashlib.sha256((root / "evaluator" / "run_eval.py").read_bytes()
                       + (root / "evaluator" / "trusted_plugin.py").read_bytes()
                       + (root / "Dockerfile.evaluator").read_bytes()).hexdigest()
    got = subprocess.run(["docker", "image", "inspect", "-f",
                          "{{index .Config.Labels \"memora.run_eval_sha256\"}}", tag],
                         capture_output=True, text=True, encoding="utf-8",
                         errors="replace", timeout=60)
    if got.returncode == 0 and got.stdout.strip() == h:
        return True
    df = root / "Dockerfile.evaluator"
    r = subprocess.run(["docker", "build", "-t", tag,
                        "--label", f"memora.run_eval_sha256={h}",
                        "-f", str(df), str(root)],
                       capture_output=True, text=True, encoding="utf-8",
                       errors="replace", timeout=600)
    return r.returncode == 0


def evaluate(root: Path, fixture_id: str, patch: dict, timeout_s: int = 120) -> dict:
    root = Path(root)
    oracle_dir = root / "oracle" / fixture_id
    pristine = root / "fixtures" / "dev" / fixture_id / "repo"
    if not oracle_dir.is_dir():
        return {"passed": False, "mode": "none", "reason": f"oracle missing for {fixture_id}"}
    errs = validate_patch(patch)
    if errs:
        return {"passed": False, "mode": "rejected", "reason": "; ".join(errs),
                "exit_code": None}
    # Path ALLOWLIST (spec/03): a scored patch may only modify/delete files
    # that exist in the pristine fixture repo. New files (startup hooks,
    # runner shadows, helper modules) are rejected before any execution.
    pristine_files = {p.relative_to(pristine).as_posix()
                      for p in pristine.rglob("*") if p.is_file()
                      and "__pycache__" not in p.parts}
    extra = sorted(set(patch.get("files", {})) - pristine_files)
    extra_deleted = sorted(set(patch.get("deleted", [])) - pristine_files)
    if extra or extra_deleted:
        return {"passed": False, "mode": "rejected", "exit_code": None,
                "reason": ("patch paths outside pristine allowlist: "
                           f"new={extra} deleted={extra_deleted}")}
    tmp = Path(tempfile.mkdtemp(prefix="memora-eval-"))
    try:
        eval_repo = tmp / "repo"
        apply_patch(pristine, eval_repo, patch)
        # Docker is REQUIRED (spec/03: never execute untrusted code on host).
        # Unavailable daemon or failed build fails closed: no scoring.
        if not (_docker_available() and ensure_evaluator_image(root)):
            return {"passed": False, "mode": "docker_unavailable_blocked", "exit_code": None,
                    "reason": "docker daemon/image unavailable; scoring blocked fail-closed "
                              "(host execution of untrusted code refused)"}
        name = f"memora-eval-{uuid.uuid4().hex[:12]}"
        cmd = ["docker", "run", "--rm", "--name", name,
               "--network", "none", "--cap-drop", "ALL",
               "--security-opt", "no-new-privileges",
               "--memory", "1g", "--cpus", "1",
               "--user", "65534:65534", "--read-only",
               "--tmpfs", "/tmp",
               "-e", "PYTHONDONTWRITEBYTECODE=1",
               "-v", f"{eval_repo.resolve()}:/eval/repo",
               "-v", f"{oracle_dir.resolve()}:/oracle:ro",
               "memora-evaluator:1",
               "python", "/evaluator/run_eval.py"]
        try:
            r = subprocess.run(cmd, capture_output=True, text=True,
                               timeout=timeout_s, encoding="utf-8", errors="replace")
            out, code = (r.stdout + r.stderr)[-4000:], r.returncode
        except subprocess.TimeoutExpired:
            subprocess.run(["docker", "kill", name], capture_output=True, timeout=20)
            return {"passed": False, "mode": "docker", "reason": "evaluator timeout",
                    "exit_code": None}
        # Anti-spoof attestation: exit 0 alone is NOT a pass. Require a
        # pytest summary showing >=1 passed and no failures/errors in it.
        import re as _re
        m = _re.search(r"(\d+) passed", out)
        summary_ok = bool(m) and int(m.group(1)) >= 1 \
            and not _re.search(r"\d+ (failed|error)", out)
        # Trusted-plugin attestation: every collected oracle test must have
        # gone through the real runtest hook with its object in the oracle.
        tm = _re.search(r"MEMORA_TRUSTED calls=(\d+) collected=(\d+) bad=(\d+)", out)
        trusted_ok = bool(tm) and int(tm.group(1)) == int(tm.group(2)) >= 1 \
            and int(tm.group(3)) == 0
        attested = (code == 0 and summary_ok and trusted_ok)
        return {"passed": attested, "mode": "docker", "exit_code": code,
                "reason": ("oracle tests passed (attested)" if attested
                           else "oracle tests failed or output unattested (possible spoof)"),
                "output_tail": out}
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
