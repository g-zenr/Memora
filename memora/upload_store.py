"""On-disk store for saved uploads and short-lived preview tokens.

Layout: ``uploads/<id>/section-NNNN.md`` (one Markdown file per section)
plus ``uploads/<id>/metadata.json``. Ids are server-generated UUID hex;
the client file name is stored only as display text in the metadata.
"""
from __future__ import annotations

import json
import re
import secrets
import shutil
import threading
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

from memora.upload_extract import Section, UploadError, extract_document

__all__ = ["UploadStore"]

_ID_RE = re.compile(r"[0-9a-f]{32}")
_SHA_RE = re.compile(r"[0-9a-f]{64}")
_PREVIEW_TTL_SECONDS = 600
_PREVIEW_LINE_LIMIT = 10
_PREVIEW_LINE_CHARS = 300
MAX_PREVIEW_RECORDS = 20
MAX_PREVIEW_SECTION_CHARS = 20 * 1024 * 1024


@dataclass
class _PreviewRecord:
    filename: str
    extension: str
    size: int
    sha256: str
    sections: tuple[Section, ...]
    preview_lines: list[str]
    expires_at: float


def _first_lines(text: str) -> list[str]:
    lines: list[str] = []
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        lines.append(stripped[:_PREVIEW_LINE_CHARS])
        if len(lines) >= _PREVIEW_LINE_LIMIT:
            break
    return lines


def _record_chars(record: _PreviewRecord) -> int:
    """Characters retained for one preview (section headings + bodies)."""
    return sum(len(s.heading or "") + len(s.text) for s in record.sections)


def _saved_payload(metadata: dict, *, duplicate: bool) -> dict:
    return {
        "id": metadata["id"],
        "filename": metadata["filename"],
        "size": metadata["size"],
        "sha256": metadata["sha256"],
        "section_count": metadata["section_count"],
        "created_at": metadata["created_at"],
        "duplicate": duplicate,
    }


