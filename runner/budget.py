"""Conservative atomic budget reservation ledger (spec/01, S03/S11).

Offline mode records zero spend. Live reservations must be made before any
request; unknown cost fails closed in memora.policy.live_gate.
"""
from __future__ import annotations

import json
from pathlib import Path

from memora.policy import PolicyError, atomic_write_json


class BudgetError(Exception):
    pass


def _load(path: Path) -> dict:
    if Path(path).is_file():
        return json.loads(Path(path).read_text(encoding="utf-8"))
    return {"reservations": {}, "spent": 0.0, "requests": 0}


def reserve(path: Path, run_id: str, worst_case_cost: float, max_total: float,
            max_requests: int) -> dict:
    if worst_case_cost is None:
        raise BudgetError("unknown worst-case cost; fail closed")
    ledger = _load(path)
    if run_id in ledger["reservations"]:
        raise BudgetError(f"duplicate reservation refused for run {run_id!r}")
    reserved_total = sum(v["amount"] for v in ledger["reservations"].values())
    if reserved_total + worst_case_cost > max_total:
        raise BudgetError("reservation would exceed max_total_trial_spend")
    if ledger["requests"] + 1 > max_requests:
        raise BudgetError("reservation would exceed max_live_requests")
    ledger["reservations"][run_id] = {"amount": float(worst_case_cost), "status": "reserved"}
    ledger["requests"] += 1
    atomic_write_json(Path(path), ledger)
    return ledger


def reconcile(path: Path, run_id: str, actual_cost: float | None) -> dict:
    ledger = _load(path)
    if run_id not in ledger["reservations"]:
        raise BudgetError(f"no reservation for run {run_id!r}")
    if actual_cost is None:
        ledger["reservations"][run_id]["status"] = "unknown_cost_fail_closed"
    else:
        ledger["reservations"][run_id]["status"] = "reconciled"
        ledger["reservations"][run_id]["actual"] = float(actual_cost)
        ledger["spent"] = float(ledger.get("spent", 0.0)) + float(actual_cost)
    atomic_write_json(Path(path), ledger)
    return ledger


def offline_ledger_entry(path: Path, run_id: str, status: str = "offline_zero_cost") -> dict:
    ledger = _load(path)
    ledger["reservations"].setdefault(run_id, {"amount": 0.0, "status": status})
    atomic_write_json(Path(path), ledger)
    return ledger
