"""Graph app E2E (Playwright, sync API) against the real server and built UI.

Each test runs ``memora.graph_server.create_server`` on port 0 in a thread,
backed by temporary notes and a temporary memory DB, serving the real
``web/dist`` build. A missing build fails loudly here, never skips.
"""
import os

os.environ.setdefault(
    "PLAYWRIGHT_BROWSERS_PATH",
    os.path.join(os.path.dirname(__file__), "..", "..", ".runtime", "ms-playwright"),
)

import io
import json
import math
import sys
import threading
import time
import urllib.request
import zipfile
from xml.sax.saxutils import escape as xml_escape
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import urlparse

import pytest
from playwright.sync_api import sync_playwright

from memora.graph_server import create_server
from memora.store import connect, import_seeds

ROOT = Path(__file__).resolve().parents[2]
DIST_DIR = ROOT / "web" / "dist"

SECRET = "localonly_canary_secret_9f3x"
SCRIPT_PAYLOAD = "<script>window.__memoraXss=1337</script>"
IMG_PAYLOAD = '<img src=x onerror="window.__memoraXss=1338">'
EXPECTED_NODE_COUNT = 9  # fixture below: 6 note nodes + public + withheld + ghost

A_MD = (
    "# AlphaHeading\n"
    "See [b](b.md) and missing.md for refund_amount item_price "
    "returned orders quokka_zebra_alpha\n"
    "## AlphaDetails\n"
    "alpha details describe refund_amount caps and item_price limits "
    "for returned orders thoroughly\n"
    "## ScriptPayload\n"
    f"payload {SCRIPT_PAYLOAD} and {IMG_PAYLOAD} end\n"
)
B_MD = (
    "# BetaHeading\n"
    "## BetaDetails\n"
    "beta details explain refund_amount and item_price rule "
    "for returned orders clearly\n"
    "## BetaExtra\n"
    "beta extra notes about zephyr_quokka_orders shipping labels "
    "and parcel handling\n"
)
C_MD = (
    "# GammaNewNote\n"
    "## GammaDetails\n"
    "gamma details mention quokka_gamma_unique token for orders\n"
)

# Upload fixtures (made up here, generated per test): the deep term sits
# past the graph snippet's 600 chars, so only full-text search can find it.
UPLOAD_DEEP_TERM = "uploadeddeepterm_zxqv"
UPLOAD_MD = (
    "# UploadedMadeUp\n"
    "intro paragraph describing this made-up uploaded note\n"
    "## DeepSection\n"
    + ("filler words stay calm and carry no meaning here. " * 30)
    + f"\n\nThe hidden sentence carries {UPLOAD_DEEP_TERM} at the end.\n"
)
UPLOAD_PDF_LINES = ["PdfMadeUpHeading", "pdf body carries pdfdeepterm_qwix inside it"]
UPLOAD_DOCX_HEADING = "DocxMadeUpHeading"
UPLOAD_DOCX_BODY = "docx body carries docxdeepterm_mplk inside it"


def _make_pdf_bytes(lines: list[str]) -> bytes:
    def esc(text: str) -> str:
        return text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")

    content = "BT /F1 18 Tf 14 TL 72 720 Td " + " ".join(
        f"({esc(line)}) Tj T*" for line in lines
    ) + " ET"
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        (b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
         b"/Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>"),
        (f"<< /Length {len(content.encode())} >>\nstream\n{content}\nendstream").encode(),
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for number, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n".encode() + body + b"\nendobj\n"
    xref_at = len(out)
    out += f"xref\n0 {len(objects) + 1}\n".encode()
    out += b"0000000000 65535 f \n"
    for offset in offsets:
        out += f"{offset:010d} 00000 n \n".encode()
    out += (
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\n"
        f"startxref\n{xref_at}\n%%EOF\n"
    ).encode()
    return bytes(out)


def _make_docx_bytes(heading: str, body: str) -> bytes:
    document = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        "<w:body>"
        '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>'
        f"<w:r><w:t>{xml_escape(heading)}</w:t></w:r></w:p>"
        f"<w:p><w:r><w:t>{xml_escape(body)}</w:t></w:r></w:p>"
        "</w:body></w:document>"
    )
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("word/document.xml", document)
    return buffer.getvalue()


def _write_upload_files(work_dir: Path) -> dict[str, Path]:
    md = work_dir / "uploaded-madeup.md"
    md.write_text(UPLOAD_MD, encoding="utf-8")
    pdf = work_dir / "uploaded-madeup.pdf"
    pdf.write_bytes(_make_pdf_bytes(UPLOAD_PDF_LINES))
    docx = work_dir / "uploaded-madeup.docx"
    docx.write_bytes(_make_docx_bytes(UPLOAD_DOCX_HEADING, UPLOAD_DOCX_BODY))
    return {"md": md, "pdf": pdf, "docx": docx}


def _chromium_args() -> list[str]:
    # Headless Chromium here has no working GL SwiftShader path; ANGLE D3D11
    # provides the WebGL context the default 3D view needs on Windows.
    if sys.platform == "win32":
        return ["--use-angle=d3d11", "--enable-unsafe-swiftshader"]
    return ["--use-gl=swiftshader", "--enable-unsafe-swiftshader"]


