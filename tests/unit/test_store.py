import copy
import json

import pytest

from memora.store import (
    StoreError, connect, export_snapshot, import_seeds, import_snapshot, integrity_ok,
    verify_seed_document,
)


def _doc(root):
    return json.loads((root / "fixtures/dev/dev-history-help-001/seeds.json").read_text())


def test_import_and_integrity(root, tmp_path):
    conn = connect(tmp_path / "db.sqlite")
    import_seeds(conn, _doc(root))
    assert integrity_ok(conn)
    conn.close()


def test_duplicate_id_rejected_and_rolled_back(root, tmp_path):
    conn = connect(tmp_path / "db.sqlite")
    doc = _doc(root)
    doc["memories"].append(copy.deepcopy(doc["memories"][0]))
    with pytest.raises(StoreError):
        import_seeds(conn, doc)
    n = conn.execute("SELECT COUNT(*) FROM memories").fetchone()[0]
    assert n == 0  # transaction rollback: nothing half-imported
    conn.close()


def test_malformed_outbound_flag_rejected(root):
    doc = _doc(root)
    doc["memories"][0]["may_leave_device"] = "true"  # string, not bool
    errs = verify_seed_document(doc)
    assert any("may_leave_device" in e for e in errs)


def test_content_hash_mismatch_rejected(root):
    doc = _doc(root)
    doc["memories"][0]["content_hash"] = "0" * 64
    errs = verify_seed_document(doc)
    assert any("content_hash mismatch" in e for e in errs)


def test_snapshot_roundtrip_and_corruption_fails_closed(root, tmp_path):
    conn = connect(tmp_path / "a.sqlite")
    import_seeds(conn, _doc(root))
    doc, digest = export_snapshot(conn, "dev-history-help-001")
    conn.close()

    conn2 = connect(tmp_path / "b.sqlite")
    import_snapshot(conn2, doc, digest)
    doc2, digest2 = export_snapshot(conn2, "dev-history-help-001")
    assert digest2 == digest
    conn2.close()

    bad = copy.deepcopy(doc)
    bad["memories"][0]["body"] = "tampered body"
    conn3 = connect(tmp_path / "c.sqlite")
    with pytest.raises(StoreError):
        import_snapshot(conn3, bad, digest)  # manifest mismatch -> fail closed
    with pytest.raises(StoreError):
        import_snapshot(conn3, bad, "0" * 64)
    conn3.close()


def test_constraints_fk_and_schema_version(root, tmp_path):
    conn = connect(tmp_path / "db.sqlite")
    import_seeds(conn, _doc(root))
    v = conn.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()[0]
    assert v == "1"
    with pytest.raises(Exception):
        conn.execute("INSERT INTO links VALUES('nope','mem-help-001','references')")
        conn.commit()
    conn.close()
