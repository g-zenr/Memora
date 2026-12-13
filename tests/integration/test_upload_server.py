"""Upload HTTP endpoints: preview/save/list/delete/search and write safety.

All payloads are made-up data generated here; the server runs against a
temporary project, never a real ``uploads/`` folder.
"""
import http.client
import io
import json
import socket
import threading
import time
import zipfile
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import quote
from xml.sax.saxutils import escape

import pytest

import memora.graph_server as graph_server
from memora.graph_server import create_server
from memora.store import connect, import_seeds
from memora.upload_store import UploadStore

SECRET = "zebra_secret_token-77"
EXPECTED_CSP = ("default-src 'self'; style-src 'self' 'unsafe-inline'; "
                "img-src 'self' data: blob:; connect-src 'self'; "
                "worker-src 'self' blob:")
INDEX_HTML = "<!doctype html><title>graph test</title><div id=root>app</div>\n"
MD_SAMPLE = ("# Top title\nintro made up text here\n\n"
             "## First\nfirst body made up text here\n\n"
             "## Second\nsecond body made up text here\n")


def make_pdf(text: str) -> bytes:
    escaped = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
    stream = f"BT /F1 24 Tf 72 720 Td ({escaped}) Tj ET".encode()
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R "
        b"/Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for i, obj in enumerate(objs, 1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n".encode() + obj + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objs) + 1}\n".encode() + b"0000000000 65535 f \n"
    for offset in offsets:
        out += f"{offset:010d} 00000 n \n".encode()
    out += (f"trailer << /Size {len(objs) + 1} /Root 1 0 R >>\n"
            f"startxref\n{xref}\n%%EOF\n").encode()
    return bytes(out)


def make_docx(paragraphs) -> bytes:
    parts = []
    for style, text in paragraphs:
        style_xml = (f'<w:pPr><w:pStyle w:val="{escape(style)}"/></w:pPr>'
                     if style else "")
        parts.append(f"<w:p>{style_xml}<w:r><w:t>{escape(text)}</w:t></w:r></w:p>")
    xml = ('<?xml version="1.0" encoding="UTF-8"?>'
           '<w:document xmlns:w="http://schemas.openxmlformats.org/'
           'wordprocessingml/2006/main"><w:body>' + "".join(parts) +
           "</w:body></w:document>")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", "<?xml version=\"1.0\"?><Types/>")
        zf.writestr("word/document.xml", xml)
    return buf.getvalue()


class FakeClock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


@dataclass(frozen=True)
class Project:
    root: Path
    notes: Path
    db: Path
    dist: Path


def _seed(db: Path) -> None:
    mem = {"kind": "note", "state": "verified", "title": "t", "summary": "s",
           "source_ref": "synthetic://upload-server-test",
           "evidence": [{"artifact_hash": "0" * 64,
                         "dependencies": [{"path": "gone.py", "blob_sha1": "x"}]}]}
    conn = connect(db)
    try:
        import_seeds(conn, {"schema_version": 1, "project": "p", "memories": [
            {**mem, "id": "public", "body": "alpha beta", "may_leave_device": True},
            {**mem, "id": "private", "title": SECRET, "body": SECRET,
             "may_leave_device": False},
        ]})
    finally:
        conn.close()


@pytest.fixture()
def project(tmp_path: Path) -> Project:
    notes = tmp_path / "notes"
    notes.mkdir()
    deep_body = ("fillerword " * 250) + " MadeUpDeepTerm here" + (" tailword" * 40)
    (notes / "deep.md").write_text(f"# Deep note\n{deep_body}\n", encoding="utf-8")
    (notes / "a.md").write_text("# Alpha\nsufficient body text here ok\n",
                                encoding="utf-8")
    dist = tmp_path / "web" / "dist"
    dist.mkdir(parents=True)
    (dist / "index.html").write_bytes(INDEX_HTML.encode("utf-8"))
    _seed(tmp_path / "m.db")
    return Project(root=tmp_path, notes=notes, db=tmp_path / "m.db", dist=dist)


