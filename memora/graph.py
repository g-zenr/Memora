"""Static "note graph" view of project notes and memories.

Nodes are real data only: markdown sections and stored memories. Edges:
explicit (section hierarchy, references to another .md file, memory links),
lexical (shared rare identifiers), semantic (TF-IDF cosine; NOT neural
embeddings) and weak (lower cosine). Local-only memories contribute no text.
"""
from __future__ import annotations

import json
import math
import re
from collections import Counter, defaultdict
from pathlib import Path

from memora.store import blob_manifest_for_dir, connect

DEFAULT_NOTE_DIRS = ("docs", "spec", "work", "state")
WITHHELD = "[withheld: local-only]"
SEMANTIC_MIN, WEAK_MIN, TOP_K = 0.22, 0.14, 3

_SKIP_DIRS = {".venv", ".runtime", ".git", "node_modules", "__pycache__", "oracle"}
_TOKEN = re.compile(r"[A-Za-z][A-Za-z0-9_\-]{2,}")
_MD_REF = re.compile(r"[A-Za-z0-9_\-]+\.md\b")
_HEADING = re.compile(r"^(#{1,3})\s+(.*\S)\s*$")
_STOP = frozenset(
    "the and for with that this from are not only but all any can has have its into "
    "one two use used per via when then than must may will each more other their them "
    "what which who how why was were been being does done also own run runs test tests "
    "file files after before over under without there here such should".split())


def _tokens(text: str) -> list[str]:
    return [t for t in (m.lower().strip("-_") for m in _TOKEN.findall(text))
            if len(t) > 2 and t not in _STOP]


def split_sections(text: str) -> list[tuple[str | None, str]]:
    """(heading, body) pairs; heading None is the file preamble."""
    out: list[tuple[str | None, list[str]]] = [(None, [])]
    fenced = False
    for line in text.splitlines():
        if line.lstrip().startswith("```"):
            fenced = not fenced
        m = None if fenced else _HEADING.match(line)
        if m and len(m.group(1)) > 1:
            out.append((m.group(2), []))
        else:
            out[-1][1].append(line)
    return [(h, "\n".join(b).strip()) for h, b in out]


def _note_files(root: Path, dirs: list[Path] | None) -> list[Path]:
    if dirs:
        found = [p for d in dirs for p in Path(d).rglob("*.md")
                 if not _SKIP_DIRS & set(p.relative_to(d).parts)]
    else:
        found = list(root.glob("*.md"))
        for name in DEFAULT_NOTE_DIRS:
            found += (root / name).rglob("*.md")
    return sorted({p.resolve() for p in found if p.is_file()})


def _existing_md_names(bases: list[Path]) -> set[str]:
    names: set[str] = set()
    for base in bases:
        for p in base.rglob("*.md"):
            if not _SKIP_DIRS & set(p.relative_to(base).parts):
                names.add(p.name.lower())
    return names


def _relative_name(path: Path, root: Path, dirs: list[Path]) -> str:
    """Unique id for a note, including folders outside the project."""
    if path.is_relative_to(root):
        return path.relative_to(root).as_posix()
    for i, d in enumerate(dirs):
        if path.is_relative_to(d):
            return f"{d.name}~{i}/{path.relative_to(d).as_posix()}"
    return path.as_posix()


def _note_nodes(root: Path, files: list[Path], dirs: list[Path]):
    nodes, edges, refs = [], [], []
    first_of_file: dict[str, str] = {}
    for path in files:
        rel = _relative_name(path, root, dirs)
        text = path.read_text(encoding="utf-8", errors="replace")
        sections = split_sections(text)
        h1 = next((l[2:].strip() for l in text.splitlines() if l.startswith("# ")), path.stem)
        group = rel.split("/")[0] if "/" in rel else "root"
        head = rel
        first_of_file.setdefault(path.name.lower(), head)
        for i, (heading, body) in enumerate(sections):
            if heading is not None and len(body) < 20:
                continue
            nid = head if heading is None else f"{rel}#{i}"
            title = h1 if heading is None else heading
            nodes.append({"id": nid, "title": title, "source": rel, "group": group,
                          "text": body, "stale": False, "ghost": False})
            if heading is not None:
                edges.append((head, nid, "explicit"))
            for ref in {r.lower() for r in _MD_REF.findall(body)}:
                if ref != path.name.lower():
                    refs.append((nid, ref))
    return nodes, edges, refs, first_of_file


