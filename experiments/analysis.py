"""Paired analysis: exact McNemar + seeded pair-bootstrap CI (spec/05).

Handles zero discordant pairs (p=1), all ties, missing pairs, nonnumeric
usage. Synthetic inputs only until WP05/06 are authorized.
"""
from __future__ import annotations

import math
import random
from math import comb


def mcnemar_exact(b: int, c: int) -> float:
    """Two-sided exact McNemar (binomial sign test on discordants)."""
    n = b + c
    if n == 0:
        return 1.0
    k = min(b, c)
    tail = sum(comb(n, i) for i in range(0, k + 1)) / (2 ** n)
    return min(1.0, 2.0 * tail)


def paired_analysis(pairs: list[dict], seed: int = 20261213, n_boot: int = 2000) -> dict:
    """pairs: [{task_id, off: bool|None, on: bool|None}]. Missing dropped+counted."""
    complete = [p for p in pairs if isinstance(p.get("off"), bool)
                and isinstance(p.get("on"), bool)]
    missing = len(pairs) - len(complete)
    n = len(complete)
    off_wins = sum(1 for p in complete if p["off"] and not p["on"])
    on_wins = sum(1 for p in complete if p["on"] and not p["off"])
    off_rate = (sum(1 for p in complete if p["off"]) / n) if n else 0.0
    on_rate = (sum(1 for p in complete if p["on"]) / n) if n else 0.0
    diff_pp = (on_rate - off_rate) * 100.0
    p_value = mcnemar_exact(on_wins, off_wins)
    # Seeded pair bootstrap for the difference in percentage points.
    rng = random.Random(seed)
    diffs = []
    for _ in range(n_boot):
        sample = [complete[rng.randrange(n)] for _ in range(n)] if n else []
        if sample:
            diffs.append((sum(1 for p in sample if p["on"])
                          - sum(1 for p in sample if p["off"])) / n * 100.0)
    diffs.sort()
    lo = diffs[int(0.025 * (len(diffs) - 1))] if diffs else 0.0
    hi = diffs[int(0.975 * (len(diffs) - 1))] if diffs else 0.0
    return {
        "n_pairs_complete": n, "n_pairs_missing": missing,
        "rate_off": round(off_rate, 4), "rate_on": round(on_rate, 4),
        "difference_pp": round(diff_pp, 2),
        "discordant_on_only": on_wins, "discordant_off_only": off_wins,
        "mcnemar_exact_p_two_sided": p_value,
        "bootstrap_ci95_pp": [round(lo, 2), round(hi, 2)],
        "bootstrap": {"seed": seed, "n_boot": n_boot,
                      "method": "seeded paired percentile bootstrap (small-sample limits apply)"},
    }


def safe_number(v) -> float | None:
    try:
        f = float(v)
        return f if math.isfinite(f) else None
    except (TypeError, ValueError):
        return None
