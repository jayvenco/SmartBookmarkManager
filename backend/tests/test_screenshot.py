import base64
import http.server
import json
import threading

import pytest
from conftest import H, bm, make_user

from app.services import fetcher, previews, screenshot
from test_ai import cookie_login, pull, push

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")


class _Shots(http.server.BaseHTTPRequestHandler):
    seen: list = []
    fail = False

    def _reply(self):
        if _Shots.fail:
            self.send_response(500); self.end_headers(); return
        self.send_response(200); self.send_header("Content-Type", "image/png"); self.send_header("Content-Length", str(len(PNG))); self.end_headers(); self.wfile.write(PNG)

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        _Shots.seen.append(("POST", self.path, body))
        self._reply()

    def do_GET(self):
        _Shots.seen.append(("GET", self.path, None))
        self._reply()

    def log_message(self, *a):
        pass


@pytest.fixture()
def service():
    _Shots.seen, _Shots.fail = [], False
    srv = http.server.HTTPServer(("127.0.0.1", 0), _Shots)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_port}"
    srv.shutdown()


@pytest.fixture(autouse=True)
def public_pages(monkeypatch):
    monkeypatch.setattr(fetcher, "resolve_checked", lambda host, port: (host, port))


def test_browserless_style_post_and_template_get(service):
    assert screenshot.capture(service + "/", "https://page.test/a b") == PNG
    method, path, body = _Shots.seen[0]
    assert (method, path, body["url"]) == ("POST", "/screenshot", "https://page.test/a b")
    assert screenshot.capture(service + "/shot?url={url}", "https://page.test/x?y=1") == PNG
    assert _Shots.seen[1] == ("GET", "/shot?url=https%3A%2F%2Fpage.test%2Fx%3Fy%3D1", None)
    assert screenshot.capture(service + "/?token=abc", "https://page.test/")  # token in the query stays after /screenshot
    assert _Shots.seen[2][1] == "/screenshot?token=abc"


def test_private_targets_are_refused_before_the_service_is_called(service, monkeypatch):
    monkeypatch.undo()  # real resolve_checked again
    with pytest.raises(screenshot.ScreenshotError) as e:
        screenshot.capture(service, "http://127.0.0.1:8080/admin")
    assert str(e.value) == "blocked_address" and _Shots.seen == []
    with pytest.raises(screenshot.ScreenshotError):
        screenshot.capture("", "https://page.test/")


def test_settings_are_admin_only_and_validated(client, admin, service):
    make_user(client, admin, "zed")
    cookie_login(client, "zed", "password-1")
    assert client.get("/ui/screenshot-settings").status_code == 403
    cookie_login(client)
    assert client.put("/ui/screenshot-settings", headers=H, json={"url": "ftp://x"}).status_code == 422
    assert client.put("/ui/screenshot-settings", headers=H, json={"url": service}).json() == {"url": service}
    assert client.post("/ui/screenshot-test", headers=H).json()["ok"] is True
    assert client.get("/ui/prefs").json()["screenshots_available"] is True
    _Shots.fail = True
    assert client.post("/ui/screenshot-test", headers=H).json() == {"ok": False, "error": "service_http_500"}


def test_preview_source_screenshot_with_fallback_and_manual(client, admin, service, monkeypatch):
    monkeypatch.delenv("SBM_AUTO_PREVIEW")
    monkeypatch.setattr(fetcher, "fetch_meta", lambda url: {"ok": True, "image": "https://img.test/o.png", "description": "", "favicon": ""})
    monkeypatch.setattr(fetcher, "fetch_image", lambda url, max_bytes=0: PNG)
    cookie_login(client)
    client.put("/ui/screenshot-settings", headers=H, json={"url": service})
    assert client.put("/ui/prefs", headers=H, json={"preview_source": "screenshot"}).json()["preview_source"] == "screenshot"
    push(client, admin, bookmarks=[bm("bm-00000001", url="https://page.test/a", image="")])
    assert pull(client, admin)["bm-00000001"]["preview_at"] > 0
    assert _Shots.seen and _Shots.seen[0][0] == "POST"  # the screenshot service was used
    # service down: automatic mode falls back to the page image
    _Shots.fail = True
    push(client, admin, bookmarks=[bm("bm-00000002", url="https://page.test/b", image="")])
    assert pull(client, admin)["bm-00000002"]["preview_at"] > 0
    # explicit request reports the service error instead of hiding it
    r = client.post("/ui/bookmarks/bm-00000002/preview", headers=H, json={"source": "screenshot"}).json()
    assert r == {"ok": False, "error": "service_http_500"}
    _Shots.fail = False
    assert client.post("/ui/bookmarks/bm-00000002/preview", headers=H, json={"source": "screenshot"}).json() == {"ok": True, "source": "screenshot", "error": ""}
    assert client.post("/ui/bookmarks/bm-00000002/preview", headers=H, json={"source": "image"}).json()["source"] == "image"
    assert client.post("/ui/bookmarks/nope-00001/preview", headers=H, json={"source": "image"}).status_code == 404