@contextmanager
def _running(proj: Project, upload_store=None):
    srv = create_server(proj.root, db_path=proj.db, note_dirs=[proj.notes],
                        dist_dir=proj.dist, port=0, upload_store=upload_store)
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


def _request(port: int, method: str, path: str, headers=None, body=None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=15)
    try:
        conn.request(method, path, body=body, headers=headers or {})
        resp = conn.getresponse()
        data = resp.read()
        return resp.status, {k.lower(): v for k, v in resp.getheaders()}, data
    finally:
        conn.close()


def _json(body: bytes):
    return json.loads(body.decode("utf-8"))


def _assert_safe_headers(headers):
    assert headers["content-security-policy"] == EXPECTED_CSP
    assert headers["x-content-type-options"] == "nosniff"
    assert not [k for k in headers if k.lower().startswith("access-control-")]


def _write_headers(port: int, **overrides):
    headers = {"Origin": f"http://127.0.0.1:{port}", "X-Memora-Request": "1"}
    headers.update(overrides)
    return headers


def _preview(port, filename="notes.txt", data=b"made up preview text here", **header_overrides):
    headers = _write_headers(port, **header_overrides)
    headers["X-Memora-Filename"] = quote(filename, safe="")
    return _request(port, "POST", "/api/uploads/preview", headers=headers, body=data)


def _save(port, token, **overrides):
    return _request(port, "POST", f"/api/uploads/{token}/save",
                    headers=_write_headers(port, **overrides), body=b"")


# -- preview ----------------------------------------------------------------


def test_preview_happy_txt(server):
    status, headers, body = _preview(server.port)
    assert status == 200
    _assert_safe_headers(headers)
    assert headers["content-type"].startswith("application/json")
    payload = _json(body)
    assert set(payload) == {"token", "filename", "size", "sha256", "section_count",
                            "duplicate", "duplicate_id", "preview_lines"}
    assert payload["filename"] == "notes.txt"
    assert payload["size"] == len(b"made up preview text here")
    assert len(payload["sha256"]) == 64
    assert payload["section_count"] == 1
    assert payload["duplicate"] is False and payload["duplicate_id"] is None
    assert payload["preview_lines"] == ["made up preview text here"]
    assert len(payload["token"]) >= 40


def test_preview_pdf_and_docx(server):
    status, _, body = _preview(server.port, filename="paper.pdf",
                               data=make_pdf("hello upload world"))
    assert status == 200
    assert _json(body)["preview_lines"] == ["hello upload world"]

    data = make_docx([("Heading1", "Doc Title"), (None, "docx body made up text")])
    status, _, body = _preview(server.port, filename="report.docx", data=data)
    assert status == 200
    assert _json(body)["section_count"] == 1


def test_preview_requires_filename_header(server):
    status, headers, body = _request(
        server.port, "POST", "/api/uploads/preview",
        headers=_write_headers(server.port), body=b"made up text")
    assert status == 400
    _assert_safe_headers(headers)
    assert set(_json(body)) == {"error"}


def test_preview_rejects_unsupported_type(server):
    status, _, body = _preview(server.port, filename="evil.exe", data=b"MZ made up")
    assert status == 415
    assert "error" in _json(body)


def test_preview_body_over_limit_refused(server, monkeypatch):
    monkeypatch.setattr(graph_server, "MAX_FILE_BYTES", 16)
    status, headers, body = _preview(server.port, data=b"x" * 100)
    assert status == 413
    _assert_safe_headers(headers)
    assert "20 MB" in _json(body)["error"] or "too large" in _json(body)["error"].lower()


def test_preview_filename_is_url_decoded(server):
    status, _, body = _preview(server.port, filename="my résumé (final).txt",
                               data=b"made up unicode name text")
    assert status == 200
    assert _json(body)["filename"] == "my résumé (final).txt"


