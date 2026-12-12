"""Per-run manifests: atomic writes, duplicate-run prevention (S11)."""
from __future__ import annotations

import json
import os
from pathlib import Path


class ManifestError(Exception):
    pass


def atomic_write_json(path: Path, payload: dict) -> None:
    import time
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(payload, indent=2, sort_keys=True), encoding="utf-8")
    # OneDrive/antivirus can transiently lock the target; bounded retry.
    for attempt in range(15):
        try:
            os.replace(tmp, path)
            return
        except PermissionError:
            if attempt == 14:
                raise
            time.sleep(0.2)


def load_manifest(run_dir: Path) -> dict:
    p = Path(run_dir) / "manifest.json"
    if not p.is_file():
        raise ManifestError(f"no manifest in {run_dir}")
    return json.loads(p.read_text(encoding="utf-8"))


def create_manifest(run_dir: Path, initial: dict) -> dict:
    """Race-free create: link(2) fails if the destination already exists."""
    p = Path(run_dir) / "manifest.json"
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + ".tmp")
    tmp.write_text(json.dumps(initial, indent=2, sort_keys=True), encoding="utf-8")
    try:
        os.link(tmp, p)
    except FileExistsError as exc:
        tmp.unlink(missing_ok=True)
        raise ManifestError(f"duplicate run refused, manifest exists: {p}") from exc
    tmp.unlink(missing_ok=True)
    return initial


def update_manifest(run_dir: Path, **changes) -> dict:
    m = load_manifest(run_dir)
    m.update(changes)
    atomic_write_json(Path(run_dir) / "manifest.json", m)
    return m
