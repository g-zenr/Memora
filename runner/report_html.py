"""Static local HTML report (no server, no external assets).

Data: memories from the SQLite store (state/project/may_leave_device),
recall results per run, pass/fail per fixture/arm/mode from run manifests.
Privacy rules:
- local-only memories (may_leave_device=false): metadata only, ALL text
  withheld (title/summary/body/source_ref never rendered);
- all rendered memory content is HTML-escaped;
- fake/mock results are labelled NOT EVIDENCE everywhere they appear;
- hidden tests and known-good patches are never read here.
"""
from __future__ import annotations

import hashlib
import html
import json
from collections import Counter
from pathlib import Path

from memora.store import connect

WARNING = "OFFLINE FAKE/MOCK RESULTS — NOT EVIDENCE OF MODEL PERFORMANCE"


def _load_runs(runs_dir: Path) -> list[dict]:
    runs_dir = Path(runs_dir)
    out = []
    if runs_dir.is_dir():
        for d in sorted(runs_dir.iterdir()):
            p = d / "manifest.json"
            if p.is_file():
                try:
                    out.append(json.loads(p.read_text(encoding="utf-8")))
                except Exception:
                    continue
    return sorted(out, key=lambda m: m.get("started_at_unix", 0))


def collect(db_path: Path, runs_dir: Path) -> dict:
    conn = connect(db_path)
    try:
        memories = [dict(r) for r in conn.execute(
            "SELECT id,project,kind,state,title,summary,body,content_hash,"
            "source_ref,may_leave_device FROM memories ORDER BY project,id")]
    finally:
        conn.close()
    for m in memories:
        m["may_leave_device"] = bool(m["may_leave_device"])
    runs = _load_runs(runs_dir)
    agg = Counter()
    for r in runs:
        if "passed" in r:
            agg[(r.get("fixture_id", "?"), r.get("arm", "?"), r.get("mode", "?"),
                 bool(r["passed"]))] += 1
    return {"memories": memories, "runs": runs, "aggregate": agg}


def _esc(s) -> str:
    return html.escape(str(s if s is not None else ""), quote=True)


