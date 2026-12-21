"""Cookie-only endpoints for the web UI: login, users, tokens, server settings."""

import re
import time
import uuid
from typing import Literal
from urllib.parse import urlparse

from pathlib import Path

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import COOKIE_NAME, ui_admin, ui_user, ui_user_allow_change
from ..models import Board, BoardShare, Bookmark, Collection, Feed, Highlight, Meta, Token, Usage, User
from ..schemas import ChangePasswordIn, LoginIn, SyncIn
from ..security import SESSION_TTL, hash_password, hash_token, new_token, sign_session, verify_password
from ..services import ai, aiimport, archive, discover, feeds, fetcher, files, previews, rules, screenshot, semantic, shares
from ..services import sync as sync_service
from ..services.search import index_bookmark, search_bookmarks, unindex_bookmark
from ..services.sync import next_rev
from .api import _fail, _throttle, user_info

router = APIRouter(prefix="/ui")

USERNAME_RE = re.compile(r"^[a-z0-9._-]{2,64}$")
EXTENSION_ZIP = Path(__file__).resolve().parent.parent / "assets" / "smart-bookmark-extension.zip"


def _set_cookie(response: Response, request: Request, user: User) -> None:
    secure = request.url.scheme == "https" or request.headers.get("x-forwarded-proto") == "https"
    response.set_cookie(
        COOKIE_NAME, sign_session(user.id), max_age=SESSION_TTL, httponly=True, samesite="strict", secure=secure
    )


def _allow_registration(db: Session) -> bool:
    row = db.get(Meta, "allow_registration")
    return bool(row and row.value == "1")


@router.get("/public")
def public(db: Session = Depends(get_db)):
    return {"allow_registration": _allow_registration(db)}


@router.post("/login")
def login(body: LoginIn, request: Request, response: Response, db: Session = Depends(get_db)):
    key = f"{request.client.host if request.client else '?'}:{body.username.lower()}"
    _throttle(key)
    user = db.query(User).filter(User.username == body.username.strip().lower()).first()
    if not user or not verify_password(body.password, user.password_hash):
        _fail(key)
        raise HTTPException(401, "invalid_credentials")
    _set_cookie(response, request, user)
    return user_info(user)


@router.post("/logout")
def logout(response: Response):
    response.delete_cookie(COOKIE_NAME)
    return {"ok": True}


@router.get("/me")
def me(user: User = Depends(ui_user_allow_change)):
    return user_info(user)


@router.post("/change-password")
def change_password(
    body: ChangePasswordIn, user: User = Depends(ui_user_allow_change), db: Session = Depends(get_db)
):
    if not verify_password(body.current_password, user.password_hash):
        raise HTTPException(400, "wrong_password")
    if body.new_password == body.current_password or body.new_password.lower() == "admin":
        raise HTTPException(400, "weak_password")
    user.password_hash = hash_password(body.new_password)
    user.must_change_password = False
    db.commit()
    return {"ok": True}


class RegisterIn(BaseModel):
    username: str = Field(min_length=2, max_length=64)
    password: str = Field(min_length=8, max_length=256)


@router.post("/register")
def register(body: RegisterIn, request: Request, response: Response, db: Session = Depends(get_db)):
    if not _allow_registration(db):
        raise HTTPException(403, "registration_disabled")
    user = _create_user(db, body.username, body.password, "user", False)
    _set_cookie(response, request, user)
    return user_info(user)


def _create_user(db: Session, username: str, password: str, role: str, must_change: bool) -> User:
    username = username.strip().lower()
    if not USERNAME_RE.match(username):
        raise HTTPException(400, "invalid_username")
    if db.query(User).filter(User.username == username).first():
        raise HTTPException(409, "username_taken")
    user = User(
        username=username,
        password_hash=hash_password(password),
        role=role,
        must_change_password=must_change,
        settings={},
        created_at=int(time.time() * 1000),
    )
    db.add(user)
    db.commit()
    return user


# --- bookmark data for the web app (same engine as the extension's /api/v1/sync) ---

