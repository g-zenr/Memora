"""Graph data building: edges, ghosts, stale, privacy — no browser involved."""
import json
import os
import sqlite3
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from memora.graph import (WITHHELD, build_graph, iter_note_files,
                          source_signature, split_sections)
from memora.store import connect, git_blob_sha1, import_seeds

SECRET = "zebra_secret_token-77"
NODE_KEYS = {"id", "title", "source", "group", "snippet", "stale", "ghost"}


def _seed(db: Path) -> None:
    mem = {"kind": "note", "state": "verified", "title": "t", "summary": "s",
           "source_ref": "synthetic://graph-test",
           "evidence": [{"artifact_hash": "0" * 64,
                         "dependencies": [{"path": "gone.py", "blob_sha1": "x"}]}]}
    conn = connect(db)
    try:
        import_seeds(conn, {"schema_version": 1, "project": "p", "memories": [
            {**mem, "id": "public", "body": "alpha beta", "may_leave_device": True},
            {**mem, "id": "private", "title": SECRET, "body": SECRET, "may_leave_device": False},
        ]})
    finally:
        conn.close()


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    tmp = tmp_path_factory.mktemp("graph")
    notes = tmp / "notes"
    notes.mkdir()
    (notes / "a.md").write_text(
        "# Alpha\nSee [b](b.md) and missing.md\n## Refund rules\n"
        "refund_amount caps item_price for returned orders\n", encoding="utf-8")
    (notes / "b.md").write_text(
        "# Beta\n## Refunds again\n"
        "refund_amount and item_price rule for returned orders\n", encoding="utf-8")
    (notes / "lonely.md").write_text("# Lonely\nquokka\n", encoding="utf-8")
    _seed(tmp / "m.db")
    graph = build_graph(tmp, db_path=tmp / "m.db", note_dirs=[notes])
    return graph, tmp, tmp / "m.db", notes


def test_headings_inside_code_fences_are_not_sections():
    assert [h for h, _ in split_sections("# T\n```\n## no\n```\n## yes\nx")] == [None, "yes"]


def test_outside_folders_with_same_file_names_stay_separate(tmp_path):
    for name in ("x", "y"):
        (tmp_path / name / "sub").mkdir(parents=True)
        (tmp_path / name / "sub" / "same.md").write_text("# Same\n", encoding="utf-8")
    (tmp_path / "project").mkdir()
    graph = build_graph(tmp_path / "project", note_dirs=[tmp_path / "x", tmp_path / "y"])
    assert len({n["id"] for n in graph["nodes"]}) == 2


def test_edges_ghosts_and_stale(built):
    graph, *_ = built
    nodes = {n["id"]: n for n in graph["nodes"]}
    ids = list(nodes)
    pairs = {(ids[a], ids[b], t) for a, b, t in graph["edges"]}
    assert ("notes/a.md", "notes/b.md", "explicit") in pairs
    assert ("notes/a.md", "ghost:missing.md", "explicit") in pairs
    assert nodes["ghost:missing.md"]["ghost"] is True
    assert any(t in ("lexical", "semantic") and {a.split("#")[0], b.split("#")[0]} == {"notes/a.md", "notes/b.md"} for a, b, t in pairs)
    assert nodes["public"]["stale"] is True


def test_local_only_text_is_withheld(built):
    graph, *_ = built
    assert SECRET not in json.dumps(graph, ensure_ascii=False)
    for node in graph["nodes"]:
        assert set(node) == NODE_KEYS  # no raw text / private flag leaks into the payload
        assert SECRET not in node["title"] and SECRET not in node["snippet"]
    index = [n["id"] for n in graph["nodes"]].index("private")
    assert not [e for e in graph["edges"] if index in e[:2] and e[2] != "explicit"]


def test_payload_shape_and_version(built):
    graph, tmp, db, notes = built
    assert set(graph) == {"version", "nodes", "edges"}
    assert len(graph["version"]) == 64 and all(c in "0123456789abcdef" for c in graph["version"])
    for node in graph["nodes"]:
        assert set(node) == NODE_KEYS
        assert isinstance(node["stale"], bool) and isinstance(node["ghost"], bool)
    for a, b, kind in graph["edges"]:
        assert 0 <= a < len(graph["nodes"]) and 0 <= b < len(graph["nodes"])
        assert kind in ("explicit", "lexical", "semantic", "weak")
    # Same inputs -> same content hash.
    assert build_graph(tmp, db_path=db, note_dirs=[notes])["version"] == graph["version"]