@dataclass
class Recorder:
    requests: list[str] = field(default_factory=list)
    console_errors: list[str] = field(default_factory=list)
    page_errors: list[str] = field(default_factory=list)
    request_failures: list[str] = field(default_factory=list)


def _seed_db(db: Path) -> None:
    mem = {"kind": "note", "state": "verified", "title": "t", "summary": "s",
           "source_ref": "synthetic://graph-app-e2e",
           "evidence": [{"artifact_hash": "0" * 64, "dependencies": []}]}
    conn = connect(db)
    try:
        import_seeds(conn, {"schema_version": 1, "project": "p", "memories": [
            {**mem, "id": "public-mem", "title": "PublicMemoryTitle",
             "summary": "public summary words",
             "body": "public memory body refund_amount",
             "may_leave_device": True},
            {**mem, "id": "private-mem", "title": SECRET, "summary": SECRET,
             "body": SECRET, "may_leave_device": False},
        ]})
    finally:
        conn.close()


@pytest.fixture(scope="module")
def browser():
    with sync_playwright() as playwright:
        launched = playwright.chromium.launch(args=_chromium_args())
        yield launched
        launched.close()


@pytest.fixture()
def graph_app(browser, tmp_path: Path):
    index = DIST_DIR / "index.html"
    assert index.is_file(), (
        f"built frontend missing: {index} does not exist; "
        "build it first (`npm run build` in web/) so web/dist/index.html exists"
    )
    notes = tmp_path / "notes"
    notes.mkdir()
    (notes / "a.md").write_text(A_MD, encoding="utf-8")
    (notes / "b.md").write_text(B_MD, encoding="utf-8")
    # Uploads live under the temporary root only: never the repo's uploads/.
    uploads_dir = tmp_path / "uploads"
    uploads_dir.mkdir()
    db = tmp_path / "memory.db"
    _seed_db(db)

    server = create_server(ROOT, db_path=db, note_dirs=[notes],
                           dist_dir=DIST_DIR, uploads_dir=uploads_dir, port=0)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    recorder = Recorder()
    context = browser.new_context(
        viewport={"width": 1280, "height": 800}, device_scale_factor=1)
    page = context.new_page()
    page.on("request", lambda req: recorder.requests.append(req.url))
    page.on("console", lambda msg: recorder.console_errors.append(msg.text)
            if msg.type == "error" else None)
    page.on("pageerror", lambda err: recorder.page_errors.append(str(err)))
    def _record_failed(req) -> None:
        # The polling/search hooks abort superseded requests by design
        # (useGraphPolling finding 5, useFullTextSearch); Chromium reports
        # those intentional aborts as ERR_ABORTED request failures. Every
        # other failure still counts.
        failure = str(req.failure or "")
        if "ERR_ABORTED" in failure and (
                "/api/graph" in req.url or "/api/search" in req.url):
            return
        recorder.request_failures.append(f"{req.url}: {req.failure}")

    page.on("requestfailed", _record_failed)
    base_url = f"http://127.0.0.1:{server.port}/"
    harness = SimpleNamespace(page=page, base_url=base_url, notes=notes,
                              recorder=recorder, server=server,
                              uploads_dir=uploads_dir, work_dir=tmp_path)
    try:
        page.goto(base_url, wait_until="load")
        _wait_loaded(harness)
        yield harness
    finally:
        context.close()
        server.shutdown()
        server.server_close()
        thread.join(timeout=10)


# A long chain of generated notes: its force layout keeps unfolding for
# tens of seconds after load, which is exactly the spread that used to
# carry the framed cluster out of the safe rect after the one early fit.
CHAIN_NOTE_COUNT = 150


@pytest.fixture()
def graph_app_150(browser, tmp_path: Path):
    """150-note connected chain at the reported window size/scale."""
    index = DIST_DIR / "index.html"
    assert index.is_file(), (
        f"built frontend missing: {index} does not exist; "
        "build it first (`npm run build` in web/) so web/dist/index.html exists"
    )
    notes = tmp_path / "notes150"
    notes.mkdir()
    for i in range(CHAIN_NOTE_COUNT):
        body = f"# Note{i:03d}\n"
        if i > 0:
            body += f"Back to [previous](note{i - 1:03d}.md). "
        if i + 1 < CHAIN_NOTE_COUNT:
            body += f"On to [next](note{i + 1:03d}.md). "
        body += (
            f"Generated note {i} carries distinct vocabulary{i} "
            "with no shared terms beyond this generated chain.\n"
        )
        (notes / f"note{i:03d}.md").write_text(body, encoding="utf-8")
    uploads_dir = tmp_path / "uploads150"
    uploads_dir.mkdir()
    db = tmp_path / "memory150.db"
    _seed_db(db)

    server = create_server(ROOT, db_path=db, note_dirs=[notes],
                           dist_dir=DIST_DIR, uploads_dir=uploads_dir, port=0)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    recorder = Recorder()
    context = browser.new_context(
        viewport={"width": 1534, "height": 763}, device_scale_factor=1.25)
    page = context.new_page()
    page.on("request", lambda req: recorder.requests.append(req.url))
    page.on("console", lambda msg: recorder.console_errors.append(msg.text)
            if msg.type == "error" else None)
    page.on("pageerror", lambda err: recorder.page_errors.append(str(err)))

    def _record_failed(req) -> None:
        failure = str(req.failure or "")
        if "ERR_ABORTED" in failure and (
                "/api/graph" in req.url or "/api/search" in req.url):
            return
        recorder.request_failures.append(f"{req.url}: {req.failure}")

    page.on("requestfailed", _record_failed)
    base_url = f"http://127.0.0.1:{server.port}/"
    harness = SimpleNamespace(page=page, base_url=base_url, notes=notes,
                              recorder=recorder, server=server,
                              uploads_dir=uploads_dir, work_dir=tmp_path)
    try:
        page.goto(base_url, wait_until="load")
        _wait_loaded(harness)
        yield harness
    finally:
        context.close()
        server.shutdown()
        server.server_close()
        thread.join(timeout=10)


