"""RSS and Atom feeds: parsing (standard library only) and the polling that turns new items into bookmarks."""

import html
import re
import threading
import time
import uuid
import xml.etree.ElementTree as ET
from email.utils import parsedate_to_datetime
from datetime import datetime
from urllib.parse import urljoin, urlparse

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import Bookmark, Feed, User
from . import ai, archive, fetcher, rules
from .search import index_bookmark
from .sync import next_rev

MAX_ITEMS_PER_POLL = 20
FIRST_POLL_ITEMS = 10
SEEN_KEEP = 500
MAX_FEEDS_PER_USER = 50


class FeedError(Exception):
    """`str(e)` is a short code that is safe to show."""


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1].lower() if isinstance(tag, str) else ""


def _text(el) -> str:
    return "".join(el.itertext()).strip() if el is not None else ""


def _first(fields: dict, *names: str) -> str:
    """Text of the first of these child elements that has any (an Element without children is falsy, so no `or`)."""
    for n in names:
        t = _text(fields.get(n))
        if t:
            return t
    return ""


def _strip_html(value: str, limit: int = 500) -> str:
    return " ".join(html.unescape(re.sub(r"<[^>]+>", " ", value or "")).split())[:limit]


def _when(value: str) -> int:
    value = (value or "").strip()
    if not value:
        return 0
    try:
        dt = parsedate_to_datetime(value)
    except (TypeError, ValueError):
        try:
            dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return 0
    return int(dt.timestamp() * 1000) if dt.tzinfo else 0


def parse_feed(xml: str, base_url: str) -> dict:
    """{"title", "items": [{"key", "url", "title", "description", "published"}]}, newest first as in the feed."""
    head = xml[:4096].lower()
    if "<!doctype" in head or "<!entity" in xml[:20000].lower():
        raise FeedError("unsafe_feed")  # no DTDs: closes entity-expansion tricks
    try:
        root = ET.fromstring(xml)
    except ET.ParseError:
        raise FeedError("not_a_feed") from None
    channel = root if _local(root.tag) == "feed" else next((c for c in root if _local(c.tag) == "channel"), root)
    title = ""
    items = []
    for child in channel:
        name = _local(child.tag)
        if name == "title" and not title:
            title = _text(child)[:200]
        if name not in ("item", "entry"):
            continue
        fields = {_local(c.tag): c for c in child}
        link = ""
        if name == "entry":
            for c in child:
                if _local(c.tag) == "link" and c.get("rel", "alternate") == "alternate" and c.get("href"):
                    link = c.get("href")
                    break
        else:
            link = _first(fields, "link")
            if not link and _first(fields, "guid").startswith("http"):
                link = _first(fields, "guid")
        link = urljoin(base_url, link.strip())
        if urlparse(link).scheme not in ("http", "https"):
            continue
        key = _first(fields, "guid", "id") or link
        desc = _first(fields, "description", "summary", "content", "encoded")
        items.append({
            "key": key[:500], "url": link[:4000], "title": _strip_html(_text(fields.get("title")), 300) or link,
            "description": _strip_html(desc), "published": _when(_first(fields, "pubdate", "published", "updated", "date")),
        })
    if not items and not title:
        raise FeedError("not_a_feed")
    return {"title": title, "items": items}


def fetch_parsed(url: str) -> dict:
    try:
        xml, final = fetcher.fetch_feed(url)
    except fetcher.FetchError as e:
        raise FeedError(str(e)) from None
    return parse_feed(xml, final)


def _add_items(db: Session, feed: Feed, user: User, items: list[dict]) -> list[str]:
    existing = {u for (u,) in db.execute(select(Bookmark.url).where(Bookmark.owner_id == user.id))}
    now = int(time.time() * 1000)
    created: list[str] = []
    user_rules = rules.get_rules(user)
    for it in items:
        if it["url"] in existing:
            continue
        existing.add(it["url"])
        bm = Bookmark(
            id=str(uuid.uuid4()), owner_id=user.id, scope="private", url=it["url"], title=it["title"], description=it["description"],
            tags=list(feed.tags or []), collection_id=feed.collection_id, status="unread", kind="link",
            created_at=min(it["published"] or now, now), updated_at=now, rev=next_rev(db),
        )
        rules.apply_rules(db, user, bm, user_rules)
        db.add(bm)
        db.flush()
        index_bookmark(db, bm)
        created.append(bm.id)
    return created


def poll_feed(db: Session, feed: Feed) -> list[str]:
    """Fetches one feed and adds new items as bookmarks. Records errors on the feed; returns new bookmark ids."""
    user = db.get(User, feed.user_id)
    feed.last_checked_at = int(time.time() * 1000)
    if user is None:
        return []
    try:
        data = fetch_parsed(feed.url)
    except FeedError as e:
        feed.last_error = str(e)[:100]
        db.commit()
        return []
    seen = set(feed.seen or [])
    fresh = [it for it in data["items"] if it["key"] not in seen]
    first = not feed.seen
    take = fresh[: (FIRST_POLL_ITEMS if first else MAX_ITEMS_PER_POLL)]
    created = _add_items(db, feed, user, list(reversed(take)))  # oldest first, so newest ends on top
    feed.seen = ([it["key"] for it in data["items"]] + list(feed.seen or []))[:SEEN_KEEP] if not first else [it["key"] for it in data["items"]][:SEEN_KEEP]
    feed.title = feed.title or data["title"]
    feed.last_error = ""
    db.commit()
    return created


def after_created(user_id: int, ids: list[str]) -> None:
    """Same follow-ups as for bookmarks added by hand (reader copy, AI tags), when the user opted in."""
    from ..db import SessionLocal

    if not ids:
        return
    with SessionLocal() as db:
        user = db.get(User, user_id)
        settings = dict(user.settings or {}) if user else {}
    if settings.get("auto_archive"):
        archive.auto_archive_background(user_id, ids)
    if settings.get("ai_auto_tag"):
        ai.auto_tag_background(user_id, ids)


def poll_due(interval_minutes: int) -> int:
    """One scheduler pass. Never raises."""
    from ..db import SessionLocal

    n = 0
    db = SessionLocal()
    try:
        cutoff = int(time.time() * 1000) - interval_minutes * 60_000
        for feed in db.scalars(select(Feed).where(Feed.enabled.is_(True), Feed.last_checked_at <= cutoff)).all():
            try:
                ids = poll_feed(db, feed)
                n += len(ids)
                after_created(feed.user_id, ids)
            except Exception:  # noqa: BLE001  (one bad feed must not stop the others)
                db.rollback()
    finally:
        db.close()
    return n


def start_scheduler(interval_minutes: int) -> threading.Event:
    stop = threading.Event()

    def loop():
        while not stop.wait(60):
            poll_due(interval_minutes)

    threading.Thread(target=loop, name="feed-poller", daemon=True).start()
    return stop
