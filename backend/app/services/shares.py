"""Sharing a collection (board) with other users. The owner keeps ownership of every bookmark; a share only
lets members see the bookmarks that are in the board (editors may also put their own bookmarks in it)."""

from sqlalchemy import bindparam, delete, or_, select, text
from sqlalchemy.orm import Session

from ..models import Board, BoardShare, Bookmark, User

ROLES = ("viewer", "editor")
MAX_SHARES = 20


def shared_board_ids(db: Session, user: User, roles: tuple = ROLES) -> set[str]:
    return set(db.scalars(select(BoardShare.board_id).where(BoardShare.user_id == user.id, BoardShare.role.in_(roles))))


def shared_bookmark_ids(db: Session, board_ids: set[str]) -> list[str]:
    """Ids of bookmarks that are in any of these boards (boards is a JSON list on each bookmark)."""
    if not board_ids:
        return []
    stmt = text("SELECT b.id FROM bookmarks b, json_each(b.boards) j WHERE j.value IN :ids").bindparams(bindparam("ids", expanding=True))
    return [r[0] for r in db.execute(stmt, {"ids": list(board_ids)})]


def visible_bookmarks(db: Session, user: User):
    """SQL condition for the bookmarks a user may read: own, global, or in a collection shared with them."""
    ids = shared_bookmark_ids(db, shared_board_ids(db, user))
    return or_(Bookmark.owner_id == user.id, Bookmark.scope == "global", Bookmark.id.in_(ids)) if ids else or_(Bookmark.owner_id == user.id, Bookmark.scope == "global")


def can_view(db: Session, user: User, bm: Bookmark | None) -> bool:
    if bm is None or bm.deleted:
        return False
    if bm.owner_id == user.id or bm.scope == "global":
        return True
    mine = shared_board_ids(db, user)
    return any(b in mine for b in (bm.boards or []))


def board_role(db: Session, user: User, board: Board) -> str:
    if board.owner_id == user.id:
        return "owner"
    share = db.get(BoardShare, (board.id, user.id))
    if share:
        return share.role
    return "global" if board.scope == "global" else ""


def members(db: Session, board_id: str) -> dict[int, str]:
    return {s.user_id: s.role for s in db.scalars(select(BoardShare).where(BoardShare.board_id == board_id))}


def bump_epoch(db: Session, user_ids) -> None:
    """Clients that already cached bookmarks they may no longer see must reload: the pull carries `epoch`."""
    for uid in set(user_ids):
        u = db.get(User, uid)
        if u is not None:
            u.settings = {**(u.settings or {}), "epoch": int((u.settings or {}).get("epoch", 0)) + 1}


def allowed_board_ids(db: Session, user: User, candidates: list[str], keep: list[str]) -> list[str]:
    """Which boards a user may put a bookmark into: their own, global ones, ones shared as editor,
    plus those the bookmark already has (so a viewer's old data is not rewritten)."""
    if not candidates:
        return []
    editor = shared_board_ids(db, user, ("editor",))
    ok = set(keep or [])
    for b in db.scalars(select(Board).where(Board.id.in_(candidates))):
        if b.owner_id == user.id or b.scope == "global" or b.id in editor:
            ok.add(b.id)
    return [b for b in candidates if b in ok]


def related_users(db: Session, board_ids: set[str], exclude: int) -> set[int]:
    out: set[int] = set()
    for bid in board_ids:
        board = db.get(Board, bid)
        if board is None:
            continue
        out.add(board.owner_id)
        out.update(members(db, bid))
    out.discard(exclude)
    return out


def remove_all(db: Session, board_id: str) -> None:
    db.execute(delete(BoardShare).where(BoardShare.board_id == board_id))