def test_version_changes_when_a_note_changes(tmp_path):
    notes = tmp_path / "notes"
    notes.mkdir()
    note = notes / "a.md"
    note.write_text("# Alpha\nsome sufficiently long body text here\n", encoding="utf-8")
    first = build_graph(tmp_path, note_dirs=[notes])
    note.write_text("# Alpha\ncompletely different body text goes here now\n", encoding="utf-8")
    assert build_graph(tmp_path, note_dirs=[notes])["version"] != first["version"]


# -- regression tests for review findings 1-9, 11, 12 --------------------

def _raw(db: Path, sql: str, params=()) -> None:
    conn = sqlite3.connect(db)
    try:
        conn.execute(sql, params)
        conn.commit()
    finally:
        conn.close()


def _seed_project(db: Path, project: str, deps, memory_id="public") -> None:
    mem = {"kind": "note", "state": "verified", "title": "t", "summary": "s",
           "body": "alpha beta", "source_ref": "synthetic://graph-test",
           "may_leave_device": True,
           "evidence": [{"artifact_hash": "0" * 64, "dependencies": deps}]}
    conn = connect(db)
    try:
        import_seeds(conn, {"schema_version": 1, "project": project,
                            "memories": [{**mem, "id": memory_id}]})
    finally:
        conn.close()


def test_nonstandard_may_leave_device_values_are_private(tmp_path):
    db = tmp_path / "m.db"
    _seed(db)
    _raw(db, "UPDATE memories SET may_leave_device=2, title=?, summary=?, body=? "
             "WHERE id='public'", (SECRET, SECRET, SECRET))
    _raw(db, "UPDATE memories SET may_leave_device='false', title=?, summary=?, body=? "
             "WHERE id='private'", (SECRET, SECRET, SECRET))
    graph = build_graph(tmp_path, db_path=db, note_dirs=[])
    assert SECRET not in json.dumps(graph, ensure_ascii=False)
    nodes = {n["id"]: n for n in graph["nodes"]}
    for mid in ("public", "private"):
        assert nodes[mid]["title"] == WITHHELD
        assert nodes[mid]["snippet"] == ""
    _raw(db, "UPDATE memories SET may_leave_device=1 WHERE id='public'")
    graph2 = build_graph(tmp_path, db_path=db, note_dirs=[])
    assert {n["id"]: n for n in graph2["nodes"]}["public"]["title"] == SECRET


def test_unreadable_note_does_not_fail_whole_graph(tmp_path, monkeypatch):
    notes = tmp_path / "notes"
    notes.mkdir()
    (notes / "good.md").write_text("# Good\ngooduniquebody sufficiently long text\n",
                                   encoding="utf-8")
    (notes / "bad.md").write_text("# Bad\nbaduniquebody sufficiently long text\n",
                                  encoding="utf-8")
    orig_read_text = Path.read_text

    def flaky(self, encoding=None, errors=None):
        if self.name == "bad.md":
            raise PermissionError(13, "denied", str(self))
        return orig_read_text(self, encoding=encoding, errors=errors)

    monkeypatch.setattr(Path, "read_text", flaky)
    graph = build_graph(tmp_path, note_dirs=[notes])
    ids = {n["id"] for n in graph["nodes"]}
    assert any(i.endswith("good.md") for i in ids)
    assert not any(i.endswith("bad.md") for i in ids)
    assert "gooduniquebody" in json.dumps(graph)


@pytest.mark.parametrize("deps", [
    "not-json", '{"path": "code.py"}', '["x"]', "null", "42", "[42, null]",
    '[{"path": 123, "blob_sha1": "x"}]',
])
def test_malformed_dependencies_do_not_fail_graph(tmp_path, deps):
    db = tmp_path / "m.db"
    _seed(db)
    _raw(db, "UPDATE evidence SET dependencies=? WHERE memory_id='public'", (deps,))
    graph = build_graph(tmp_path, db_path=db, note_dirs=[])
    assert "public" in {n["id"] for n in graph["nodes"]}


def test_missing_links_or_evidence_table_does_not_fail_graph(tmp_path):
    notes = tmp_path / "notes"
    notes.mkdir()
    (notes / "a.md").write_text("# Alpha\nsome sufficiently long body text here\n",
                                encoding="utf-8")
    for table in ("links", "evidence"):
        db = tmp_path / f"m_{table}.db"
        _seed(db)
        _raw(db, f"DROP TABLE {table}")
        graph = build_graph(tmp_path, db_path=db, note_dirs=[notes])
        ids = {n["id"] for n in graph["nodes"]}
        assert "public" in ids
        assert any(i.endswith("a.md") for i in ids)


