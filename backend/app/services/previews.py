"""Preview images of bookmarks: the page's og:image is downloaded once (SSRF-safe) and served from this
server, so cards never hotlink other sites and the picture survives link rot."""

import os
import time

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..db import DATA_DIR
from ..models import Bookmark, User
from . import fetcher, files
from .search import index_bookmark

PREVIEW_DIR = DATA_DIR / "previews"


def path_for(bookmark_id: str):
    return PREVIEW_DIR / bookmark_id if files.path_for(bookmark_id) is not None else None


def remove(bookmark_id: str) -> None:
    p = path_for(bookmark_id)
    if p is not None:
        p.unlink(missing_ok=True)


def wants_preview(user: User) -> bool:
    if os.environ.get("SBM_AUTO_PREVIEW") == "0":  # server-wide switch
        return False
    return bool((user.settings or {}).get("auto_preview", True))


def _is_web_link(bm: Bookmark) -> bool:
    return (bm.kind or "link") == "link" and bm.url.lower().startswith(("http://", "https://"))


def cache_preview(db: Session, bm: Bookmark) -> bool:
    """Downloads and stores the preview image; returns True on success. Marks failures (-1) so they are not retried forever."""
    if not _is_web_link(bm):
        return False
    ok = False
    try:
        image = bm.image if bm.image.lower().startswith(("http://", "https://")) else ""
        if not image:
            meta = fetcher.fetch_meta(bm.url)
            if meta.get("ok"):
                image = meta.get("image", "")
                bm.image = bm.image or image
                bm.description = bm.description or meta.get("description", "")
                bm.favicon = bm.favicon or meta.get("favicon", "")
        if image:
            data = fetcher.fetch_image(image)
            sniffed = files.sniff(data[:16])
            if sniffed and sniffed[0] == "image":
                PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
                tmp = path_for(bm.id).with_suffix(".part")
                tmp.write_bytes(data)
                tmp.replace(path_for(bm.id))
                ok = True
    except fetcher.FetchError:
        ok = False
    from .sync import next_rev  # sync imports this module (to clean up), so import late

    now = int(time.time() * 1000)
    bm.preview_at = now if ok else -1
    bm.updated_at = max(now, (bm.updated_at or 0) + 1)
    bm.rev = next_rev(db)
    db.flush()
    index_bookmark(db, bm)
    db.commit()
    return ok


def background(user_id: int, bookmark_ids: list[str]) -> None:
    """Runs after a sync response was sent. Never raises."""
    from ..db import SessionLocal

    db = SessionLocal()
    try:
        for bid in bookmark_ids:
            bm = db.get(Bookmark, bid)
            if bm is None or bm.deleted or bm.owner_id != user_id or (bm.preview_at or 0) != 0:
                continue
            try:
                cache_preview(db, bm)
            except Exception:  # noqa: BLE001  (best effort)
                db.rollback()
    finally:
        db.close()


def schedule(background_tasks, user: User, created: list[str]) -> None:
    if created and wants_preview(user):
        background_tasks.add_task(background, user.id, list(created))


def pending(db: Session, user: User) -> list[Bookmark]:
    rows = db.scalars(select(Bookmark).where(Bookmark.owner_id == user.id, Bookmark.deleted.is_(False), Bookmark.preview_at == 0, Bookmark.kind == "link"))
    return [b for b in rows if _is_web_link(b)]


def counts(db: Session, user: User) -> dict:
    total = db.scalar(select(func.count()).select_from(Bookmark).where(Bookmark.owner_id == user.id, Bookmark.deleted.is_(False), Bookmark.kind == "link")) or 0
    return {"total": total, "pending": len(pending(db, user))}
