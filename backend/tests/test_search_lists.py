from conftest import H, bm, make_user

from test_ai import cookie_login, push


def test_ui_search_finds_page_text_and_is_scoped(client, admin):
    push(client, admin, bookmarks=[bm("bm-00000001", title="Plain"), bm("bm-00000002", title="Other")])
    other = make_user(client, admin, "dave")
    push(client, other, bookmarks=[bm("bm-00000009", title="Mine")])
    from app.db import SessionLocal
    from app.models import Bookmark
    from app.services.search import index_bookmark

    with SessionLocal() as db:  # page text is filled by the server, not pushed by clients
        for bid, text in (("bm-00000001", "all about quokkas"), ("bm-00000009", "quokkas too")):
            row = db.get(Bookmark, bid)
            row.content_text = text
            index_bookmark(db, row)
        db.commit()
    cookie_login(client)
    ids = client.get("/ui/search", params={"q": "quokka"}).json()["ids"]
    assert ids == ["bm-00000001"]  # dave's private bookmark is not visible
    assert client.get("/ui/search", params={"q": ""}).json()["ids"] == []


def test_smart_lists_roundtrip_validate_and_survive_api_settings(client, admin):
    cookie_login(client)
    assert client.get("/ui/smart-lists").json() == {"lists": []}
    lists = [{"id": "s1", "name": "Python unread", "query": "tag:python is:unread"}]
    assert client.put("/ui/smart-lists", headers=H, json={"lists": lists}).json() == {"lists": lists}
    assert client.get("/ui/smart-lists").json() == {"lists": lists}
    assert client.put("/ui/smart-lists", headers=H, json={"lists": [{"id": "bad id!", "name": "x", "query": "y"}]}).status_code == 422
    assert client.put("/ui/smart-lists", headers=H, json={"lists": [{"id": "s2", "name": "", "query": "y"}]}).status_code == 422
    # the extension's settings call must not wipe the lists
    r = client.get("/api/v1/settings", headers=admin).json()
    assert client.put("/api/v1/settings", headers=admin, json=r).status_code == 200
    assert client.get("/ui/smart-lists").json() == {"lists": lists}


def test_settings_export_import_roundtrip(client, admin):
    cookie_login(client)
    lists = [{"id": "s1", "name": "Py", "query": "tag:py"}]
    assert client.put("/ui/smart-lists", headers=H, json={"lists": lists}).status_code == 200
    client.put("/ui/prefs", headers=H, json={"auto_archive": True})
    exported = client.get("/ui/settings-export").json()
    assert exported["auto_archive"] is True and exported["smart_lists"][0]["name"] == "Py"
    client.put("/ui/smart-lists", headers=H, json={"lists": []})
    r = client.post("/ui/settings-import", headers=H, json=exported)
    assert r.status_code == 200 and r.json()["smart_lists"][0]["name"] == "Py"
    assert client.post("/ui/settings-import", headers=H, json={"rules": "nope"}).status_code == 400
