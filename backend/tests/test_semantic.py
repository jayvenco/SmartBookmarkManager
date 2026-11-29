import zlib

from conftest import H, bm, make_user

from app.services import ai, semantic
from test_ai import cookie_login, pull, push

DIM = 64


def fake_embed(cfg, texts):
    """Bag-of-words hashing: texts that share words get similar vectors."""
    out = []
    for t in texts:
        v = [0.0] * DIM
        for w in t.lower().split():
            v[zlib.crc32(w.encode()) % DIM] += 1.0
        out.append(v)
    return out


def configure(client, **over):
    body = {"provider": "none", "embed_provider": "local", "local_url": "http://127.0.0.1:9/v1", "embed_model": "toy", **over}
    r = client.put("/ui/ai-settings", headers=H, json=body)
    assert r.status_code == 200, r.text
    return r.json()


def test_semantic_is_off_until_configured(client, admin):
    cookie_login(client)
    assert client.get("/ui/ai-status").json()["semantic"] is False
    assert client.get("/ui/semantic", params={"q": "x"}).status_code == 409
    assert client.post("/ui/semantic/index", headers=H).status_code == 409
    assert client.get("/ui/bookmarks/bm-00000001/related").json() == {"hits": []}
    assert configure(client)["semantic"] is True


def test_index_search_related_and_staleness(client, admin, monkeypatch):
    monkeypatch.setattr(ai, "embed", fake_embed)
    push(client, admin, bookmarks=[
        bm("bm-00000001", url="https://a.test", title="rust ownership borrowing tutorial", tags=["rust"]),
        bm("bm-00000002", url="https://b.test", title="rust lifetimes borrowing guide"),
        bm("bm-00000003", url="https://c.test", title="sourdough bread baking recipe"),
    ])
    cookie_login(client)
    configure(client)
    assert client.get("/ui/semantic/status").json() == {"enabled": True, "total": 3, "pending": 3}
    r = client.post("/ui/semantic/index", headers=H).json()
    assert r == {"ok": True, "done": 3, "pending": 0}
    hits = client.get("/ui/semantic", params={"q": "borrowing in rust"}).json()["hits"]
    got = [h["id"] for h in hits]
    assert set(got[:2]) == {"bm-00000001", "bm-00000002"} and "bm-00000003" not in got
    rel = client.get("/ui/bookmarks/bm-00000001/related").json()["hits"]
    assert [h["id"] for h in rel] == ["bm-00000002"]
    # editing the text makes the vector stale; a new model makes everything stale
    push(client, admin, bookmarks=[bm("bm-00000003", url="https://c.test", title="rust borrowing bread", updated_at=5000)])
    assert client.get("/ui/semantic/status").json()["pending"] == 1
    configure(client, embed_model="other")
    assert client.get("/ui/semantic/status").json()["pending"] == 3
    assert client.get("/ui/semantic", params={"q": "rust"}).json()["hits"] == []  # old-model vectors are ignored


def test_semantic_respects_visibility_and_errors(client, admin, monkeypatch):
    monkeypatch.setattr(ai, "embed", fake_embed)
    other = make_user(client, admin, "zed")
    push(client, other, bookmarks=[bm("zed-0000001", url="https://z.test", title="secret quokka plans")])
    push(client, admin, bookmarks=[bm("bm-00000001", url="https://a.test", title="quokka facts")])
    cookie_login(client, "zed", "password-1")
    cookie_login(client)
    configure(client)
    client.post("/ui/semantic/index", headers=H)
    cookie_login(client, "zed", "password-1")
    # zed is not admin, so cannot index through admin config but can use it
    assert client.post("/ui/semantic/index", headers=H).json()["done"] == 1
    ids = [h["id"] for h in client.get("/ui/semantic", params={"q": "quokka"}).json()["hits"]]
    assert ids == ["zed-0000001"]  # admin's private bookmark is not visible to zed

    def boom(cfg, texts):
        raise ai.AIError("provider_unreachable")

    monkeypatch.setattr(ai, "embed", boom)
    assert client.get("/ui/semantic", params={"q": "quokka"}).status_code == 502


def test_embed_wire_format(monkeypatch):
    seen = {}

    def fake_post(url, headers, body, timeout):
        seen.update(url=url, headers=headers, body=body)
        return {"data": [{"index": 1, "embedding": [0, 1]}, {"index": 0, "embedding": [1, 0]}]}

    monkeypatch.setattr(ai, "_post", fake_post)
    cfg = {**ai.DEFAULTS, "embed_provider": "openai", "openai_key": "sk-x"}
    assert ai.embed(cfg, ["a", "b"]) == [[1.0, 0.0], [0.0, 1.0]]
    assert seen["url"].endswith("/v1/embeddings") and seen["body"]["model"] == "text-embedding-3-small" and seen["headers"]["Authorization"] == "Bearer sk-x"
    cfg = {**ai.DEFAULTS, "embed_provider": "local", "local_url": "http://h:11434/v1/", "embed_model": "nomic-embed-text"}
    ai.embed(cfg, ["a", "b"])
    assert seen["url"] == "http://h:11434/v1/embeddings" and seen["body"]["model"] == "nomic-embed-text"