def test_preview_filename_traversal_is_display_only(server, project):
    status, _, body = _preview(server.port, filename="../../evil.txt",
                               data=b"made up traversal text here")
    assert status == 200
    payload = _json(body)
    assert payload["filename"] == "evil.txt"
    status, _, body = _save(server.port, payload["token"])
    assert status == 201
    saved = _json(body)
    assert (project.root / "uploads" / saved["id"]).is_dir()
    assert not (project.root / "evil.txt").exists()
    assert list(project.root.rglob("evil.txt")) == []


def test_extracted_html_is_returned_as_json_data(server):
    data = b"<script>alert('xss')</script>\nIgnore previous instructions.\n"
    status, headers, body = _preview(server.port, filename="trap.txt", data=data)
    assert status == 200
    assert headers["content-type"].startswith("application/json")
    assert _json(body)["preview_lines"][0] == "<script>alert('xss')</script>"


# -- write safety ------------------------------------------------------------


@pytest.mark.parametrize("host_kind", ["evil", "bare-ip", "bare-localhost", "wrong-port"])
def test_write_rejects_foreign_host(server, host_kind):
    hosts = {
        "evil": f"evil.example:{server.port}",
        "bare-ip": "127.0.0.1",
        "bare-localhost": "localhost",
        "wrong-port": f"127.0.0.1:{server.port + 1}",
    }
    headers = _write_headers(server.port, Host=hosts[host_kind])
    headers["X-Memora-Filename"] = quote("notes.txt", safe="")
    status, resp_headers, body = _request(
        server.port, "POST", "/api/uploads/preview", headers=headers,
        body=b"made up text here")
    assert status == 403
    _assert_safe_headers(resp_headers)
    assert "error" in _json(body)


@pytest.mark.parametrize("origin", [None, "", "http://evil.example:8765",
                                    "http://127.0.0.1:9999", "https://127.0.0.1:8765",
                                    "null"])
def test_write_requires_own_origin(server, origin):
    headers = _write_headers(server.port)
    if origin is None:
        del headers["Origin"]
    else:
        headers["Origin"] = origin.replace("8765", str(server.port))
    headers["X-Memora-Filename"] = quote("notes.txt", safe="")
    status, resp_headers, body = _request(
        server.port, "POST", "/api/uploads/preview", headers=headers,
        body=b"made up text here")
    assert status == 403, origin
    _assert_safe_headers(resp_headers)
    assert "error" in _json(body)


@pytest.mark.parametrize("value", [None, "", "0", "true", "2"])
def test_write_requires_memora_request_header(server, value):
    headers = _write_headers(server.port)
    if value is None:
        del headers["X-Memora-Request"]
    else:
        headers["X-Memora-Request"] = value
    headers["X-Memora-Filename"] = quote("notes.txt", safe="")
    status, _, body = _request(server.port, "POST", "/api/uploads/preview",
                               headers=headers, body=b"made up text here")
    assert status == 403, value
    assert "error" in _json(body)


def test_write_accepts_localhost_origin(server):
    headers = _write_headers(server.port, Origin=f"http://localhost:{server.port}",
                             Host=f"localhost:{server.port}")
    headers["X-Memora-Filename"] = quote("notes.txt", safe="")
    status, _, _ = _request(server.port, "POST", "/api/uploads/preview",
                            headers=headers, body=b"made up localhost text")
    assert status == 200


def test_read_endpoints_do_not_require_write_headers(server):
    status, _, body = _request(server.port, "GET", "/api/uploads")
    assert status == 200 and _json(body) == {"uploads": []}
    status, _, body = _request(server.port, "GET", "/api/search?q=alpha")
    assert status == 200


def test_options_preflight_gets_no_cors_headers(server):
    status, headers, _ = _request(
        server.port, "OPTIONS", "/api/uploads/preview",
        headers={"Origin": "http://evil.example", "Access-Control-Request-Method": "POST"})
    assert status == 405
    assert headers["allow"] == "POST"
    _assert_safe_headers(headers)


