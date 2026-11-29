import pytest
from conftest import H, bm, make_user

from app.services import feeds, fetcher
from test_ai import cookie_login, pull, push

RSS = """<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>Quokka News</title>
<item><title>Third &amp; last</title><link>https://news.test/3</link><guid>g3</guid><pubDate>Sat, 01 Mar 2025 10:00:00 GMT</pubDate><description>&lt;p&gt;Hello &lt;b&gt;world&lt;/b&gt;&lt;/p&gt;</description></item>
<item><title>Second</title><link>https://news.test/2</link><guid>g2</guid></item>
<item><title>Bad scheme</title><link>javascript:alert(1)</link></item>
<item><title>First</title><link>https://news.test/1</link><guid>g1</guid></item></channel></rss>"""
ATOM = """<feed xmlns="http://www.w3.org/2005/Atom"><title>Atom Blog</title>
<entry><title>Post</title><id>tag:x,1</id><link rel="alternate" href="/p/1"/><updated>2025-03-01T10:00:00Z</updated><summary>Short</summary></entry></feed>"""


def test_parse_rss_and_atom():
    r = feeds.parse_feed(RSS, "https://news.test/feed")
    assert r["title"] == "Quokka News" and [i["url"] for i in r["items"]] == ["https://news.test/3", "https://news.test/2", "https://news.test/1"]
    assert r["items"][0]["title"] == "Third & last" and r["items"][0]["description"] == "Hello world" and r["items"][0]["published"] > 0
    a = feeds.parse_feed(ATOM, "https://blog.test/feed.xml")
    assert a["title"] == "Atom Blog" and a["items"][0]["url"] == "https://blog.test/p/1" and a["items"][0]["key"] == "tag:x,1"


@pytest.mark.parametrize("bad", ['<!DOCTYPE x [<!ENTITY a "b">]><rss><channel><title>t</title></channel></rss>', "<html><body>no</body></html>", "not xml"])
def test_parse_rejects_dtd_and_non_feeds(bad):
    with pytest.raises(feeds.FeedError):
        feeds.parse_feed(bad, "https://x.test")


def test_feed_lifecycle_dedup_and_first_poll(client, admin, monkeypatch):
    monkeypatch.setattr(fetcher, "fetch_feed", lambda url: (RSS, url))
    cookie_login(client)
    r = client.post("/ui/feeds", headers=H, json={"url": "https://news.test/feed", "tags": ["News", " "]})
    assert r.status_code == 200 and r.json()["title"] == "Quokka News" and r.json()["tags"] == ["news"]
    fid = r.json()["id"]
    urls = lambda: sorted(b["url"] for b in client.get("/ui/sync?since=0").json()["bookmarks"])  # noqa: E731
    assert urls() == ["https://news.test/1", "https://news.test/2", "https://news.test/3"]  # added by the background poll
    got = {b["url"]: b for b in client.get("/ui/sync?since=0").json()["bookmarks"]}
    assert got["https://news.test/3"]["tags"] == ["news"] and got["https://news.test/3"]["status"] == "unread"
    assert client.post("/ui/feeds", headers=H, json={"url": "https://news.test/feed"}).status_code == 409
    # polling again adds nothing; a new item shows up once
    assert client.post(f"/ui/feeds/{fid}/refresh", headers=H).json()["added"] == 0
    monkeypatch.setattr(fetcher, "fetch_feed", lambda url: (RSS.replace("<item><title>First", '<item><title>Fourth</title><link>https://news.test/4</link><guid>g4</guid></item><item><title>First'), url))
    assert client.post(f"/ui/feeds/{fid}/refresh", headers=H).json()["added"] == 1
    assert client.post(f"/ui/feeds/{fid}/refresh", headers=H).json()["added"] == 0
    assert client.patch(f"/ui/feeds/{fid}", headers=H, json={"enabled": False, "tags": ["a"]}).json()["enabled"] is False
    assert client.delete(f"/ui/feeds/{fid}", headers=H).json() == {"ok": True}
    assert client.get("/ui/feeds").json() == {"feeds": []}
    assert len(urls()) == 4  # bookmarks stay


def test_feed_errors_and_privacy(client, admin, monkeypatch):
    cookie_login(client)
    assert client.post("/ui/feeds", headers=H, json={"url": "ftp://x.test/feed"}).status_code == 422

    def blocked(url):
        raise fetcher.FetchError("blocked_address")

    monkeypatch.setattr(fetcher, "fetch_feed", blocked)
    r = client.post("/ui/feeds", headers=H, json={"url": "http://192.168.1.5/feed"})
    assert r.status_code == 422 and r.json()["detail"] == "blocked_address"
    monkeypatch.setattr(fetcher, "fetch_feed", lambda url: (RSS, url))
    fid = client.post("/ui/feeds", headers=H, json={"url": "https://news.test/feed"}).json()["id"]
    make_user(client, admin, "zed")
    cookie_login(client, "zed", "password-1")
    assert client.get("/ui/feeds").json() == {"feeds": []}
    assert client.delete(f"/ui/feeds/{fid}", headers=H).status_code == 404


def test_rules_run_on_new_bookmarks_only(client, admin):
    cookie_login(client)
    cat = {"id": "cat-0000001", "name": "Dev", "created_at": 1, "updated_at": 1}
    push(client, admin, collections=[cat])
    rules = [
        {"id": "r1", "name": "GitHub", "field": "domain", "op": "equals", "value": "github.com", "actions": [{"type": "add_tag", "value": "Code"}, {"type": "set_category", "value": "cat-0000001"}, {"type": "star"}]},
        {"id": "r2", "field": "title", "op": "contains", "value": "tutorial", "actions": [{"type": "set_status", "value": "reading"}]},
        {"id": "r3", "enabled": False, "field": "any", "value": "example", "actions": [{"type": "pin"}]},
        {"id": "r4", "field": "domain", "op": "equals", "value": "evil.com", "actions": [{"type": "set_category", "value": "cat-nope"}]},
    ]
    assert client.put("/ui/rules", headers=H, json={"rules": rules}).status_code == 200
    assert client.put("/ui/rules", headers=H, json={"rules": [{"id": "x", "field": "bogus", "value": "v", "actions": [{"type": "star"}]}]}).status_code == 422
    push(client, admin, bookmarks=[bm("bm-00000001", url="https://www.github.com/a/b", title="Repo"), bm("bm-00000002", url="https://x.test/t", title="A Tutorial"), bm("bm-00000003", url="https://evil.com/")])
    got = pull(client, admin)
    assert got["bm-00000001"]["tags"] == ["code"] and got["bm-00000001"]["collection_id"] == "cat-0000001" and got["bm-00000001"]["starred"]
    assert got["bm-00000002"]["status"] == "reading" and not got["bm-00000002"]["pinned"]
    assert got["bm-00000003"]["collection_id"] is None  # unknown category ignored
    # editing later does not re-run rules ...
    push(client, admin, bookmarks=[bm("bm-00000001", url="https://www.github.com/a/b", title="Repo", tags=[], starred=False, updated_at=5000)])
    assert pull(client, admin)["bm-00000001"]["tags"] == []
    # ... but "run now" applies them to existing bookmarks
    assert client.post("/ui/rules/run", headers=H).json()["changed"] >= 1
    assert pull(client, admin)["bm-00000001"]["tags"] == ["code"]
