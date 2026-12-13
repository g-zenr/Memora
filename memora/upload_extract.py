"""Extract text and sections from an uploaded file (``.txt/.md/.pdf/.docx``).

The client file name is display text only: it is sanitised here and never
used to build a path. PDF text comes from ``pypdf``; DOCX text from the
standard library (``zipfile`` + XML, DTDs refused); text/Markdown is
decoded as strict UTF-8. There is no OCR.
"""
from __future__ import annotations

import io
import re
import zipfile
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from xml.parsers import expat

__all__ = [
    "MAX_DOCX_UNCOMPRESSED_BYTES",
    "MAX_EXTRACTED_CHARS",
    "MAX_FILE_BYTES",
    "MAX_PDF_PAGES",
    "MAX_SECTIONS",
    "SECTION_TARGET_CHARS",
    "SUPPORTED_EXTENSIONS",
    "ExtractedDocument",
    "Section",
    "UploadError",
    "extract_document",
    "sanitise_display_name",
    "section_text",
]

MAX_FILE_BYTES = 20 * 1024 * 1024
MAX_PDF_PAGES = 500
MAX_DOCX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024
MAX_EXTRACTED_CHARS = 20 * 1024 * 1024
_MAX_DOCX_DEPTH = 512
_MAX_DOCX_ELEMENTS = 2_000_000
MAX_SECTIONS = 500
SECTION_TARGET_CHARS = 2000
SUPPORTED_EXTENSIONS = frozenset({".txt", ".md", ".pdf", ".docx"})

_HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*#*\s*$")
_W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"


class UploadError(ValueError):
    """A rejected upload. ``status`` is the HTTP status for the API layer."""

    def __init__(self, message: str, status: int = 422) -> None:
        super().__init__(message)
        self.message = message
        self.status = status


class _SectionLimitExceeded(Exception):
    """Internal: sectioning produced more than the caller's allowance."""


@dataclass(frozen=True)
class Section:
    """One section: ``heading`` (None when unheaded) and body ``text``."""

    heading: str | None
    text: str


@dataclass(frozen=True)
class ExtractedDocument:
    filename: str  # sanitised display name, never a path
    extension: str
    size: int
    sha256: str
    text: str
    sections: tuple[Section, ...]


def sanitise_display_name(name: str) -> str:
    """Reduce a client file name to safe display text (basename only)."""
    base = str(name).replace("\\", "/").rsplit("/", 1)[-1]
    base = "".join(ch for ch in base if 32 <= ord(ch) != 127).strip()
    if base in ("", ".", ".."):
        return "upload"
    if len(base) > 255:
        dot = base.rfind(".")
        if dot > 0 and len(base) - dot <= 11:
            base = base[:255 - (len(base) - dot)] + base[dot:]
        else:
            base = base[:255]
    return base


def _extension_of(display_name: str) -> str:
    dot = display_name.rfind(".")
    return display_name[dot:].lower() if dot > 0 else ""


def _hard_split(text: str, max_pieces: int | None = None) -> list[str]:
    """Split ``text`` into ~2,000-char pieces with a single advancing offset.

    Each piece is sliced from the original string once, so the total work
    is linear in the input length (the previous ``rest = rest[cut:]``
    loop recopied the whole remaining suffix on every iteration).
    """
    pieces: list[str] = []
    stripped = text.strip()
    length = len(stripped)
    start = 0
    while length - start > SECTION_TARGET_CHARS:
        window_end = start + SECTION_TARGET_CHARS
        window = stripped[start:window_end]
        cut_rel = max(window.rfind(" "), window.rfind("\n"))
        cut = (start + cut_rel if cut_rel >= SECTION_TARGET_CHARS // 2
               else window_end)
        piece = stripped[start:cut].strip()
        if piece:
            pieces.append(piece)
            if max_pieces is not None and len(pieces) > max_pieces:
                raise _SectionLimitExceeded
        start = cut
        while start < length and stripped[start].isspace():
            start += 1
    if start < length:
        piece = stripped[start:].strip()
        if piece:
            pieces.append(piece)
            if max_pieces is not None and len(pieces) > max_pieces:
                raise _SectionLimitExceeded
    return pieces


def _chunk_paragraphs(body: str, max_chunks: int | None = None) -> list[str]:
    """Greedy ~2,000-char chunks split on paragraph (blank-line) breaks."""
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", body) if p.strip()]
    chunks: list[str] = []

    def _push(chunk: str) -> None:
        chunks.append(chunk)
        if max_chunks is not None and len(chunks) > max_chunks:
            raise _SectionLimitExceeded

    current = ""
    for paragraph in paragraphs:
        if len(paragraph) > SECTION_TARGET_CHARS:
            if current:
                _push(current)
                current = ""
            remaining = (None if max_chunks is None
                         else max_chunks - len(chunks))
            chunks.extend(_hard_split(paragraph, remaining))
            continue
        candidate = f"{current}\n\n{paragraph}" if current else paragraph
        if len(candidate) <= SECTION_TARGET_CHARS or not current:
            current = candidate
        else:
            _push(current)
            current = paragraph
    if current:
        _push(current)
    return chunks


