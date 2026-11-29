"""Uploaded images and PDFs. Stored under <data>/files/<bookmark id>; the type comes from the
file's own bytes, never from what the client claims."""

import os
import re
from pathlib import Path

from ..db import DATA_DIR

FILES_DIR = DATA_DIR / "files"
ARCHIVE_DIR = DATA_DIR / "archives"
MAX_FILE_BYTES = int(os.environ.get("SBM_MAX_UPLOAD_MB", "25")) * 1024 * 1024
MAX_USER_BYTES = int(os.environ.get("SBM_MAX_USER_MB", "2000")) * 1024 * 1024
_ID = re.compile(r"^[A-Za-z0-9_-]{8,64}$")


def sniff(data: bytes) -> tuple[str, str] | None:
    """(kind, mime) for the few types we accept. SVG is refused on purpose (it can carry script)."""
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image", "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image", "image/jpeg"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "image", "image/gif"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image", "image/webp"
    if data.lstrip()[:5] == b"%PDF-":
        return "pdf", "application/pdf"
    return None


def path_for(bookmark_id: str) -> Path | None:
    return FILES_DIR / bookmark_id if _ID.match(bookmark_id) else None


def save(bookmark_id: str, data: bytes) -> None:
    p = path_for(bookmark_id)
    if p is None:
        raise ValueError("bad id")
    FILES_DIR.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".part")
    tmp.write_bytes(data)
    os.replace(tmp, p)


def remove(bookmark_id: str) -> None:
    p = path_for(bookmark_id)
    if p is not None:
        p.unlink(missing_ok=True)


def safe_name(name: str) -> str:
    name = re.sub(r"[\x00-\x1f\\/\"<>|?*:]+", "_", name or "").strip(" .")
    return (name or "file")[:120]


def archive_path(bookmark_id: str) -> Path | None:
    return ARCHIVE_DIR / (bookmark_id + ".json") if _ID.match(bookmark_id) else None


def remove_archive(bookmark_id: str) -> None:
    p = archive_path(bookmark_id)
    if p is not None:
        p.unlink(missing_ok=True)
