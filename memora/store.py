"""Immutable per-project SQLite store with FTS5 (spec/04)."""
from __future__ import annotations

import hashlib
import json
import os
import sqlite3
from pathlib import Path

SCHEMA_VERSION = 1
ALLOWED_STATES = {"verified", "unverified", "disputed", "superseded"}
ALLOWED_KINDS = {"fact", "decision", "failure", "procedure", "constraint", "note"}
ALLOWED_RELATIONS = {"references", "resolves", "supersedes"}
HASH_FIELDS = ("id", "project", "kind", "state", "title", "summary", "body",
               "source_ref", "may_leave_device")


class StoreError(Exception):
    pass


def git_blob_sha1(content: bytes) -> str:
    return hashlib.sha1(b"blob " + str(len(content)).encode() + b"\0" + content).hexdigest()


_BLOB_SKIP_DIRS = {".venv", ".runtime", ".git", "node_modules", "__pycache__", "oracle"}


def blob_manifest_for_dir(repo_dir: Path) -> dict[str, str]:
    repo_dir = Path(repo_dir)
    out: dict[str, str] = {}
    for dirpath, dirnames, filenames in os.walk(
            repo_dir, onerror=lambda _e: None):
        dirnames[:] = [d for d in sorted(dirnames)
                       if d not in _BLOB_SKIP_DIRS
                       and not Path(dirpath, d).is_symlink()]
        for name in sorted(filenames):
            if Path(name).suffix == ".pyc":
                continue
            p = Path(dirpath) / name
            try:
                out[p.relative_to(repo_dir).as_posix()] = git_blob_sha1(p.read_bytes())
            except OSError:
                continue
    return out


def canonical_hash(mem: dict) -> str:
    canon = {k: mem.get(k) for k in HASH_FIELDS}
    canon["may_leave_device"] = bool(mem.get("may_leave_device"))
    return hashlib.sha256(
        json.dumps(canon, sort_keys=True, ensure_ascii=False).encode("utf-8")
    ).hexdigest()


def verify_seed_document(doc: dict) -> list[str]:
    """Canonical seed verifier: provenance, scope, outbound flag, duplicates."""
    errs: list[str] = []
    if not isinstance(doc, dict):
        return ["seed document must be an object"]
    if doc.get("schema_version") != 1:
        errs.append("schema_version must be 1")
    project = doc.get("project")
    if not isinstance(project, str) or not project:
        errs.append("project must be a non-empty string")
    memories = doc.get("memories")
    if not isinstance(memories, list) or not memories:
        errs.append("memories must be a non-empty list")
        return errs
    seen: dict[str, str] = {}
    for i, m in enumerate(memories):
        at = f"memories[{i}]"
        if not isinstance(m, dict):
            errs.append(f"{at}: not an object")
            continue
        mid = m.get("id")
        if not isinstance(mid, str) or not mid:
            errs.append(f"{at}: id missing")
            continue
        if mid in seen:
            errs.append(f"{at}: duplicate id {mid!r}")
        for f in ("kind", "state", "title", "summary", "body", "source_ref"):
            if not isinstance(m.get(f), str) or not m.get(f):
                errs.append(f"{at} ({mid}): field {f!r} must be non-empty string")
        if m.get("kind") not in ALLOWED_KINDS:
            errs.append(f"{at} ({mid}): kind not allowed: {m.get('kind')!r}")
        if m.get("state") not in ALLOWED_STATES:
            errs.append(f"{at} ({mid}): state not allowed: {m.get('state')!r}")
        mlod = m.get("may_leave_device")
        if not isinstance(mlod, bool):
            errs.append(f"{at} ({mid}): may_leave_device must be explicit boolean")
        if not str(m.get("source_ref", "")).startswith(("synthetic://", "fixture:")):
            errs.append(f"{at} ({mid}): source_ref must carry synthetic/fixture provenance")
        ev = m.get("evidence")
        if not isinstance(ev, list) or not ev:
            errs.append(f"{at} ({mid}): evidence must be a non-empty list")
        else:
            for j, e in enumerate(ev):
                if not isinstance(e, dict) or not isinstance(e.get("artifact_hash"), str) \
                        or len(e.get("artifact_hash", "")) != 64:
                    errs.append(f"{at} ({mid}): evidence[{j}].artifact_hash must be sha256 hex")
        proj = m.get("project", project)
        if proj != project:
            errs.append(f"{at} ({mid}): memory project {proj!r} != document project {project!r}")
        h = canonical_hash({**m, "project": project})
        if "content_hash" in m and m["content_hash"] != h:
            errs.append(f"{at} ({mid}): content_hash mismatch")
        seen[mid] = h
    for lk in doc.get("links", []):
        if lk.get("relation") not in ALLOWED_RELATIONS:
            errs.append(f"link relation not allowed: {lk.get('relation')!r}")
        for end in ("source_id", "target_id"):
            if lk.get(end) not in seen:
                errs.append(f"link {end} references unknown memory {lk.get(end)!r}")
    return errs