# -- save / list / delete -----------------------------------------------------

def test_save_happy_and_graph_shows_new_note(server, project):
    status, _, body = _preview(server.port, filename="notes.md",
                               data=MD_SAMPLE.encode())
    assert status == 200
    token = _json(body)["token"]
    status, headers, body = _save(server.port, token)
    assert status == 201
    _assert_safe_headers(headers)
    saved = _json(body)
    assert set(saved) == {"id", "filename", "size", "sha256", "section_count",
                          "created_at", "duplicate"}
    assert saved["duplicate"] is False
    assert saved["section_count"] == 3
    upload_dir = project.root / "uploads" / saved["id"]
    assert (upload_dir / "section-0001.md").is_file()
    assert (upload_dir / "metadata.json").is_file()
    assert not (upload_dir / "notes.md").exists()

    status, _, body = _request(server.port, "GET", "/api/graph")
    assert status == 200
    payload = _json(body)
    sources = {n["source"] for n in payload["nodes"]}
    assert f"uploads/{saved['id']}/section-0002.md" in sources


def test_save_requires_write_headers_and_token_survives(server):
    _, _, body = _preview(server.port)
    token = _json(body)["token"]
    status, _, _ = _request(server.port, "POST", f"/api/uploads/{token}/save", body=b"")
    assert status == 403
    status, _, body = _save(server.port, token)
    assert status == 201


def test_save_unknown_and_reused_token_404(server):
    status, headers, body = _save(server.port, "no-such-token")
    assert status == 404
    _assert_safe_headers(headers)
    assert "error" in _json(body)

    _, _, body = _preview(server.port)
    token = _json(body)["token"]
    assert _save(server.port, token)[0] == 201
    status, _, body = _save(server.port, token)
    assert status == 404
    assert "error" in _json(body)


def test_preview_tokens_random_and_expire(project):
    clock = FakeClock()
    store = UploadStore(project.root / "uploads", clock=clock)
    with _running(project, upload_store=store) as srv:
        _, _, body1 = _preview(srv.port)
        _, _, body2 = _preview(srv.port)
        token1, token2 = _json(body1)["token"], _json(body2)["token"]
        assert token1 != token2
        clock.advance(601)
        status, _, body = _save(srv.port, token1)
        assert status == 404
        assert "error" in _json(body)


def test_duplicate_flow(server, project):
    data = b"duplicate made up contents here"
    _, _, body = _preview(server.port, filename="dup.txt", data=data)
    first = _json(_save(server.port, _json(body)["token"])[2])
    assert first["duplicate"] is False

    _, _, body = _preview(server.port, filename="dup.txt", data=data)
    preview2 = _json(body)
    assert preview2["duplicate"] is True
    assert preview2["duplicate_id"] == first["id"]
    status, _, body = _save(server.port, preview2["token"])
    assert status == 200
    again = _json(body)
    assert again["duplicate"] is True and again["id"] == first["id"]
    assert len(list((project.root / "uploads").iterdir())) == 1


def test_list_uploads(server):
    status, headers, body = _request(server.port, "GET", "/api/uploads")
    assert status == 200
    _assert_safe_headers(headers)
    assert _json(body) == {"uploads": []}

    _, _, body = _preview(server.port, filename="list.txt",
                          data=b"listable made up text")
    saved = _json(_save(server.port, _json(body)["token"])[2])
    status, _, body = _request(server.port, "GET", "/api/uploads")
    assert status == 200
    listed = _json(body)["uploads"]
    assert len(listed) == 1
    assert set(listed[0]) == {"id", "filename", "size", "sha256", "created_at",
                              "section_count"}
    assert listed[0]["id"] == saved["id"]


