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
    return bool((user.settings or {}).get("auto_preview", True))  # False = favicon tile only


def _is_web_link(bm: Bookmark) -> bool:
    return (bm.kind or "link") == "link" and bm.url.lower().startswith(("http://", "https://"))


def _store(bm: Bookmark, data: bytes) -> bool:
    sniffed = files.sniff(data[:16])
    if not (sniffed and sniffed[0] == "image"):
        return False
    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    tmp = path_for(bm.id).with_suffix(".part")
    tmp.write_bytes(data)
    tmp.replace(path_for(bm.id))
    return True


def _page_image(bm: Bookmark) -> bytes | None:
    """The page's own preview image (og:image), also filling in missing description and favicon."""
    image = bm.image if bm.image.lower().startswith(("http://", "https://")) else ""
    if not image:
        meta = fetcher.fetch_meta(bm.url)
        if meta.get("ok"):
            image = meta.get("image", "")
            bm.image = bm.image or image
            bm.description = bm.description or meta.get("description", "")
            bm.favicon = bm.favicon or meta.get("favicon", "")
    return fetcher.fetch_image(image) if image else None


def wanted_source(user: User | None) -> str:
    return (user.settings or {}).get("preview_source", "image") if user else "image"


def cache_preview(db: Session, bm: Bookmark, source: str | None = None, service: str | None = None, strict: bool = False) -> str | None:
    """Stores a preview image: a screenshot (source "screenshot", falls back to the page image) or the
    page image (source "image"); `strict` (manual requests) never falls back. Returns the source that worked, or None; failures are marked (-1) so they
    are not retried forever. Raises screenshot.ScreenshotError only for an explicit screenshot request."""
    from . import screenshot
    from .sync import next_rev  # sync imports this module (to clean up), so import late

    if not _is_web_link(bm):
        return None
    if source is None:
        source = wanted_source(db.get(User, bm.owner_id))
    if service is None:
        service = screenshot.get_url(db)
    used, error = None, None
    if source == "screenshot":
        try:
            if _store(bm, screenshot.capture(service, bm.url)):
                used = "screenshot"
        except screenshot.ScreenshotError as e:
            error = e
    if used is None and not (strict and source == "screenshot") and (source == "image" or not service or error is not None):
        try:
            data = _page_image(bm)
            if data and _store(bm, data):
                used = "image"
        except fetcher.FetchError:
            pass
    now = int(time.time() * 1000)
    bm.preview_at = now if used else (bm.preview_at if (bm.preview_at or 0) > 0 else -1)  # a failed redo keeps the old image
    bm.updated_at = max(now, (bm.updated_at or 0) + 1)
    bm.rev = next_rev(db)
    db.flush()
    index_bookmark(db, bm)
    db.commit()
    if used is None and source == "screenshot" and strict:
        raise error or screenshot.ScreenshotError("not_an_image")
    return used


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


def response_for(db, user, bid: str):
    """Cached preview image as a FileResponse for a bookmark the user may see (shared by the cookie and Bearer routes)."""
    from fastapi import HTTPException
    from fastapi.responses import FileResponse

    from ..models import Bookmark
    from . import files, shares

    bm = db.get(Bookmark, bid)
    path = path_for(bid)
    if not bm or (bm.preview_at or 0) <= 0 or path is None or not path.is_file() or not shares.can_view(db, user, bm):
        raise HTTPException(404, "not_found")
    sniffed = files.sniff(path.read_bytes()[:16]) if path.stat().st_size else None
    if not sniffed:
        raise HTTPException(404, "not_found")
    headers = {"X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=604800", "Content-Security-Policy": "default-src 'none'; sandbox"}
    return FileResponse(path, media_type=sniffed[1], headers=headers)