def test_db_without_memories_table_is_notes_only(tmp_path):
    notes = tmp_path / "notes"
    notes.mkdir()
    (notes / "a.md").write_text("# Alpha\nsome sufficiently long body text here\n",
                                encoding="utf-8")
    db = tmp_path / "empty.db"
    _raw(db, "CREATE TABLE dummy(x TEXT)")
    graph = build_graph(tmp_path, db_path=db, note_dirs=[notes])
    assert [n["id"] for n in graph["nodes"]] == ["notes/a.md"]


def test_unreadable_fixture_manifest_does_not_fail_graph(tmp_path, monkeypatch):
    repo = tmp_path / "fixtures" / "dev" / "p" / "repo"
    repo.mkdir(parents=True)
    (repo / "code.py").write_text("x = 1\n", encoding="utf-8")
    db = tmp_path / "m.db"
    _seed(db)

    def boom(_repo):
        raise OSError("denied")

    monkeypatch.setattr("memora.graph.blob_manifest_for_dir", boom)
    graph = build_graph(tmp_path, db_path=db, note_dirs=[])
    nodes = {n["id"]: n for n in graph["nodes"]}
    assert "public" in nodes and nodes["public"]["stale"] is True


def test_oversized_note_is_capped_at_ingestion(tmp_path):
    notes = tmp_path / "notes"
    notes.mkdir()
    (notes / "big.md").write_text(
        "# Big\n" + ("word " * 220_000) + "\n## TailSection\n"
        "tailbody sufficiently long text here\n", encoding="utf-8")
    graph = build_graph(tmp_path, note_dirs=[notes])
    titles = {n["title"] for n in graph["nodes"]}
    assert "TailSection" not in titles
    assert any(n["id"].endswith("big.md") for n in graph["nodes"])


def test_giant_single_token_line_does_not_stall_ref_scan(tmp_path):
    notes = tmp_path / "notes"
    notes.mkdir()
    (notes / "a.md").write_text(
        "# Alpha\n" + ("a" * 300_000) + " tailbody sufficiently long text\n",
        encoding="utf-8")
    graph = build_graph(tmp_path, note_dirs=[notes])
    assert any(n["id"].endswith("a.md") for n in graph["nodes"])


def test_total_note_nodes_are_capped(tmp_path):
    notes = tmp_path / "notes"
    notes.mkdir()
    sections = "".join(f"## Heading{i}\nbody{i} with enough text here ok\n"
                       for i in range(6000))
    (notes / "many.md").write_text("# Many\n" + sections, encoding="utf-8")
    graph = build_graph(tmp_path, note_dirs=[notes])
    assert len(graph["nodes"]) <= 5000


def test_high_df_token_is_skipped_in_similarity(tmp_path):
    notes = tmp_path / "notes"
    notes.mkdir()
    for i in range(120):
        shared = ("sharedcommonword " * 200) if i < 80 else ""
        (notes / f"n{i:03d}.md").write_text(
            f"# Shared\n{shared}\n", encoding="utf-8")
    graph = build_graph(tmp_path, note_dirs=[notes])
    kinds = {kind for _a, _b, kind in graph["edges"]}
    assert not kinds & {"lexical", "semantic", "weak"}


def test_signature_includes_fixture_repo_files(tmp_path):
    notes = tmp_path / "notes"
    notes.mkdir()
    repo = tmp_path / "fixtures" / "dev" / "p" / "repo"
    repo.mkdir(parents=True)
    code = repo / "code.py"
    code.write_bytes(b"v1 content\n")
    db = tmp_path / "m.db"
    _seed_project(db, "p", [{"path": "code.py",
                             "blob_sha1": git_blob_sha1(b"v1 content\n")}])
    sig1 = source_signature(tmp_path, db_path=db, note_dirs=[notes])
    first = build_graph(tmp_path, db_path=db, note_dirs=[notes])
    assert {n["id"]: n for n in first["nodes"]}["public"]["stale"] is False
    code.write_bytes(b"v2 content longer\n")
    assert source_signature(tmp_path, db_path=db, note_dirs=[notes]) != sig1
    second = build_graph(tmp_path, db_path=db, note_dirs=[notes])
    assert {n["id"]: n for n in second["nodes"]}["public"]["stale"] is True


def test_signature_includes_existing_md_names_outside_default_dirs(tmp_path):
    docs = tmp_path / "docs"
    docs.mkdir()
    (docs / "a.md").write_text("# Alpha\nSee missing_ref.md for details here now\n",
                               encoding="utf-8")
    sig1 = source_signature(tmp_path)
    first = build_graph(tmp_path)
    assert any(n["id"] == "ghost:missing_ref.md" for n in first["nodes"])
    other = tmp_path / "other"
    other.mkdir()
    (other / "missing_ref.md").write_text("# Missing\nbody text here\n",
                                          encoding="utf-8")
    assert source_signature(tmp_path) != sig1
    second = build_graph(tmp_path)
    assert not any(n["id"] == "ghost:missing_ref.md" for n in second["nodes"])