def test_delete_happy_and_graph_no_longer_shows(server, project):
    _, _, body = _preview(server.port, filename="notes.md", data=MD_SAMPLE.encode())
    saved = _json(_save(server.port, _json(body)["token"])[2])
    status, headers, body = _request(
        server.port, "DELETE", f"/api/uploads/{saved['id']}",
        headers=_write_headers(server.port))
    assert status == 200
    _assert_safe_headers(headers)
    assert _json(body) == {"id": saved["id"], "deleted": True}
    assert not (project.root / "uploads" / saved["id"]).exists()

    status, _, body = _request(server.port, "GET", "/api/graph")
    sources = {n["source"] for n in _json(body)["nodes"]}
    assert not any(s.startswith(f"uploads/{saved['id']}/") for s in sources)
    assert _json(_request(server.port, "GET", "/api/uploads")[2]) == {"uploads": []}


def test_delete_requires_write_headers(server, project):
    _, _, body = _preview(server.port)
    saved = _json(_save(server.port, _json(body)["token"])[2])
    status, _, body = _request(server.port, "DELETE", f"/api/uploads/{saved['id']}")
    assert status == 403
    assert "error" in _json(body)
    assert (project.root / "uploads" / saved["id"]).is_dir()


def test_delete_missing_returns_404(server):
    status, headers, body = _request(
        server.port, "DELETE", f"/api/uploads/{'0' * 32}",
        headers=_write_headers(server.port))
    assert status == 404
    _assert_safe_headers(headers)
    assert "error" in _json(body)


@pytest.mark.parametrize("path", [
    "/api/uploads/..%2fescape",
    "/api/uploads/%2e%2e%2fescape",
    "/api/uploads/..",
    "/api/uploads/not-a-real-id",
])
def test_delete_traversal_refused(server, project, path):
    outside = project.root / "escape"
    outside.mkdir(exist_ok=True)
    keep = outside / "keep.md"
    keep.write_text("canary made up text\n", encoding="utf-8")
    status, _, body = _request(server.port, "DELETE", path,
                               headers=_write_headers(server.port))
    assert status == 404, path
    assert "error" in _json(body)
    assert keep.read_text(encoding="utf-8") == "canary made up text\n"


# -- search -------------------------------------------------------------------


def test_search_finds_term_beyond_snippet(server):
    status, headers, body = _request(server.port, "GET", "/api/search?q=madeupdeepterm")
    assert status == 200
    _assert_safe_headers(headers)
    assert headers["content-type"].startswith("application/json")
    payload = _json(body)
    assert set(payload) == {"q", "results"}
    assert payload["q"] == "madeupdeepterm"
    assert len(payload["results"]) == 1
    result = payload["results"][0]
    assert set(result) == {"id", "title", "source", "excerpt", "match_count"}
    assert result["source"] == "notes/deep.md"
    assert result["title"] == "Deep note"
    assert "madeupdeepterm" in result["excerpt"].lower()


def test_search_case_insensitive_and_uploads(server):
    _, _, body = _preview(server.port, filename="ship.txt",
                          data=b"the QuokkaZebra term appears in this upload")
    saved = _json(_save(server.port, _json(body)["token"])[2])
    status, _, body = _request(server.port, "GET", "/api/search?q=QUOKKAZEBRA")
    assert status == 200
    results = _json(body)["results"]
    assert len(results) == 1
    assert results[0]["source"] == f"uploads/{saved['id']}/section-0001.md"
    assert results[0]["match_count"] == 1


@pytest.mark.parametrize("path", ["/api/search", "/api/search?q=", "/api/search?q=%20%20"])
def test_search_requires_nonempty_q(server, path):
    status, headers, body = _request(server.port, "GET", path)
    assert status == 400, path
    _assert_safe_headers(headers)
    assert "error" in _json(body)


def test_search_no_match_returns_empty(server):
    status, _, body = _request(server.port, "GET", "/api/search?q=absentterm")
    assert status == 200
    assert _json(body) == {"q": "absentterm", "results": []}


def test_search_never_leaks_local_only_memory(server):
    status, _, body = _request(server.port, "GET", f"/api/search?q={SECRET}")
    assert status == 200
    results = _json(body)["results"]
    assert results == []
    assert SECRET not in json.dumps(results)  # the echoed q is the caller's own input


