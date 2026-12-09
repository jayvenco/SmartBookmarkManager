"""Website suggestions based on a user's own bookmarks (needs an AI provider)."""
import json
import re
from collections import Counter
from urllib.parse import urlparse

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import Bookmark
from . import ai

SYSTEM = (
    "You recommend websites. Given a person's bookmarks, suggest well-known, real, publicly reachable websites "
    "they would likely enjoy and do not have yet. Prefer site home pages or stable section pages over deep links. "
    'Reply with JSON only: an array of objects {"title": "...", "url": "https://...", "reason": "one short sentence"}.'
)


def _host(url: str) -> str:
    return (urlparse(url).hostname or "").lower().removeprefix("www.")


def profile(db: Session, user_id: int, limit: int = 300) -> dict:
    rows = db.scalars(
        select(Bookmark).where(Bookmark.owner_id == user_id, Bookmark.deleted.is_(False), Bookmark.kind == "link")
        .order_by(Bookmark.created_at.desc()).limit(limit)
    ).all()
    tags = Counter(t for b in rows for t in (b.tags or []))
    hosts = Counter(h for h in (_host(b.url) for b in rows) if h)
    return {
        "tags": [t for t, _ in tags.most_common(25)],
        "domains": [h for h, _ in hosts.most_common(25)],
        "titles": [b.title for b in rows[:30] if b.title],
        "known": set(hosts),
    }


def build_prompt(p: dict, focus: str = "", count: int = 8) -> str:
    parts = [f"Suggest {count} websites.", f"Top tags: {', '.join(p['tags']) or 'none'}", f"Favourite domains: {', '.join(p['domains']) or 'none'}"]
    if p["titles"]:
        parts.append("Recent bookmark titles:\n- " + "\n- ".join(t[:100] for t in p["titles"]))
    if focus:
        parts.append(f"Focus on: {focus[:100]}")
    parts.append("Do not suggest any of the domains above.")
    return "\n".join(parts)


def parse(raw: str, known: set[str]) -> list[dict]:
    m = re.search(r"\[.*\]", raw, re.S)
    if not m:
        raise ai.AIError("provider_bad_response")
    try:
        items = json.loads(m.group(0))
    except ValueError:
        raise ai.AIError("provider_bad_response") from None
    out, seen = [], set(known)
    for it in items if isinstance(items, list) else []:
        if not isinstance(it, dict):
            continue
        url = str(it.get("url", "")).strip()
        u = urlparse(url)
        host = _host(url)
        if u.scheme not in ("http", "https") or not host or "." not in host or host in seen:
            continue
        seen.add(host)
        out.append({"title": str(it.get("title") or host)[:120], "url": url[:500], "reason": str(it.get("reason", ""))[:200]})
    return out[:12]


def suggest(db: Session, user_id: int, cfg: dict, focus: str = "") -> list[dict]:
    p = profile(db, user_id)
    if not p["domains"] and not focus:
        raise ai.AIError("no_bookmarks")
    return parse(ai.complete(cfg, SYSTEM, build_prompt(p, focus), max_tokens=900), p["known"])
