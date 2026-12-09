"""Pull/push sync with a global revision cursor and last-write-wins per record."""

from sqlalchemy import or_, select, text
from sqlalchemy.orm import Session

from ..models import Board, BoardShare, Bookmark, Collection, Usage, User
from ..schemas import SyncIn, UsageIn
from . import files, previews, rules, shares
from .search import index_bookmark

# Fields a client may set. Only fields the client actually sent are applied, so an older
# client that does not know a field never wipes it.
BOOKMARK_FIELDS = ("url", "title", "description", "notes", "favicon", "image", "collection_id", "status", "tags", "starred", "pinned", "boards", "kind")
COLLECTION_FIELDS = ("name", "parent_id")
BOARD_FIELDS = ("name", "emoji", "color")


def current_rev(db: Session) -> int:
    row = db.execute(text("SELECT value FROM meta WHERE key = 'rev'")).first()
    return int(row[0]) if row else 0


def next_rev(db: Session) -> int:
    """Allocate a revision. The UPDATE takes SQLite's write lock until commit,
    so allocation order equals commit order."""
    db.execute(text("UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'rev'"))
    return current_rev(db)


def _can_edit(user: User, existing_owner: int, existing_scope: str) -> bool:
    return existing_owner == user.id or (existing_scope == "global" and user.role == "admin")


def _upsert(db: Session, user: User, model, inc, fields: tuple, rev: int):
    """Returns (status, row). status: ok | stale | forbidden | forbidden_global."""
    ex = db.get(model, inc.id)
    if ex is None:
        if inc.scope == "global" and user.role != "admin":
            return "forbidden_global", None
        ex = model(id=inc.id, owner_id=user.id, scope=inc.scope)
        db.add(ex)
    else:
        if not _can_edit(user, ex.owner_id, ex.scope):
            return "forbidden", None
        if inc.updated_at <= ex.updated_at:
            return "stale", ex
        # Only the owner may change the scope, and only admins may publish.
        if ex.owner_id == user.id and (inc.scope == "private" or user.role == "admin"):
            ex.scope = inc.scope
    given = inc.model_fields_set
    for f in fields:
        if f in given:
            setattr(ex, f, getattr(inc, f))
    ex.created_at = ex.created_at or inc.created_at
    ex.updated_at = inc.updated_at
    ex.deleted = inc.deleted
    ex.rev = rev
    return "ok", ex


def _apply_usage(db: Session, user: User, inc: UsageIn, rev: int) -> bool:
    b = db.get(Bookmark, inc.bookmark_id)
    if b is None or b.deleted or not (b.owner_id == user.id or b.scope == "global"):
        return False
    u = db.get(Usage, (user.id, inc.bookmark_id))
    if u is None:
        u = Usage(user_id=user.id, bookmark_id=inc.bookmark_id, open_count=0, last_opened_at=0)
        db.add(u)
    u.open_count += inc.opens
    u.last_opened_at = max(u.last_opened_at, inc.last_opened_at)
    u.rev = rev
    return True


def serialize_bookmark(b: Bookmark) -> dict:
    return {
        "id": b.id,
        "owner_id": b.owner_id,
        "scope": b.scope,
        "url": b.url,
        "title": b.title,
        "description": b.description,
        "notes": b.notes,
        "favicon": b.favicon,
        "image": b.image or "",
        "collection_id": b.collection_id,
        "status": b.status,
        "tags": b.tags or [],
        "starred": bool(b.starred),
        "pinned": bool(b.pinned),
        "boards": b.boards or [],
        "ai_tags": b.ai_tags or [],
        "summary": b.summary or "",
        "kind": b.kind or "link",
        "archived_at": b.archived_at or 0,
        "preview_at": b.preview_at or 0,
        "file_name": b.file_name or "",
        "file_mime": b.file_mime or "",
        "file_size": b.file_size or 0,
        "created_at": b.created_at,
        "updated_at": b.updated_at,
        "deleted": b.deleted,
        "rev": b.rev,
    }


def serialize_collection(c: Collection) -> dict:
    return {
        "id": c.id,
        "owner_id": c.owner_id,
        "scope": c.scope,
        "parent_id": c.parent_id,
        "name": c.name,
        "created_at": c.created_at,
        "updated_at": c.updated_at,
        "deleted": c.deleted,
        "rev": c.rev,
    }


def serialize_board(b: Board, db: Session | None = None, user: User | None = None) -> dict:
    extra: dict = {}
    if db is not None and user is not None:
        role = shares.board_role(db, user, b)
        extra["my_role"] = role
        if role == "owner":
            names = {u.id: u.username for u in db.scalars(select(User).where(User.id.in_(list(shares.members(db, b.id)) or [0])))}
            extra["shared_with"] = [{"username": names.get(uid, "?"), "role": r} for uid, r in shares.members(db, b.id).items()]
        elif role in ("viewer", "editor"):
            owner = db.get(User, b.owner_id)
            extra["owner_name"] = owner.username if owner else ""
    return {
        **extra,
        "id": b.id,
        "owner_id": b.owner_id,
        "scope": b.scope,
        "name": b.name,
        "emoji": b.emoji or "",
        "color": b.color or "",
        "created_at": b.created_at,
        "updated_at": b.updated_at,
        "deleted": b.deleted,
        "rev": b.rev,
    }