def test_signature_and_scan_prune_skip_dirs(tmp_path):
    root = tmp_path
    (root / "docs").mkdir()
    (root / "docs" / "good.md").write_text("# Good\ngoodbody sufficiently long\n",
                                           encoding="utf-8")
    skipped = root / "docs" / "node_modules" / "pkg"
    skipped.mkdir(parents=True)
    nm = skipped / "nm.md"
    nm.write_text("# Nm\nnmsecretbody sufficiently long\n", encoding="utf-8")
    sig1 = source_signature(root)
    nm.write_text("# Nm\nnmsecretbody with much more text added here\n",
                  encoding="utf-8")
    assert source_signature(root) == sig1
    found = {p.name for p in iter_note_files(root, None)}
    assert "good.md" in found and "nm.md" not in found
    graph = build_graph(root)
    assert "nmsecretbody" not in json.dumps(graph)


def test_signature_prunes_node_modules_in_fixture_repo(tmp_path):
    repo = tmp_path / "fixtures" / "dev" / "p" / "repo"
    (repo / "node_modules" / "pkg").mkdir(parents=True)
    dep = repo / "node_modules" / "pkg" / "x.py"
    dep.write_text("x = 1\n", encoding="utf-8")
    sig1 = source_signature(tmp_path)
    dep.write_text("x = 123456789 longer\n", encoding="utf-8")
    assert source_signature(tmp_path) == sig1


def _try_link(src: Path, dst: Path, *, is_dir: bool) -> None:
    try:
        os.symlink(src, dst, target_is_directory=is_dir)
        return
    except OSError:
        if sys.platform.startswith("win") and is_dir:
            subprocess.run(["cmd", "/c", "mklink", "/J", str(dst), str(src)],
                           check=True, capture_output=True, timeout=30)
            return
        raise


def test_symlink_or_junction_outside_notes_is_excluded(tmp_path):
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "secret.md").write_text(
        "# Secret\noutside_secret_token sufficiently long body\n", encoding="utf-8")
    notes = tmp_path / "notes"
    notes.mkdir()
    (notes / "good.md").write_text("# Good\ngoodbody sufficiently long text\n",
                                   encoding="utf-8")
    try:
        _try_link(outside, notes / "linkdir", is_dir=True)
    except (OSError, subprocess.SubprocessError) as exc:
        pytest.skip(f"cannot create symlink/junction here: {exc}")
    try:  # a file symlink is a bonus case; dir escape alone must not be served
        _try_link(outside / "secret.md", notes / "evil.md", is_dir=False)
    except (OSError, subprocess.SubprocessError):
        pass
    graph = build_graph(tmp_path, note_dirs=[notes])
    payload = json.dumps(graph, ensure_ascii=False)
    assert "outside_secret_token" not in payload
    assert outside.as_posix() not in payload
    assert any(n["id"].endswith("good.md") for n in graph["nodes"])


def test_default_scan_excludes_skip_dirs(tmp_path):
    root = tmp_path
    (root / "top.md").write_text("# Top\ntopbody sufficiently long text\n",
                                 encoding="utf-8")
    files = {
        "docs/good.md": "# Good\ngoodbody sufficiently long text\n",
        "docs/node_modules/pkg/nm.md": "# Nm\nnmbody sufficiently long text\n",
        "docs/.venv/venv.md": "# Venv\nvenvbody sufficiently long text\n",
        "work/oracle/oracle.md": "# Oracle\noraclebody sufficiently long text\n",
        "state/keep.md": "# Keep\nkeepbody sufficiently long text\n",
    }
    for rel, text in files.items():
        p = root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding="utf-8")
    found = {p.relative_to(root).as_posix() for p in iter_note_files(root, None)}
    assert {"top.md", "docs/good.md", "state/keep.md"} <= found
    assert not found & {"docs/node_modules/pkg/nm.md", "docs/.venv/venv.md",
                        "work/oracle/oracle.md"}
    graph = build_graph(root)
    payload = json.dumps(graph)
    for token in ("nmbody", "venvbody", "oraclebody"):
        assert token not in payload