class UploadStore:
    """Preview tokens (in memory, 10-minute single-use) and saved uploads."""

    def __init__(self, uploads_dir: Path, *, clock: Callable[[], float] = time.monotonic,
                 preview_ttl_seconds: int = _PREVIEW_TTL_SECONDS) -> None:
        self.uploads_dir = Path(uploads_dir).resolve()
        self._clock = clock
        self._ttl = preview_ttl_seconds
        self._previews: dict[str, _PreviewRecord] = {}
        self._lock = threading.RLock()

    # -- preview -----------------------------------------------------------

    def _prune_expired(self, now: float) -> None:
        expired = [t for t, r in self._previews.items() if r.expires_at <= now]
        for token in expired:
            del self._previews[token]

    def _enforce_preview_limits(self) -> None:
        """Bound retained previews; evict oldest first (caller holds the lock).

        A single record is always kept even if it alone exceeds the
        character cap: it is already bounded by the per-file and
        extracted-text limits, and evicting it would make a legitimate
        preview unusable.
        """
        total_chars = sum(_record_chars(r) for r in self._previews.values())
        while len(self._previews) > 1 and (
                len(self._previews) > MAX_PREVIEW_RECORDS
                or total_chars > MAX_PREVIEW_SECTION_CHARS):
            oldest_token = next(iter(self._previews))
            total_chars -= _record_chars(self._previews.pop(oldest_token))

    def preview(self, filename: str, data: bytes) -> dict:
        """Extract and section ``data``; nothing is written to disk."""
        doc = extract_document(filename, data)
        preview_lines = _first_lines(doc.text)
        with self._lock:
            now = self._clock()
            self._prune_expired(now)
            duplicate_id = self._find_by_sha256(doc.sha256)
            token = secrets.token_urlsafe(32)
            while token in self._previews:
                token = secrets.token_urlsafe(32)
            self._previews[token] = _PreviewRecord(
                filename=doc.filename,
                extension=doc.extension,
                size=doc.size,
                sha256=doc.sha256,
                sections=doc.sections,
                preview_lines=preview_lines,
                expires_at=now + self._ttl,
            )
            self._enforce_preview_limits()
        return {
            "token": token,
            "filename": doc.filename,
            "size": doc.size,
            "sha256": doc.sha256,
            "section_count": len(doc.sections),
            "duplicate": duplicate_id is not None,
            "duplicate_id": duplicate_id,
            "preview_lines": preview_lines,
        }

    # -- save --------------------------------------------------------------

    def save(self, token: str) -> dict:
        """Consume a preview token and write the upload (unless a duplicate)."""
        with self._lock:
            self._prune_expired(self._clock())
            record = self._previews.pop(token, None)
            if record is None:
                raise UploadError(
                    "preview token not found, expired, or already used", 404)
            duplicate = self._metadata_by_sha256(record.sha256)
            if duplicate is not None:
                return _saved_payload(duplicate, duplicate=True)
            upload_id = uuid.uuid4().hex
            while (self.uploads_dir / upload_id).exists():
                upload_id = uuid.uuid4().hex
            metadata = self._write_upload(upload_id, record)
            return _saved_payload(metadata, duplicate=False)

    def _write_upload(self, upload_id: str, record: _PreviewRecord) -> dict:
        self.uploads_dir.mkdir(parents=True, exist_ok=True)
        # Stage beside the uploads folder so a half-written upload is never
        # scanned as notes, then rename into place atomically.
        staging = self.uploads_dir.parent / f".upload-staging-{upload_id}"
        try:
            staging.mkdir(parents=True)
            multi = len(record.sections) > 1
            for index, section in enumerate(record.sections, 1):
                if section.heading:
                    title = section.heading
                else:
                    stem = Path(record.filename).stem or "upload"
                    title = f"{stem} (part {index})" if multi else stem
                body = section.text.strip()
                content = f"# {title}\n\n{body}\n" if body else f"# {title}\n"
                (staging / f"section-{index:04d}.md").write_text(
                    content, encoding="utf-8", newline="\n")
            created_at = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
            metadata = {
                "id": upload_id,
                "filename": record.filename,
                "size": record.size,
                "sha256": record.sha256,
                "created_at": created_at,
                "section_count": len(record.sections),
                "extension": record.extension,
            }
            (staging / "metadata.json").write_text(
                json.dumps(metadata, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
                encoding="utf-8", newline="\n")
            staging.rename(self.uploads_dir / upload_id)
        except OSError as exc:
            shutil.rmtree(staging, ignore_errors=True)
            raise UploadError("could not save upload", 500) from exc
        return metadata

    # -- list / delete -------------------------------------------------------

    def _read_metadata(self, upload_dir: Path) -> dict | None:
        if upload_dir.is_symlink() or not upload_dir.is_dir():
            return None
        if _ID_RE.fullmatch(upload_dir.name) is None:
            return None
        meta_path = upload_dir / "metadata.json"
        if meta_path.is_symlink() or not meta_path.is_file():
            return None
        try:
            metadata = json.loads(meta_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        if not isinstance(metadata, dict):
            return None
        if metadata.get("id") != upload_dir.name:
            return None
        if not isinstance(metadata.get("filename"), str):
            return None
        if not isinstance(metadata.get("size"), int) or isinstance(metadata.get("size"), bool):
            return None
        sha = metadata.get("sha256")
        if not isinstance(sha, str) or _SHA_RE.fullmatch(sha) is None:
            return None
        if not isinstance(metadata.get("created_at"), str):
            return None
        count = metadata.get("section_count")
        if not isinstance(count, int) or isinstance(count, bool) or count < 0:
            return None
        if not isinstance(metadata.get("extension"), str):
            return None
        return {
            "id": metadata["id"],
            "filename": metadata["filename"],
            "size": metadata["size"],
            "sha256": metadata["sha256"],
            "created_at": metadata["created_at"],
            "section_count": metadata["section_count"],
        }

    def list_uploads(self) -> list[dict]:
        with self._lock:
            if not self.uploads_dir.is_dir():
                return []
            try:
                children = sorted(self.uploads_dir.iterdir(), key=lambda p: p.name)
            except OSError:
                return []
            uploads: list[dict] = []
            for child in children:
                metadata = self._read_metadata(child)
                if metadata is not None:
                    uploads.append(metadata)
            uploads.sort(key=lambda m: (m["created_at"], m["id"]))
            return uploads

    def _find_by_sha256(self, sha256: str) -> str | None:
        metadata = self._metadata_by_sha256(sha256)
        return metadata["id"] if metadata is not None else None

    def _metadata_by_sha256(self, sha256: str) -> dict | None:
        for metadata in self.list_uploads():
            if metadata["sha256"] == sha256:
                return metadata
        return None

    def delete(self, upload_id: str) -> dict:
        with self._lock:
            if not isinstance(upload_id, str) or _ID_RE.fullmatch(upload_id) is None:
                raise UploadError("upload not found", 404)
            target = self.uploads_dir / upload_id
            if target.is_symlink() or not target.is_dir():
                raise UploadError("upload not found", 404)
            try:
                resolved = target.resolve()
                inside = resolved.is_relative_to(self.uploads_dir) and resolved != self.uploads_dir
            except (OSError, RuntimeError, ValueError):
                inside = False
            if not inside:
                raise UploadError("upload not found", 404)
            try:
                shutil.rmtree(resolved)
            except OSError as exc:
                raise UploadError("could not delete upload", 500) from exc
            return {"id": upload_id, "deleted": True}