def _assert_clean(harness) -> None:
    rec = harness.recorder
    assert not rec.page_errors, f"page errors: {rec.page_errors}"
    assert not rec.console_errors, f"console errors: {rec.console_errors}"
    assert not rec.request_failures, f"request failures: {rec.request_failures}"
    assert rec.requests, "no requests recorded"
    for url in rec.requests:
        host = urlparse(url).hostname
        assert host in ("127.0.0.1", "localhost"), f"non-loopback request: {url}"


def _visible_counts(page) -> tuple[int, int] | None:
    values = page.evaluate(
        "() => { const n = document.querySelector('[data-testid=\"visible-nodes\"]');"
        " const e = document.querySelector('[data-testid=\"visible-edges\"]');"
        " return n && e ? [n.textContent, e.textContent] : null; }")
    if values is None:
        return None
    return int(values[0]), int(values[1])


def _wait_loaded(harness, timeout: float = 20.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        rec = harness.recorder
        if rec.page_errors or rec.console_errors:
            raise AssertionError(
                f"app failed to load: page_errors={rec.page_errors} "
                f"console_errors={rec.console_errors}")
        counts = _visible_counts(harness.page)
        if counts is not None and counts[0] > 0:
            return
        harness.page.wait_for_timeout(250)
    raise AssertionError(
        f"app did not load (visible-nodes never > 0); "
        f"page_errors={harness.recorder.page_errors} "
        f"console_errors={harness.recorder.console_errors} "
        f"body={harness.page.content()[:500]}")


def _wait_counts(page, nodes: int, edges: int, timeout: float = 8.0) -> None:
    deadline = time.monotonic() + timeout
    last = None
    while time.monotonic() < deadline:
        last = _visible_counts(page)
        if last == (nodes, edges):
            return
        page.wait_for_timeout(200)
    raise AssertionError(
        f"visible counts never became nodes={nodes} edges={edges}; last={last}")


def _positions(page) -> dict:
    return page.evaluate(
        "() => window.memoraDebug ? window.memoraDebug.positions() : {}") or {}


def _distance(a: dict, b: dict) -> float:
    return math.dist((a["x"], a["y"], a["z"]), (b["x"], b["y"], b["z"]))


def _max_move(before: dict, after: dict) -> float:
    return max((_distance(before[k], after[k]) for k in before if k in after),
               default=0.0)


def _main_cluster_framing(page) -> dict:
    """Main-cluster screen positions plus canvas/top-bar geometry.

    Screen positions come from window.memoraDebug (CSS px relative to the
    canvas element); ids are exactly the framed set Fit uses.
    """
    return page.evaluate(
        """() => {
          const d = window.memoraDebug;
          const canvas = document.querySelector('.graph-canvas canvas');
          const rect = canvas ? canvas.getBoundingClientRect() : null;
          const bar = document.querySelector('.top-bar');
          const barRect = bar ? bar.getBoundingClientRect() : null;
          return {
            ids: d ? d.mainClusterIds() : [],
            screen: d ? d.screenPositions() : {},
            canvas: rect ? { x: rect.x, y: rect.y, width: rect.width,
                            height: rect.height } : null,
            topBarBottom: barRect ? barRect.bottom : 0,
          };
        }""")


def _assert_main_cluster_visible(framing: dict, when: str) -> None:
    ids = framing["ids"]
    screen = framing["screen"]
    canvas = framing["canvas"]
    assert canvas is not None, f"{when}: no canvas element found"
    assert ids, f"{when}: memoraDebug.mainClusterIds() is empty"
    missing = [node_id for node_id in ids if node_id not in screen]
    assert not missing, f"{when}: no screen position for main-cluster {missing[:5]}"
    violations = []
    for node_id in ids:
        point = screen[node_id]
        abs_x = canvas["x"] + point["x"]
        abs_y = canvas["y"] + point["y"]
        if abs_y < framing["topBarBottom"]:
            violations.append(
                f"{node_id} at y={abs_y:.1f} is above the top bar "
                f"(bottom {framing['topBarBottom']:.1f})")
        elif (abs_x < canvas["x"] or abs_x > canvas["x"] + canvas["width"]
              or abs_y < canvas["y"]
              or abs_y > canvas["y"] + canvas["height"]):
            violations.append(
                f"{node_id} at ({abs_x:.1f}, {abs_y:.1f}) is outside the "
                f"canvas {canvas}")
    xs = [canvas["x"] + screen[node_id]["x"] for node_id in ids]
    ys = [canvas["y"] + screen[node_id]["y"] for node_id in ids]
    assert not violations, (
        f"{when}: {len(violations)} of {len(ids)} main-cluster nodes are "
        f"not visible below the top bar inside the canvas "
        f"(x {min(xs):.1f}..{max(xs):.1f}, y {min(ys):.1f}..{max(ys):.1f}, "
        f"canvas {canvas}, top bar bottom {framing['topBarBottom']:.1f}); "
        f"first violations: {violations[:5]}")


def _payload(harness) -> dict:
    with urllib.request.urlopen(harness.base_url + "api/graph", timeout=10) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _api_body(harness) -> str:
    with urllib.request.urlopen(harness.base_url + "api/graph", timeout=10) as resp:
        return resp.read().decode("utf-8")


def _open_settings(page) -> None:
    """Open the (closed-by-default) settings panel that holds the toggles."""
    button = page.get_by_test_id("btn-settings")
    if button.get_attribute("aria-expanded") != "true":
        button.click()


def _search_and_open(page, query: str) -> None:
    page.get_by_test_id("search-input").fill(query)
    page.wait_for_function(
        "() => { const el = document.querySelector('[data-testid=\"match-count\"]');"
        " return el && Number(el.textContent) >= 1; }")
    results = page.get_by_test_id("search-results").get_by_role("button")
    assert results.count() >= 1, f"no search results for {query!r}"
    results.first.click()
    page.get_by_test_id("node-panel").wait_for(state="visible", timeout=10)


def _settle_positions(page, timeout: float = 10.0) -> dict:
    """Sample positions twice until a short gap shows no movement."""
    deadline = time.monotonic() + timeout
    previous = _positions(page)
    while time.monotonic() < deadline:
        page.wait_for_timeout(600)
        current = _positions(page)
        if _max_move(previous, current) == 0.0:
            return current
        previous = current
    return _positions(page)


def _scan_node_points(page) -> list[tuple[int, int]]:
    """Coloured canvas pixels sampled in the next animation frame, in CSS px."""
    data = page.evaluate(
        """() => new Promise(resolve => {
          requestAnimationFrame(() => {
            const c = document.querySelector('.graph-canvas canvas');
            if (!c) { resolve(null); return; }
            const rect = c.getBoundingClientRect();
            try {
              const ctx = c.getContext('2d');
              const w = c.width, h = c.height;
              const pixels = ctx.getImageData(0, 0, w, h).data;
              const pts = [];
              for (let y = 0; y < h; y += 3) {
                for (let x = 0; x < w; x += 3) {
                  const i = (y * w + x) * 4;
                  if (pixels[i + 3] > 10 &&
                      Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) > 40) {
                    pts.push([rect.x + x * rect.width / w,
                              rect.y + y * rect.height / h]);
                  }
                }
              }
              resolve(pts);
            } catch (e) { resolve(null); }
          });
        })""")
    if not data:
        return []
    return [(int(round(x)), int(round(y))) for x, y in data]


def test_loads_without_errors_only_loopback_and_all_payload_nodes(graph_app):
    page = graph_app.page
    payload = _payload(graph_app)
    assert len(payload["nodes"]) == EXPECTED_NODE_COUNT, payload["nodes"]
    counts = _visible_counts(page)
    assert counts is not None and counts[0] == len(payload["nodes"]), counts
    assert set(_positions(page)) == {n["id"] for n in payload["nodes"]}
    # Light by default: 2D canvas (3D is opt-in) and the settings panel
    # closed, so the resting screen is search + Add files + Settings only.
    assert page.get_by_test_id("toggle-3d").get_attribute("aria-pressed") == "false"
    assert page.get_by_test_id("btn-settings").get_attribute("aria-expanded") == "false"
    assert any(u.endswith("/api/graph") for u in graph_app.recorder.requests)
    _assert_clean(graph_app)


def test_motion_on_moves_nodes_and_motion_off_stops_them(graph_app):
    page = graph_app.page
    assert page.get_by_test_id("toggle-motion").get_attribute("aria-pressed") == "true"
    assert page.get_by_test_id("toggle-3d").get_attribute("aria-pressed") == "false"

    start = _positions(page)
    moved = start
    deadline = time.monotonic() + 10.0
    while time.monotonic() < deadline:
        page.wait_for_timeout(500)
        moved = _positions(page)
        if _max_move(start, moved) > 2.0:
            break
    assert _max_move(start, moved) > 2.0, (
        f"positions did not change with Motion on; max move "
        f"{_max_move(start, moved)}")

    _open_settings(page)
    page.get_by_test_id("toggle-motion").click()
    assert page.get_by_test_id("toggle-motion").get_attribute("aria-pressed") == "false"
    page.wait_for_timeout(1000)  # let any in-flight tick finish
    settled = _positions(page)
    page.wait_for_timeout(1500)
    stopped = _positions(page)
    assert _max_move(settled, stopped) < 1e-6, (
        f"positions kept changing with Motion off; max move "
        f"{_max_move(settled, stopped)}")
    _assert_clean(graph_app)


def test_motion_continues_after_45_seconds(graph_app):
    """Regression: the engine used to stop ~15 s in (default cooldownTime).

    Wait well past that, then prove nodes still move with Motion on over a
    3 s window (median and max), and freeze completely with Motion off.
    """
    page = graph_app.page
    assert page.get_by_test_id("toggle-motion").get_attribute("aria-pressed") == "true"
    page.wait_for_timeout(45000)

    before = _positions(page)
    page.wait_for_timeout(3000)
    after = _positions(page)
    moves = sorted(
        _distance(before[k], after[k]) for k in before if k in after)
    assert moves, "no node positions to compare after 45 s"
    median_move = moves[len(moves) // 2]
    assert median_move > 0.05, (
        f"median node movement over 3 s after 45 s is {median_move} "
        f"(max {_max_move(before, after)}); motion must never stop")
    assert _max_move(before, after) > 1.0, (
        f"max node movement over 3 s after 45 s is "
        f"{_max_move(before, after)}")

    _open_settings(page)
    page.get_by_test_id("toggle-motion").click()
    assert page.get_by_test_id("toggle-motion").get_attribute("aria-pressed") == "false"
    page.wait_for_timeout(1000)  # let any in-flight tick finish
    settled = _positions(page)
    page.wait_for_timeout(2500)
    stopped = _positions(page)
    assert _max_move(settled, stopped) < 1e-6, (
        f"positions kept changing with Motion off after 45 s; max move "
        f"{_max_move(settled, stopped)}")
    _assert_clean(graph_app)


def test_dragging_a_node_moves_it(graph_app):
    page = graph_app.page
    _open_settings(page)
    page.get_by_test_id("toggle-motion").click()
    assert page.get_by_test_id("toggle-motion").get_attribute("aria-pressed") == "false"
    page.wait_for_timeout(1000)
    # 2D is the default view now; nothing to switch away from.
    assert page.get_by_test_id("toggle-3d").get_attribute("aria-pressed") == "false"

    dragged_move = 0.0
    for _attempt in range(5):
        page.get_by_test_id("btn-fit").click()
        page.wait_for_timeout(1200)  # zoom-to-fit transition (600 ms) plus margin
        points = [pt for pt in _scan_node_points(page)
                  if 120 < pt[1] < 660 and 30 < pt[0] < 1250]
        assert points, "no node pixels found on the 2D canvas after Fit"
        occupied = set(points)

        def density(pt):
            x, y = pt
            return sum(1 for dx in (-6, -3, 0, 3, 6) for dy in (-6, -3, 0, 3, 6)
                       if (x + dx, y + dy) in occupied)

        cx, cy = max(points, key=density)
        before = _positions(page)
        page.mouse.move(cx, cy)
        page.mouse.down()
        page.mouse.move(cx + 120, cy + 70, steps=12)
        page.mouse.up()
        page.wait_for_timeout(400)
        dragged_move = _max_move(before, _positions(page))
        if dragged_move > 5.0:
            break
    assert dragged_move > 5.0, f"dragging moved no node; max move {dragged_move}"
    _assert_clean(graph_app)


def test_new_note_appears_without_reload_and_existing_nodes_stay(graph_app):
    page = graph_app.page
    _open_settings(page)
    page.get_by_test_id("toggle-motion").click()
    page.wait_for_timeout(1000)
    before = _settle_positions(page)
    before_counts = _visible_counts(page)
    assert before_counts is not None
    assert any("c.md" not in node_id for node_id in before)

    (graph_app.notes / "c.md").write_text(C_MD, encoding="utf-8")

    deadline = time.monotonic() + 20.0
    after = before
    while time.monotonic() < deadline:
        page.wait_for_timeout(700)
        after = _positions(page)
        if any(node_id.endswith("c.md") or "c.md#" in node_id for node_id in after):
            break
    new_ids = [node_id for node_id in after if "c.md" in node_id]
    assert new_ids, f"new note never appeared without reload; keys={sorted(after)}"
    counts = _visible_counts(page)
    assert counts is not None and counts[0] == before_counts[0] + 2, (
        f"visible nodes {before_counts} -> {counts}, expected +2 "
        "(preamble plus GammaDetails section)")
    worst = max(((_distance(before[k], after[k]), k) for k in before if k in after),
                default=(0.0, None))
    assert worst[0] < 5.0, f"existing node {worst[1]} moved {worst[0]} units"
    _assert_clean(graph_app)


def test_toggles_change_visible_counts(graph_app):
    page = graph_app.page
    payload = _payload(graph_app)
    edge_types = Counter(edge[2] for edge in payload["edges"])
    ghost_ids = {n["id"] for n in payload["nodes"] if n["ghost"]}
    ghost_edge_count = sum(
        1 for a, b, _kind in payload["edges"]
        if payload["nodes"][a]["id"] in ghost_ids
        or payload["nodes"][b]["id"] in ghost_ids)
    assert edge_types["explicit"] >= 1 and edge_types["weak"] >= 1, edge_types
    assert ghost_ids, "fixture must contain a ghost node"

    total_nodes = len(payload["nodes"])
    # Weak edges are off by default; everything else starts visible.
    base_edges = sum(edge_types[k] for k in ("explicit", "lexical", "semantic"))
    _wait_counts(page, total_nodes, base_edges)

    _open_settings(page)
    page.get_by_test_id("toggle-explicit").click()
    assert page.get_by_test_id("toggle-explicit").get_attribute("aria-pressed") == "false"
    _wait_counts(page, total_nodes, base_edges - edge_types["explicit"])
    page.get_by_test_id("toggle-explicit").click()
    _wait_counts(page, total_nodes, base_edges)

    page.get_by_test_id("toggle-weak").click()
    assert page.get_by_test_id("toggle-weak").get_attribute("aria-pressed") == "true"
    _wait_counts(page, total_nodes, base_edges + edge_types["weak"])
    page.get_by_test_id("toggle-weak").click()
    _wait_counts(page, total_nodes, base_edges)

    page.get_by_test_id("toggle-ghosts").click()
    _wait_counts(page, total_nodes - len(ghost_ids), base_edges - ghost_edge_count)
    page.get_by_test_id("toggle-ghosts").click()
    _wait_counts(page, total_nodes, base_edges)

    page.get_by_test_id("toggle-hide-orphans").click()
    page.wait_for_timeout(300)
    hidden = _visible_counts(page)
    assert hidden is not None and hidden[0] < total_nodes, hidden
    page.get_by_test_id("toggle-hide-orphans").click()
    _wait_counts(page, total_nodes, base_edges)
    _assert_clean(graph_app)


def test_search_result_opens_panel(graph_app):
    page = graph_app.page
    _search_and_open(page, "AlphaDetails")
    assert page.get_by_test_id("match-count").inner_text() == "1"
    assert page.get_by_test_id("node-panel-title").inner_text() == "AlphaDetails"
    assert "refund_amount caps" in page.get_by_test_id("node-panel-text").inner_text()
    assert page.get_by_test_id("node-links").get_by_role("button").count() >= 1
    _assert_clean(graph_app)


def test_script_payload_shows_as_text_not_markup(graph_app):
    page = graph_app.page
    _search_and_open(page, "ScriptPayload")
    text = page.get_by_test_id("node-panel-text").inner_text()
    assert SCRIPT_PAYLOAD in text, text
    assert IMG_PAYLOAD in text, text
    assert page.evaluate("() => window.__memoraXss ?? null") is None
    markup = page.evaluate(
        "() => { const panel = document.querySelector('[data-testid=\"node-panel\"]');"
        " return panel ? { scripts: panel.querySelectorAll('script').length,"
        " imgs: panel.querySelectorAll('img').length,"
        " html: panel.querySelector('[data-testid=\"node-panel-text\"]').innerHTML }"
        " : null; }")
    assert markup is not None and markup["scripts"] == 0 and markup["imgs"] == 0, markup
    assert "&lt;script&gt;" in markup["html"], markup["html"]
    _assert_clean(graph_app)


def test_local_only_memory_text_is_absent(graph_app):
    page = graph_app.page
    assert SECRET not in _api_body(graph_app)
    assert SECRET not in page.content()
    payload = _payload(graph_app)
    private = [n for n in payload["nodes"] if n["id"] == "private-mem"]
    assert private and private[0]["title"] == "[withheld: local-only]", private
    assert private[0]["snippet"] == "", private

    _search_and_open(page, "withheld: local-only")
    assert page.get_by_test_id("node-panel-title").inner_text() == "[withheld: local-only]"
    assert page.get_by_test_id("node-panel-text").inner_text() == ""
    _assert_clean(graph_app)


def _wait_for_count(page, selector: str, expected: int, timeout: float = 20.0) -> None:
    deadline = time.monotonic() + timeout
    last = -1
    while time.monotonic() < deadline:
        last = page.evaluate(
            "() => document.querySelectorAll(" + repr(selector) + ").length")
        if last == expected:
            return
        page.wait_for_timeout(250)
    raise AssertionError(f"{selector} count never became {expected}; last={last}")


def test_upload_preview_cancel_save_search_and_remove(graph_app):
    """Md + pdf + docx through the UI: preview, cancel writes nothing, save
    shows graph nodes, deep full-text search finds the uploaded section,
    and Remove (with confirmation) deletes it again."""
    page = graph_app.page
    files = _write_upload_files(graph_app.work_dir)
    drawer = page.get_by_test_id("upload-drawer")
    before_counts = _visible_counts(page)
    assert before_counts is not None

    page.get_by_test_id("btn-add-files").click()
    drawer.wait_for(state="visible", timeout=10)
    page.get_by_test_id("upload-input").set_input_files(
        [str(files["md"]), str(files["pdf"]), str(files["docx"])])
    _wait_for_count(page, '[data-testid="upload-item"]', 3)
    page.wait_for_function(
        "() => document.querySelectorAll('[data-testid=\"upload-preview-lines\"]').length === 3",
        timeout=15000)
    preview_text = drawer.get_by_test_id("upload-items").inner_text()
    for name in ("uploaded-madeup.md", "uploaded-madeup.pdf", "uploaded-madeup.docx"):
        assert name in preview_text, preview_text
    assert "UploadedMadeUp" in preview_text, preview_text
    assert "PdfMadeUpHeading" in preview_text, preview_text
    assert "DocxMadeUpHeading" in preview_text, preview_text
    assert "pdfdeepterm_qwix" in preview_text, preview_text
    assert "docxdeepterm_mplk" in preview_text, preview_text

    # Cancel discards every preview and writes nothing.
    page.get_by_test_id("btn-cancel-uploads").click()
    _wait_for_count(page, '[data-testid="upload-item"]', 0)
    assert page.get_by_test_id("saved-uploads-empty").is_visible()
    assert _visible_counts(page) == before_counts

    # Choose the same files again and save them all this time.
    page.get_by_test_id("upload-input").set_input_files(
        [str(files["md"]), str(files["pdf"]), str(files["docx"])])
    page.wait_for_function(
        "() => document.querySelectorAll('[data-testid=\"upload-preview-lines\"]').length === 3",
        timeout=15000)
    page.get_by_test_id("btn-save-all-uploads").click()
    _wait_for_count(page, '[data-testid="upload-item"]', 0)
    _wait_for_count(page, '[data-testid="saved-upload-item"]', 3)
    saved_text = page.get_by_test_id("saved-uploads-list").inner_text()
    for name in ("uploaded-madeup.md", "uploaded-madeup.pdf", "uploaded-madeup.docx"):
        assert name in saved_text, saved_text

    # The graph shows the new notes without a reload (3 s poll):
    # md = preamble + DeepSection, pdf/docx = one section file each.
    deadline = time.monotonic() + 25.0
    after_counts = before_counts
    positions = {}
    while time.monotonic() < deadline:
        page.wait_for_timeout(500)
        positions = _positions(page)
        after_counts = _visible_counts(page)
        if after_counts is not None and after_counts[0] >= before_counts[0] + 4:
            break
    assert after_counts is not None and after_counts[0] == before_counts[0] + 4, (
        f"visible nodes {before_counts} -> {after_counts}, expected +4 "
        f"(2 md sections + 1 pdf + 1 docx); keys={sorted(positions)}")
    payload = _payload(graph_app)
    titles = {node["title"] for node in payload["nodes"]}
    assert "UploadedMadeUp" in titles and "DeepSection" in titles, titles
    upload_ids = {node["id"] for node in payload["nodes"]
                  if node["title"] in ("UploadedMadeUp", "DeepSection")}
    assert upload_ids, "uploaded md nodes missing from graph payload"

    # Deep text past the snippet is found by full-text search and merged
    # into the existing search list; clicking it opens the section panel.
    page.get_by_test_id("btn-add-files").click()  # close drawer (toggle)
    page.get_by_test_id("search-input").fill(UPLOAD_DEEP_TERM)
    page.wait_for_function(
        "() => { const el = document.querySelector('[data-testid=\"match-count\"]');"
        " return el && Number(el.textContent) >= 1; }", timeout=15000)
    results_text = page.get_by_test_id("search-results").inner_text()
    assert UPLOAD_DEEP_TERM in results_text, results_text
    page.get_by_test_id("search-result-fulltext").first.click()
    page.get_by_test_id("node-panel").wait_for(state="visible", timeout=10)
    assert page.get_by_test_id("node-panel-title").inner_text() == "DeepSection"

    # Remove the md upload (confirm first); its nodes leave the graph.
    page.get_by_test_id("btn-add-files").click()  # reopen drawer
    drawer.wait_for(state="visible", timeout=10)
    md_item = page.get_by_test_id("saved-upload-item").filter(
        has_text="uploaded-madeup.md")
    assert md_item.count() == 1
    md_item.get_by_test_id("btn-remove-upload").click()
    page.get_by_test_id("upload-remove-confirm").wait_for(state="visible", timeout=10)
    assert page.get_by_test_id("saved-upload-item").count() == 3, (
        "removal happened without confirmation")
    page.get_by_test_id("btn-confirm-remove-upload").click()
    _wait_for_count(page, '[data-testid="saved-upload-item"]', 2)

    deadline = time.monotonic() + 25.0
    remaining = set(upload_ids)
    while time.monotonic() < deadline:
        page.wait_for_timeout(500)
        remaining = set(_positions(page)) & upload_ids
        if not remaining:
            break
    assert not remaining, f"removed upload nodes still in graph: {remaining}"
    _assert_clean(graph_app)


def test_upload_error_and_duplicate_notice(graph_app):
    page = graph_app.page
    png = graph_app.work_dir / "madeup-image.png"
    png.write_bytes(b"not really a png")
    files = _write_upload_files(graph_app.work_dir)

    page.get_by_test_id("btn-add-files").click()
    page.get_by_test_id("upload-drawer").wait_for(state="visible", timeout=10)

    # Unsupported type: clear per-file error, nothing saved.
    page.get_by_test_id("upload-input").set_input_files([str(png)])
    page.wait_for_function(
        "() => { const el = document.querySelector('[data-testid=\"upload-error\"]');"
        " return el && el.textContent.includes('unsupported file type'); }",
        timeout=15000)
    # The expected 415 response is logged by the browser itself; the
    # per-file error above is the handled outcome. Drop that one entry so
    # the final clean-console assertion only covers unexpected errors.
    graph_app.recorder.console_errors[:] = [
        msg for msg in graph_app.recorder.console_errors if "415" not in msg
    ]
    page.get_by_test_id("btn-cancel-uploads").click()
    _wait_for_count(page, '[data-testid="upload-item"]', 0)
    assert page.get_by_test_id("saved-uploads-empty").is_visible()

    # Save the md, then upload the same bytes again: duplicate notice and
    # no second stored copy.
    page.get_by_test_id("upload-input").set_input_files([str(files["md"])])
    page.wait_for_function(
        "() => document.querySelector('[data-testid=\"upload-preview-lines\"]') !== null",
        timeout=15000)
    page.get_by_test_id("btn-save-upload").click()
    _wait_for_count(page, '[data-testid="saved-upload-item"]', 1)

    page.get_by_test_id("upload-input").set_input_files([str(files["md"])])
    page.get_by_test_id("upload-duplicate").wait_for(state="visible", timeout=15)
    page.get_by_test_id("btn-save-upload").click()
    page.wait_for_function(
        "() => { const el = document.querySelector('[data-testid=\"upload-status\"]');"
        " return el && el.textContent.includes('duplicate'); }", timeout=15000)
    _wait_for_count(page, '[data-testid="saved-upload-item"]', 1)
    _assert_clean(graph_app)


def test_fit_keeps_cluster_below_top_bar_and_clear_of_filter_panel(graph_app):
    """Framing regression: after a minute of drift the graph used to creep
    up behind the search bar. Fit now frames the main cluster in the safe
    rect (below the top bar, right of the filter panel) and the drift bound
    is anchored to that cluster, so sampled canvas pixels stay clear."""
    page = graph_app.page
    # Main cluster only: hide ghosts/orphans so trimmed outliers (which Fit
    # deliberately does not frame) cannot pollute the pixel bounds.
    _open_settings(page)
    if page.get_by_test_id("toggle-ghosts").get_attribute("aria-pressed") == "true":
        page.get_by_test_id("toggle-ghosts").click()
    if page.get_by_test_id("toggle-hide-orphans").get_attribute("aria-pressed") == "false":
        page.get_by_test_id("toggle-hide-orphans").click()
    if page.get_by_test_id("toggle-3d").get_attribute("aria-pressed") == "true":
        page.get_by_test_id("toggle-3d").click()
    assert page.get_by_test_id("toggle-motion").get_attribute("aria-pressed") == "true"

    def framing_stats():
        points = _scan_node_points(page)
        assert points, "no node pixels on the 2D canvas after Fit"
        inside = [pt for pt in points if pt[1] >= 58 and pt[0] >= 280]
        return len(inside) / len(points), min(pt[1] for pt in points), min(pt[0] for pt in points)

    page.get_by_test_id("btn-fit").click()
    page.wait_for_timeout(1500)  # fit transition (600 ms) plus margin
    fraction, min_y, min_x = framing_stats()
    assert fraction >= 0.95, (
        f"only {fraction:.2%} of sampled node pixels are below the top bar "
        f"and clear of the filter panel (min_y={min_y}, min_x={min_x})")

    # Motion keeps drifting for a while; the bound must hold the cluster.
    page.wait_for_timeout(10000)
    fraction, min_y, min_x = framing_stats()
    assert fraction >= 0.95, (
        f"after 10 s of motion only {fraction:.2%} of sampled node pixels "
        f"remain clear of the top bar / filter panel "
        f"(min_y={min_y}, min_x={min_x})")
    _assert_clean(graph_app)


def test_main_cluster_stays_visible_after_45_seconds_without_interaction(
        graph_app_150):
    """Framing regression at scale: with >=150 generated notes, Motion on
    and no user action at all, the main connected cluster must stay inside
    the canvas below the top bar -- right after load and after 45 s of
    continued spreading/drift (the old single early fit let it creep out).
    """
    page = graph_app_150.page
    payload = _payload(graph_app_150)
    note_nodes = [n for n in payload["nodes"] if n["source"].endswith(".md")]
    assert len(note_nodes) >= CHAIN_NOTE_COUNT, (
        f"expected at least {CHAIN_NOTE_COUNT} generated note nodes, "
        f"got {len(note_nodes)}")
    # Default 2D view with Motion on; nothing below interacts, pans or zooms.
    assert page.get_by_test_id("toggle-3d").get_attribute("aria-pressed") == "false"
    assert page.get_by_test_id("toggle-motion").get_attribute("aria-pressed") == "true"
    page.wait_for_function(
        "() => window.memoraDebug &&"
        " Object.keys(window.memoraDebug.screenPositions()).length > 0",
        timeout=20000)

    _assert_main_cluster_visible(_main_cluster_framing(page), "right after load")

    page.wait_for_timeout(45000)
    _assert_main_cluster_visible(
        _main_cluster_framing(page), "after 45 s without interaction")

    # Nodes must still be moving while the camera holds the framing.
    before = _positions(page)
    page.wait_for_timeout(3000)
    after = _positions(page)
    assert _max_move(before, after) > 1.0, (
        f"nodes stopped moving after 45 s; max move "
        f"{_max_move(before, after)}")
    _assert_main_cluster_visible(
        _main_cluster_framing(page), "after 48 s without interaction")
    _assert_clean(graph_app_150)