MIGRATIONS = [
    """
    CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS memories(
      id TEXT PRIMARY KEY, project TEXT NOT NULL, kind TEXT NOT NULL,
      state TEXT NOT NULL, title TEXT NOT NULL, summary TEXT NOT NULL,
      body TEXT NOT NULL, content_hash TEXT NOT NULL, source_ref TEXT NOT NULL,
      may_leave_device INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS evidence(
      memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
      artifact_hash TEXT NOT NULL, source_commit TEXT NOT NULL DEFAULT '',
      dependencies TEXT NOT NULL DEFAULT '[]');
    CREATE TABLE IF NOT EXISTS links(
      source_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
      target_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
      relation TEXT NOT NULL CHECK(relation IN ('references','resolves','supersedes')),
      PRIMARY KEY(source_id, target_id, relation));
    CREATE TABLE IF NOT EXISTS embeddings(
      memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
      model_revision TEXT NOT NULL, chunk_id INTEGER NOT NULL,
      vector TEXT NOT NULL,
      PRIMARY KEY(memory_id, model_revision, chunk_id));
    CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
      title, summary, body, content='memories', content_rowid='rowid');
    CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
      INSERT INTO memories_fts(rowid, title, summary, body)
      VALUES (new.rowid, new.title, new.summary, new.body); END;
    CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
      INSERT INTO memories_fts(memories_fts, rowid, title, summary, body)
      VALUES('delete', old.rowid, old.title, old.summary, old.body); END;
    CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE ON memories BEGIN
      INSERT INTO memories_fts(memories_fts, rowid, title, summary, body)
      VALUES('delete', old.rowid, old.title, old.summary, old.body);
      INSERT INTO memories_fts(rowid, title, summary, body)
      VALUES (new.rowid, new.title, new.summary, new.body); END;
    """,
]


def connect(db_path: Path) -> sqlite3.Connection:
    db_path = Path(db_path)
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    for mig in MIGRATIONS:
        conn.executescript(mig)
    conn.execute("INSERT OR REPLACE INTO meta(key,value) VALUES('schema_version',?)",
                 (str(SCHEMA_VERSION),))
    conn.commit()
    return conn


def import_seeds(conn: sqlite3.Connection, doc: dict) -> None:
    errs = verify_seed_document(doc)
    if errs:
        raise StoreError("seed verification failed: " + "; ".join(errs))
    project = doc["project"]
    try:
        with conn:  # transaction: rollback on any error
            for m in doc["memories"]:
                conn.execute(
                    "INSERT INTO memories(id,project,kind,state,title,summary,body,"
                    "content_hash,source_ref,may_leave_device) VALUES(?,?,?,?,?,?,?,?,?,?)",
                    (m["id"], project, m["kind"], m["state"], m["title"], m["summary"],
                     m["body"], canonical_hash({**m, "project": project}),
                     m["source_ref"], 1 if m["may_leave_device"] else 0))
                for e in m["evidence"]:
                    conn.execute(
                        "INSERT INTO evidence(memory_id,artifact_hash,source_commit,dependencies)"
                        " VALUES(?,?,?,?)",
                        (m["id"], e["artifact_hash"], e.get("source_commit", ""),
                         json.dumps(e.get("dependencies", []), sort_keys=True)))
            for lk in doc.get("links", []):
                conn.execute("INSERT INTO links(source_id,target_id,relation) VALUES(?,?,?)",
                             (lk["source_id"], lk["target_id"], lk["relation"]))
    except sqlite3.Error as exc:
        raise StoreError(f"seed import failed (rolled back): {exc}") from exc


def export_snapshot(conn: sqlite3.Connection, project: str) -> tuple[dict, str]:
    mems = []
    for r in conn.execute("SELECT * FROM memories WHERE project=? ORDER BY id", (project,)):
        m = dict(r)
        m["may_leave_device"] = bool(m["may_leave_device"])
        m["evidence"] = [
            {"artifact_hash": e["artifact_hash"], "source_commit": e["source_commit"],
             "dependencies": json.loads(e["dependencies"])}
            for e in conn.execute("SELECT * FROM evidence WHERE memory_id=? ORDER BY artifact_hash",
                                  (m["id"],))]
        mems.append(m)
    links = [dict(r) for r in conn.execute(
        "SELECT l.* FROM links l JOIN memories m ON m.id=l.source_id WHERE m.project=? "
        "ORDER BY l.source_id,l.target_id,l.relation", (project,))]
    doc = {"schema_version": 1, "project": project, "memories": mems, "links": links}
    digest = hashlib.sha256(json.dumps(doc, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    return doc, digest


def import_snapshot(conn: sqlite3.Connection, doc: dict, expected_sha256: str) -> None:
    actual = hashlib.sha256(json.dumps(doc, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    if actual != expected_sha256:
        raise StoreError(f"snapshot manifest sha256 mismatch: {actual} != {expected_sha256}")
    # Snapshot rows already carry content_hash; verify by re-deriving.
    for m in doc.get("memories", []):
        if canonical_hash(m) != m.get("content_hash"):
            raise StoreError(f"snapshot content_hash mismatch for {m.get('id')!r}")
    import_seeds(conn, doc)


def integrity_ok(conn: sqlite3.Connection) -> bool:
    row = conn.execute("PRAGMA integrity_check").fetchone()
    if row is None or row[0] != "ok":
        return False
    return conn.execute("PRAGMA foreign_key_check").fetchone() is None