def sync(db: Session, user: User, payload: SyncIn, created: list | None = None, links_only: bool = False) -> dict:
    """`created`, when given, receives the ids of new bookmarks (the AI decides what each one still needs)."""
    rejected: list[dict] = []
    user_rules = None
    touched = {"bookmark": set(), "collection": set(), "board": set(), "usage": set()}
    rev = None

    def alloc() -> int:
        nonlocal rev
        if rev is None:
            rev = next_rev(db)
        return rev

    plan = (
        ("collection", Collection, COLLECTION_FIELDS, payload.collections),
        ("board", Board, BOARD_FIELDS, payload.boards),
        ("bookmark", Bookmark, BOOKMARK_FIELDS, payload.bookmarks),
    )
    for kind, model, fields, items in plan:
        for inc in items:
            before = db.get(Bookmark, inc.id) if kind == "bookmark" else None
            is_new = kind == "bookmark" and before is None
            old_boards = list(before.boards or []) if before is not None else []
            if kind == "bookmark" and "boards" in inc.model_fields_set:
                inc.boards = shares.allowed_board_ids(db, user, inc.boards, old_boards)
            status, row = _upsert(db, user, model, inc, fields, rev or alloc())
            if kind == "bookmark" and status == "ok" and set(old_boards) != set(row.boards or []):
                moved = set(old_boards) ^ set(row.boards or [])
                if db.scalar(select(BoardShare.board_id).where(BoardShare.board_id.in_(moved)).limit(1)):
                    shares.bump_epoch(db, shares.related_users(db, moved, user.id))  # others may lose or gain sight of it
            if kind == "board" and status == "ok" and row.deleted:
                shares.bump_epoch(db, shares.related_users(db, {row.id}, user.id))
                shares.remove_all(db, row.id)
            touched[kind].add(inc.id)
            if status not in ("ok", "stale"):
                rejected.append({"type": kind, "id": inc.id, "reason": status})
            elif status == "ok" and kind == "bookmark":
                if "tags" in inc.model_fields_set:  # AI tags the user removed are no longer AI tags
                    row.ai_tags = [t for t in (row.ai_tags or []) if t in (row.tags or [])]
                if is_new and not inc.deleted:
                    user_rules = user_rules if user_rules is not None else rules.get_rules(user)
                    if user_rules:
                        rules.apply_rules(db, user, row, user_rules)
                if row.deleted and row.preview_at:
                    previews.remove(row.id)
                    row.preview_at = 0
                if row.deleted and row.archived_at:
                    files.remove_archive(row.id)
                    row.archived_at = 0
                if row.deleted and row.file_name:
                    files.remove(row.id)
                    row.file_name, row.file_mime, row.file_size = "", "", 0
                if created is not None and is_new and not inc.deleted:
                    created.append(inc.id)
                db.flush()
                index_bookmark(db, row)
    for inc in payload.usage:
        if inc.opens > 0 and _apply_usage(db, user, inc, rev or alloc()):
            touched["usage"].add(inc.bookmark_id)
    db.commit()

    return pull(db, user, payload.since, touched, rejected, links_only)


def pull(db: Session, user: User, since: int, touched: dict | None = None, rejected: list[dict] | None = None, links_only: bool = False) -> dict:
    touched = touched or {}
    # Read the cursor first: anything committed later gets a higher rev and is
    # picked up by the next pull.
    cur = current_rev(db)

    def select_rows(model, key, id_col):
        cond = (model.rev > since) & (model.rev <= cur)
        if touched.get(key):
            cond = cond | id_col.in_(touched[key])
        return cond

    visible = lambda m: or_(m.owner_id == user.id, m.scope == "global")  # noqa: E731
    can_see = (Bookmark.owner_id == user.id) | (Bookmark.scope == "global") if links_only else shares.visible_bookmarks(db, user)
    cond = can_see & select_rows(Bookmark, "bookmark", Bookmark.id)
    if links_only:  # the browser extension only understands links, and never sees shared collections
        cond = cond & (Bookmark.kind == "link")
    bookmarks = db.scalars(select(Bookmark).where(cond)).all()
    collections = db.scalars(select(Collection).where(visible(Collection), select_rows(Collection, "collection", Collection.id))).all()
    board_cond = visible(Board) | Board.id.in_(shares.shared_board_ids(db, user)) if not links_only else visible(Board)
    boards = db.scalars(select(Board).where(board_cond, select_rows(Board, "board", Board.id))).all()
    usage = db.scalars(select(Usage).where(Usage.user_id == user.id, select_rows(Usage, "usage", Usage.bookmark_id))).all()

    return {
        "rev": cur,
        "bookmarks": [serialize_bookmark(b) for b in bookmarks],
        "collections": [serialize_collection(c) for c in collections],
        "boards": [serialize_board(b, db, user) for b in boards],
        "epoch": int((user.settings or {}).get("epoch", 0)),
        "usage": [
            {"bookmark_id": u.bookmark_id, "open_count": u.open_count, "last_opened_at": u.last_opened_at}
            for u in usage
        ],
        "rejected": rejected or [],
    }
