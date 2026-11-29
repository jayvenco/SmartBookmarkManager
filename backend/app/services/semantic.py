"""Semantic search: one embedding vector per bookmark, compared with a dot product in Python.
Fine for personal libraries (thousands of bookmarks); no vector database needed."""

import array
import hashlib
import math
import operator
import time

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..models import Bookmark, Embedding, User
from . import ai, shares

BATCH = 16
MIN_SCORE = 0.2


def index_text(bm: Bookmark) -> str:
    parts = [bm.title or "", bm.description or "", bm.summary or "", " ".join(bm.tags or []), (bm.notes or "")[:1500], (bm.content_text or "")[:3000]]
    if (bm.kind or "link") == "link":
        parts.insert(1, bm.url or "")
    return "\n".join(p for p in parts if p)[:6000]


def _hash(model: str, text: str) -> str:
    return hashlib.sha1(f"{model}\0{text}".encode()).hexdigest()


def pack(vector: list[float]) -> bytes:
    norm = math.sqrt(sum(x * x for x in vector)) or 1.0
    return array.array("f", (x / norm for x in vector)).tobytes()


def unpack(blob: bytes) -> array.array:
    a = array.array("f")
    a.frombytes(blob)
    return a


def _dot(a, b) -> float:
    return sum(map(operator.mul, a, b)) if len(a) == len(b) else 0.0


def pending(db: Session, user: User, cfg: dict) -> list[Bookmark]:
    """The user's bookmarks that have no vector yet (or whose text or the model changed)."""
    model = ai.embed_model(cfg)
    have = {bid: h for bid, h in db.execute(select(Embedding.bookmark_id, Embedding.text_hash).where(Embedding.model == model))}
    out = []
    for bm in db.scalars(select(Bookmark).where(Bookmark.owner_id == user.id, Bookmark.deleted.is_(False))):
        text = index_text(bm)
        if text and have.get(bm.id) != _hash(model, text):
            out.append(bm)
    return out


def status(db: Session, user: User, cfg: dict) -> dict:
    todo = len(pending(db, user, cfg))
    total = db.scalar(select(func.count()).select_from(Bookmark).where(Bookmark.owner_id == user.id, Bookmark.deleted.is_(False))) or 0
    return {"enabled": ai.embed_enabled(cfg), "total": total, "pending": todo}


def embed_bookmarks(db: Session, cfg: dict, bookmarks: list[Bookmark]) -> int:
    """Embeds and stores vectors for these bookmarks (one provider call per batch). Returns how many were stored."""
    model, stored = ai.embed_model(cfg), 0
    items = [(bm, index_text(bm)) for bm in bookmarks]
    items = [(bm, t) for bm, t in items if t]
    for i in range(0, len(items), BATCH):
        chunk = items[i : i + BATCH]
        vectors = ai.embed(cfg, [t for _, t in chunk])
        for (bm, text), vec in zip(chunk, vectors):
            row = db.get(Embedding, bm.id) or Embedding(bookmark_id=bm.id)
            row.model, row.text_hash, row.vector, row.updated_at = model, _hash(model, text), pack(vec), int(time.time() * 1000)
            db.add(row)
            stored += 1
        db.commit()
    return stored


def _candidates(db: Session, user: User, model: str):
    cond = shares.visible_bookmarks(db, user)
    stmt = select(Bookmark, Embedding.vector).join(Embedding, Embedding.bookmark_id == Bookmark.id).where(Bookmark.deleted.is_(False), Embedding.model == model, cond)
    return db.execute(stmt).all()


def search(db: Session, user: User, cfg: dict, query: str, limit: int = 30) -> list[tuple[Bookmark, float]]:
    q = unpack(pack(ai.embed(cfg, [query[:2000]])[0]))
    scored = [(bm, _dot(q, unpack(blob))) for bm, blob in _candidates(db, user, ai.embed_model(cfg))]
    scored = [x for x in scored if x[1] >= MIN_SCORE]
    scored.sort(key=lambda x: -x[1])
    return scored[:limit]


def related(db: Session, user: User, cfg: dict, bookmark_id: str, limit: int = 6) -> list[tuple[Bookmark, float]]:
    model = ai.embed_model(cfg)
    mine = db.get(Embedding, bookmark_id)
    if mine is None or mine.model != model:
        return []
    q = unpack(mine.vector)
    scored = [(bm, _dot(q, unpack(blob))) for bm, blob in _candidates(db, user, model) if bm.id != bookmark_id]
    scored = [x for x in scored if x[1] >= 0.35]
    scored.sort(key=lambda x: -x[1])
    return scored[:limit]
