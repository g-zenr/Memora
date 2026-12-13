"""Full-text search over note files (not the truncated graph snippets)."""
from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

from memora.graph import iter_note_files, split_sections

__all__ = ["MAX_SEARCH_FILE_BYTES", "MAX_SEARCH_RESULTS", "search_notes"]

# Same per-file bound the graph uses (``memora.graph._MAX_NOTE_BYTES``):
# only the first megabyte of a note is materialised per search, however
# large the file on disk is. Results are capped so a term matching
# thousands of sections cannot build an unbounded response.
MAX_SEARCH_FILE_BYTES = 1_000_000
MAX_SEARCH_RESULTS = 500


def _source_name(path: Path, root: Path, dirs: Sequence[Path]) -> str:
    """Graph-style source name for ``path`` (kept in sync with graph.py)."""
    if path.is_relative_to(root):
        return path.relative_to(root).as_posix()
    for i, d in enumerate(dirs):
        if path.is_relative_to(d):
            return f"{d.name}~{i}/{path.relative_to(d).as_posix()}"
    return path.as_posix()


def _excerpt(text: str, index: int, needle_len: int) -> str:
    start = max(0, index - 80)
    end = min(len(text), index + needle_len + 160)
    snippet = " ".join(text[start:end].split())
    prefix = "..." if start > 0 else ""
    suffix = "..." if end < len(text) else ""
    return f"{prefix}{snippet}{suffix}"


def search_notes(root: Path, query: str,
                 note_dirs: Sequence[Path] | None = None) -> list[dict]:
    """Case-insensitive phrase search over the full text of every note section.

    ``note_dirs=None`` searches the default folders (see
    ``memora.graph.DEFAULT_NOTE_DIRS``, which includes ``uploads``); an
    explicit sequence searches only those folders. Each result mirrors the
    graph node for that section: ``id`` is the source path (plus ``#i``
    for a ``##``/``###`` section), ``excerpt`` is whitespace-collapsed
    context around the first match, ``match_count`` counts all
    (non-overlapping) occurrences in that section. Per-file reads are
    bounded to the first ``MAX_SEARCH_FILE_BYTES`` bytes (the graph's
    bound) and at most ``MAX_SEARCH_RESULTS`` results are returned.
    """
    needle = query.strip()
    if not needle:
        return []
    root = Path(root).resolve()
    dirs = [Path(d).resolve() for d in note_dirs] if note_dirs is not None else None
    lowered = needle.lower()
    results: list[dict] = []
    for path in iter_note_files(root, dirs):
        try:
            with path.open("rb") as fh:
                text = fh.read(MAX_SEARCH_FILE_BYTES).decode(
                    "utf-8", errors="replace")
        except OSError:
            continue
        source = _source_name(path, root, dirs or [])
        h1 = next((line[2:].strip() for line in text.splitlines()
                   if line.startswith("# ")), path.stem)
        for i, (heading, body) in enumerate(split_sections(text)):
            if heading is not None and len(body) < 20:
                continue  # same skip rule as the graph nodes
            searchable = f"{heading}\n{body}" if heading else body
            haystack = searchable.lower()
            match_count = haystack.count(lowered)
            if not match_count:
                continue
            results.append({
                "id": source if heading is None else f"{source}#{i}",
                "title": heading if heading else h1,
                "source": source,
                "excerpt": _excerpt(searchable, haystack.find(lowered), len(needle)),
                "match_count": match_count,
            })
            if len(results) >= MAX_SEARCH_RESULTS:
                return results
    return results
