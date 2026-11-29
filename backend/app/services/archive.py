"""Readable copies of web pages (link-rot protection for the text) and per-user highlights."""

import json
import time

from sqlalchemy.orm import Session

from ..models import Bookmark
from . import fetcher, files, reader
from .search import index_bookmark
from .sync import next_rev


class ArchiveError(Exception):
    """`str(e)` is a short code that is safe to show."""


def archive_bookmark(db: Session, bm: Bookmark) -> int:
    """Fetches the page (SSRF-safe), stores the reader copy and returns `archived_at`."""
    if (bm.kind or "link") != "link" or not bm.url.lower().startswith(("http://", "https://")):
        raise ArchiveError("unsupported_url")
    try:
        html, final = fetcher.fetch_html(bm.url)
    except fetcher.FetchError as e:
        raise ArchiveError(str(e)) from None
    page = reader.parse(html, final)
    if not page["blocks"]:
        raise ArchiveError("no_content")
    path = files.archive_path(bm.id)
    if path is None:
        raise ArchiveError("bad_id")
    files.ARCHIVE_DIR.mkdir(parents=True, exist_ok=True)
    now = int(time.time() * 1000)
    record = {"url": final, "title": page["title"] or bm.title, "site": page["site"], "saved_at": now, "blocks": page["blocks"]}
    tmp = path.with_suffix(".part")
    tmp.write_text(json.dumps(record, ensure_ascii=False), encoding="utf-8")
    tmp.replace(path)
    bm.archived_at = now
    bm.content_text = reader.plain_text(page["blocks"])  # better search and AI input than the 20 kB scrape
    bm.title = bm.title or page["title"]
    bm.updated_at = max(now, (bm.updated_at or 0) + 1)
    bm.rev = next_rev(db)
    db.flush()
    index_bookmark(db, bm)
    db.commit()
    return now


def load_archive(bookmark_id: str) -> dict | None:
    path = files.archive_path(bookmark_id)
    if path is None or not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def remove_archive(db: Session, bm: Bookmark) -> None:
    files.remove_archive(bm.id)
    bm.archived_at = 0
    bm.updated_at = max(int(time.time() * 1000), (bm.updated_at or 0) + 1)
    bm.rev = next_rev(db)
    db.commit()


def auto_archive_background(user_id: int, bookmark_ids: list[str]) -> None:
    """Runs after a sync response was sent. Never raises."""
    from ..db import SessionLocal

    db = SessionLocal()
    try:
        for bid in bookmark_ids:
            bm = db.get(Bookmark, bid)
            if bm is None or bm.deleted or bm.owner_id != user_id or bm.archived_at:
                continue
            try:
                archive_bookmark(db, bm)
            except Exception:  # noqa: BLE001  (best effort; the user can save a copy by hand)
                db.rollback()
    finally:
        db.close()


def schedule_auto_archive(background, user, created: list[str]) -> None:
    if created and (user.settings or {}).get("auto_archive"):
        background.add_task(auto_archive_background, user.id, list(created))