@pytest.mark.parametrize("project", ["../../outsideproj", "ABS"])
def test_project_traversal_outside_fixtures_dev_is_not_read(tmp_path, project):
    outside = tmp_path / "outsideproj"
    repo = outside / "repo"
    repo.mkdir(parents=True)
    content = b"outside matching content\n"
    (repo / "code.py").write_bytes(content)
    if project == "ABS":
        project = outside.as_posix()
    db = tmp_path / "m.db"
    _seed_project(db, project,
                  [{"path": "code.py", "blob_sha1": git_blob_sha1(content)}])
    graph = build_graph(tmp_path, db_path=db, note_dirs=[])
    nodes = {n["id"]: n for n in graph["nodes"]}
    assert nodes["public"]["stale"] is True


def test_empty_note_dirs_means_no_notes_not_defaults(tmp_path):
    root = tmp_path
    (root / "docs").mkdir()
    (root / "docs" / "a.md").write_text("# Alpha\nsome sufficiently long body text\n",
                                        encoding="utf-8")
    assert iter_note_files(root, []) == []
    graph = build_graph(root, note_dirs=[])
    assert not any(n["id"] == "docs/a.md" for n in graph["nodes"])
    default_graph = build_graph(root)
    assert any(n["id"] == "docs/a.md" for n in default_graph["nodes"])


def test_graph_parser_preserves_bare_notes_flag(tmp_path):
    import runner.cli as cli

    assert cli.build_parser().parse_args(["graph", "--notes"]).notes == []
    assert cli.build_parser().parse_args(["graph"]).notes is None


def test_graph_cli_skips_ensure_db_for_existing_db(tmp_path, monkeypatch):
    import runner.cli as cli

    monkeypatch.setattr(cli, "ROOT", tmp_path)
    db = tmp_path / "m.db"
    db.write_bytes(b"existing")

    def no_ensure(*_a, **_k):
        raise AssertionError("ensure_db must not be called for an existing DB")

    monkeypatch.setattr("runner.engine.ensure_db", no_ensure)
    captured = {}
    monkeypatch.setattr("memora.graph_server.serve_graph",
                        lambda root, **kw: captured.update(root=root, **kw))
    rc = cli.cmd_graph(SimpleNamespace(db=str(db), notes=None, port=8765))
    assert rc == 0
    assert captured["db_path"] == db


def test_graph_cli_checks_dist_before_creating_db(tmp_path, monkeypatch):
    import runner.cli as cli

    monkeypatch.setattr(cli, "ROOT", tmp_path)
    db = tmp_path / "new.db"
    calls = []

    def fake_ensure(_root, path):
        calls.append(Path(path))
        Path(path).write_bytes(b"created")
        return Path(path)

    monkeypatch.setattr("runner.engine.ensure_db", fake_ensure)
    monkeypatch.setattr("memora.graph_server.serve_graph", lambda *_a, **_k: None)
    rc = cli.cmd_graph(SimpleNamespace(db=str(db), notes=None, port=8765))
    assert rc == 1
    assert calls == []
    assert not db.exists()


def test_graph_cli_creates_missing_db_when_dist_present(tmp_path, monkeypatch):
    import runner.cli as cli

    monkeypatch.setattr(cli, "ROOT", tmp_path)
    dist = tmp_path / "web" / "dist"
    dist.mkdir(parents=True)
    (dist / "index.html").write_text("<html></html>\n", encoding="utf-8")
    db = tmp_path / "new.db"
    calls = []

    def fake_ensure(_root, path):
        calls.append(Path(path))
        Path(path).write_bytes(b"created")
        return Path(path)

    monkeypatch.setattr("runner.engine.ensure_db", fake_ensure)
    captured = {}
    monkeypatch.setattr("memora.graph_server.serve_graph",
                        lambda root, **kw: captured.update(root=root, **kw))
    rc = cli.cmd_graph(SimpleNamespace(db=str(db), notes=None, port=8765))
    assert rc == 0
    assert calls == [db]
    assert captured["db_path"] == db


def test_uploaded_section_files_are_not_link_targets_by_name(tmp_path: Path) -> None:
    docs = tmp_path / "docs"
    upload = tmp_path / "uploads" / ("a" * 32)
    docs.mkdir(parents=True)
    upload.mkdir(parents=True)
    (docs / "contract.md").write_text(
        "# Contract\n\nSections are written to section-0001.md on save.\n", encoding="utf-8")
    (upload / "section-0001.md").write_text(
        "# Coffee\n\nMade-up uploaded text that nothing links to.\n", encoding="utf-8")

    graph = build_graph(tmp_path)

    ids = [n["id"] for n in graph["nodes"]]
    linked = {(ids[a], ids[b]) for a, b, kind in graph["edges"] if kind == "explicit"}
    assert ("docs/contract.md", f"uploads/{'a' * 32}/section-0001.md") not in linked
    assert ("docs/contract.md", "ghost:section-0001.md") in linked
