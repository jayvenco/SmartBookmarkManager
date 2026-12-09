"""Webpage screenshots through an external screenshot service the admin runs (for example a Browserless
container). The server image stays small: no browser is built in. Two kinds of endpoint are understood:

- a base URL such as `http://192.168.1.10:3000` (Browserless): `POST <base>/screenshot` with the page URL
- a template containing `{url}`, for example `http://host:8080/shot?url={url}` (plain GET returning an image)

The page address is checked here first (public hosts only), because the service fetches it, not us."""

import json
import os
import urllib.error
import urllib.request
from urllib.parse import quote, urlparse, urlunparse

from sqlalchemy.orm import Session

from ..models import Meta
from . import fetcher

KEY = "screenshot_url"
MAX_BYTES = 4 * 1024 * 1024


class ScreenshotError(Exception):
    """`str(e)` is a short code that is safe to show."""


def get_url(db: Session) -> str:
    row = db.get(Meta, KEY)
    return (row.value if row is not None else os.environ.get("SBM_SCREENSHOT_URL", "")).strip()


def set_url(db: Session, url: str) -> None:
    row = db.get(Meta, KEY) or Meta(key=KEY)
    row.value = url.strip()
    db.add(row)
    db.commit()


def valid_service_url(url: str) -> bool:
    u = urlparse(url.strip().replace("{url}", "x"))
    return u.scheme in ("http", "https") and bool(u.hostname)


def capture(service: str, page_url: str, timeout: int = 40) -> bytes:
    """Raw image bytes (the caller checks the real type). Raises ScreenshotError."""
    if not service:
        raise ScreenshotError("screenshots_not_configured")
    p = urlparse(page_url)
    if p.scheme not in ("http", "https") or not p.hostname:
        raise ScreenshotError("unsupported_url")
    try:
        fetcher.resolve_checked(p.hostname, p.port or (443 if p.scheme == "https" else 80))
    except fetcher.FetchError as e:
        raise ScreenshotError(str(e)) from None
    if "{url}" in service:
        req = urllib.request.Request(service.replace("{url}", quote(page_url, safe="")), headers={"Accept": "image/*"})
    else:
        base = urlparse(service)
        endpoint = urlunparse(base._replace(path=base.path.rstrip("/") + "/screenshot"))
        body = {"url": page_url, "options": {"type": "jpeg", "quality": 80, "fullPage": False}, "viewport": {"width": 1280, "height": 720}, "gotoOptions": {"waitUntil": "networkidle2", "timeout": 25000}}
        req = urllib.request.Request(endpoint, data=json.dumps(body).encode(), headers={"Content-Type": "application/json", "Accept": "image/*"}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:  # noqa: S310 (admin-configured service)
            data = resp.read(MAX_BYTES + 1)
    except urllib.error.HTTPError as e:
        raise ScreenshotError(f"service_http_{e.code}") from None
    except (urllib.error.URLError, TimeoutError, OSError):
        raise ScreenshotError("service_unreachable") from None
    if len(data) > MAX_BYTES:
        raise ScreenshotError("image_too_large")
    return data