def section_text(text: str, max_sections: int | None = None) -> list[Section]:
    """Split extracted text into sections.

    Splits on Markdown headings (``#``..``######``); headings inside fenced
    code blocks do not split. A section body longer than about 2,000
    characters is further split on paragraph breaks, keeping its heading.
    With no headings at all, the text is chunked at about 2,000 characters
    on paragraph breaks. When ``max_sections`` is given, sectioning aborts
    with :class:`UploadError` (413) as soon as the limit is exceeded
    instead of building every section first.

    """
    normalised = text.replace("\r\n", "\n").replace("\r", "\n")
    raw: list[tuple[str | None, list[str]]] = [(None, [])]
    fenced = False
    found_heading = False
    for line in normalised.split("\n"):
        if line.lstrip().startswith("```"):
            fenced = not fenced
            raw[-1][1].append(line)
            continue
        match = None if fenced else _HEADING_RE.match(line)
        if match:
            found_heading = True
            raw.append((match.group(2).strip(), []))
        else:
            raw[-1][1].append(line)

    def _too_many() -> UploadError:
        return UploadError(
            f"too many sections: exceeds the {max_sections} section limit", 413)

    if not found_heading:
        body = normalised.strip()
        if not body:
            return []
        try:
            chunks = _chunk_paragraphs(body, max_sections)
        except _SectionLimitExceeded:
            raise _too_many() from None
        return [Section(None, chunk) for chunk in chunks]

    sections: list[Section] = []
    for heading, lines in raw:
        body = "\n".join(lines).strip()
        if not body:
            continue
        allowance = (None if max_sections is None
                     else max_sections - len(sections))
        if allowance is not None and allowance <= 0:
            raise _too_many()
        try:
            chunks = _chunk_paragraphs(body, allowance)
        except _SectionLimitExceeded:
            raise _too_many() from None
        sections.extend(Section(heading, chunk) for chunk in chunks)
        if max_sections is not None and len(sections) > max_sections:
            raise _too_many()
    return sections


def _decode_text(data: bytes) -> str:
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        raise UploadError("file is not valid UTF-8 text", 422) from None
    if "\x00" in text:
        raise UploadError("file contains binary data, not text", 422)
    return text.replace("\r\n", "\n").replace("\r", "\n")


def _extract_pdf(data: bytes) -> str:
    from pypdf import PdfReader

    try:
        reader = PdfReader(io.BytesIO(data))
    except Exception:
        raise UploadError("could not read PDF: invalid or corrupt PDF file", 422) from None
    if reader.is_encrypted:
        raise UploadError("PDF is encrypted; encrypted PDFs are not supported", 422)
    try:
        page_count = len(reader.pages)
    except Exception:
        raise UploadError("could not read PDF: invalid or corrupt PDF file", 422) from None
    if page_count > MAX_PDF_PAGES:
        raise UploadError(
            f"PDF has too many pages: {page_count} exceeds the {MAX_PDF_PAGES} page limit",
            413)
    parts: list[str] = []
    total_chars = 0
    for page in reader.pages:
        try:
            page_text = page.extract_text() or ""
        except Exception:
            page_text = ""
        total_chars += len(page_text)
        if total_chars > MAX_EXTRACTED_CHARS:
            raise UploadError(
                "PDF extracted text too large: exceeds the 20 MB limit", 413)
        if page_text.strip():
            parts.append(page_text.strip())
    return "\n\n".join(parts)


def _check_docx_xml(raw: bytes) -> None:
    """Refuse DTDs/deep/huge DOCX XML through the expat parser itself.

    The ``StartDoctypeDeclHandler`` fires for a DOCTYPE in any encoding
    (UTF-16 included, where a raw ``b"<!DOCTYPE"`` byte search sees
    nothing) before any entity is declared or expanded.
    """
    parser = expat.ParserCreate()
    depth = 0
    count = 0

    def start_element(name: str, attrs: dict) -> None:
        nonlocal depth, count
        count += 1
        if count > _MAX_DOCX_ELEMENTS:
            raise UploadError("DOCX document.xml has too many elements", 413)
        depth += 1
        if depth > _MAX_DOCX_DEPTH:
            raise UploadError("DOCX document.xml is too deeply nested", 422)

    def end_element(name: str) -> None:
        nonlocal depth
        depth -= 1

    def start_doctype(*args: object) -> None:
        raise UploadError("DOCX document.xml contains a DTD, which is refused", 422)

    parser.StartElementHandler = start_element
    parser.EndElementHandler = end_element
    parser.StartDoctypeDeclHandler = start_doctype
    try:
        parser.Parse(raw, True)
    except UploadError:
        raise
    except (expat.ExpatError, ValueError):
        raise UploadError("DOCX document.xml is not valid XML", 422) from None


