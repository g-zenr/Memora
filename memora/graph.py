"""Note-and-memory graph data for the local graph app.

Nodes are real data only: markdown sections and stored memories. Edges are
``explicit`` (section hierarchy, references to another .md file, memory
links), ``lexical`` (shared rare identifiers), ``semantic`` (TF-IDF cosine;
NOT neural embeddings) and ``weak`` (lower cosine). Local-only memories
contribute no text: they are excluded from similarity and appear only with
the withheld-title marker, never with their real title, summary or body.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import re
import sqlite3
import stat
from collections import Counter, defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal, NamedTuple, TypedDict

from memora.store import blob_manifest_for_dir

__all__ = [
    "DEFAULT_NOTE_DIRS",
    "WITHHELD",
    "EdgeType",
    "GraphNode",
    "GraphPayload",
    "SourceSignature",
    "build_graph",
    "iter_note_files",
    "source_signature",
    "split_sections",
]

DEFAULT_NOTE_DIRS = ("docs", "spec", "work", "state", "uploads")
WITHHELD = "[withheld: local-only]"
SEMANTIC_MIN, WEAK_MIN, TOP_K = 0.22, 0.14, 3

EdgeType = Literal["explicit", "lexical", "semantic", "weak"]


class GraphNode(TypedDict):
    """One node of the ``GET /api/graph`` payload (text truncated to a snippet)."""

    id: str
    title: str
    source: str
    group: str
    snippet: str
    stale: bool
    ghost: bool


class GraphPayload(TypedDict):
    """Body of ``GET /api/graph``. ``version`` is a content hash of nodes+edges."""

    version: str
    nodes: list[GraphNode]
    # Each edge is ``[sourceIndex, targetIndex, type]`` once serialised to JSON.
    edges: list[tuple[int, int, EdgeType]]


# (posix path, mtime_ns, size) per source file; (-1, -1) when a file is absent.
SourceSignature = tuple[tuple[str, int, int], ...]

_SKIP_DIRS = {".venv", ".runtime", ".git", "node_modules", "__pycache__", "oracle"}
# Windows junctions are reparse points, not symlinks: ``Path.is_symlink()``
# returns False for them, so walk pruning must check the attribute too.
_FILE_ATTRIBUTE_REPARSE_POINT = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)
_MAX_NOTE_BYTES = 1_000_000
_MAX_NODES = 5000
_MAX_POSTING_DF = 50
_TOKEN = re.compile(r"[A-Za-z][A-Za-z0-9_\-]{2,}")
_MD_SUFFIX = re.compile(r"\.md\b")
_HEADING = re.compile(r"^(#{1,3})\s+(.*\S)\s*$")
_STOP = frozenset(
    "the and for with that this from are not only but all any can has have its into "
    "one two use used per via when then than must may will each more other their them "
    "what which who how why was were been being does done also own run runs test tests "
    "file files after before over under without there here such should".split())


@dataclass
class _Node:
    """Internal node. ``text`` is dropped from the payload in favour of a snippet."""

    id: str
    title: str
    source: str
    group: str
    text: str
    stale: bool = False
    ghost: bool = False
    private: bool = False  # local-only memory: no text, excluded from similarity


class _Edge(NamedTuple):
    source: str
    target: str
    kind: EdgeType


def _md_refs(body: str) -> list[str]:
    """Lowercased ``name.md`` references in ``body`` (linear scan).

    Scanning backwards from each ``.md`` suffix avoids the quadratic
    behaviour of a ``[A-Za-z0-9_-]+\\.md`` regex on giant single tokens.
    """
    refs: list[str] = []
    for m in _MD_SUFFIX.finditer(body):
        start = m.start()
        while start > 0 and (body[start - 1].isascii()
                             and (body[start - 1].isalnum() or body[start - 1] in "_-")):
            start -= 1
        if start < m.start():
            refs.append(body[start:m.end()].lower())
    return refs


def _tokens(text: str) -> list[str]:
    return [t for t in (m.lower().strip("-_") for m in _TOKEN.findall(text))
            if len(t) > 2 and t not in _STOP]


def split_sections(text: str) -> list[tuple[str | None, str]]:
    """Split markdown into ``(heading, body)`` pairs; heading None is the preamble.

    Headings inside fenced code blocks do not start a section.
    """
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


def _is_link_or_reparse(path: Path) -> bool:
    """True for symlinks and for Windows junctions/reparse points."""
    try:
        if path.is_symlink():
            return True
    except OSError:
        return True
    try:
        st = os.lstat(path)
    except OSError:
        return False
    return bool(getattr(st, "st_file_attributes", 0)
                & _FILE_ATTRIBUTE_REPARSE_POINT)


def _md_files_under(base: Path) -> list[Path]:
    """Markdown files under ``base``, pruning skip/link/reparse dirs.

    Containment is per-base: a file or directory whose resolved path
    leaves ``base`` (for example a junction inside ``uploads/`` pointing
    at a skipped folder such as ``oracle/``) is never collected, and
    link/reparse entries themselves are skipped outright.
    """
    try:
        base_resolved = Path(base).resolve()
    except (OSError, RuntimeError, ValueError):
        return []
    found: list[Path] = []
    for dirpath, dirnames, filenames in os.walk(base_resolved,
                                                  onerror=lambda _e: None):
        kept: list[str] = []
        for name in dirnames:
            if name in _SKIP_DIRS:
                continue
            candidate = Path(dirpath) / name
            if _is_link_or_reparse(candidate):
                continue
            try:
                resolved = candidate.resolve()
            except (OSError, RuntimeError, ValueError):
                continue
            if not resolved.is_relative_to(base_resolved):
                continue
            kept.append(name)
        dirnames[:] = kept
        for name in filenames:
            if not name.lower().endswith(".md"):
                continue
            candidate = Path(dirpath) / name
            if _is_link_or_reparse(candidate):
                continue
            if _resolved_under(candidate, [base_resolved]) is None:
                continue
            found.append(candidate)
    return found


def _resolved_under(path: Path, bases: Sequence[Path]) -> Path | None:
    try:
        resolved = path.resolve()
    except (OSError, RuntimeError, ValueError):
        return None
    return resolved if any(resolved.is_relative_to(b) for b in bases) else None


def iter_note_files(root: Path, dirs: Sequence[Path] | None) -> list[Path]:
    """Sorted, de-duplicated markdown files under ``dirs`` (or the default dirs).

    Containment is checked against the specific folder each file was
    found under (its own default dir, or the explicit dir), never merely
    against the project root: a junction inside ``uploads/`` pointing at
    ``oracle/`` resolves under the root but outside ``uploads/`` and is
    therefore excluded.
    """
    root = Path(root).resolve()
    out: set[Path] = set()

    def _add_from(base: Path) -> None:
        base_resolved = base.resolve()
        for p in _md_files_under(base):
            resolved = _resolved_under(p, [base_resolved])
            if resolved is not None and resolved.is_file():
                out.add(resolved)

    if dirs is not None:
        for d in dirs:
            base = Path(d).resolve()
            if base.is_dir():
                _add_from(base)
    else:
        if root.is_dir():
            for p in root.glob("*.md"):
                if _is_link_or_reparse(p):
                    continue
                resolved = _resolved_under(p, [root])
                if resolved is not None and resolved.is_file():
                    out.add(resolved)
        for name in DEFAULT_NOTE_DIRS:
            base = root / name
            # A default folder replaced wholesale by a link/junction is
            # not the folder it claims to be; skip it.
            if base.exists() and _is_link_or_reparse(base):
                continue
            try:
                if not base.resolve().is_relative_to(root):
                    continue
            except (OSError, RuntimeError, ValueError):
                continue
            _add_from(base)
    return sorted(out)


def _existing_md_names(bases: Sequence[Path], uploads: Path) -> set[str]:
    """Names a note link may refer to. Uploaded sections have generated names
    (``section-0001.md``), so they are never link targets."""
    names: set[str] = set()
    for base in bases:
        base = Path(base).resolve()
        if not base.is_dir():
            continue
        for p in _md_files_under(base):
            if _resolved_under(p, [base]) is not None and not p.is_relative_to(uploads):
                names.add(p.name.lower())
    return names


def _relative_name(path: Path, root: Path, dirs: Sequence[Path]) -> str:
    """Unique id for a note, including folders outside the project."""
    if path.is_relative_to(root):
        return path.relative_to(root).as_posix()
    for i, d in enumerate(dirs):
        if path.is_relative_to(d):
            return f"{d.name}~{i}/{path.relative_to(d).as_posix()}"
    return path.as_posix()


def _note_nodes(root: Path, files: Sequence[Path], dirs: Sequence[Path]
                ) -> tuple[list[_Node], list[_Edge], list[tuple[str, str]], dict[str, str]]:
    nodes: list[_Node] = []
    edges: list[_Edge] = []
    refs: list[tuple[str, str]] = []
    first_of_file: dict[str, str] = {}
    for path in files:
        if len(nodes) >= _MAX_NODES:
            break
        rel = _relative_name(path, root, dirs)
        try:
            size = path.stat().st_size
        except OSError:
            continue
        try:
            if size > _MAX_NOTE_BYTES:
                with path.open("rb") as fh:
                    text = fh.read(_MAX_NOTE_BYTES).decode("utf-8", errors="replace")
            else:
                text = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        sections = split_sections(text)
        h1 = next((l[2:].strip() for l in text.splitlines() if l.startswith("# ")), path.stem)
        group = rel.split("/")[0] if "/" in rel else "root"
        head = rel
        if not path.is_relative_to(root / "uploads"):
            first_of_file.setdefault(path.name.lower(), head)
        for i, (heading, body) in enumerate(sections):
            if len(nodes) >= _MAX_NODES:
                break
            if heading is not None and len(body) < 20:
                continue
            nid = head if heading is None else f"{rel}#{i}"
            title = h1 if heading is None else heading
            nodes.append(_Node(nid, title, rel, group, body))
            if heading is not None:
                edges.append(_Edge(head, nid, "explicit"))
            for ref in set(_md_refs(body)):
                if ref != path.name.lower():
                    refs.append((nid, ref))
    return nodes, edges, refs, first_of_file


def _connect_readonly(db_path: Path) -> sqlite3.Connection:
    """Open the memory DB read-only: viewing the graph must not mutate it."""
    conn = sqlite3.connect(f"{db_path.resolve().as_uri()}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    return conn


def _deps_from(raw: Any) -> list[dict[str, Any]]:
    try:
        value = json.loads(raw)
    except Exception:
        return []
    if not isinstance(value, list):
        return []
    return [d for d in value if isinstance(d, dict)]


def _manifest_for(root: Path, project: Any,
                  cache: dict[str, dict[str, str]]) -> dict[str, str]:
    if not isinstance(project, str) or not project:
        return {}
    if project in cache:
        return cache[project]
    manifest: dict[str, str] = {}
    try:
        dev_root = (root / "fixtures" / "dev").resolve()
        repo = (dev_root / project / "repo").resolve()
    except (OSError, RuntimeError, ValueError):
        repo = None
    if repo is not None and repo.is_relative_to(dev_root) and repo.is_dir():
        try:
            manifest = blob_manifest_for_dir(repo)
        except (OSError, RuntimeError, ValueError, sqlite3.Error):
            manifest = {}
    cache[project] = manifest
    return manifest


def _memory_nodes(db_path: Path, root: Path) -> tuple[list[_Node], list[_Edge]]:
    nodes: list[_Node] = []
    edges: list[_Edge] = []
    if not Path(db_path).is_file():
        return nodes, edges
    try:
        conn = _connect_readonly(Path(db_path))
    except sqlite3.Error:
        return nodes, edges
    try:
        try:
            rows = conn.execute("SELECT * FROM memories ORDER BY project,id").fetchall()
        except sqlite3.Error:
            return nodes, edges
        manifests: dict[str, dict[str, str]] = {}
        for m in rows:
            try:
                project = m["project"]
                manifest = _manifest_for(root, project, manifests)
                stale = False
                try:
                    dep_rows = conn.execute(
                        "SELECT dependencies FROM evidence WHERE memory_id=?",
                        (m["id"],)).fetchall()
                except sqlite3.Error:
                    dep_rows = []
                for (deps,) in dep_rows:
                    for d in _deps_from(deps):
                        dep_path = d.get("path")
                        if (not isinstance(dep_path, str)
                                or manifest.get(dep_path) != d.get("blob_sha1")):
                            stale = True
                public = m["may_leave_device"] == 1
                nodes.append(_Node(
                    id=m["id"],
                    title=m["title"] if public else WITHHELD,
                    source=f"memory · {project}",
                    group=f"memory: {project}",
                    text=f"{m['summary']}\n{m['body']}" if public else "",
                    stale=stale,
                    private=not public))
            except (IndexError, KeyError, TypeError, ValueError, OSError, sqlite3.Error):
                continue
        try:
            links = conn.execute("SELECT source_id,target_id FROM links").fetchall()
        except sqlite3.Error:
            links = []
        for link in links:
            try:
                edges.append(_Edge(link[0], link[1], "explicit"))
            except (IndexError, TypeError):
                continue
    finally:
        conn.close()
    return nodes, edges


def _similarity_edges(nodes: Sequence[_Node], taken: set[frozenset]) -> list[_Edge]:
    """Lexical, semantic and weak edges, computed from visible text only."""
    docs = {n.id: Counter(_tokens(f"{n.title} {n.text}"))
            for n in nodes if not n.private and not n.ghost}
    df = Counter(t for c in docs.values() for t in c)
    vectors: dict[str, dict[str, float]] = {}
    for nid, counts in docs.items():
        v = {t: (1 + math.log(f)) * math.log(len(docs) / df[t]) for t, f in counts.items()}
        norm = math.sqrt(sum(x * x for x in v.values())) or 1.0
        vectors[nid] = {t: x / norm for t, x in v.items() if x}
    postings: dict[str, list[tuple[str, float]]] = defaultdict(list)
    for nid, v in vectors.items():
        for t, x in v.items():
            postings[t].append((nid, x))
    cosine: dict[tuple[str, str], float] = defaultdict(float)
    rare: Counter[tuple[str, str]] = Counter()
    for t, plist in postings.items():
        if len(plist) > _MAX_POSTING_DF:
            continue
        identifier = 2 <= df[t] <= 6 and any(ch in "_-" or ch.isdigit() for ch in t)
        for i, (a, x) in enumerate(plist):
            for b, y in plist[i + 1:]:
                cosine[(a, b)] += x * y
                if identifier:
                    rare[(a, b)] += 1

    edges: list[_Edge] = []
    degree: dict[str, Counter[str]] = {k: Counter() for k in ("lexical", "semantic", "weak")}

    def add(a: str, b: str, kind: EdgeType) -> None:
        if degree[kind][a] >= TOP_K or degree[kind][b] >= TOP_K:
            return
        degree[kind][a] += 1
        degree[kind][b] += 1
        edges.append(_Edge(a, b, kind))

    for (a, b), shared in sorted(rare.items(), key=lambda kv: (-kv[1], kv[0])):
        if shared >= 2 and frozenset((a, b)) not in taken:
            add(a, b, "lexical")
    for (a, b), score in sorted(cosine.items(), key=lambda kv: (-kv[1], kv[0])):
        if score >= WEAK_MIN and frozenset((a, b)) not in taken:
            add(a, b, "semantic" if score >= SEMANTIC_MIN else "weak")
    return edges


def _content_version(nodes: list[GraphNode],
                     edges: list[tuple[int, int, EdgeType]]) -> str:
    canonical = json.dumps({"nodes": nodes, "edges": edges}, ensure_ascii=False,
                           sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def build_graph(root: Path, db_path: Path | None = None,
                note_dirs: Sequence[Path] | None = None) -> GraphPayload:
    """Build the graph payload for ``root``; ``version`` hashes nodes and edges."""
    root = Path(root).resolve()
    dirs = ([Path(d).resolve() for d in note_dirs]
            if note_dirs is not None else None)
    nodes, edges, refs, first_of_file = _note_nodes(
        root, iter_note_files(root, dirs), dirs or [])
    if db_path is not None:
        mem_nodes, mem_edges = _memory_nodes(Path(db_path), root)
        nodes += mem_nodes
        edges += mem_edges

    existing = _existing_md_names(dirs if dirs is not None else [root], root / "uploads")
    ghosts: dict[str, str] = {}
    for source, name in refs:
        if name in first_of_file:
            edges.append(_Edge(source, first_of_file[name], "explicit"))
        elif name not in existing:
            gid = ghosts.setdefault(name, f"ghost:{name}")
            edges.append(_Edge(source, gid, "explicit"))
    nodes += [_Node(gid, name, "referenced but missing", "ghost", "", ghost=True)
              for name, gid in sorted(ghosts.items())]

    known = {n.id for n in nodes}
    unique: dict[tuple[frozenset, str], _Edge] = {}
    for edge in edges:
        if edge.source != edge.target and edge.source in known and edge.target in known:
            unique.setdefault((frozenset((edge.source, edge.target)), edge.kind), edge)
    edges = list(unique.values())
    edges += _similarity_edges(nodes, {frozenset((e.source, e.target)) for e in edges})

    index = {n.id: i for i, n in enumerate(nodes)}
    payload_nodes: list[GraphNode] = [
        {"id": n.id, "title": n.title, "source": n.source, "group": n.group,
         "snippet": n.text[:600], "stale": n.stale, "ghost": n.ghost}
        for n in nodes]
    payload_edges: list[tuple[int, int, EdgeType]] = [
        (index[e.source], index[e.target], e.kind) for e in edges]
    return {"version": _content_version(payload_nodes, payload_edges),
            "nodes": payload_nodes, "edges": payload_edges}


def _stat_entry(path: Path) -> tuple[str, int, int]:
    try:
        st = path.stat()
    except OSError:
        return (path.as_posix(), -1, -1)
    return (path.as_posix(), st.st_mtime_ns, st.st_size)


def _fixture_repo_entries(root: Path) -> list[tuple[str, int, int]]:
    """Stat entries for every file in ``fixtures/dev/*/repo`` (skip-pruned)."""
    try:
        dev_root = (root / "fixtures" / "dev").resolve()
    except (OSError, RuntimeError, ValueError):
        return []
    if not dev_root.is_dir():
        return []
    try:
        projects = sorted(dev_root.iterdir())
    except OSError:
        return []
    entries: list[tuple[str, int, int]] = []
    for project_dir in projects:
        try:
            if not project_dir.is_dir():
                continue
            repo = (project_dir / "repo").resolve()
        except (OSError, RuntimeError, ValueError):
            continue
        if not repo.is_relative_to(dev_root) or not repo.is_dir():
            continue
        for dirpath, dirnames, filenames in os.walk(repo, onerror=lambda _e: None):
            dirnames[:] = [d for d in dirnames
                           if d not in _SKIP_DIRS
                           and not _is_link_or_reparse(Path(dirpath, d))]
            for name in filenames:
                resolved = _resolved_under(Path(dirpath) / name, [repo])
                if resolved is not None:
                    entries.append(_stat_entry(resolved))
    return entries


def source_signature(root: Path, db_path: Path | None = None,
                     note_dirs: Sequence[Path] | None = None) -> SourceSignature:
    """Stat fingerprint of every graph source: note files and the database.

    Also fingerprints the existing-markdown-names scan (which decides ghosts)
    and the fixture-repo files behind stale manifests. A missing file
    contributes ``-1`` sizes, so creating or deleting a source is a change.
    Callers rebuild the graph only when this signature changes.
    """
    root = Path(root).resolve()
    dirs = ([Path(d).resolve() for d in note_dirs]
            if note_dirs is not None else None)
    entries = [_stat_entry(p) for p in iter_note_files(root, dirs)]
    if db_path is not None:
        db = Path(db_path).resolve()
        entries += [_stat_entry(db.with_name(db.name + suffix))
                    for suffix in ("", "-wal", "-shm", "-journal")]
    existing_bases = dirs if dirs is not None else [root]
    entries += [(f"existing-md:{name}", 0, 0)
                for name in sorted(_existing_md_names(existing_bases, Path(root).resolve() / "uploads"))]
    entries += _fixture_repo_entries(root)
    return tuple(sorted(entries))