def _memory_nodes(db_path: Path, root: Path):
    nodes, edges = [], []
    conn = connect(db_path)
    try:
        manifests: dict[str, dict] = {}
        for m in conn.execute("SELECT * FROM memories ORDER BY project,id").fetchall():
            project = m["project"]
            if project not in manifests:
                repo = root / "fixtures" / "dev" / project / "repo"
                manifests[project] = blob_manifest_for_dir(repo) if repo.is_dir() else {}
            stale = False
            for (deps,) in conn.execute(
                    "SELECT dependencies FROM evidence WHERE memory_id=?", (m["id"],)):
                stale |= any(manifests[project].get(d.get("path")) != d.get("blob_sha1")
                             for d in json.loads(deps))
            public = bool(m["may_leave_device"])
            nodes.append({
                "id": m["id"], "title": m["title"] if public else WITHHELD,
                "source": f"memory · {project}", "group": f"memory: {project}",
                "text": f"{m['summary']}\n{m['body']}" if public else "",
                "stale": bool(stale), "ghost": False, "private": not public})
        for l in conn.execute("SELECT source_id,target_id FROM links").fetchall():
            edges.append((l[0], l[1], "explicit"))
    finally:
        conn.close()
    return nodes, edges


def similarity_edges(nodes: list[dict], taken: set[frozenset]) -> list[tuple[str, str, str]]:
    """Lexical, semantic and weak edges, computed from visible text only."""
    docs = {n["id"]: Counter(_tokens(f"{n['title']} {n['text']}"))
            for n in nodes if not n.get("private") and not n["ghost"]}
    df = Counter(t for c in docs.values() for t in c)
    vectors = {}
    for nid, counts in docs.items():
        v = {t: (1 + math.log(f)) * math.log(len(docs) / df[t]) for t, f in counts.items()}
        norm = math.sqrt(sum(x * x for x in v.values())) or 1.0
        vectors[nid] = {t: x / norm for t, x in v.items() if x}
    postings = defaultdict(list)
    for nid, v in vectors.items():
        for t, x in v.items():
            postings[t].append((nid, x))
    cosine, rare = defaultdict(float), Counter()
    for t, plist in postings.items():
        identifier = 2 <= df[t] <= 6 and any(ch in "_-" or ch.isdigit() for ch in t)
        for i, (a, x) in enumerate(plist):
            for b, y in plist[i + 1:]:
                cosine[(a, b)] += x * y
                if identifier:
                    rare[(a, b)] += 1

    edges, degree = [], {k: Counter() for k in ("lexical", "semantic", "weak")}

    def add(a, b, kind):
        if degree[kind][a] >= TOP_K or degree[kind][b] >= TOP_K:
            return
        degree[kind][a] += 1
        degree[kind][b] += 1
        edges.append((a, b, kind))

    for (a, b), shared in sorted(rare.items(), key=lambda kv: (-kv[1], kv[0])):
        if shared >= 2 and frozenset((a, b)) not in taken:
            add(a, b, "lexical")
    for (a, b), score in sorted(cosine.items(), key=lambda kv: (-kv[1], kv[0])):
        if score >= WEAK_MIN and frozenset((a, b)) not in taken:
            add(a, b, "semantic" if score >= SEMANTIC_MIN else "weak")
    return edges


def build_graph(root: Path, db_path: Path | None = None,
                note_dirs: list[Path] | None = None) -> dict:
    root = Path(root).resolve()
    dirs = [Path(d).resolve() for d in note_dirs] if note_dirs else None
    nodes, edges, refs, first_of_file = _note_nodes(root, _note_files(root, dirs), dirs or [])
    if db_path is not None:
        mem_nodes, mem_edges = _memory_nodes(Path(db_path), root)
        nodes += mem_nodes
        edges += mem_edges

    existing = _existing_md_names(dirs or [root])
    ghosts: dict[str, str] = {}
    for source, name in refs:
        if name in first_of_file:
            edges.append((source, first_of_file[name], "explicit"))
        elif name not in existing:
            gid = ghosts.setdefault(name, f"ghost:{name}")
            edges.append((source, gid, "explicit"))
    nodes += [{"id": gid, "title": name, "source": "referenced but missing", "group": "ghost",
               "text": "", "stale": False, "ghost": True} for name, gid in sorted(ghosts.items())]

    known = {n["id"] for n in nodes}
    unique: dict[tuple[frozenset, str], tuple[str, str, str]] = {}
    for a, b, kind in edges:
        if a != b and a in known and b in known:
            unique.setdefault((frozenset((a, b)), kind), (a, b, kind))
    edges = list(unique.values())
    edges += similarity_edges(nodes, {frozenset(e[:2]) for e in edges})

    index = {n["id"]: i for i, n in enumerate(nodes)}
    return {
        "nodes": [{"id": n["id"], "title": n["title"], "source": n["source"],
                   "group": n["group"], "stale": n["stale"], "ghost": n["ghost"],
                   "snippet": n["text"][:600]} for n in nodes],
        "edges": [[index[a], index[b], kind] for a, b, kind in edges],
    }


def render_graph_html(graph: dict) -> str:
    template = Path(__file__).with_name("graph_view.html").read_text(encoding="utf-8")
    # "<" never appears raw inside the script block, so note text cannot close it.
    payload = json.dumps(graph, ensure_ascii=False).replace("<", "\\u003c")
    return template.replace("__GRAPH_DATA__", payload, 1)
