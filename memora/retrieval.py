"""FTS5 + exact-identifier retrieval with pre-rank eligibility (spec/04)."""
from __future__ import annotations

import re
import sqlite3
import statistics
import time

TOKEN_RE = re.compile(r"[\w\-]+", re.UNICODE)
MAX_QUERY_TOKENS = 200


def tokenize_query(query: str) -> list[str]:
    return TOKEN_RE.findall(query or "")[:MAX_QUERY_TOKENS]


def fts_query(query: str) -> str | None:
    toks = tokenize_query(query)
    if not toks:
        return None
    # Each term double-quoted (embedded quotes doubled) -> FTS injection safe.
    return " OR ".join('"' + t.replace('"', '""') + '"' for t in toks)


def eligible_rows(conn: sqlite3.Connection, project: str,
                  blob_manifest: dict[str, str]) -> list[dict]:
    """Eligibility + freshness BEFORE ranking (S05/S09).

    Excludes wrong-project, non-verified (incl. superseded/disputed), and
    may_leave_device=false rows, plus memories whose evidence dependencies
    are missing/mismatched against the trusted blob manifest (stale).
    """
    rows = conn.execute(
        "SELECT id,project,kind,state,title,summary,body,content_hash,source_ref,"
        "may_leave_device FROM memories WHERE project=? AND state='verified' "
        "AND may_leave_device=1 ORDER BY id", (project,)).fetchall()
    out = []
    for r in rows:
        deps = []
        for e in conn.execute(
                "SELECT dependencies FROM evidence WHERE memory_id=?", (r["id"],)):
            deps.extend(_loads(e["dependencies"]))
        stale = False
        for d in deps:
            path, want = d.get("path"), d.get("blob_sha1")
            if path not in blob_manifest or blob_manifest.get(path) != want:
                stale = True
                break
        if stale:
            continue
        m = dict(r)
        m["may_leave_device"] = True
        m["freshness"] = "verified_manifest" if deps else "no_dependencies"
        out.append(m)
    return out


def _loads(s):
    import json
    try:
        v = json.loads(s)
        return v if isinstance(v, list) else []
    except Exception:
        return []


def raw_search(conn: sqlite3.Connection, project: str, query: str,
               blob_manifest: dict[str, str]) -> list[dict]:
    """All eligible memories ranked, no threshold. score = -bm25 (higher better)."""
    eligible = eligible_rows(conn, project, blob_manifest)
    if not eligible:
        return []
    by_id = {m["id"]: m for m in eligible}
    fq = fts_query(query)
    results: list[dict] = []
    if fq:
        idset = {m["id"] for m in eligible}
        # rowid lookup via memories table join; MATCH is fully parameterized.
        sql = ("SELECT m.id AS mid, bm25(memories_fts) AS score FROM memories_fts "
               "JOIN memories m ON m.rowid = memories_fts.rowid "
               "WHERE memories_fts MATCH ? AND m.project=? AND m.state='verified' "
               "AND m.may_leave_device=1")
        for r in conn.execute(sql, (fq, project)):
            if r["mid"] in idset:  # freshness applied before ranking
                results.append({**by_id[r["mid"]], "score": -float(r["score"]),
                                "match": "fts"})
    toks = tokenize_query(query)
    have = {r["id"] for r in results}
    for m in eligible:
        if m["id"] in have:
            continue
        # Exact identifier/path search runs first-class (spec/04): an exact
        # id match outranks lexical scores and abstention thresholds.
        if m["id"] in toks:
            results.append({**m, "score": 10.0, "match": "exact_identifier"})
    results.sort(key=lambda r: (-r["score"], r["id"]))
    return results


def search(conn: sqlite3.Connection, project: str, query: str,
           blob_manifest: dict[str, str], k: int = 3,
           threshold: float = 0.0) -> list[dict]:
    t0 = time.perf_counter()
    ranked = raw_search(conn, project, query, blob_manifest)
    hits = [r for r in ranked if r["score"] >= threshold][:k]
    for h in hits:
        h["threshold"] = threshold
    return hits


def calibrate(cases: list[dict]) -> float:
    """Threshold maximizing F1 on dev cases. cases: {raw:[{id,score}], relevant:[ids], k}.

    Ties break toward the LOWER threshold (recall-favouring), deterministically.
    """
    candidates = sorted({round(r["score"], 6) for c in cases for r in c["raw"]})
    if not candidates:
        return 0.0
    best_t, best_f1 = candidates[0], -1.0
    for t in candidates:
        tp = fp = fn = 0
        for c in cases:
            got = [r["id"] for r in c["raw"] if r["score"] >= t][: c.get("k", 3)]
            rel = set(c["relevant"])
            tp += len(set(got) & rel)
            fp += len(set(got) - rel)
            fn += len(rel - set(got))
        prec = tp / (tp + fp) if (tp + fp) else 0.0
        rec = tp / (tp + fn) if (tp + fn) else 0.0
        f1 = 2 * prec * rec / (prec + rec) if (prec + rec) else 0.0
        if f1 > best_f1 + 1e-12:
            best_f1, best_t = f1, t
    return best_t


def recall_at_k(results: list[dict], relevant: list[str], k: int) -> float:
    if not relevant:
        return 0.0
    got = [r["id"] for r in results[:k]]
    return len(set(got) & set(relevant)) / len(set(relevant))


def precision_at_k(results: list[dict], relevant: list[str], k: int) -> float:
    if k == 0:
        return 0.0
    got = [r["id"] for r in results[:k]]
    return len(set(got) & set(relevant)) / k


def percentile(values: list[float], pct: float) -> float:
    if not values:
        return 0.0
    s = sorted(values)
    idx = min(len(s) - 1, max(0, int(round((pct / 100.0) * (len(s) - 1)))))
    return s[idx]


def latency_stats(samples_ms: list[float]) -> dict:
    return {"n": len(samples_ms),
            "p50_ms": round(statistics.median(samples_ms), 3) if samples_ms else 0.0,
            "p95_ms": round(percentile(samples_ms, 95), 3)}