def _extract_docx(data: bytes) -> str:
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
        infos = archive.infolist()
    except (zipfile.BadZipFile, OSError, EOFError, ValueError):
        raise UploadError("could not read DOCX: invalid or corrupt ZIP file", 422) from None
    total_uncompressed = sum(info.file_size for info in infos)
    if total_uncompressed > MAX_DOCX_UNCOMPRESSED_BYTES:
        raise UploadError(
            "DOCX is too large when uncompressed: exceeds the 50 MB limit", 413)
    if "word/document.xml" not in {info.filename for info in infos}:
        raise UploadError("DOCX has no word/document.xml part", 422)
    try:
        raw = archive.read("word/document.xml")
    except Exception:
        raise UploadError("could not read DOCX document part", 422) from None
    _check_docx_xml(raw)
    try:
        root = ET.fromstring(raw)
    except ET.ParseError:
        raise UploadError("DOCX document.xml is not valid XML", 422) from None

    p_tag = f"{{{_W_NS}}}p"
    t_tag = f"{{{_W_NS}}}t"
    tab_tag = f"{{{_W_NS}}}tab"
    br_tag = f"{{{_W_NS}}}br"
    cr_tag = f"{{{_W_NS}}}cr"
    val_attr = f"{{{_W_NS}}}val"

    # Single preorder walk: every element is visited once, so nested
    # paragraphs cannot make the extraction quadratic (the old code
    # re-walked each paragraph's subtree for every ancestor paragraph).
    # Text goes only to the innermost enclosing paragraph. Contexts are
    # [preorder index, style, text pieces]; results are emitted in
    # document (preorder) order regardless of nesting.
    blocks: dict[int, str] = {}
    stack: list[tuple[ET.Element, bool, list | None]] = [(root, False, None)]
    paragraph_stack: list[list] = []
    next_index = 0
    extracted_chars = 0
    depth = 0
    while stack:
        element, is_exit, context = stack.pop()
        if is_exit:
            depth -= 1
            if context is not None:
                paragraph_stack.pop()
                text = "".join(context[2])
                style = context[1]
                if style.lower().startswith("heading") and text.strip():
                    digit = re.search(r"\d+", style)
                    level = int(digit.group()) if digit else 2
                    level = min(max(level, 1), 3)
                    blocks[context[0]] = "#" * level + " " + text.strip()
                else:
                    blocks[context[0]] = text
            continue
        depth += 1
        if depth > _MAX_DOCX_DEPTH:
            raise UploadError("DOCX document.xml is too deeply nested", 422)
        exit_context: list | None = None
        if element.tag == p_tag:
            style_el = element.find(f"{{{_W_NS}}}pPr/{{{_W_NS}}}pStyle")
            style = ""
            if style_el is not None:
                style = style_el.get(val_attr) or style_el.get("val") or ""
            exit_context = [next_index, style, []]
            next_index += 1
            paragraph_stack.append(exit_context)
        elif paragraph_stack:
            piece: str | None = None
            if element.tag == t_tag:
                piece = element.text or ""
            elif element.tag == tab_tag:
                piece = "\t"
            elif element.tag in (br_tag, cr_tag):
                piece = "\n"
            if piece:
                extracted_chars += len(piece)
                if extracted_chars > MAX_EXTRACTED_CHARS:
                    raise UploadError(
                        "DOCX extracted text too large: exceeds the 20 MB limit",
                        413)
                paragraph_stack[-1][2].append(piece)
        stack.append((element, True, exit_context))
        for child in reversed(list(element)):
            stack.append((child, False, None))
    return "\n\n".join(blocks[i] for i in range(next_index))


def extract_document(client_filename: str, data: bytes) -> ExtractedDocument:
    """Validate, extract and section one uploaded file.

    Raises :class:`UploadError` with the HTTP ``status`` the API should
    return for every rejection (too large, unsupported type, unreadable,
    encrypted, no extractable text, too many sections/pages).
    """
    import hashlib

    display_name = sanitise_display_name(client_filename)
    if len(data) > MAX_FILE_BYTES:
        raise UploadError("file too large: exceeds the 20 MB limit", 413)
    extension = _extension_of(display_name)
    if extension not in SUPPORTED_EXTENSIONS:
        allowed = ", ".join(sorted(SUPPORTED_EXTENSIONS))
        shown = extension or "(none)"
        raise UploadError(
            f"unsupported file type: {shown}; allowed types are {allowed}", 415)

    if extension in (".txt", ".md"):
        text = _decode_text(data)
    elif extension == ".pdf":
        text = _extract_pdf(data)
    else:  # .docx
        text = _extract_docx(data)

    if "\x00" in text:
        raise UploadError("extracted content contains binary data, not text", 422)
    sections = section_text(text, MAX_SECTIONS)
    if not sections:
        raise UploadError(
            "no extractable text found in file (scanned or image-only files "
            "are not supported; there is no OCR)", 422)
    if len(sections) > MAX_SECTIONS:
        raise UploadError(
            f"too many sections: {len(sections)} exceeds the {MAX_SECTIONS} section limit",
            413)
    return ExtractedDocument(
        filename=display_name,
        extension=extension,
        size=len(data),
        sha256=hashlib.sha256(data).hexdigest(),
        text=text.strip(),
        sections=tuple(sections),
    )
