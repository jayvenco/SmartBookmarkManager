import base64

from conftest import H, bm, make_user

from app.services import files
from test_ai import cookie_login, pull, push

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")
PDF = b"%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF"


def note(id_, **kw):
    return bm(id_, url=f"sbm://note/{id_}", title="My note", notes="remember the quokka", kind="note", **kw)


def test_notes_sync_and_are_searchable_but_hidden_from_the_extension(client, admin):
    push(client, admin, bookmarks=[note("note-0001"), bm("bm-00000001")])
    got = pull(client, admin)  # Bearer = extension view: links only
    assert list(got) == ["bm-00000001"]
    cookie_login(client)
    web = {b["id"]: b for b in client.get("/ui/sync?since=0").json()["bookmarks"]}
    assert web["note-0001"]["kind"] == "note" and web["bm-00000001"]["kind"] == "link"
    assert client.get("/ui/search", params={"q": "quokka"}).json()["ids"] == ["note-0001"]


def test_old_client_push_keeps_kind(client, admin):
    push(client, admin, bookmarks=[note("note-0001")])
    cookie_login(client)
    body = {"since": 0, "bookmarks": [{"id": "note-0001", "url": "sbm://note/note-0001", "title": "renamed", "created_at": 1000, "updated_at": 5000}]}
    assert client.post("/ui/sync", headers=H, json=body).status_code == 200
    web = {b["id"]: b for b in client.get("/ui/sync?since=0").json()["bookmarks"]}
    assert web["note-0001"]["kind"] == "note" and web["note-0001"]["title"] == "renamed"


def test_upload_roundtrip_and_validation(client, admin):
    push(client, admin, bookmarks=[bm("file-0001", url="sbm://file/file-0001", title="", kind="image")])
    cookie_login(client)
    up = lambda data, bid="file-0001", name="pic.png": client.put(f"/ui/bookmarks/{bid}/file", params={"name": name}, headers=H, content=data)  # noqa: E731
    assert up(b"<svg onload=alert(1)>").status_code == 415
    assert up(b"").status_code == 415
    assert up(PNG, bid="missing-id-1").status_code == 404
    r = up(PNG, name="../../etc/pic?.png")
    assert r.status_code == 200 and r.json()["file_mime"] == "image/png" and "/" not in r.json()["file_name"]
    d = client.get("/ui/bookmarks/file-0001/file")
    assert d.status_code == 200 and d.content == PNG and d.headers["content-type"] == "image/png"
    assert d.headers["x-content-type-options"] == "nosniff" and "sandbox" in d.headers["content-security-policy"]
    # a PDF replaces the image and the bookmark becomes a pdf
    assert up(PDF, name="paper.pdf").json()["kind"] == "pdf"
    web = {b["id"]: b for b in client.get("/ui/sync?since=0").json()["bookmarks"]}
    assert web["file-0001"]["kind"] == "pdf" and web["file-0001"]["file_size"] == len(PDF)


def test_files_are_private_and_removed_with_the_bookmark(client, admin):
    push(client, admin, bookmarks=[bm("file-0001", url="sbm://file/file-0001", kind="image")])
    cookie_login(client)
    client.put("/ui/bookmarks/file-0001/file", params={"name": "a.png"}, headers=H, content=PNG)
    make_user(client, admin, "eve")
    cookie_login(client, "eve", "password-1")
    assert client.get("/ui/bookmarks/file-0001/file").status_code == 404
    assert client.put("/ui/bookmarks/file-0001/file", headers=H, content=PNG).status_code == 404
    cookie_login(client)
    assert files.path_for("file-0001").is_file()
    push(client, admin, bookmarks=[bm("file-0001", url="sbm://file/file-0001", kind="image", deleted=True, updated_at=10**13)])
    assert not files.path_for("file-0001").exists()


def test_upload_limits(client, admin, monkeypatch):
    push(client, admin, bookmarks=[bm("file-0001", url="sbm://file/file-0001", kind="image")])
    cookie_login(client)
    monkeypatch.setattr(files, "MAX_FILE_BYTES", 10)
    assert client.put("/ui/bookmarks/file-0001/file", headers=H, content=PNG).status_code == 413
    monkeypatch.setattr(files, "MAX_FILE_BYTES", 10**6)
    monkeypatch.setattr(files, "MAX_USER_BYTES", 10)
    assert client.put("/ui/bookmarks/file-0001/file", headers=H, content=PNG).status_code == 413
