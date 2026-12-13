"""Graph view: edge building, privacy, and real-browser behaviour."""
import os
from pathlib import Path

import pytest
from playwright.sync_api import sync_playwright

from memora.graph import build_graph, render_graph_html, split_sections
from memora.store import connect, import_seeds

ROOT = Path(__file__).resolve().parents[2]
os.environ.setdefault("PLAYWRIGHT_BROWSERS_PATH", str(ROOT / ".runtime" / "ms-playwright"))

PAYLOAD = "</script><script>window.__pwned=1</script><img src=x onerror=window.__pwned=1>"
SECRET = "zebra_secret_token-77"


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
        "# Beta\n## Payload\n" + PAYLOAD + "\n## Refunds again\n"
        "refund_amount and item_price rule for returned orders\n", encoding="utf-8")
    (notes / "lonely.md").write_text("# Lonely\nquokka\n", encoding="utf-8")
    _seed(tmp / "m.db")
    graph = build_graph(tmp, db_path=tmp / "m.db", note_dirs=[notes])
    out = tmp / "graph.html"
    out.write_text(render_graph_html(graph), encoding="utf-8")
    return graph, out


@pytest.fixture(scope="module")
def page(built):
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        p = browser.new_page(viewport={"width": 1400, "height": 900})
        p.errors, p.requests = [], []
        p.on("console", lambda m: p.errors.append(m.text) if m.type == "error" else None)
        p.on("pageerror", lambda e: p.errors.append(str(e)))
        p.on("request", lambda r: p.requests.append(r.url))
        p.goto(built[1].as_uri())
        yield p
        browser.close()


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
    graph, _ = built
    nodes = {n["id"]: n for n in graph["nodes"]}
    ids = list(nodes)
    pairs = {(ids[a], ids[b], t) for a, b, t in graph["edges"]}
    assert ("notes/a.md", "notes/b.md", "explicit") in pairs
    assert ("notes/a.md", "ghost:missing.md", "explicit") in pairs
    assert any(t in ("lexical", "semantic") and {a.split("#")[0], b.split("#")[0]} == {"notes/a.md", "notes/b.md"} for a, b, t in pairs)
    assert nodes["public"]["stale"] is True


def test_local_only_text_is_withheld(built):
    graph, out = built
    assert SECRET not in out.read_text(encoding="utf-8")
    index = [n["id"] for n in graph["nodes"]].index("private")
    assert not [e for e in graph["edges"] if index in e[:2] and e[2] != "explicit"]


def test_loads_offline_with_matching_counts(page, built):
    graph, _ = built
    assert page.evaluate("memoraGraph.counts()") == {
        "nodes": len(graph["nodes"]), "edges": len(graph["edges"])}
    assert page.errors == []
    assert page.requests and all(u.startswith("file://") for u in page.requests)


def test_toggles_change_what_is_visible(page):
    before = page.evaluate("memoraGraph.visible()")
    page.click("#explicit")
    assert page.evaluate("memoraGraph.visible()")["edges"] < before["edges"]
    page.click("#explicit")
    page.click("#ghosts")
    assert page.evaluate("memoraGraph.visible()")["nodes"] == before["nodes"] - 1
    page.click("#ghosts")
    page.click("#orphans")
    assert 0 < page.evaluate("memoraGraph.visible()")["nodes"] < before["nodes"]
    page.click("#orphans")
    page.click("#three")
    page.click("#three")
    assert page.evaluate("memoraGraph.visible()") == before


def test_search_and_click_shows_note_as_plain_text(page, built):
    page.keyboard.press("Control+k")
    page.keyboard.type("quokka")
    assert page.inner_text("#matches") == "1 found"
    page.keyboard.press("Escape")
    node_id = next(n["id"] for n in built[0]["nodes"] if n["title"] == "Payload")
    pos = page.evaluate("id => memoraGraph.screen(id)", node_id)
    page.mouse.click(pos["x"], pos["y"])
    assert page.locator("#panel").is_visible()
    # Another node may overlap; follow the neighbour list to the payload note.
    if page.inner_text("#ptitle") != "Payload":
        page.locator("#plinks li", has_text="Payload").click()
    assert PAYLOAD in page.inner_text("#ptext")
    assert page.evaluate("window.__pwned") is None
    assert page.errors == []
