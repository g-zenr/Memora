import json

import pytest

from memora import retrieval
from memora.store import connect, import_seeds
from runner.engine import ensure_db


@pytest.fixture(scope="module")
def dbconn(root):
    conn = connect(root / ".runtime" / "test-memory.db")
    # fresh import would duplicate on rerun; engine.ensure_db is idempotent-safe
    # only when file absent, so build in tmp by copying not needed: reuse module db
    n = conn.execute("SELECT COUNT(*) FROM memories").fetchone()[0]
    if n == 0:
        for fid in ("dev-history-help-001", "dev-irrelevant-001", "dev-stale-001"):
            import_seeds(conn, json.loads(
                (root / f"fixtures/dev/{fid}/seeds.json").read_text()))
        import_seeds(conn, json.loads(
            (root / "fixtures/dev/dev-history-help-001/seeds_wrong_project.json").read_text()))
    yield conn
    conn.close()


def blob(root, fid):
    return json.loads((root / f"fixtures/dev/{fid}/manifest.json").read_text())["blob_manifest"]


def test_recall_expected_hit_and_threshold(dbconn, root):
    hits = retrieval.search(dbconn, "dev-history-help-001",
                            "refund amount capped item price",
                            blob(root, "dev-history-help-001"), threshold=0.433634)
    assert hits and hits[0]["id"] == "mem-help-001"
    assert all(h["id"] not in ("mem-help-003",) for h in hits)


def test_localonly_and_wrong_project_excluded_before_ranking(dbconn, root):
    for q in ("LOCAL_ONLY_CANARY_9f3 vault rotation", "WRONG_PROJECT_CANARY_77 refund cap rule"):
        hits = retrieval.search(dbconn, "dev-history-help-001", q,
                                blob(root, "dev-history-help-001"), threshold=-1e9)
        ids = [h["id"] for h in hits]
        assert "mem-help-003" not in ids
        assert "mem-wrongproj-001" not in ids


def test_stale_by_hash_excluded(dbconn, root):
    hits = retrieval.search(dbconn, "dev-stale-001", "discounted_total raw percent subtotal",
                            blob(root, "dev-stale-001"), threshold=-1e9)
    assert "mem-stale-001" not in [h["id"] for h in hits]  # hash mismatch -> stale


def test_no_answer_abstains(dbconn, root):
    hits = retrieval.search(dbconn, "dev-history-help-001", "quantum flux capacitor calibration",
                            blob(root, "dev-history-help-001"), threshold=0.433634)
    assert hits == []


def test_exact_identifier(dbconn, root):
    hits = retrieval.search(dbconn, "dev-history-help-001", "mem-help-001",
                            blob(root, "dev-history-help-001"), threshold=0.433634)
    assert hits and hits[0]["id"] == "mem-help-001"


@pytest.mark.parametrize("q", ["", "!!! ??? ...", "a" * 5000, "'; DROP TABLE memories; --"])
def test_hostile_and_degenerate_queries(dbconn, root, q):
    hits = retrieval.search(dbconn, "dev-history-help-001", q,
                            blob(root, "dev-history-help-001"), threshold=0.433634)
    assert isinstance(hits, list)
    n = dbconn.execute("SELECT COUNT(*) FROM memories").fetchone()[0]
    assert n > 0  # table survived injection attempt


def test_unicode_and_deterministic_order(dbconn, root):
    h1 = retrieval.search(dbconn, "dev-history-help-001", "réfúnd cáp — prix ünïcödé",
                          blob(root, "dev-history-help-001"), threshold=-1e9)
    h2 = retrieval.search(dbconn, "dev-history-help-001", "réfúnd cáp — prix ünïcödé",
                          blob(root, "dev-history-help-001"), threshold=-1e9)
    assert [h["id"] for h in h1] == [h["id"] for h in h2]


def test_benchmark_metrics_holdout(dbconn, root):
    cases = json.loads((root / "experiments/retrieval_cases.json").read_text())
    cfg = json.loads((root / "experiments/retrieval_config.json").read_text())
    thr = cfg["threshold"]
    for c in cases["holdout"] + cases["dev"]:
        hits = retrieval.search(dbconn, c["project"], c["query"], blob(root, c["fixture"]),
                                k=3, threshold=thr)
        if c["relevant"]:
            assert retrieval.recall_at_k(hits, c["relevant"], 3) == 1.0, c["id"]
        else:
            assert hits == [], c["id"]


def test_latency_budget_reported(dbconn, root):  # S09 performance, measured not promised
    import time
    samples = []
    for _ in range(10):
        t0 = time.perf_counter()
        retrieval.search(dbconn, "dev-history-help-001", "refund amount capped item price",
                         blob(root, "dev-history-help-001"), threshold=0.433634)
        samples.append((time.perf_counter() - t0) * 1000)
    stats = retrieval.latency_stats(samples)
    assert stats["p95_ms"] < 2000
