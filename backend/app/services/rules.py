"""Per-user rules that run when a bookmark is created: if a condition matches, apply actions.
Rules live in `user.settings["rules"]`. They never run on edits and never remove anything."""

from urllib.parse import urlparse

from sqlalchemy.orm import Session

from ..models import Board, Bookmark, Collection, User

FIELDS = ("domain", "url", "title", "description", "tag", "any")
OPS = ("contains", "equals", "starts_with")
ACTIONS = ("add_tag", "set_category", "add_board", "star", "pin", "set_status")
STATUSES = ("unread", "reading", "read", "archived")
MAX_RULES = 50


def get_rules(user: User) -> list[dict]:
    return [r for r in (user.settings or {}).get("rules", []) if isinstance(r, dict)]


def _host(url: str) -> str:
    try:
        host = (urlparse(url).hostname or "").lower()
    except ValueError:
        return ""
    return host[4:] if host.startswith("www.") else host


def _hay(rule: dict, bm: Bookmark) -> list[str]:
    field = rule["field"]
    if field == "domain":
        return [_host(bm.url)]
    if field == "url":
        return [bm.url.lower()]
    if field == "title":
        return [(bm.title or "").lower()]
    if field == "description":
        return [(bm.description or "").lower()]
    if field == "tag":
        return [t.lower() for t in (bm.tags or [])]
    return [" ".join([bm.url, bm.title or "", bm.description or "", *(bm.tags or [])]).lower()]


def matches(rule: dict, bm: Bookmark) -> bool:
    value = str(rule.get("value", "")).strip().lower()
    if not value:
        return False
    op = rule.get("op", "contains")
    for text in _hay(rule, bm):
        if op == "equals" and (text == value or (rule["field"] == "domain" and text.endswith("." + value))):
            return True
        if op == "starts_with" and text.startswith(value):
            return True
        if op == "contains" and value in text:
            return True
    return False


def _usable(db: Session, model, ident: str, user: User) -> bool:
    row = db.get(model, ident)
    return row is not None and not row.deleted and (row.owner_id == user.id or row.scope == "global")


def apply_rules(db: Session, user: User, bm: Bookmark, rules: list[dict] | None = None) -> bool:
    """Applies every enabled matching rule to `bm`; returns True when something changed."""
    changed = False
    for rule in rules if rules is not None else get_rules(user):
        if not rule.get("enabled", True) or not matches(rule, bm):
            continue
        for act in rule.get("actions", []):
            kind, value = act.get("type"), str(act.get("value", "")).strip()
            if kind == "add_tag" and value and value.lower() not in (bm.tags or []) and len(bm.tags or []) < 50:
                bm.tags = [*(bm.tags or []), value.lower()[:64]]
                changed = True
            elif kind == "set_category" and value and bm.collection_id != value and _usable(db, Collection, value, user):
                bm.collection_id = value
                changed = True
            elif kind == "add_board" and value and value not in (bm.boards or []) and _usable(db, Board, value, user):
                bm.boards = [*(bm.boards or []), value]
                changed = True
            elif kind == "star" and not bm.starred:
                bm.starred = changed = True
            elif kind == "pin" and not bm.pinned:
                bm.pinned = changed = True
            elif kind == "set_status" and value in STATUSES and bm.status != value:
                bm.status = value
                changed = True
    return changed
