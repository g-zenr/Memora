"""Loopback HTTP server for the graph app: static ``web/dist`` + ``GET /api/graph``.

Binds 127.0.0.1 only and rejects any ``Host`` other than
``127.0.0.1:<port>`` / ``localhost:<port>`` (403), which blocks DNS-rebinding
from a browser page. GET/HEAD serve the graph, search and static files;
POST/DELETE exist only for the file-upload endpoints in ``docs/UPLOAD.md``
and require the loopback Host check plus an ``Origin`` equal to this
server's own origin and ``X-Memora-Request: 1`` (no CORS headers are ever
sent). Unknown paths get 404 and static paths escaping ``dist`` are refused.
Every response carries the Content-Security-Policy below and
``X-Content-Type-Options: nosniff``. The graph payload is rebuilt only when
a note file or the database changes (see ``graph.source_signature``).
"""
from __future__ import annotations

import json
import mimetypes
import re
import sys
import threading
import time
from collections.abc import Sequence
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import cast
from urllib.parse import parse_qs, unquote, urlsplit

from memora.graph import GraphPayload, SourceSignature, build_graph, source_signature
from memora.note_search import search_notes
from memora.upload_extract import MAX_FILE_BYTES, UploadError
from memora.upload_store import UploadStore

__all__ = [
    "CONTENT_SECURITY_POLICY",
    "DEFAULT_PORT",
    "GraphServer",
    "MissingDistError",
    "create_server",
    "serve_graph",
]

DEFAULT_PORT = 8765
CONTENT_SECURITY_POLICY = (
    "default-src 'self'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob:; connect-src 'self'; worker-src 'self' blob:")
_PREVIEW_ROUTE = "/api/uploads/preview"
_SAVE_ROUTE_RE = re.compile(r"^/api/uploads/([^/]+)/save$")
_UPLOAD_ROUTE_RE = re.compile(r"^/api/uploads/([^/]+)$")
_READ_API_ROUTES = frozenset({"/api/graph", "/api/uploads", "/api/search"})
# Discard draining is bounded both in bytes and by an overall deadline:
# a body the client actually sends (even an oversize one) is drained so
# the rejection response is not lost to a Windows reset, while a merely
# claimed, stalled body is cut off at the deadline (or at once when the
# claim exceeds the byte cap) and the connection is closed after replying.
_MAX_DRAIN_BYTES = 64 * 1024 * 1024
_DRAIN_TIMEOUT_SECONDS = 1.0
_CONTENT_TYPES = {
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json",
    ".svg": "image/svg+xml",
    ".wasm": "application/wasm",
}


class MissingDistError(FileNotFoundError):
    """Raised when the built frontend (``web/dist/index.html``) is missing."""


def _etag_matches(if_none_match: str, etag: str) -> bool:
    for candidate in if_none_match.split(","):
        candidate = candidate.strip()
        if candidate.startswith("W/"):
            candidate = candidate[2:]
        if candidate == "*" or candidate == etag:
            return True
    return False


