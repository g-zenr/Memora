"""Graph HTTP server: payload, ETag/304, Host check, static files, rebuilds."""
import http.client
import json
import socket
import threading
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

import pytest

import memora.graph_server as graph_server
from memora.graph_server import MissingDistError, create_server
from memora.store import connect, import_seeds

SECRET = "zebra_secret_token-77"
EXPECTED_CSP = ("default-src 'self'; style-src 'self' 'unsafe-inline'; "
                "img-src 'self' data: blob:; connect-src 'self'; "
                "worker-src 'self' blob:")
INDEX_HTML = "<!doctype html><title>graph test</title><div id=root>app</div>\n"
APP_JS = "console.log('graph app');\n"
TRAVERSAL_TOKEN = "traversal-canary-12345"


@dataclass(frozen=True)
class Project:
    root: Path
    notes: Path
    db: Path
    dist: Path


def _seed(db: Path) -> None:
    mem = {"kind": "note", "state": "verified", "title": "t", "summary": "s",
           "source_ref": "synthetic://graph-server-test",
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


@pytest.fixture()
def project(tmp_path: Path) -> Project:
    notes = tmp_path / "notes"
    notes.mkdir()
    (notes / "a.md").write_text(
        "# Alpha\nSee [b](b.md) and missing.md\n## Refund rules\n"
        "refund_amount caps item_price for returned orders\n", encoding="utf-8")
    (notes / "b.md").write_text(
        "# Beta\n## Refunds again\n"
        "refund_amount and item_price rule for returned orders\n", encoding="utf-8")
    dist = tmp_path / "web" / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_bytes(INDEX_HTML.encode("utf-8"))
    (dist / "assets" / "app.js").write_bytes(APP_JS.encode("utf-8"))
    (tmp_path / "secret.txt").write_text(TRAVERSAL_TOKEN, encoding="utf-8")
    _seed(tmp_path / "m.db")
    return Project(root=tmp_path, notes=notes, db=tmp_path / "m.db", dist=dist)


@contextmanager
def _running(proj: Project, note_dirs=None):
    srv = create_server(proj.root, db_path=proj.db,
                        note_dirs=[proj.notes] if note_dirs is None else note_dirs,
                        dist_dir=proj.dist, port=0)
    thread = threading.Thread(target=srv.serve_forever, daemon=True)
    thread.start()
    try:
        yield srv
    finally:
        srv.shutdown()
        srv.server_close()
        thread.join(timeout=10)


@pytest.fixture()
def server(project):
    with _running(project) as srv:
        yield srv


def _request(port: int, method: str, path: str, headers=None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    try:
        conn.request(method, path, headers=headers or {})
        resp = conn.getresponse()
        body = resp.read()
        return resp.status, {k.lower(): v for k, v in resp.getheaders()}, body
    finally:
        conn.close()


def test_api_payload_shape(server):
    status, headers, body = _request(server.port, "GET", "/api/graph")
    assert status == 200
    assert headers["content-type"].startswith("application/json")
    assert headers["content-security-policy"] == EXPECTED_CSP
    assert headers["x-content-type-options"] == "nosniff"
    assert SECRET.encode() not in body  # local-only memory text is never served

    payload = json.loads(body)
    assert set(payload) == {"version", "nodes", "edges"}
    assert isinstance(payload["version"], str) and payload["version"]
    assert headers["etag"] == f'"{payload["version"]}"'
    for node in payload["nodes"]:
        assert set(node) == {"id", "title", "source", "group", "snippet", "stale", "ghost"}
        assert all(isinstance(node[k], str) for k in ("id", "title", "source", "group", "snippet"))
        assert isinstance(node["stale"], bool) and isinstance(node["ghost"], bool)
    for edge in payload["edges"]:
        assert len(edge) == 3
        a, b, kind = edge
        assert isinstance(a, int) and isinstance(b, int)
        assert 0 <= a < len(payload["nodes"]) and 0 <= b < len(payload["nodes"])
        assert kind in ("explicit", "lexical", "semantic", "weak")


def test_etag_if_none_match_returns_304(server):
    _, headers, _ = _request(server.port, "GET", "/api/graph")
    etag = headers["etag"]
    status, headers2, body = _request(server.port, "GET", "/api/graph",
                                      {"If-None-Match": etag})
    assert status == 304
    assert body == b""
    assert headers2["etag"] == etag
    assert headers2["content-security-policy"] == EXPECTED_CSP
    status, _, body = _request(server.port, "GET", "/api/graph",
                               {"If-None-Match": '"stale-version"'})
    assert status == 200 and body


def test_head_matches_get_without_body(server):
    _, get_headers, get_body = _request(server.port, "GET", "/api/graph")
    status, headers, body = _request(server.port, "HEAD", "/api/graph")
    assert status == 200
    assert body == b""
    assert headers["etag"] == get_headers["etag"]
    assert headers["content-length"] == str(len(get_body))


def test_foreign_host_rejected_with_403(server):
    for host in (f"evil.example:{server.port}", "127.0.0.1", "localhost",
                 f"127.0.0.1:{server.port + 1}"):
        status, headers, _ = _request(server.port, "GET", "/api/graph", {"Host": host})
        assert status == 403, host
        assert headers["x-content-type-options"] == "nosniff"
    # Both loopback spellings with the bound port are accepted.
    for host in (f"127.0.0.1:{server.port}", f"localhost:{server.port}"):
        status, _, _ = _request(server.port, "GET", "/api/graph", {"Host": host})
        assert status == 200, host


def test_unknown_paths_404(server):
    for path in ("/does-not-exist.txt", "/api/nope", "/assets"):
        status, _, _ = _request(server.port, "GET", path)
        assert status == 404, path


def test_static_index_and_assets(server):
    status, headers, body = _request(server.port, "GET", "/")
    assert status == 200
    assert headers["content-type"].startswith("text/html")
    assert headers["content-security-policy"] == EXPECTED_CSP
    assert body.decode() == INDEX_HTML

    status, headers, body = _request(server.port, "GET", "/assets/app.js")
    assert status == 200
    assert "javascript" in headers["content-type"]
    assert body.decode() == APP_JS


def test_path_traversal_refused(server):
    for path in ("/../secret.txt", "/%2e%2e%2fsecret.txt", "/..%2fsecret.txt",
                 "/assets/../../secret.txt", "/..%5csecret.txt"):
        status, _, body = _request(server.port, "GET", path)
        assert status in (403, 404), path
        assert TRAVERSAL_TOKEN.encode() not in body


def test_non_get_methods_rejected(server):
    for method in ("POST", "PUT", "PATCH", "DELETE"):
        status, headers, _ = _request(server.port, method, "/api/graph")
        assert status == 405, method
        assert "GET" in headers["allow"] and "HEAD" in headers["allow"]


def test_missing_dist_message(tmp_path: Path):
    empty_dist = tmp_path / "web" / "dist"
    empty_dist.mkdir(parents=True)
    with pytest.raises(MissingDistError) as excinfo:
        create_server(tmp_path, dist_dir=empty_dist, port=0)
    message = str(excinfo.value)
    assert "index.html" in message and "web/dist" in message
    assert "build" in message.lower()


def test_rebuild_only_when_note_changes(project, monkeypatch):
    original = graph_server.build_graph
    calls = []

    def counting_build(*args, **kwargs):
        calls.append(1)
        return original(*args, **kwargs)

    monkeypatch.setattr(graph_server, "build_graph", counting_build)
    with _running(project) as srv:
        _, _, body1 = _request(srv.port, "GET", "/api/graph")
        _, _, body2 = _request(srv.port, "GET", "/api/graph")
        assert len(calls) == 1  # unchanged sources: served from cache
        assert json.loads(body2)["version"] == json.loads(body1)["version"]

        with open(project.notes / "a.md", "a", encoding="utf-8") as fh:
            fh.write("\n## Replacement rules\n"
                     "replacement_terms govern exchanged orders entirely\n")
        status, headers, body3 = _request(srv.port, "GET", "/api/graph")
        assert status == 200
        assert len(calls) == 2  # the note change triggered exactly one rebuild
        third = json.loads(body3)
        assert third["version"] != json.loads(body1)["version"]
        assert headers["etag"] == f'"{third["version"]}"'
        assert any(n["title"] == "Replacement rules" for n in third["nodes"])

        _request(srv.port, "GET", "/api/graph")
        assert len(calls) == 2  # cached again after the rebuild


# -- regression tests for review findings 7, 8, 12 ------------------------

def test_static_path_with_nul_byte_404s_and_server_survives(server):
    for path in ("/%00secret.txt", "/assets/app.js%00.txt"):
        status, headers, body = _request(server.port, "GET", path)
        assert status == 404, path
        assert headers["content-security-policy"] == EXPECTED_CSP
        assert headers["x-content-type-options"] == "nosniff"
        assert TRAVERSAL_TOKEN.encode() not in body
    status, _, body = _request(server.port, "GET", "/")
    assert status == 200 and body.decode() == INDEX_HTML


def test_trace_and_connect_are_rejected_with_security_headers(server):
    for method in ("TRACE", "CONNECT", "OPTIONS"):
        status, headers, _ = _request(server.port, method, "/api/graph")
        assert status == 405, method
        assert "GET" in headers["allow"] and "HEAD" in headers["allow"]
        assert headers["content-security-policy"] == EXPECTED_CSP
        assert headers["x-content-type-options"] == "nosniff"
    for method in ("TRACE", "CONNECT"):
        status, headers, _ = _request(
            server.port, method, "/api/graph",
            {"Host": f"evil.example:{server.port}"})
        assert status == 403, method
        assert headers["content-security-policy"] == EXPECTED_CSP
        assert headers["x-content-type-options"] == "nosniff"


def test_unknown_method_gets_security_headers(server):
    status, headers, _ = _request(server.port, "FOO", "/api/graph")
    assert status == 501
    assert headers["content-security-policy"] == EXPECTED_CSP
    assert headers["x-content-type-options"] == "nosniff"
    status, headers, _ = _request(
        server.port, "FOO", "/api/graph",
        {"Host": f"evil.example:{server.port}"})
    assert status == 403
    assert headers["content-security-policy"] == EXPECTED_CSP
    assert headers["x-content-type-options"] == "nosniff"


def test_malformed_request_line_gets_security_headers(server):
    with socket.create_connection(("127.0.0.1", server.port), timeout=5) as sock:
        sock.settimeout(5)
        sock.sendall(b"GARBAGE\r\n\r\n")
        data = b""
        try:
            while True:
                chunk = sock.recv(4096)
                if not chunk:
                    break
                data += chunk
        except socket.timeout:
            pass
    assert b"400" in data.split(b"\r\n")[0]
    lowered = data.lower()
    assert b"content-security-policy:" in lowered
    assert b"x-content-type-options: nosniff" in lowered


def test_create_server_rejects_missing_or_file_note_dirs(project):
    missing = project.root / "does-not-exist"
    with pytest.raises((FileNotFoundError, NotADirectoryError, ValueError)):
        create_server(project.root, db_path=project.db, note_dirs=[missing],
                      dist_dir=project.dist, port=0)
    with pytest.raises((FileNotFoundError, NotADirectoryError, ValueError)):
        create_server(project.root, db_path=project.db,
                      note_dirs=[project.notes / "a.md"],
                      dist_dir=project.dist, port=0)


def test_create_server_preserves_empty_note_dirs(project):
    with _running(project, note_dirs=[]) as srv:
        assert srv.note_dirs == ()
        status, _, body = _request(srv.port, "GET", "/api/graph")
        assert status == 200
        payload = json.loads(body)
        ids = {n["id"] for n in payload["nodes"]}
        assert "public" in ids
        assert not any(i.endswith("a.md") for i in ids)