def render_html(data: dict) -> str:
    memories, runs = data["memories"], data["runs"]
    projects = sorted({m["project"] for m in memories})
    states = sorted({m["state"] for m in memories})

    mem_rows = []
    for m in memories:
        outbound = bool(m["may_leave_device"])
        if outbound:
            title, summary, body, source = m["title"], m["summary"], m["body"], m["source_ref"]
            search_text = f"{m['id']} {m['title']} {m['summary']}".lower()
        else:  # local-only: withhold ALL text, metadata only
            title = summary = body = source = "[withheld: local-only]"
            search_text = m["id"].lower()
        mem_rows.append(
            f'<tr class="memory-row" data-project="{_esc(m["project"])}" '
            f'data-state="{_esc(m["state"])}" '
            f'data-outbound="{"true" if outbound else "false"}" '
            f'data-text="{_esc(search_text)}">'
            f"<td>{_esc(m['id'])}</td><td>{_esc(m['project'])}</td>"
            f"<td>{_esc(m['state'])}</td><td>{_esc(m['kind'])}</td>"
            f"<td>{'true' if outbound else 'false'}</td>"
            f"<td><strong>{_esc(title)}</strong><br>{_esc(summary)}<br>"
            f"<span class='body'>{_esc(body)}</span><br>"
            f"<code>{_esc(source)}</code></td></tr>")

    run_rows = []
    for r in runs:
        mode = str(r.get("mode", "?")).upper()
        recall = r.get("recall") or {}
        ids = ", ".join(recall.get("ids") or [])
        passed = r.get("passed")
        verdict = "?" if passed is None else ("PASS" if passed else "FAIL")
        label = ("NOT EVIDENCE" if mode in ("FAKE", "MOCK")
                 else "NOT RUN — DENIED BY POLICY" if mode == "LIVE" else "UNLABELLED")
        run_rows.append(
            f"<tr><td>{_esc(r.get('run_id',''))}</td><td>{_esc(r.get('fixture_id',''))}</td>"
            f"<td>{_esc(r.get('arm',''))}</td><td>{_esc(mode)} — {label}</td>"
            f"<td>{_esc(recall.get('recall_calls',''))}</td><td>{_esc(ids)}</td>"
            f"<td>{_esc(recall.get('empty_recall',''))}</td><td>{verdict}</td></tr>")

    agg_rows = []
    keys = sorted({(k[0], k[1], k[2]) for k in data["aggregate"]})
    for fid, arm, mode in keys:
        p = data["aggregate"].get((fid, arm, mode, True), 0)
        f = data["aggregate"].get((fid, arm, mode, False), 0)
        agg_rows.append(
            f"<tr><td>{_esc(fid)}</td><td>{_esc(arm)}</td>"
            f"<td>{_esc(str(mode).upper())} — NOT EVIDENCE</td>"
            f"<td>{p + f}</td><td>{p}</td><td>{f}</td></tr>")

    return f"""<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<title>MEMORA offline report</title>
<style>
body{{font-family:system-ui,sans-serif;margin:2rem;color:#111}}
.warning{{background:#7a1f1f;color:#fff;padding:.8rem 1rem;font-weight:700}}
table{{border-collapse:collapse;margin:1rem 0}}td,th{{border:1px solid #999;padding:.3rem .6rem;vertical-align:top}}
.controls label{{margin-right:1rem}}
</style></head><body>
<h1>MEMORA V0.3 offline report</h1>
<p class="warning" id="mock-warning">⚠ {WARNING}: every FAKE/MOCK result below is a deterministic test double and must not be cited as evidence of model performance.</p>
<p>Memories: <span id="memory-count">{len(memories)}</span> ·
Projects: {len(projects)} · Runs recorded: <span id="run-count">{len(runs)}</span></p>
<h2>Memories</h2>
<div class="controls">
<label>Text <input id="f-text" type="text"></label>
<label>Project <select id="f-project"><option value="">all</option>{''.join(f'<option value="{_esc(p)}">{_esc(p)}</option>' for p in projects)}</select></label>
<label>State <select id="f-state"><option value="">all</option>{''.join(f'<option value="{_esc(s)}">{_esc(s)}</option>' for s in states)}</select></label>
<label>Outbound <select id="f-outbound"><option value="">all</option><option value="true">true</option><option value="false">false</option></select></label>
<span id="visible-count"></span>
</div>
<table id="memories"><thead><tr><th>id</th><th>project</th><th>state</th><th>kind</th><th>may_leave_device</th><th>content</th></tr></thead>
<tbody>{''.join(mem_rows)}</tbody></table>
<h2>Pass/fail per fixture × arm × mode (fake/mock: NOT EVIDENCE)</h2>
<table id="aggregate"><thead><tr><th>fixture</th><th>arm</th><th>mode</th><th>runs</th><th>pass</th><th>fail</th></tr></thead>
<tbody>{''.join(agg_rows)}</tbody></table>
<h2>Recall results per run (fake/mock: NOT EVIDENCE)</h2>
<table id="runs"><thead><tr><th>run</th><th>fixture</th><th>arm</th><th>mode</th><th>recall calls</th><th>recalled ids</th><th>empty</th><th>result</th></tr></thead>
<tbody>{''.join(run_rows)}</tbody></table>
<script>
function applyFilters() {{
  const t = document.getElementById('f-text').value.toLowerCase();
  const p = document.getElementById('f-project').value;
  const s = document.getElementById('f-state').value;
  const o = document.getElementById('f-outbound').value;
  let visible = 0;
  document.querySelectorAll('.memory-row').forEach(function(row) {{
    const ok = (!t || row.dataset.text.includes(t)) && (!p || row.dataset.project === p)
      && (!s || row.dataset.state === s) && (!o || row.dataset.outbound === o);
    row.style.display = ok ? '' : 'none';
    if (ok) visible++;
  }});
  document.getElementById('visible-count').textContent = visible + ' visible';
}}
['f-text','f-project','f-state','f-outbound'].forEach(function(id) {{
  document.getElementById(id).addEventListener('input', applyFilters);
  document.getElementById(id).addEventListener('change', applyFilters);
}});
applyFilters();
</script>
</body></html>
"""


def generate_report(root: Path, db_path: Path | None = None,
                    runs_dir: Path | None = None, out: Path | None = None) -> dict:
    root = Path(root)
    db_path = Path(db_path) if db_path else root / ".runtime" / "memory.db"
    runs_dir = Path(runs_dir) if runs_dir else root / ".runtime" / "runs"
    out = Path(out) if out else root / ".runtime" / "report.html"
    if not db_path.is_file() and db_path == root / ".runtime" / "memory.db":
        from runner.engine import ensure_db
        ensure_db(root, db_path)
    data = collect(db_path, runs_dir)
    page = render_html(data)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(page, encoding="utf-8")
    return {"out": str(out), "sha256": hashlib.sha256(page.encode()).hexdigest(),
            "memories": len(data["memories"]), "runs": len(data["runs"]),
            "projects": sorted({m["project"] for m in data["memories"]})}
