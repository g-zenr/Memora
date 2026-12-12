"""Local OpenAI-compatible mock provider (streaming SSE), loopback only.

Deterministic test double for real OpenCode integration (E2E-02). It proves
the CLI/MCP-free path: OpenCode parses streamed JSON, executes tool calls in
the staged workdir, and returns. It is NOT a model and supports no live call.
"""
from __future__ import annotations

import hashlib
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from runner.fixture_logic import FACT_RULES, WRONG_RULES


def _sse(payload: dict) -> bytes:
    return f"data: {json.dumps(payload)}\n\n".encode()


def _chunk(model: str, delta: dict, finish=None, usage=None) -> dict:
    c = {"id": "chatcmpl-mock", "object": "chat.completion.chunk",
         "created": 0, "model": model,
         "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}
    if usage:
        c["usage"] = usage
    return c


def verify_mock_log(path: Path, sign_key: bytes) -> bool:
    """Verify seq + HMAC chain of mock_requests.jsonl (tamper evidence)."""
    import hashlib as _h
    import hmac as _hmac
    p = Path(path)
    if not p.is_file():
        return False
    prev = b""
    lines = [l for l in p.read_text(encoding="utf-8").splitlines() if l.strip()]
    if not lines:  # truncated/empty log must never verify (reviewer P2)
        return False
    for i, line in enumerate(lines):
        if not line.strip():
            continue
        try:
            rec = json.loads(line)
        except Exception:
            return False
        if rec.get("seq") != i or rec.get("prev") != prev.hex():
            return False
        body = {k: v for k, v in rec.items() if k != "hmac"}
        canon = json.dumps(body, sort_keys=True).encode()
        expect = _hmac.new(sign_key, prev + canon, _h.sha256).hexdigest()
        if rec.get("hmac") != expect:
            return False
        prev = bytes.fromhex(rec["hmac"])
    return True


class MockProvider:
    def __init__(self, log_dir: Path, bind_host: str = "127.0.0.1", bind_port: int = 0,
                 sign_key: bytes | None = None):
        self.sign_key = sign_key
        self._seq = 0
        self._prev = b""
        self._lock = threading.Lock()  # title+main requests can race (observed)
        self.log_dir = Path(log_dir)
        self.log_dir.mkdir(parents=True, exist_ok=True)
        self.requests: list[dict] = []
        outer = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):  # silence
                pass

            def do_GET(self):
                if self.path.endswith("/models"):
                    body = json.dumps({"object": "list", "data": [
                        {"id": "mock-1", "object": "model", "created": 0,
                         "owned_by": "memora-local-mock"}]}).encode()
                    self._send(body, "application/json")
                else:
                    self._send(b"{}", "application/json")

            def _send(self, body: bytes, ctype: str, code=200):
                self.send_response(code)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_POST(self):
                ln = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(ln)
                try:
                    req = json.loads(raw.decode("utf-8"))
                except Exception:
                    req = {}
                outer._record(req)
                model = req.get("model", "mock-1")
                messages = req.get("messages", [])
                tool_names = [t.get("function", {}).get("name")
                              for t in req.get("tools", []) if isinstance(t, dict)]
                has_tool_result = any(m.get("role") in ("tool", "function")
                                      for m in messages)
                user_text = "\n".join(str(m.get("content") or "") for m in messages
                                      if m.get("role") == "user")
                system_text = "\n".join(str(m.get("content") or "") for m in messages
                                        if m.get("role") == "system")
                is_title = "name conversations" in system_text or \
                    "Here is the first message" in user_text

                events: list[bytes] = []
                usage = {"prompt_tokens": 10, "completion_tokens": 2, "total_tokens": 12}
                def text_reply(text):
                    events.append(_sse(_chunk(model, {"role": "assistant", "content": ""})))
                    events.append(_sse(_chunk(model, {"content": text})))
                    events.append(_sse(_chunk(model, {}, finish="stop", usage=usage)))
                    events.append(b"data: [DONE]\n\n")

                def tool_reply(name, args):
                    events.append(_sse(_chunk(model, {"role": "assistant", "content": ""})))
                    events.append(_sse(_chunk(model, {"tool_calls": [{
                        "index": 0, "id": "call_mock_1", "type": "function",
                        "function": {"name": name, "arguments": ""}}]})))
                    events.append(_sse(_chunk(model, {"tool_calls": [{
                        "index": 0, "function": {"arguments": json.dumps(args)}}]})))
                    events.append(_sse(_chunk(model, {}, finish="tool_calls", usage=usage)))
                    events.append(b"data: [DONE]\n\n")

                if is_title:
                    text_reply("Mock fixture task")
                elif has_tool_result:
                    text_reply("Done.")
                else:
                    write_name = next((n for n in tool_names
                                       if n and n.lower() in ("write", "write_file")), None)
                    applied = False
                    for rules in (FACT_RULES, WRONG_RULES):
                        for needle, _fid, relpath, content in rules:
                            if needle in user_text and write_name:
                                tool_reply(write_name,
                                           {"path": relpath, "content": content})
                                applied = True
                                break
                        if applied:
                            break
                    if not applied:
                        text_reply("No change made.")
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Content-Length", str(sum(len(e) for e in events)))
                self.end_headers()
                for e in events:
                    self.wfile.write(e)

        self.server = ThreadingHTTPServer((bind_host, bind_port), H)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    def _record(self, req: dict) -> None:
        messages = req.get("messages", [])
        system_text = "\n".join(str(m.get("content") or "") for m in messages
                                if m.get("role") == "system")
        user_text = "\n".join(str(m.get("content") or "") for m in messages
                              if m.get("role") == "user")
        rec = {
            "model": req.get("model"),
            "stream": req.get("stream"),
            "tools": [t.get("function", {}).get("name") for t in req.get("tools", [])
                      if isinstance(t, dict)],
            "system_prompt_sha256": hashlib.sha256(system_text.encode()).hexdigest(),
            "system_prompt": system_text,
            "user_prompt_sha256": hashlib.sha256(user_text.encode()).hexdigest(),
            "user_prompt": user_text,
            "roles": [m.get("role") for m in messages],
            "message_count": len(messages),
        }
        with self._lock:
            if self.sign_key is not None:
                import hashlib as _h
                import hmac as _hmac
                rec["seq"] = self._seq
                rec["prev"] = self._prev.hex()
                canon = json.dumps(rec, sort_keys=True).encode()
                rec["hmac"] = _hmac.new(self.sign_key, self._prev + canon, _h.sha256).hexdigest()
                self._prev = bytes.fromhex(rec["hmac"])
                self._seq += 1
            self.requests.append(rec)
            with open(self.log_dir / "mock_requests.jsonl", "a", encoding="utf-8") as f:
                f.write(json.dumps(rec) + "\n")

    def base_url(self, host: str = "127.0.0.1") -> str:
        return f"http://{host}:{self.port}/v1"

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *exc):
        self.server.shutdown()
        self.server.server_close()