class GraphServer(ThreadingHTTPServer):
    """Threading HTTP server holding the graph config and its cached payload."""

    daemon_threads = True

    def __init__(self, server_address: tuple[str, int], root: Path,
                 db_path: Path | None, note_dirs: tuple[Path, ...] | None,
                 dist_dir: Path, *, uploads_dir: Path | None = None,
                 upload_store: UploadStore | None = None) -> None:
        self.root = root
        self.db_path = db_path
        self.note_dirs = note_dirs
        self.dist_dir = dist_dir
        if upload_store is not None:
            self.upload_store = upload_store
            self.uploads_dir = Path(upload_store.uploads_dir).resolve()
        else:
            self.uploads_dir = (Path(uploads_dir) if uploads_dir is not None
                                else Path(root) / "uploads").resolve()
            self.upload_store = UploadStore(self.uploads_dir)
        self._cache_lock = threading.Lock()
        self._cached_signature: SourceSignature | None = None
        self._cached_payload: GraphPayload | None = None
        self._cached_body: bytes | None = None
        super().__init__(server_address, _GraphRequestHandler)

    @property
    def port(self) -> int:
        return int(self.server_address[1])

    def allowed_hosts(self) -> frozenset[str]:
        return frozenset({f"127.0.0.1:{self.port}", f"localhost:{self.port}"})

    def own_origins(self) -> frozenset[str]:
        return frozenset({f"http://127.0.0.1:{self.port}",
                          f"http://localhost:{self.port}"})

    def effective_note_dirs(self) -> tuple[Path, ...] | None:
        """Note dirs for the graph/search, always including ``uploads/``.

        ``None`` keeps the graph defaults (which include ``uploads``);
        explicit folders gain the uploads folder so saved uploads appear
        on the next poll even when ``--notes`` was given.
        """
        if self.note_dirs is None:
            return None
        dirs = list(self.note_dirs)
        if self.uploads_dir not in dirs:
            dirs.append(self.uploads_dir)
        return tuple(dirs)

    def get_payload(self) -> tuple[GraphPayload, bytes]:
        """Return ``(payload, body_bytes)``, rebuilding only if a source changed."""
        effective_dirs = self.effective_note_dirs()
        signature = source_signature(self.root, self.db_path, effective_dirs)
        with self._cache_lock:
            if (self._cached_signature != signature or self._cached_payload is None
                    or self._cached_body is None):
                payload = build_graph(self.root, db_path=self.db_path,
                                      note_dirs=effective_dirs)
                self._cached_body = json.dumps(
                    payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
                self._cached_payload = payload
                self._cached_signature = signature
            return self._cached_payload, self._cached_body

    def handle_error(self, request, client_address) -> None:  # noqa: B027 - signature fixed by base
        if isinstance(sys.exc_info()[1], (BrokenPipeError, ConnectionResetError)):
            return
        super().handle_error(request, client_address)


class _GraphRequestHandler(BaseHTTPRequestHandler):
    """Routes requests between the API endpoints and static dist files."""

    server_version = "MEMORA-Graph/1.0"
    protocol_version = "HTTP/1.1"
    # Bound how long a stalled/slow client can hold a handler thread.
    timeout = 10

    def log_message(self, format: str, *args: object) -> None:
        """Silence per-request logging; the graph app is polled every few seconds."""

    @property
    def _graph_server(self) -> GraphServer:
        return cast(GraphServer, self.server)

    def do_GET(self) -> None:
        self._handle_read(head=False)

    def do_HEAD(self) -> None:
        self._handle_read(head=True)

    def do_POST(self) -> None:
        self._handle_post()

    def do_PUT(self) -> None:
        self._handle_unsupported_method()

    def do_PATCH(self) -> None:
        self._handle_unsupported_method()

    def do_DELETE(self) -> None:
        self._handle_delete()

    def do_OPTIONS(self) -> None:
        self._handle_unsupported_method()

    def do_TRACE(self) -> None:
        self._handle_unsupported_method()

    def do_CONNECT(self) -> None:
        self._handle_unsupported_method()

    def send_error(self, code, message=None, explain=None) -> None:  # noqa: A002 - base name
        """Error responses (unknown verbs, malformed lines) keep security headers."""
        if getattr(self, "request_version", "") == "HTTP/0.9":
            # Malformed lines never got a version; stdlib would send a
            # headerless HTTP/0.9 body. Force a real response line.
            self.request_version = "HTTP/1.1"
            self.close_connection = True
        if code == 501:
            headers = getattr(self, "headers", None)
            host = ""
            if headers is not None:
                try:
                    host = (headers.get("Host") or "").strip().lower()
                except Exception:
                    host = ""
            if host and host not in self._graph_server.allowed_hosts():
                code, message = 403, "Forbidden: unexpected Host header"
        short = message or self.responses.get(code, ("???",))[0]
        body = f"{code} {short}\n".encode("utf-8", errors="replace")
        self.send_response(code)
        self.send_header("Content-Security-Policy", CONTENT_SECURITY_POLICY)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if getattr(self, "command", "") != "HEAD":
            self.wfile.write(body)

    # -- routing ---------------------------------------------------------

    def _host_allowed(self) -> bool:
        host = (self.headers.get("Host") or "").strip().lower()
        return host in self._graph_server.allowed_hosts()

    def _route(self) -> tuple[str, str]:
        split = urlsplit(self.path)
        return unquote(split.path), split.query

    def _send_host_forbidden(self, route: str, *, head: bool = False) -> None:
        if route.startswith("/api/"):
            self._send_json_error(403, "Forbidden: unexpected Host header", head=head)
        else:
            self._send_text(403, "Forbidden: unexpected Host header", head=head)

    @staticmethod
    def _allowed_methods(route: str) -> tuple[str, ...]:
        if route in _READ_API_ROUTES:
            return ("GET", "HEAD")
        if route == _PREVIEW_ROUTE or _SAVE_ROUTE_RE.match(route):
            return ("POST",)
        if _UPLOAD_ROUTE_RE.match(route):
            return ("DELETE",)
        return ("GET", "HEAD")

    def _handle_read(self, *, head: bool) -> None:
        route, query = self._route()
        if not self._host_allowed():
            self._send_host_forbidden(route, head=head)
            return
        if route == "/api/graph":
            self._handle_api(head=head)
        elif route == "/api/uploads":
            self._handle_list_uploads(head=head)
        elif route == "/api/search":
            self._handle_search(query, head=head)
        elif route.startswith("/api/"):
            self._send_json_error(404, "not found", head=head)
        else:
            self._handle_static(route, head=head)

    def _handle_unsupported_method(self) -> None:
        route, _query = self._route()
        if not self._host_allowed():
            self._discard_request_body()
            self._send_host_forbidden(route)
            return
        self._discard_request_body()
        allow = ", ".join(self._allowed_methods(route))
        if route.startswith("/api/"):
            self._send_json_error(405, "Method Not Allowed", head=False,
                                  extra_headers=(("Allow", allow),))
        else:
            self._send_text(405, "Method Not Allowed",
                            extra_headers=(("Allow", allow),))

    def _wrong_method_or_404(self, route: str) -> None:
        """405 for a known API route used with the wrong method, else 404."""
        self._discard_request_body()
        if route.startswith("/api/"):
            known = (route in _READ_API_ROUTES or route == _PREVIEW_ROUTE
                     or _SAVE_ROUTE_RE.match(route) is not None
                     or _UPLOAD_ROUTE_RE.match(route) is not None)
            if known:
                allow = ", ".join(self._allowed_methods(route))
                self._send_json_error(405, "Method Not Allowed",
                                      extra_headers=(("Allow", allow),))
            else:
                self._send_json_error(404, "not found")
        else:
            self._send_text(405, "Method Not Allowed",
                            extra_headers=(("Allow", "GET, HEAD"),))

    # -- write safety ------------------------------------------------------

    def _write_allowed(self) -> tuple[bool, str]:
        """Origin + custom-header checks for writes (Host already checked)."""
        origin = self.headers.get("Origin")
        if origin is None:
            return False, "Forbidden: missing Origin header"
        if origin.strip() not in self._graph_server.own_origins():
            return False, "Forbidden: unexpected Origin header"
        if (self.headers.get("X-Memora-Request") or "").strip() != "1":
            return False, "Forbidden: missing or invalid X-Memora-Request header"
        return True, ""

    def _reject_write(self, route: str, message: str) -> None:
        self._discard_request_body()
        if route.startswith("/api/"):
            self._send_json_error(403, message)
        else:
            self._send_text(403, message)

    def _drain_body(self, remaining: int) -> bool:
        """Discard ``remaining`` body bytes, giving up after a short deadline.

        Returns True when the whole body was drained. On timeout/EOF the
        connection is marked for closure and False is returned (the
        caller still sends its response). Restores the handler timeout.
        """
        deadline = time.monotonic() + _DRAIN_TIMEOUT_SECONDS
        try:
            while remaining > 0:
                left = deadline - time.monotonic()
                if left <= 0:
                    self.close_connection = True
                    return False
                try:
                    self.connection.settimeout(left)
                except OSError:
                    pass
                chunk = self.rfile.read(min(65536, remaining))
                if not chunk:
                    self.close_connection = True
                    return False
                remaining -= len(chunk)
            return True
        except (TimeoutError, OSError):
            self.close_connection = True
            return False
        finally:
            try:
                self.connection.settimeout(self.timeout)
            except OSError:
                pass

    def _discard_request_body(self) -> None:
        """Drain a small request body before replying; never drain a huge one.

        Replying while unread body bytes sit in the socket can make
        Windows reset the connection and lose the response, so small
        rejected bodies are drained first. But a claimed
        ``Content-Length`` above the drain cap is refused at once with
        the connection marked for closure: draining an unbounded
        claimed body would let a client that never sends it stall the
        handler indefinitely.
        """
        if (self.headers.get("Transfer-Encoding") or "").strip().lower() not in ("", "identity"):
            self.close_connection = True
            return
        raw_length = self.headers.get("Content-Length")
        if raw_length is None:
            return
        try:
            remaining = int(raw_length)
        except ValueError:
            self.close_connection = True
            return
        if remaining < 0:
            self.close_connection = True
            return
        if remaining > _MAX_DRAIN_BYTES:
            self.close_connection = True
            return
        self._drain_body(remaining)

    def _read_body_bounded(self) -> tuple[bytes | None, int, str]:
        """Read exactly Content-Length bytes, storing at most the file limit."""
        transfer_encoding = (self.headers.get("Transfer-Encoding") or "").strip().lower()
        if transfer_encoding not in ("", "identity"):
            return None, 400, "chunked request bodies are not supported; send Content-Length"
        raw_length = self.headers.get("Content-Length")
        if raw_length is None:
            return None, 400, "missing Content-Length header"
        try:
            remaining = int(raw_length)
        except ValueError:
            return None, 400, "invalid Content-Length header"
        if remaining < 0:
            return None, 400, "invalid Content-Length header"
        if remaining > MAX_FILE_BYTES:
            # Refuse at once instead of reading the whole claimed body:
            # drain only a modest oversize body already on its way
            # (briefly), otherwise close after replying.
            if remaining <= _MAX_DRAIN_BYTES:
                self._drain_body(remaining)
            else:
                self.close_connection = True
            return None, 413, "file too large: exceeds the 20 MB limit"
        data = bytearray()
        while remaining > 0:
            chunk = self.rfile.read(min(1024 * 1024, remaining))
            if not chunk:
                return None, 400, "incomplete request body"
            remaining -= len(chunk)
            data.extend(chunk)
        return bytes(data), 0, ""

    # -- writes --------------------------------------------------------------

    def _handle_post(self) -> None:
        route, _query = self._route()
        if not self._host_allowed():
            self._discard_request_body()
            self._send_host_forbidden(route)
            return
        if route == _PREVIEW_ROUTE:
            self._handle_preview(route)
            return
        save_match = _SAVE_ROUTE_RE.match(route)
        if save_match:
            self._handle_save(route, save_match.group(1))
            return
        self._wrong_method_or_404(route)

    def _handle_delete(self) -> None:
        route, _query = self._route()
        if not self._host_allowed():
            self._discard_request_body()
            self._send_host_forbidden(route)
            return
        match = _UPLOAD_ROUTE_RE.match(route)
        if match:
            allowed, message = self._write_allowed()
            if not allowed:
                self._reject_write(route, message)
                return
            self._discard_request_body()
            try:
                payload = self._graph_server.upload_store.delete(match.group(1))
            except UploadError as exc:
                self._send_json_error(exc.status, exc.message)
            else:
                self._send_json(200, payload)
            return
        self._wrong_method_or_404(route)

    def _handle_preview(self, route: str) -> None:
        allowed, message = self._write_allowed()
        if not allowed:
            self._reject_write(route, message)
            return
        data, status, error = self._read_body_bounded()
        if data is None:
            self._send_json_error(status, error)
            return
        raw_filename = self.headers.get("X-Memora-Filename")
        if raw_filename is None or not raw_filename.strip():
            self._send_json_error(400, "missing X-Memora-Filename header")
            return
        filename = unquote(raw_filename, encoding="utf-8", errors="replace")
        try:
            payload = self._graph_server.upload_store.preview(filename, data)
        except UploadError as exc:
            self._send_json_error(exc.status, exc.message)
            return
        self._send_json(200, payload)

    def _handle_save(self, route: str, token: str) -> None:
        allowed, message = self._write_allowed()
        if not allowed:
            self._reject_write(route, message)
            return
        self._discard_request_body()
        try:
            payload = self._graph_server.upload_store.save(token)
        except UploadError as exc:
            self._send_json_error(exc.status, exc.message)
            return
        self._send_json(200 if payload["duplicate"] else 201, payload)

    def _handle_list_uploads(self, *, head: bool) -> None:
        try:
            uploads = self._graph_server.upload_store.list_uploads()
        except Exception:
            self._send_json_error(500, "Internal Server Error: failed to list uploads",
                                  head=head)
            return
        self._send_json(200, {"uploads": uploads}, head=head)

    def _handle_search(self, query: str, *, head: bool) -> None:
        values = parse_qs(query, keep_blank_values=True).get("q")
        term = values[0].strip() if values else ""
        if not term:
            self._send_json_error(400, "q is required", head=head)
            return
        try:
            results = search_notes(self._graph_server.root, term,
                                   note_dirs=self._graph_server.effective_note_dirs())
        except Exception:
            self._send_json_error(500, "Internal Server Error: failed to search notes",
                                  head=head)
            return
        self._send_json(200, {"q": term, "results": results}, head=head)

    def _handle_api(self, *, head: bool) -> None:
        try:
            payload, body = self._graph_server.get_payload()
        except Exception:
            self._send_text(500, "Internal Server Error: failed to build graph", head=head)
            return
        etag = f'"{payload["version"]}"'
        if_none_match = self.headers.get("If-None-Match")
        if if_none_match is not None and _etag_matches(if_none_match, etag):
            self._send(304, b"", content_type=None, head=True,
                       extra_headers=(("ETag", etag),))
            return
        self._send(200, body, content_type="application/json; charset=utf-8",
                   head=head, extra_headers=(("ETag", etag),))

    def _handle_static(self, route: str, *, head: bool) -> None:
        server = self._graph_server
        if "\x00" in route:
            self._send_text(404, "Not Found", head=head)
            return
        relative = "index.html" if route in ("", "/") else route.lstrip("/")
        try:
            target = (server.dist_dir / relative).resolve()
            inside = target.is_relative_to(server.dist_dir.resolve())
            is_file = target.is_file()
        except (OSError, RuntimeError, ValueError):
            self._send_text(404, "Not Found", head=head)
            return
        if not inside or not is_file:
            self._send_text(404, "Not Found", head=head)
            return
        content_type = (_CONTENT_TYPES.get(target.suffix.lower())
                        or mimetypes.guess_type(target.name)[0]
                        or "application/octet-stream")
        try:
            body = target.read_bytes()
        except OSError:
            self._send_text(404, "Not Found", head=head)
            return
        self._send(200, body, content_type=content_type, head=head)

    # -- response helpers -------------------------------------------------

    def _send_text(self, status: int, text: str, *, head: bool = False,
                   extra_headers: Sequence[tuple[str, str]] = ()) -> None:
        self._send(status, (text + "\n").encode("utf-8"),
                   content_type="text/plain; charset=utf-8", head=head,
                   extra_headers=extra_headers)

    def _send_json(self, status: int, payload: dict, *, head: bool = False,
                   extra_headers: Sequence[tuple[str, str]] = ()) -> None:
        body = json.dumps(payload, ensure_ascii=False,
                          separators=(",", ":")).encode("utf-8")
        self._send(status, body, content_type="application/json; charset=utf-8",
                   head=head, extra_headers=extra_headers)

    def _send_json_error(self, status: int, message: str, *, head: bool = False,
                         extra_headers: Sequence[tuple[str, str]] = ()) -> None:
        self._send_json(status, {"error": message}, head=head,
                        extra_headers=extra_headers)

    def _send(self, status: int, body: bytes, *, content_type: str | None,
              head: bool, extra_headers: Sequence[tuple[str, str]] = ()) -> None:
        self.send_response(status)
        self.send_header("Content-Security-Policy", CONTENT_SECURITY_POLICY)
        self.send_header("X-Content-Type-Options", "nosniff")
        if content_type is not None:
            self.send_header("Content-Type", content_type)
        for name, value in extra_headers:
            self.send_header(name, value)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if not head and body:
            self.wfile.write(body)


def create_server(root: Path, *, db_path: Path | None = None,
                  note_dirs: Sequence[Path | str] | None = None,
                  dist_dir: Path | None = None,
                  uploads_dir: Path | None = None,
                  upload_store: UploadStore | None = None,
                  port: int = DEFAULT_PORT) -> GraphServer:
    """Create (but do not start) a ``GraphServer`` bound to 127.0.0.1:``port``.

    Raises ``MissingDistError`` when the built frontend is absent.
    """
    if not 0 <= port <= 65535:
        raise ValueError(f"port out of range: {port}")
    root = Path(root).resolve()
    dist = (Path(dist_dir) if dist_dir is not None else root / "web" / "dist").resolve()
    index = dist / "index.html"
    if not index.is_file():
        raise MissingDistError(
            f"frontend build not found: {index} does not exist; "
            "build the web app first (see web/, e.g. `npm run build` "
            "so that web/dist/index.html exists), then rerun this command")
    if note_dirs is not None:
        resolved_dirs = []
        for d in note_dirs:
            candidate = Path(d)
            if not candidate.exists():
                raise FileNotFoundError(f"notes directory does not exist: {candidate}")
            if not candidate.is_dir():
                raise NotADirectoryError(f"notes path is not a directory: {candidate}")
            resolved_dirs.append(candidate.resolve())
        normalised_dirs = tuple(resolved_dirs)
    else:
        normalised_dirs = None
    resolved_db = Path(db_path).resolve() if db_path is not None else None
    resolved_uploads = Path(uploads_dir).resolve() if uploads_dir is not None else None
    return GraphServer(("127.0.0.1", port), root, resolved_db, normalised_dirs, dist,
                       uploads_dir=resolved_uploads, upload_store=upload_store)


def serve_graph(root: Path, *, db_path: Path | None = None,
                note_dirs: Sequence[Path | str] | None = None,
                dist_dir: Path | None = None,
                uploads_dir: Path | None = None,
                upload_store: UploadStore | None = None,
                port: int = DEFAULT_PORT) -> GraphServer:
    """Create a server and serve forever (until Ctrl+C); returns the closed server."""
    server = create_server(root, db_path=db_path, note_dirs=note_dirs,
                           dist_dir=dist_dir, uploads_dir=uploads_dir,
                           upload_store=upload_store, port=port)
    print(f"MEMORA graph listening on http://127.0.0.1:{server.port}/ (Ctrl+C to stop)",
          flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return server
