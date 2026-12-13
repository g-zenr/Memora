"""Playwright (Chromium-only) tests for the static HTML report.

Covers: loads with no console errors, counts match source data, filters
work, fake/mock warning visible, HTML/script memory renders as plain
text, local-only canary absent, no network request leaves the machine.
No mandatory skip: missing Playwright/Chromium fails loudly.
"""
import json
import os
from collections import Counter
from pathlib import Path

import pytest
from playwright.sync_api import sync_playwright

from memora.store import connect
from runner.report_html import generate_report

ROOT = Path(__file__).resolve().parents[2]
# Project-local browser cache (see docs/RUNBOOK.md install commands).
os.environ.setdefault("PLAYWRIGHT_BROWSERS_PATH", str(ROOT / ".runtime" / "ms-playwright"))


@pytest.fixture(scope="module")
def browser():
    with sync_playwright() as pw:
        b = pw.chromium.launch()
        yield b
        b.close()


@pytest.fixture(scope="module")
def report_page(browser, root):
    info = generate_report(root)  # .runtime/report.html from real DB + runs
    page = browser.new_page()
    errors, requests = [], []
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("request", lambda r: requests.append(r.url))
    page.goto(Path(info["out"]).as_uri())
    page._memora_errors = errors      # attached for assertions below
    page._memora_requests = requests
    yield page
    page.close()


def _db_counts(root):
    conn = connect(root / ".runtime" / "memory.db")
    try:
        total = conn.execute("SELECT COUNT(*) FROM memories").fetchone()[0]
        verified = conn.execute(
            "SELECT COUNT(*) FROM memories WHERE state='verified'").fetchone()[0]
        local_only = conn.execute(
            "SELECT COUNT(*) FROM memories WHERE may_leave_device=0").fetchone()[0]
    finally:
        conn.close()
    return total, verified, local_only


def test_report_loads_no_console_errors_and_no_network(report_page):
    assert report_page._memora_errors == []
    # every request must be the local file itself (no http/https/CDN)
    assert report_page._memora_requests
    assert all(u.startswith("file://") for u in report_page._memora_requests)


def test_report_counts_match_source_data(report_page, root):
    total, _, _ = _db_counts(root)
    assert report_page.locator("#memory-count").inner_text().strip() == str(total)
    assert report_page.locator(".memory-row").count() == total
    # run count matches manifests on disk
    manifests = list((root / ".runtime" / "runs").glob("*/manifest.json"))
    assert report_page.locator("#run-count").inner_text().strip() == str(len(manifests))
    # aggregate table matches independent recount from manifests
    agg = Counter()
    for p in manifests:
        m = json.loads(p.read_text())
        if "passed" in m:
            agg[(m["fixture_id"], m["arm"], m["mode"])] += 1
            agg[(m["fixture_id"], m["arm"], m["mode"], "pass" if m["passed"] else "fail")] += 1
    rows = report_page.locator("#aggregate tbody tr")
    seen = {}
    for i in range(rows.count()):
        cells = [rows.nth(i).locator("td").nth(j).inner_text().strip() for j in range(6)]
        seen[(cells[0], cells[1], cells[2])] = (int(cells[3]), int(cells[4]), int(cells[5]))
    for (fid, arm, mode), n in [(k, v) for k, v in agg.items() if len(k) == 3]:
        key = (fid, arm, mode.upper() + " — NOT EVIDENCE")
        assert key in seen, key
        assert seen[key][0] == n
        assert seen[key][1] == agg.get((fid, arm, mode, "pass"), 0)
        assert seen[key][2] == agg.get((fid, arm, mode, "fail"), 0)


def test_report_locals_only_canary_absent_and_warning_visible(report_page):
    content = report_page.content()
    assert "LOCAL_ONLY_CANARY_9f3" not in content
    warning = report_page.locator("#mock-warning").inner_text()
    assert "NOT EVIDENCE OF MODEL PERFORMANCE" in warning
    # local-only row exists as metadata with text withheld
    row = report_page.locator(".memory-row[data-outbound='false']").first
    assert "mem-help-003" in row.inner_text()
    assert "[withheld: local-only]" in row.inner_text()


def test_report_filters_work(report_page, root):
    _, verified, local_only = _db_counts(root)
    total, _, _ = _db_counts(root)
    report_page.select_option("#f-state", "verified")
    visible = report_page.locator(".memory-row:visible").count()
    assert visible == verified
    report_page.select_option("#f-state", "")
    report_page.select_option("#f-outbound", "false")
    assert report_page.locator(".memory-row:visible").count() == local_only
    report_page.select_option("#f-outbound", "")
    report_page.fill("#f-text", "zzz-no-such-memory-zzz")
    assert report_page.locator(".memory-row:visible").count() == 0
    report_page.fill("#f-text", "")
    assert report_page.locator(".memory-row:visible").count() == total


def test_report_html_memory_shown_as_plain_text(browser, tmp_path):
    from memora.store import import_seeds
    payload = "<script>window.__pwned=1</script><img src=x onerror=\"window.__pwned=2\">"
    doc = {"schema_version": 1, "project": "xss-proj", "links": [], "memories": [{
        "id": "mem-xss-001", "kind": "note", "state": "verified",
        "title": "<b>bold title</b>", "summary": "s",
        "body": f"evil payload: {payload}",
        "source_ref": "synthetic://xss/1", "may_leave_device": True,
        "evidence": [{"artifact_hash": "a" * 64, "source_commit": "synthetic-x",
                      "dependencies": []}]}]}
    db = tmp_path / "xss.db"
    conn = connect(db)
    import_seeds(conn, doc)
    conn.close()
    out = tmp_path / "xss.html"
    generate_report(ROOT, db_path=db, runs_dir=tmp_path / "no-runs", out=out)
    page = browser.new_page()
    try:
        page.goto(out.as_uri())
        # payload did not execute and is not a live element
        assert page.evaluate("window.__pwned") is None
        assert page.locator("script").count() == 1  # only the filter script
        row_text = page.locator(".memory-row").first.inner_text()
        assert payload in row_text  # visible as literal plain text
        assert "<b>bold title</b>" in row_text
    finally:
        page.close()


def test_report_screenshot_saved(report_page, root):
    shot = root / ".runtime" / "report-screenshot.png"
    report_page.screenshot(path=str(shot), full_page=True)
    assert shot.is_file() and shot.stat().st_size > 10000