@router.get("/sync")
def web_pull(since: int = 0, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    return sync_service.pull(db, user, max(since, 0))


@router.post("/sync")
def web_push(body: SyncIn, background: BackgroundTasks, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    created: list[str] = []
    result = sync_service.sync(db, user, body, created)
    archive.schedule_auto_archive(background, user, created)  # first: the AI then reads the saved text
    previews.schedule(background, user, created)
    ai.schedule_auto_tag(background, db, user, created)
    return result


class FetchMetaIn(BaseModel):
    url: str = Field(min_length=1, max_length=4000)


_FETCHES: dict[int, list[float]] = {}


@router.post("/fetch-meta")
def fetch_meta(body: FetchMetaIn, user: User = Depends(ui_user)):
    """Server-side page fetch (title, description, image, favicon). SSRF-protected."""
    now = time.time()
    recent = [t for t in _FETCHES.get(user.id, []) if now - t < 60]
    if len(recent) >= 40:
        raise HTTPException(429, "too_many_requests")
    _FETCHES[user.id] = recent + [now]
    return fetcher.fetch_meta(body.url)


# --- tokens (own) ---------------------------------------------------------

class TokenIn(BaseModel):
    name: str = Field(default="", max_length=100)


@router.get("/extension.zip")
def download_extension(_: User = Depends(ui_user)):
    if not EXTENSION_ZIP.is_file():
        raise HTTPException(404, "extension_not_available")
    return FileResponse(EXTENSION_ZIP, media_type="application/zip", filename="smart-bookmark-extension.zip")


@router.get("/tokens")
def list_tokens(user: User = Depends(ui_user), db: Session = Depends(get_db)):
    rows = db.query(Token).filter(Token.user_id == user.id).order_by(Token.created_at.desc()).all()
    return [{"id": t.id, "name": t.name, "created_at": t.created_at, "last_used_at": t.last_used_at} for t in rows]


@router.post("/tokens")
def create_token(body: TokenIn, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    token = new_token()
    db.add(Token(user_id=user.id, name=body.name or "token", token_hash=hash_token(token), created_at=int(time.time() * 1000)))
    db.commit()
    return {"token": token}  # shown once


@router.delete("/tokens/{token_id}")
def delete_token(token_id: int, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    t = db.get(Token, token_id)
    if not t or t.user_id != user.id:
        raise HTTPException(404, "not_found")
    db.delete(t)
    db.commit()
    return {"ok": True}


# --- admin: users and server settings --------------------------------------

class UserCreateIn(BaseModel):
    username: str = Field(min_length=2, max_length=64)
    password: str = Field(min_length=8, max_length=256)
    role: str = Field(default="user", pattern="^(admin|user)$")


class UserPatchIn(BaseModel):
    role: str | None = Field(default=None, pattern="^(admin|user)$")
    password: str | None = Field(default=None, min_length=8, max_length=256)


@router.get("/users")
def list_users(_: User = Depends(ui_admin), db: Session = Depends(get_db)):
    return [
        {"id": u.id, "username": u.username, "role": u.role, "created_at": u.created_at}
        for u in db.query(User).order_by(User.username)
    ]


@router.post("/users")
def create_user(body: UserCreateIn, _: User = Depends(ui_admin), db: Session = Depends(get_db)):
    u = _create_user(db, body.username, body.password, body.role, must_change=True)
    return {"id": u.id, "username": u.username, "role": u.role}


@router.patch("/users/{user_id}")
def patch_user(user_id: int, body: UserPatchIn, admin: User = Depends(ui_admin), db: Session = Depends(get_db)):
    u = db.get(User, user_id)
    if not u:
        raise HTTPException(404, "not_found")
    if body.role is not None:
        if u.id == admin.id and body.role != "admin":
            raise HTTPException(400, "cannot_demote_self")
        u.role = body.role
    if body.password is not None:
        u.password_hash = hash_password(body.password)
        u.must_change_password = True
        db.query(Token).filter(Token.user_id == u.id).delete()
    db.commit()
    return {"ok": True}


@router.delete("/users/{user_id}")
def delete_user(user_id: int, admin: User = Depends(ui_admin), db: Session = Depends(get_db)):
    u = db.get(User, user_id)
    if not u:
        raise HTTPException(404, "not_found")
    if u.id == admin.id:
        raise HTTPException(400, "cannot_delete_self")
    # Global content stays available: hand it to the acting admin and bump the
    # revision so every client picks up the change.
    rev = next_rev(db)
    for model in (Bookmark, Collection, Board):
        for row in db.scalars(select(model).where(model.owner_id == u.id, model.scope == "global")):
            row.owner_id = admin.id
            row.rev = rev
    for bid in db.scalars(select(Bookmark.id).where(Bookmark.owner_id == u.id)):
        unindex_bookmark(db, bid)
        files.remove(bid)
        files.remove_archive(bid)
        previews.remove(bid)
    db.execute(delete(Bookmark).where(Bookmark.owner_id == u.id))
    db.execute(delete(Collection).where(Collection.owner_id == u.id))
    db.execute(delete(Board).where(Board.owner_id == u.id))
    db.execute(delete(Usage).where(Usage.user_id == u.id))
    db.execute(delete(Highlight).where(Highlight.user_id == u.id))
    db.execute(delete(Feed).where(Feed.user_id == u.id))
    db.execute(delete(BoardShare).where(BoardShare.user_id == u.id))
    for owned in db.scalars(select(Board.id).where(Board.owner_id == u.id)):
        shares.remove_all(db, owned)
    db.execute(delete(Token).where(Token.user_id == u.id))
    db.delete(u)
    db.commit()
    return {"ok": True}


class ServerSettingsIn(BaseModel):
    allow_registration: bool


@router.get("/server-settings")
def get_server_settings(_: User = Depends(ui_admin), db: Session = Depends(get_db)):
    return {"allow_registration": _allow_registration(db)}


@router.put("/server-settings")
def put_server_settings(body: ServerSettingsIn, _: User = Depends(ui_admin), db: Session = Depends(get_db)):
    row = db.get(Meta, "allow_registration")
    if row is None:
        row = Meta(key="allow_registration")
        db.add(row)
    row.value = "1" if body.allow_registration else "0"
    db.commit()
    return {"allow_registration": body.allow_registration}


# --- AI (admin config, per-user opt-in, tagging) ---------------------------

class AISettingsIn(BaseModel):
    provider: Literal["none", "claude", "openai", "local"] = "none"
    claude_model: str = Field(default="claude-haiku-5-5", max_length=100)
    claude_key: str | None = Field(default=None, max_length=2000)  # None keeps, "" removes
    openai_model: str = Field(default="gpt-4o-mini", max_length=100)
    openai_key: str | None = Field(default=None, max_length=2000)
    local_url: str = Field(default="", max_length=500)
    local_model: str = Field(default="", max_length=200)
    local_key: str | None = Field(default=None, max_length=2000)
    max_chars: int = Field(default=6000, ge=500, le=30000)
    language: str = Field(default="english", min_length=2, max_length=40)
    timeout: int = Field(default=30, ge=5, le=300)
    summaries: bool = False
    embed_provider: Literal["none", "openai", "local"] = "none"
    embed_model: str = Field(default="", max_length=120)


@router.get("/ai-settings")
def get_ai_settings(_: User = Depends(ui_admin), db: Session = Depends(get_db)):
    return ai.public_config(ai.load_config(db))


@router.put("/ai-settings")
def put_ai_settings(body: AISettingsIn, _: User = Depends(ui_admin), db: Session = Depends(get_db)):
    values = body.model_dump(exclude={"claude_key", "openai_key", "local_key"})
    values["summaries"] = int(body.summaries)
    if values["local_url"] and not ai.valid_local_url(values["local_url"]):
        raise HTTPException(422, "invalid_local_url")
    for key in ("claude_key", "openai_key", "local_key"):
        if getattr(body, key) is not None:
            values[key] = getattr(body, key).strip()
    ai.save_config(db, values)
    return ai.public_config(ai.load_config(db))


@router.post("/ai-test")
def test_ai(_: User = Depends(ui_admin), db: Session = Depends(get_db)):
    """Tiny round trip so the admin sees whether the key and model work."""
    try:
        reply = ai.complete(ai.load_config(db), "Reply with the single word: ok", "ping", max_tokens=10)
    except ai.AIError as e:
        return {"ok": False, "error": str(e)}
    return {"ok": True, "reply": reply.strip()[:40]}


@router.get("/ai-status")
def ai_status(user: User = Depends(ui_user), db: Session = Depends(get_db)):
    cfg = ai.load_config(db)
    return {"enabled": ai.is_enabled(cfg), "provider": cfg["provider"], "auto_tag": bool((user.settings or {}).get("ai_auto_tag")), "summaries": bool(cfg["summaries"]), "semantic": ai.embed_enabled(cfg)}


@router.put("/ai-auto-tag")
def put_auto_tag(body: dict, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    user.settings = {**(user.settings or {}), "ai_auto_tag": bool(body.get("enabled"))}
    db.commit()
    return {"auto_tag": user.settings["ai_auto_tag"]}


class AITagIn(BaseModel):
    ids: list[str] = Field(min_length=1, max_length=5)


_TAGS: dict[int, list[float]] = {}
_DISCOVER: dict[int, float] = {}


_IMPORT_AI: dict[int, float] = {}


class ImportAIIn(BaseModel):
    text: str = Field(min_length=1, max_length=aiimport.MAX_CHUNK)


@router.post("/import-ai")
def import_with_ai(body: ImportAIIn, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    """Read bookmarks out of any text with the AI provider. The browser saves the result like a normal import."""
    cfg = ai.load_config(db)
    if not ai.is_enabled(cfg):
        raise HTTPException(409, "ai_not_configured")
    now = time.time()
    if now - _IMPORT_AI.get(user.id, 0) < 1:
        raise HTTPException(429, "too_many_requests")
    _IMPORT_AI[user.id] = now
    try:
        return {"bookmarks": aiimport.extract(cfg, body.text)}
    except ai.AIError as e:
        raise HTTPException(502, str(e)) from None


class DiscoverIn(BaseModel):
    focus: str = Field(default="", max_length=100)


@router.post("/discover")
def discover_sites(body: DiscoverIn, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    """Suggest websites based on the user's bookmarks. Titles, domains and tags go to the AI provider."""
    cfg = ai.load_config(db)
    if not ai.is_enabled(cfg):
        raise HTTPException(409, "ai_not_configured")
    now = time.time()
    if now - _DISCOVER.get(user.id, 0) < 5:
        raise HTTPException(429, "too_many_requests")
    _DISCOVER[user.id] = now
    try:
        return {"sites": discover.suggest(db, user.id, cfg, body.focus.strip())}
    except ai.AIError as e:
        raise HTTPException(409 if str(e) == "no_bookmarks" else 502, str(e)) from None


@router.post("/ai/tag")
def ai_tag(body: AITagIn, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    """Tag (or re-tag) bookmarks now. Replaces only tags the AI added before."""
    cfg = ai.load_config(db)
    if not ai.is_enabled(cfg):
        raise HTTPException(409, "ai_not_configured")
    now = time.time()
    recent = [t for t in _TAGS.get(user.id, []) if now - t < 60]
    if len(recent) + len(body.ids) > 30:
        raise HTTPException(429, "too_many_requests")
    _TAGS[user.id] = recent + [now] * len(body.ids)
    results = []
    for bid in body.ids:
        bm = db.get(Bookmark, bid)
        if bm is None or bm.deleted or not (bm.owner_id == user.id or (bm.scope == "global" and user.role == "admin")):
            results.append({"id": bid, "ok": False, "error": "not_found"})
            continue
        try:
            results.append({"id": bid, "ok": True, "ai_tags": ai.tag_bookmark(db, bm, cfg)})
        except ai.AIError as e:
            db.rollback()
            results.append({"id": bid, "ok": False, "error": str(e)})
    return {"results": results}


class AISummarizeIn(BaseModel):
    ids: list[str] = Field(min_length=1, max_length=5)
    clear: bool = False


@router.post("/ai/summarize")
def ai_summarize(body: AISummarizeIn, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    """Write (or with `clear` remove) the AI summary of bookmarks you may edit."""
    cfg = ai.load_config(db)
    if not body.clear and not ai.is_enabled(cfg):
        raise HTTPException(409, "ai_not_configured")
    now = time.time()
    recent = [t for t in _TAGS.get(user.id, []) if now - t < 60]
    if not body.clear and len(recent) + len(body.ids) > 30:
        raise HTTPException(429, "too_many_requests")
    if not body.clear:
        _TAGS[user.id] = recent + [now] * len(body.ids)
    results = []
    for bid in body.ids:
        bm = db.get(Bookmark, bid)
        if bm is None or bm.deleted or not (bm.owner_id == user.id or (bm.scope == "global" and user.role == "admin")):
            results.append({"id": bid, "ok": False, "error": "not_found"})
            continue
        try:
            if body.clear:
                ai.clear_summary(db, bm)
                results.append({"id": bid, "ok": True, "summary": ""})
            else:
                results.append({"id": bid, "ok": True, "summary": ai.summarize_bookmark(db, bm, cfg)})
        except ai.AIError as e:
            db.rollback()
            results.append({"id": bid, "ok": False, "error": str(e)})
    return {"results": results}


# --- search and smart lists (web app) ---------------------------------------

@router.get("/search")
def ui_search(q: str = Query(default="", max_length=300), user: User = Depends(ui_user), db: Session = Depends(get_db)):
    """Full-text hits (title, url, notes, tags, page text, summary) as ids; the web app combines them with its local filters."""
    return {"ids": [b.id for b in search_bookmarks(db, user, q, limit=1000, shared=True)] if q.strip() else []}


class SmartListIn(BaseModel):
    id: str = Field(min_length=1, max_length=40, pattern=r"^[A-Za-z0-9_-]+$")
    name: str = Field(min_length=1, max_length=60)
    query: str = Field(min_length=1, max_length=300)


class SmartListsIn(BaseModel):
    lists: list[SmartListIn] = Field(max_length=50)


@router.get("/smart-lists")
def get_smart_lists(user: User = Depends(ui_user)):
    return {"lists": (user.settings or {}).get("smart_lists", [])}


@router.put("/smart-lists")
def put_smart_lists(body: SmartListsIn, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    user.settings = {**(user.settings or {}), "smart_lists": [item.model_dump() for item in body.lists]}
    db.commit()
    return {"lists": user.settings["smart_lists"]}


# --- notes and uploaded files ----------------------------------------------

def _editable(bm: Bookmark | None, user: User) -> bool:
    return bm is not None and not bm.deleted and (bm.owner_id == user.id or (bm.scope == "global" and user.role == "admin"))


@router.put("/bookmarks/{bid}/file")
async def upload_file(bid: str, request: Request, name: str = Query(default="", max_length=200), user: User = Depends(ui_user), db: Session = Depends(get_db)):
    """Attach an image (png, jpeg, gif, webp) or a PDF to a bookmark the client has already synced."""
    bm = db.get(Bookmark, bid)
    if not _editable(bm, user):
        raise HTTPException(404, "not_found")
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > files.MAX_FILE_BYTES:
        raise HTTPException(413, "file_too_large")
    data = bytearray()
    async for chunk in request.stream():
        data += chunk
        if len(data) > files.MAX_FILE_BYTES:
            raise HTTPException(413, "file_too_large")
    kind = files.sniff(bytes(data[:16]))
    if not data or kind is None:
        raise HTTPException(415, "unsupported_file")
    used = db.scalar(select(func.coalesce(func.sum(Bookmark.file_size), 0)).where(Bookmark.owner_id == user.id, Bookmark.deleted.is_(False))) or 0
    if used - (bm.file_size or 0) + len(data) > files.MAX_USER_BYTES:
        raise HTTPException(413, "quota_exceeded")
    files.save(bid, bytes(data))
    bm.kind, bm.file_mime = kind
    bm.file_name, bm.file_size = files.safe_name(name) or "file", len(data)
    if not bm.url.startswith("sbm:"):
        bm.url = f"sbm://file/{bid}"
    bm.title = bm.title or bm.file_name
    bm.updated_at = max(int(time.time() * 1000), (bm.updated_at or 0) + 1)
    bm.rev = next_rev(db)
    db.flush()
    index_bookmark(db, bm)
    db.commit()
    return {"ok": True, "kind": bm.kind, "file_name": bm.file_name, "file_mime": bm.file_mime, "file_size": bm.file_size}


@router.get("/bookmarks/{bid}/file")
def download_file(bid: str, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    bm = db.get(Bookmark, bid)
    path = files.path_for(bid)
    if not bm or not bm.file_name or path is None or not path.is_file() or not shares.can_view(db, user, bm):
        raise HTTPException(404, "not_found")
    headers = {"X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=3600"}
    if bm.file_mime.startswith("image/"):
        headers["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'; sandbox"
    return FileResponse(path, media_type=bm.file_mime, filename=bm.file_name, content_disposition_type="inline", headers=headers)


# --- reader copies, highlights and preferences ------------------------------

@router.get("/prefs")
def get_prefs(user: User = Depends(ui_user), db: Session = Depends(get_db)):
    return {"auto_archive": bool((user.settings or {}).get("auto_archive")), "auto_preview": previews.wants_preview(user),
            "preview_source": previews.wanted_source(user), "screenshots_available": bool(screenshot.get_url(db))}


@router.put("/prefs")
def put_prefs(body: dict, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    for key in ("auto_archive", "auto_preview"):
        if key in body:
            user.settings = {**(user.settings or {}), key: bool(body[key])}
    if body.get("preview_source") in ("image", "screenshot"):
        user.settings = {**(user.settings or {}), "preview_source": body["preview_source"]}
    db.commit()
    return get_prefs(user, db)


def _readable(bm: Bookmark | None, user: User, db: Session) -> bool:
    return shares.can_view(db, user, bm)


@router.post("/bookmarks/{bid}/archive")
def make_archive(bid: str, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    """Save (or refresh) the readable copy of a link you may edit."""
    bm = db.get(Bookmark, bid)
    if not _editable(bm, user):
        raise HTTPException(404, "not_found")
    now = time.time()
    recent = [t for t in _FETCHES.get(user.id, []) if now - t < 60]
    if len(recent) >= 20:
        raise HTTPException(429, "too_many_requests")
    _FETCHES[user.id] = recent + [now]
    try:
        return {"ok": True, "archived_at": archive.archive_bookmark(db, bm)}
    except archive.ArchiveError as e:
        db.rollback()
        return {"ok": False, "error": str(e)}


@router.get("/bookmarks/{bid}/archive")
def read_archive(bid: str, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    bm = db.get(Bookmark, bid)
    data = archive.load_archive(bid) if _readable(bm, user, db) and bm.archived_at else None
    if data is None:
        raise HTTPException(404, "not_found")
    return data


@router.delete("/bookmarks/{bid}/archive")
def delete_archive(bid: str, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    bm = db.get(Bookmark, bid)
    if not _editable(bm, user):
        raise HTTPException(404, "not_found")
    archive.remove_archive(db, bm)
    return {"ok": True}


class HighlightIn(BaseModel):
    text: str = Field(min_length=1, max_length=2000)
    note: str = Field(default="", max_length=2000)


class HighlightPatch(BaseModel):
    note: str = Field(max_length=2000)


def _hl(h: Highlight) -> dict:
    return {"id": h.id, "bookmark_id": h.bookmark_id, "text": h.text, "note": h.note, "created_at": h.created_at}


@router.get("/bookmarks/{bid}/highlights")
def list_highlights(bid: str, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    if not _readable(db.get(Bookmark, bid), user, db):
        raise HTTPException(404, "not_found")
    rows = db.scalars(select(Highlight).where(Highlight.user_id == user.id, Highlight.bookmark_id == bid).order_by(Highlight.created_at))
    return {"highlights": [_hl(h) for h in rows]}


@router.post("/bookmarks/{bid}/highlights")
def add_highlight(bid: str, body: HighlightIn, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    if not _readable(db.get(Bookmark, bid), user, db):
        raise HTTPException(404, "not_found")
    count = db.scalar(select(func.count()).select_from(Highlight).where(Highlight.user_id == user.id, Highlight.bookmark_id == bid)) or 0
    if count >= 200:
        raise HTTPException(409, "too_many_highlights")
    row = Highlight(id=uuid.uuid4().hex, user_id=user.id, bookmark_id=bid, text=" ".join(body.text.split()), note=body.note.strip(), created_at=int(time.time() * 1000))
    db.add(row)
    db.commit()
    return _hl(row)


@router.patch("/highlights/{hid}")
def edit_highlight(hid: str, body: HighlightPatch, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    row = db.get(Highlight, hid)
    if row is None or row.user_id != user.id:
        raise HTTPException(404, "not_found")
    row.note = body.note.strip()
    db.commit()
    return _hl(row)


@router.delete("/highlights/{hid}")
def delete_highlight(hid: str, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    row = db.get(Highlight, hid)
    if row is None or row.user_id != user.id:
        raise HTTPException(404, "not_found")
    db.delete(row)
    db.commit()
    return {"ok": True}


# --- rules ----------------------------------------------------------------------

class RuleAction(BaseModel):
    type: Literal["add_tag", "set_category", "add_board", "star", "pin", "set_status"]
    value: str = Field(default="", max_length=100)


class RuleIn(BaseModel):
    id: str = Field(min_length=1, max_length=40, pattern=r"^[A-Za-z0-9_-]+$")
    name: str = Field(default="", max_length=80)
    enabled: bool = True
    field: Literal["domain", "url", "title", "description", "tag", "any"]
    op: Literal["contains", "equals", "starts_with"] = "contains"
    value: str = Field(min_length=1, max_length=200)
    actions: list[RuleAction] = Field(min_length=1, max_length=10)


SETTINGS_BOOL = ("auto_archive", "auto_preview", "ai_auto_tag")


@router.get("/settings-export")
def export_settings(user: User = Depends(ui_user)):
    """Personal preferences only: no bookmarks, no keys, no tokens."""
    cur = user.settings or {}
    out: dict = {k: bool(cur[k]) for k in SETTINGS_BOOL if k in cur}
    if cur.get("preview_source") in ("image", "screenshot"):
        out["preview_source"] = cur["preview_source"]
    out["smart_lists"] = cur.get("smart_lists", [])
    out["rules"] = rules.get_rules(user)
    return out


@router.post("/settings-import")
def import_settings(body: dict, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    new = dict(user.settings or {})
    for key in SETTINGS_BOOL:
        if key in body:
            new[key] = bool(body[key])
    if body.get("preview_source") in ("image", "screenshot"):
        new["preview_source"] = body["preview_source"]
    try:
        if "smart_lists" in body:
            new["smart_lists"] = [item.model_dump() for item in SmartListsIn(lists=body["smart_lists"]).lists]
        if "rules" in body:
            new["rules"] = [r.model_dump() for r in RulesIn(rules=body["rules"]).rules]
    except ValueError:
        raise HTTPException(400, "invalid_settings")
    user.settings = new
    db.commit()
    return export_settings(user)


class RulesIn(BaseModel):
    rules: list[RuleIn] = Field(max_length=rules.MAX_RULES)


@router.get("/rules")
def get_rules(user: User = Depends(ui_user)):
    return {"rules": rules.get_rules(user)}


@router.put("/rules")
def put_rules(body: RulesIn, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    user.settings = {**(user.settings or {}), "rules": [r.model_dump() for r in body.rules]}
    db.commit()
    return {"rules": user.settings["rules"]}


@router.post("/rules/run")
def run_rules(user: User = Depends(ui_user), db: Session = Depends(get_db)):
    """Apply the enabled rules to all of your existing bookmarks (they normally only run on new ones)."""
    active = [r for r in rules.get_rules(user) if r.get("enabled", True)]
    changed = 0
    if active:
        rev = next_rev(db)
        for bm in db.scalars(select(Bookmark).where(Bookmark.owner_id == user.id, Bookmark.deleted.is_(False))):
            if bm.kind == "link" and rules.apply_rules(db, user, bm, active):
                bm.rev, bm.updated_at = rev, max(int(time.time() * 1000), (bm.updated_at or 0) + 1)
                db.flush()
                index_bookmark(db, bm)
                changed += 1
    db.commit()
    return {"changed": changed}


# --- feeds ----------------------------------------------------------------------

class FeedIn(BaseModel):
    url: str = Field(min_length=1, max_length=2000)
    tags: list[str] = Field(default_factory=list, max_length=10)
    collection_id: str | None = Field(default=None, max_length=64)


class FeedPatch(BaseModel):
    enabled: bool | None = None
    tags: list[str] | None = Field(default=None, max_length=10)
    collection_id: str | None = Field(default=None, max_length=64)
    title: str | None = Field(default=None, max_length=200)


def _feed(f: Feed) -> dict:
    return {"id": f.id, "url": f.url, "title": f.title, "tags": f.tags or [], "collection_id": f.collection_id, "enabled": f.enabled,
            "last_checked_at": f.last_checked_at, "last_error": f.last_error, "created_at": f.created_at}


def _clean_feed_tags(tags: list[str]) -> list[str]:
    return list(dict.fromkeys(t.strip().lower()[:64] for t in tags if t.strip()))


@router.get("/feeds")
def list_feeds(user: User = Depends(ui_user), db: Session = Depends(get_db)):
    return {"feeds": [_feed(f) for f in db.scalars(select(Feed).where(Feed.user_id == user.id).order_by(Feed.created_at))]}


@router.post("/feeds")
def add_feed(body: FeedIn, background: BackgroundTasks, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    url = body.url.strip()
    if urlparse(url).scheme not in ("http", "https") or not urlparse(url).hostname:
        raise HTTPException(422, "invalid_url")
    count = db.scalar(select(func.count()).select_from(Feed).where(Feed.user_id == user.id)) or 0
    if count >= feeds.MAX_FEEDS_PER_USER:
        raise HTTPException(409, "too_many_feeds")
    if db.scalar(select(Feed).where(Feed.user_id == user.id, Feed.url == url)):
        raise HTTPException(409, "feed_exists")
    try:  # check it now so the user learns about a wrong address immediately
        parsed = feeds.fetch_parsed(url)
    except feeds.FeedError as e:
        raise HTTPException(422, str(e)) from None
    feed = Feed(id=uuid.uuid4().hex, user_id=user.id, url=url, title=parsed["title"], tags=_clean_feed_tags(body.tags), collection_id=body.collection_id or None, created_at=int(time.time() * 1000))
    db.add(feed)
    db.commit()
    background.add_task(_poll_now, feed.id)
    return _feed(feed)


def _poll_now(feed_id: str) -> None:
    from ..db import SessionLocal

    with SessionLocal() as db:
        feed = db.get(Feed, feed_id)
        if feed is None:
            return
        try:
            ids = feeds.poll_feed(db, feed)
            feeds.after_created(feed.user_id, ids)
        except Exception:  # noqa: BLE001
            db.rollback()


@router.patch("/feeds/{fid}")
def edit_feed(fid: str, body: FeedPatch, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    feed = db.get(Feed, fid)
    if feed is None or feed.user_id != user.id:
        raise HTTPException(404, "not_found")
    if body.enabled is not None:
        feed.enabled = body.enabled
    if body.tags is not None:
        feed.tags = _clean_feed_tags(body.tags)
    if "collection_id" in body.model_fields_set:
        feed.collection_id = body.collection_id or None
    if body.title is not None:
        feed.title = body.title.strip()
    db.commit()
    return _feed(feed)


@router.post("/feeds/{fid}/refresh")
def refresh_feed(fid: str, background: BackgroundTasks, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    feed = db.get(Feed, fid)
    if feed is None or feed.user_id != user.id:
        raise HTTPException(404, "not_found")
    ids = feeds.poll_feed(db, feed)
    background.add_task(feeds.after_created, user.id, ids)
    return {"added": len(ids), "feed": _feed(feed)}


@router.delete("/feeds/{fid}")
def delete_feed(fid: str, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    feed = db.get(Feed, fid)
    if feed is None or feed.user_id != user.id:
        raise HTTPException(404, "not_found")
    db.delete(feed)
    db.commit()
    return {"ok": True}


# --- sharing collections ---------------------------------------------------------

class ShareIn(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    role: Literal["viewer", "editor"] = "viewer"


class SharesIn(BaseModel):
    shares: list[ShareIn] = Field(max_length=shares.MAX_SHARES)


@router.put("/boards/{bid}/shares")
def set_shares(bid: str, body: SharesIn, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    """Replace who a collection is shared with (owner only). Members see the bookmarks in it."""
    board = db.get(Board, bid)
    if board is None or board.deleted or board.owner_id != user.id or board.scope == "global":
        raise HTTPException(404, "not_found")
    wanted: dict[int, str] = {}
    for item in body.shares:
        target = db.scalar(select(User).where(User.username == item.username.strip().lower()))
        if target is None:
            raise HTTPException(422, f"unknown_user:{item.username.strip()[:64]}")
        if target.id == user.id:
            raise HTTPException(422, "cannot_share_with_self")
        wanted[target.id] = item.role
    before = shares.members(db, bid)
    shares.remove_all(db, bid)
    for uid, role in wanted.items():
        db.add(BoardShare(board_id=bid, user_id=uid, role=role))
    db.flush()
    # touch the board and its bookmarks so new members pull them; members that lost access reload
    rev = next_rev(db)
    board.rev = rev
    for row in db.scalars(select(Bookmark).where(Bookmark.id.in_(shares.shared_bookmark_ids(db, {bid})))):
        row.rev = rev
    shares.bump_epoch(db, set(before) ^ set(wanted) | {uid for uid in wanted if before.get(uid) != wanted[uid]})
    db.commit()
    return {"ok": True, "shared_with": [{"username": db.get(User, uid).username, "role": role} for uid, role in wanted.items()]}


@router.delete("/boards/{bid}/membership")
def leave_board(bid: str, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    """Stop seeing a collection somebody shared with you."""
    share = db.get(BoardShare, (bid, user.id))
    if share is None:
        raise HTTPException(404, "not_found")
    db.delete(share)
    shares.bump_epoch(db, {user.id})
    db.commit()
    return {"ok": True}


# --- semantic search ---------------------------------------------------------------

def _hit(bm: Bookmark, score: float) -> dict:
    return {"id": bm.id, "score": round(score, 3)}


@router.get("/semantic")
def semantic_search(q: str = Query(min_length=1, max_length=500), user: User = Depends(ui_user), db: Session = Depends(get_db)):
    cfg = ai.load_config(db)
    if not ai.embed_enabled(cfg):
        raise HTTPException(409, "embeddings_not_configured")
    now = time.time()
    recent = [t for t in _TAGS.get(user.id, []) if now - t < 60]
    if len(recent) >= 60:
        raise HTTPException(429, "too_many_requests")
    _TAGS[user.id] = recent + [now]
    try:
        return {"hits": [_hit(b, s) for b, s in semantic.search(db, user, cfg, q)]}
    except ai.AIError as e:
        raise HTTPException(502, str(e)) from None


@router.get("/bookmarks/{bid}/related")
def related_bookmarks(bid: str, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    cfg = ai.load_config(db)
    if not ai.embed_enabled(cfg) or not shares.can_view(db, user, db.get(Bookmark, bid)):
        return {"hits": []}
    return {"hits": [_hit(b, s) for b, s in semantic.related(db, user, cfg, bid)]}


@router.get("/semantic/status")
def semantic_status(user: User = Depends(ui_user), db: Session = Depends(get_db)):
    return semantic.status(db, user, ai.load_config(db))


@router.post("/semantic/index")
def semantic_index(user: User = Depends(ui_user), db: Session = Depends(get_db)):
    """Embeds up to one batch of your bookmarks that are not indexed yet; the web app calls it until `pending` is 0."""
    cfg = ai.load_config(db)
    if not ai.embed_enabled(cfg):
        raise HTTPException(409, "embeddings_not_configured")
    todo = semantic.pending(db, user, cfg)
    try:
        done = semantic.embed_bookmarks(db, cfg, todo[: semantic.BATCH * 2])
    except ai.AIError as e:
        db.rollback()
        return {"ok": False, "error": str(e), "pending": len(todo)}
    return {"ok": True, "done": done, "pending": max(len(todo) - done, 0)}


# --- preview images ------------------------------------------------------------------

@router.get("/bookmarks/{bid}/preview")
def get_preview(bid: str, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    return previews.response_for(db, user, bid)


@router.get("/previews/status")
def previews_status(user: User = Depends(ui_user), db: Session = Depends(get_db)):
    return previews.counts(db, user)


@router.post("/previews/backfill")
def previews_backfill(user: User = Depends(ui_user), db: Session = Depends(get_db)):
    """Fetch preview images for the next few of your bookmarks that have none; call until `pending` is 0."""
    todo = previews.pending(db, user)
    done = failed = 0
    for bm in todo[:6]:
        try:
            if previews.cache_preview(db, bm):
                done += 1
            else:
                failed += 1
        except screenshot.ScreenshotError:
            failed += 1
        except Exception:  # noqa: BLE001
            db.rollback()
            failed += 1
    return {"done": done, "failed": failed, "pending": max(len(todo) - done - failed, 0)}


@router.post("/previews/retry")
def previews_retry(user: User = Depends(ui_user), db: Session = Depends(get_db)):
    """Forget earlier failures so the backfill tries them again."""
    rev = next_rev(db)
    n = 0
    for bm in db.scalars(select(Bookmark).where(Bookmark.owner_id == user.id, Bookmark.preview_at == -1)):
        bm.preview_at, bm.rev = 0, rev
        n += 1
    db.commit()
    return {"reset": n}


class PreviewIn(BaseModel):
    source: Literal["image", "screenshot"] = "image"


@router.post("/bookmarks/{bid}/preview")
def make_preview(bid: str, body: PreviewIn, user: User = Depends(ui_user), db: Session = Depends(get_db)):
    """Make (or redo) the preview of one link you may edit, from the page image or a screenshot."""
    bm = db.get(Bookmark, bid)
    if not _editable(bm, user):
        raise HTTPException(404, "not_found")
    now = time.time()
    recent = [t for t in _FETCHES.get(user.id, []) if now - t < 60]
    if len(recent) >= 20:
        raise HTTPException(429, "too_many_requests")
    _FETCHES[user.id] = recent + [now]
    try:
        used = previews.cache_preview(db, bm, body.source, strict=True)
    except screenshot.ScreenshotError as e:
        return {"ok": False, "error": str(e)}
    return {"ok": bool(used), "source": used, "error": "" if used else "no_image_found"}


class ScreenshotSettingsIn(BaseModel):
    url: str = Field(default="", max_length=500)


@router.get("/screenshot-settings")
def get_screenshot_settings(_: User = Depends(ui_admin), db: Session = Depends(get_db)):
    return {"url": screenshot.get_url(db)}


@router.put("/screenshot-settings")
def put_screenshot_settings(body: ScreenshotSettingsIn, _: User = Depends(ui_admin), db: Session = Depends(get_db)):
    if body.url.strip() and not screenshot.valid_service_url(body.url):
        raise HTTPException(422, "invalid_service_url")
    screenshot.set_url(db, body.url)
    return {"url": screenshot.get_url(db)}


@router.post("/screenshot-test")
def test_screenshot(_: User = Depends(ui_admin), db: Session = Depends(get_db)):
    """Takes a screenshot of a public page so the admin sees whether the service works."""
    try:
        data = screenshot.capture(screenshot.get_url(db), "https://example.com/")
    except screenshot.ScreenshotError as e:
        return {"ok": False, "error": str(e)}
    sniffed = files.sniff(data[:16])
    return {"ok": bool(sniffed and sniffed[0] == "image"), "error": "" if sniffed else "not_an_image", "bytes": len(data)}
