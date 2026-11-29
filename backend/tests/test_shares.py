from conftest import H, bm, make_user

from test_ai import cookie_login, pull, push

BOARD = {"id": "board-0001", "name": "Trip", "created_at": 1, "updated_at": 1}


def pulled(client, auth):
    return client.get("/api/v1/sync?since=0", headers=auth).json()


def web(client, since=0):
    return client.get(f"/ui/sync?since={since}").json()


def setup(client, admin):
    """admin owns a board with one bookmark; ann and bob exist."""
    ann = make_user(client, admin, "ann")
    bob = make_user(client, admin, "bob")
    push(client, admin, boards=[BOARD], bookmarks=[bm("bm-00000001", url="https://a.test", boards=["board-0001"]), bm("bm-00000002", url="https://private.test")])
    return ann, bob


def test_sharing_gives_members_the_bookmarks_in_the_board_only(client, admin):
    ann, bob = setup(client, admin)
    cookie_login(client)
    r = client.put("/ui/boards/board-0001/shares", headers=H, json={"shares": [{"username": "Ann", "role": "viewer"}, {"username": "bob", "role": "editor"}]})
    assert r.status_code == 200
    mine = web(client)["boards"][0]
    assert mine["my_role"] == "owner" and {s["username"]: s["role"] for s in mine["shared_with"]} == {"ann": "viewer", "bob": "editor"}
    cookie_login(client, "ann", "password-1")
    data = web(client)
    assert [b["id"] for b in data["bookmarks"]] == ["bm-00000001"]  # not the private one
    assert data["boards"][0]["my_role"] == "viewer" and data["boards"][0]["owner_name"] == "admin"
    assert client.get("/ui/search", params={"q": "a.test"}).json()["ids"] == ["bm-00000001"]
    # the browser extension never sees shared collections
    assert pulled(client, ann)["bookmarks"] == [] and pulled(client, ann)["boards"] == []


def test_roles_are_enforced_on_adding_bookmarks(client, admin):
    ann, bob = setup(client, admin)
    cookie_login(client)
    client.put("/ui/boards/board-0001/shares", headers=H, json={"shares": [{"username": "ann", "role": "viewer"}, {"username": "bob", "role": "editor"}]})
    # viewer cannot put her bookmark into the board; editor can
    cookie_login(client, "ann", "password-1")
    client.post("/ui/sync", headers=H, json={"since": 0, "bookmarks": [bm("ann-0000001", url="https://ann.test", boards=["board-0001"])]})
    assert [b for b in web(client)["bookmarks"] if b["id"] == "ann-0000001"][0]["boards"] == []
    cookie_login(client, "bob", "password-1")
    client.post("/ui/sync", headers=H, json={"since": 0, "bookmarks": [bm("bob-0000001", url="https://bob.test", boards=["board-0001"])]})
    assert [b for b in web(client)["bookmarks"] if b["id"] == "bob-0000001"][0]["boards"] == ["board-0001"]
    # now the owner and the viewer see bob's bookmark, but cannot edit it
    cookie_login(client, "ann", "password-1")
    ids = {b["id"] for b in web(client)["bookmarks"]}
    assert {"bm-00000001", "bob-0000001"} <= ids
    r = client.post("/ui/sync", headers=H, json={"since": 0, "bookmarks": [bm("bob-0000001", url="https://evil.test", updated_at=10**13)]})
    assert r.json()["rejected"][0]["reason"] == "forbidden"


def test_unsharing_bumps_epoch_and_hides_things(client, admin):
    ann, bob = setup(client, admin)
    cookie_login(client)
    client.put("/ui/boards/board-0001/shares", headers=H, json={"shares": [{"username": "ann", "role": "viewer"}]})
    cookie_login(client, "ann", "password-1")
    epoch = web(client)["epoch"]
    cookie_login(client)
    assert client.put("/ui/boards/board-0001/shares", headers=H, json={"shares": []}).status_code == 200
    cookie_login(client, "ann", "password-1")
    after = web(client)
    assert after["epoch"] > epoch  # client must drop its cache and reload
    assert web(client, since=0)["bookmarks"] == [] and web(client)["boards"] == []
    # leaving a shared board by yourself
    cookie_login(client)
    client.put("/ui/boards/board-0001/shares", headers=H, json={"shares": [{"username": "ann", "role": "viewer"}]})
    cookie_login(client, "ann", "password-1")
    assert client.delete("/ui/boards/board-0001/membership", headers=H).json() == {"ok": True}
    assert web(client)["bookmarks"] == []


def test_share_validation_and_ownership(client, admin):
    ann, bob = setup(client, admin)
    cookie_login(client)
    assert client.put("/ui/boards/board-0001/shares", headers=H, json={"shares": [{"username": "ghost"}]}).json()["detail"] == "unknown_user:ghost"
    assert client.put("/ui/boards/board-0001/shares", headers=H, json={"shares": [{"username": "admin"}]}).status_code == 422
    assert client.put("/ui/boards/nope-00001/shares", headers=H, json={"shares": []}).status_code == 404
    cookie_login(client, "ann", "password-1")
    assert client.put("/ui/boards/board-0001/shares", headers=H, json={"shares": [{"username": "bob"}]}).status_code == 404  # not the owner


def test_shared_member_can_read_archive_and_file(client, admin):
    ann, bob = setup(client, admin)
    cookie_login(client)
    client.put("/ui/boards/board-0001/shares", headers=H, json={"shares": [{"username": "ann", "role": "viewer"}]})
    from app.services import files

    files.ARCHIVE_DIR.mkdir(parents=True, exist_ok=True)
    (files.ARCHIVE_DIR / "bm-00000001.json").write_text('{"url":"https://a.test","title":"T","site":"","saved_at":1,"blocks":[{"t":"p","x":"hello"}]}')
    from app.db import SessionLocal
    from app.models import Bookmark

    with SessionLocal() as db:
        db.get(Bookmark, "bm-00000001").archived_at = 5
        db.commit()
    cookie_login(client, "ann", "password-1")
    assert client.get("/ui/bookmarks/bm-00000001/archive").json()["blocks"][0]["x"] == "hello"
    assert client.get("/ui/bookmarks/bm-00000002/archive").status_code == 404