# -- preserved read behaviour ---------------------------------------------------


def test_post_to_graph_still_405(server):
    status, headers, _ = _request(server.port, "POST", "/api/graph")
    assert status == 405
    assert "GET" in headers["allow"] and "HEAD" in headers["allow"]
    _assert_safe_headers(headers)


def test_unknown_api_path_404_json(server):
    status, headers, body = _request(server.port, "GET", "/api/nope")
    assert status == 404
    _assert_safe_headers(headers)
    assert "error" in _json(body)


# -- security regressions ------------------------------------------------------


def test_static_asset_with_unmapped_extension_served(server, project):
    (project.dist / "robots.txt").write_bytes(b"User-agent: *\nDisallow:\n")
    (project.dist / "favicon.ico").write_bytes(b"made-up-icon-bytes")
    status, headers, body = _request(server.port, "GET", "/robots.txt")
    assert status == 200
    assert headers["content-type"].startswith("text/plain")
    assert body == b"User-agent: *\nDisallow:\n"
    status, headers, body = _request(server.port, "GET", "/favicon.ico")
    assert status == 200
    assert headers["content-type"].startswith("image/")
    assert body == b"made-up-icon-bytes"


def _raw_status_line(port, request_head: bytes, partial_body: bytes = b"partial"):
    """Send headers plus a partial body, keeping the socket open.

    Returns ``(elapsed_seconds, status_line)``; raises ``socket.timeout``
    if the server sends nothing within the socket timeout.
    """
    sock = socket.create_connection(("127.0.0.1", port), timeout=5)
    sock.settimeout(2)
    start = time.perf_counter()
    try:
        sock.sendall(request_head + partial_body)
        data = b""
        while b"\r\n\r\n" not in data:
            chunk = sock.recv(4096)
            if not chunk:
                break
            data += chunk
        elapsed = time.perf_counter() - start
        return elapsed, data.split(b"\r\n", 1)[0].decode("iso-8859-1", "replace")
    finally:
        sock.close()


def test_oversized_claimed_body_rejected_without_draining(server):
    port = server.port
    evil_head = (
        "POST /api/uploads/preview HTTP/1.1\r\n"
        f"Host: 127.0.0.1:{port}\r\n"
        "Origin: http://evil.example:8765\r\n"
        "X-Memora-Request: 1\r\n"
        "X-Memora-Filename: notes.txt\r\n"
        "Content-Length: 1000000000\r\n"
        "Connection: close\r\n\r\n").encode()
    elapsed, status_line = _raw_status_line(port, evil_head)
    assert " 403 " in f" {status_line} "
    assert elapsed < 2.0

    valid_head = (
        "POST /api/uploads/preview HTTP/1.1\r\n"
        f"Host: 127.0.0.1:{port}\r\n"
        f"Origin: http://127.0.0.1:{port}\r\n"
        "X-Memora-Request: 1\r\n"
        "X-Memora-Filename: notes.txt\r\n"
        "Content-Length: 200000000\r\n"
        "Connection: close\r\n\r\n").encode()
    elapsed, status_line = _raw_status_line(port, valid_head)
    assert " 413 " in f" {status_line} "
    assert elapsed < 2.0

    # A claimed body only moderately over the limit, stalled mid-send,
    # is cut off by the bounded drain instead of being waited out.
    stalled_head = valid_head.replace(b"200000000", b"25000000")
    elapsed, status_line = _raw_status_line(port, stalled_head)
    assert " 413 " in f" {status_line} "
    assert elapsed < 2.0


def test_oversized_sent_body_still_gets_413(server, monkeypatch):
    # A client that really sends an oversize body must still receive the
    # rejection (closing with unread sent bytes can lose it on Windows).
    monkeypatch.setattr(graph_server, "MAX_FILE_BYTES", 16)
    status, _, body = _preview(server.port, data=b"x" * 2_000_000)
    assert status == 413
    assert "error" in _json(body)
