"""Fail-closed authorization policy (spec/01). Owner JSON is deny-by-default."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path


class PolicyError(Exception):
    pass


REQUIRED_BOOL_FLAGS = (
    "allow_live_smoke", "allow_paid_pilot", "allow_paid_main",
    "allow_training", "allow_graph_expansion", "allow_pstack_live_study",
    "allow_mcp_harness_integration", "allow_remote_push",
)


def owner_auth_path(root: Path) -> Path:
    return Path(root) / "OWNER_AUTHORIZATION.json"


def load_owner_authorization(root: Path) -> tuple[dict, str]:
    """Return (auth dict, sha256). Any malformation raises PolicyError (deny)."""
    p = owner_auth_path(root)
    if not p.is_file():
        raise PolicyError(f"owner authorization file missing: {p}")
    raw = p.read_bytes()
    digest = hashlib.sha256(raw).hexdigest()
    try:
        auth = json.loads(raw.decode("utf-8"))
    except Exception as exc:
        raise PolicyError(f"owner authorization malformed JSON: {exc}") from exc
    if not isinstance(auth, dict):
        raise PolicyError("owner authorization must be a JSON object")
    # Change detection (spec/01): if the intake MANIFEST.sha256 is present,
    # the owner file hash must match its recorded entry; any drift denies.
    manifest = Path(root) / "MANIFEST.sha256"
    if manifest.is_file():
        for line in manifest.read_text(encoding="utf-8", errors="replace").splitlines():
            parts = line.split()
            if len(parts) >= 2 and parts[-1].lstrip("*") == "OWNER_AUTHORIZATION.json":
                if parts[0].lower() != digest:
                    raise PolicyError(
                        "owner authorization changed since intake manifest; deny")
                break
    if auth.get("owner_edit_only") is not True:
        raise PolicyError("owner_edit_only must be true; refusing to proceed")
    for flag in REQUIRED_BOOL_FLAGS:
        if not isinstance(auth.get(flag), bool):
            raise PolicyError(f"flag {flag!r} missing or not boolean; fail closed")
    for cap in ("max_total_trial_spend", "max_live_requests", "max_cost_per_run"):
        if not isinstance(auth.get(cap), (int, float)) or isinstance(auth.get(cap), bool):
            raise PolicyError(f"cap {cap!r} missing or non-numeric; fail closed")
    return auth, digest


def live_gate(auth: dict, *, mode: str, worst_case_cost: float | None,
              protocol_sha256: str | None = None) -> tuple[bool, list[str]]:
    """Decide whether a live request may proceed. Unknown cost fails closed."""
    reasons: list[str] = []
    flag = {"smoke": "allow_live_smoke", "pilot": "allow_paid_pilot",
            "main": "allow_paid_main"}.get(mode)
    if flag is None:
        return False, [f"unknown live mode {mode!r}"]
    if not auth.get(flag):
        reasons.append(f"{flag} is false")
    if not auth.get("approved_provider"):
        reasons.append("approved_provider not set")
    if not auth.get("approved_model"):
        reasons.append("approved_model not set")
    if not auth.get("currency"):
        reasons.append("currency not set")
    if not auth.get("approved_credential_path_description"):
        reasons.append("no approved scoped credential path")
    if float(auth.get("max_total_trial_spend", 0)) <= 0:
        reasons.append("max_total_trial_spend must be positive")
    if int(auth.get("max_live_requests", 0)) <= 0:
        reasons.append("max_live_requests must be positive")
    if float(auth.get("max_cost_per_run", 0)) <= 0:
        reasons.append("max_cost_per_run must be positive")
    if worst_case_cost is None:
        reasons.append("worst-case cost unknown; fail closed")
    elif worst_case_cost > float(auth.get("max_cost_per_run", 0)):
        reasons.append("worst-case cost exceeds max_cost_per_run")
    elif worst_case_cost <= 0:
        reasons.append("worst-case cost must be positive")
    if mode == "main":
        if not auth.get("approved_protocol_sha256"):
            reasons.append("approved_protocol_sha256 not set for main study")
        elif protocol_sha256 is None or protocol_sha256 != auth["approved_protocol_sha256"]:
            reasons.append("protocol hash mismatch or missing for main study")
    return (not reasons), reasons


def atomic_write_json(path: Path, payload: dict) -> None:
    import time
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(payload, indent=2, sort_keys=True), encoding="utf-8")
    for attempt in range(15):
        try:
            os.replace(tmp, path)
            return
        except PermissionError:
            if attempt == 14:
                raise
            time.sleep(0.2)
