import base64

from conftest import H, bm, make_user

from app.services import fetcher, files, previews
from test_ai import cookie_login, pull, push

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")


def fake_web(monkeypatch, image_bytes=PNG, meta_image="https://img.test/og.png"):
    monkeypatch.setattr(fetcher, "fetch_meta", lambda url: {"ok": True, "image": meta_image, "description": "From page", "favicon": ""})
    monkeypatch.setattr(fetcher, "fetch_image", lambda url, max_bytes=0: image_bytes)


def test_auto_preview_on_new_bookmarks_and_served_privately(client, admin, monkeypatch):
    monkeypatch.delenv("SBM_AUTO_PREVIEW")
    fake_web(monkeypatch)
    push(client, admin, bookmarks=[bm("bm-00000001", url="https://a.test", image="")])
    got = pull(client, admin)["bm-00000001"]
    assert got["preview_at"] > 0 and got["image"] == "https://img.test/og.png" and got["description"] == "From page"
    cookie_login(client)
    r = client.get("/ui/bookmarks/bm-00000001/preview")
    assert r.status_code == 200 and r.content == PNG and r.headers["content-type"] == "image/png"
    assert "sandbox" in r.headers["content-security-policy"]
    make_user(client, admin, "zed")
    cookie_login(client, "zed", "password-1")
    assert client.get("/ui/bookmarks/bm-00000001/preview").status_code == 404
    # deleting the bookmark removes the cached file
    cookie_login(client)
    push(client, admin, bookmarks=[bm("bm-00000001", url="https://a.test", deleted=True, updated_at=10**13)])
    assert not previews.path_for("bm-00000001").exists()


def test_user_can_switch_previews_off(client, admin, monkeypatch):
    monkeypatch.delenv("SBM_AUTO_PREVIEW")
    fake_web(monkeypatch)
    cookie_login(client)
    assert client.put("/ui/prefs", headers=H, json={"auto_preview": False}).json()["auto_preview"] is False
    push(client, admin, bookmarks=[bm("bm-00000001", url="https://a.test")])
    assert pull(client, admin)["bm-00000001"]["preview_at"] == 0


def test_not_an_image_and_failures_are_marked_and_retried(client, admin, monkeypatch):
    push(client, admin, bookmarks=[bm("bm-00000001", url="https://a.test"), bm("note-0001", url="sbm://note/note-0001", kind="note")])
    cookie_login(client)
    fake_web(monkeypatch, image_bytes=b"<svg onload=alert(1)>")  # svg/html bodies are refused by sniffing
    assert client.get("/ui/previews/status").json() == {"total": 1, "pending": 1}
    r = client.post("/ui/previews/backfill", headers=H).json()
    assert r == {"done": 0, "failed": 1, "pending": 0}
    assert pull(client, admin)["bm-00000001"]["preview_at"] == -1
    assert client.get("/ui/bookmarks/bm-00000001/preview").status_code == 404
    assert client.post("/ui/previews/backfill", headers=H).json()["done"] == 0  # not retried automatically
    fake_web(monkeypatch)
    assert client.post("/ui/previews/retry", headers=H).json() == {"reset": 1}
    assert client.post("/ui/previews/backfill", headers=H).json() == {"done": 1, "failed": 0, "pending": 0}
    assert client.get("/ui/bookmarks/bm-00000001/preview").status_code == 200


def test_bearer_preview_requires_token_and_404s_without_image(client, admin):
    assert client.get("/api/v1/bookmarks/nope/preview").status_code == 401
    assert client.get("/api/v1/bookmarks/nope/preview", headers=admin).status_code == 404
