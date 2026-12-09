from conftest import H, bm, make_user

from app.services import archive, fetcher, files, reader
from test_ai import cookie_login, pull, push

ARTICLE = """<html><head><title>Quokkas explained</title><meta property="og:site_name" content="Zoo Daily"></head>
<body><nav><a href="/">Home</a><a href="/x">Menu item</a></nav>
<article><h1>Quokkas explained</h1><p>%s</p><ul><li>Smiles a lot</li></ul><blockquote>Happiest animal.</blockquote>
<pre>print("hi")
  indented</pre><img src="/pic.jpg" alt="A quokka"><img src="/t.gif" width="1" height="1">
<script>alert(1)</script><p onclick="evil()">Second <b>paragraph</b> with <a href="javascript:evil()">a link</a>.</p></article>
<footer>Copyright junk</footer></body></html>""" % ("Quokkas live on Rottnest Island. " * 20)


def test_reader_extracts_article_and_drops_junk():
    page = reader.parse(ARTICLE, "https://zoo.test/a/b")
    assert page["title"] == "Quokkas explained" and page["site"] == "Zoo Daily"
    kinds = [b["t"] for b in page["blocks"]]
    assert kinds[0] == "h1" and "li" in kinds and "quote" in kinds and "pre" in kinds
    text = " ".join(b["x"] for b in page["blocks"])
    assert "Home" not in text and "Copyright" not in text and "alert" not in text
    assert "Second paragraph with a link." in text
    imgs = [b for b in page["blocks"] if b["t"] == "img"]
    assert imgs == [{"t": "img", "x": "A quokka", "src": "https://zoo.test/pic.jpg"}]  # tracking pixel dropped
    assert all(set(b) <= {"t", "x", "src"} for b in page["blocks"])  # no markup, no attributes kept
    assert '  indented' in next(b["x"] for b in page["blocks"] if b["t"] == "pre")


def test_reader_without_article_tag_keeps_real_paragraphs():
    html = "<body><div>Menu</div><div><div>" + "A real paragraph with enough words to count. " * 3 + "</div></div></body>"
    blocks = reader.parse(html, "https://x.test")["blocks"]
    assert len(blocks) == 1 and blocks[0]["x"].startswith("A real paragraph")


def test_archive_flow_search_and_privacy(client, admin, monkeypatch):
    push(client, admin, bookmarks=[bm("bm-00000001", url="https://zoo.test/a")])
    monkeypatch.setattr(fetcher, "fetch_html", lambda url, max_bytes=0: (ARTICLE, url))
    cookie_login(client)
    assert client.get("/ui/bookmarks/bm-00000001/archive").status_code == 404
    r = client.post("/ui/bookmarks/bm-00000001/archive", headers=H).json()
    assert r["ok"] and r["archived_at"] > 0
    data = client.get("/ui/bookmarks/bm-00000001/archive").json()
    assert data["site"] == "Zoo Daily" and data["blocks"][0]["t"] == "h1"
    assert client.get("/ui/search", params={"q": "rottnest"}).json()["ids"] == ["bm-00000001"]  # copy text is searchable
    web = {b["id"]: b for b in client.get("/ui/sync?since=0").json()["bookmarks"]}
    assert web["bm-00000001"]["archived_at"] == r["archived_at"]
    # other users cannot read it
    make_user(client, admin, "zed")
    cookie_login(client, "zed", "password-1")
    assert client.get("/ui/bookmarks/bm-00000001/archive").status_code == 404
    assert client.post("/ui/bookmarks/bm-00000001/archive", headers=H).status_code == 404
    # delete removes the copy
    cookie_login(client)
    assert client.delete("/ui/bookmarks/bm-00000001/archive", headers=H).json() == {"ok": True}
    assert client.get("/ui/bookmarks/bm-00000001/archive").status_code == 404 and not files.archive_path("bm-00000001").exists()


def test_archive_errors_are_codes(client, admin, monkeypatch):
    push(client, admin, bookmarks=[bm("bm-00000001", url="https://zoo.test/a"), bm("note-0001", url="sbm://note/note-0001", kind="note")])
    cookie_login(client)

    def boom(url, max_bytes=0):
        raise fetcher.FetchError("blocked_address")

    monkeypatch.setattr(fetcher, "fetch_html", boom)
    assert client.post("/ui/bookmarks/bm-00000001/archive", headers=H).json() == {"ok": False, "error": "blocked_address"}
    assert client.post("/ui/bookmarks/note-0001/archive", headers=H).json() == {"ok": False, "error": "unsupported_url"}
    monkeypatch.setattr(fetcher, "fetch_html", lambda url, max_bytes=0: ("<html><body></body></html>", url))
    assert client.post("/ui/bookmarks/bm-00000001/archive", headers=H).json() == {"ok": False, "error": "no_content"}


def test_auto_archive_is_opt_in(client, admin, monkeypatch):
    monkeypatch.setattr(fetcher, "fetch_html", lambda url, max_bytes=0: (ARTICLE, url))
    cookie_login(client)
    push(client, admin, bookmarks=[bm("bm-00000001", url="https://a.test")])
    assert pull(client, admin)["bm-00000001"]["archived_at"] == 0
    assert client.put("/ui/prefs", headers=H, json={"auto_archive": True}).json() == {"auto_archive": True, "auto_preview": False}
    push(client, admin, bookmarks=[bm("bm-00000002", url="https://b.test")])
    assert pull(client, admin)["bm-00000002"]["archived_at"] > 0


def test_highlights_are_per_user_and_editable(client, admin):
    push(client, admin, bookmarks=[bm("bm-00000001", scope="global")])
    cookie_login(client)
    h1 = client.post("/ui/bookmarks/bm-00000001/highlights", headers=H, json={"text": "  quokkas   smile ", "note": "nice"}).json()
    assert h1["text"] == "quokkas smile"
    assert client.patch(f"/ui/highlights/{h1['id']}", headers=H, json={"note": "better"}).json()["note"] == "better"
    assert len(client.get("/ui/bookmarks/bm-00000001/highlights").json()["highlights"]) == 1
    make_user(client, admin, "zed")
    cookie_login(client, "zed", "password-1")  # global bookmark: readable, but highlights stay private
    assert client.get("/ui/bookmarks/bm-00000001/highlights").json() == {"highlights": []}
    assert client.delete(f"/ui/highlights/{h1['id']}", headers=H).status_code == 404
    cookie_login(client)
    assert client.delete(f"/ui/highlights/{h1['id']}", headers=H).json() == {"ok": True}
    assert client.post("/ui/bookmarks/nope-00001/highlights", headers=H, json={"text": "x"}).status_code == 404
