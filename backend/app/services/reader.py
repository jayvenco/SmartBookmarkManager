"""Reader copy of a web page: the main text as a short list of safe blocks (heading, paragraph,
list item, quote, code, image). Nothing from the page is kept as markup, so showing it can never
run page code. Pure standard library."""

from html.parser import HTMLParser
from urllib.parse import urljoin, urlparse

SKIP = {"script", "style", "noscript", "svg", "template", "head", "nav", "footer", "form", "iframe", "aside", "button", "select", "dialog"}
BLOCK = {"p", "div", "section", "article", "main", "li", "ul", "ol", "blockquote", "pre", "tr", "td", "th", "table", "figure", "figcaption", "dd", "dt", "h1", "h2", "h3", "h4", "h5", "h6", "br", "hr", "header"}
HEADINGS = {"h1": "h1", "h2": "h2", "h3": "h3", "h4": "h4", "h5": "h4", "h6": "h4"}
MAX_BLOCKS = 600
MAX_CHARS = 150_000


class _Reader(HTMLParser):
    def __init__(self, base: str):
        super().__init__(convert_charrefs=True)
        self.base = base
        self.blocks: list[dict] = []
        self.title = ""
        self.site = ""
        self._buf: list[str] = []
        self._type = "p"
        self._skip = 0
        self._article = 0
        self._main = 0
        self._pre = 0
        self._in_title = False
        self._chars = 0

    # --- helpers
    def _flush(self) -> None:
        raw = "".join(self._buf)
        self._buf = []
        text = raw.strip("\n") if self._type == "pre" else " ".join(raw.split())
        kind, self._type = self._type, "quote" if self._quote else "p"
        if not text or len(self.blocks) >= MAX_BLOCKS or self._chars > MAX_CHARS:
            return
        if self.blocks and self.blocks[-1].get("x") == text:
            return
        self._chars += len(text)
        self.blocks.append({"t": kind, "x": text[:5000], "a": bool(self._article), "m": bool(self._main)})

    _quote = 0

    # --- parser callbacks
    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "title":
            self._in_title = True
        if tag == "meta" and not self.site:
            key = (a.get("property") or a.get("name") or "").lower()
            if key == "og:site_name":
                self.site = (a.get("content") or "").strip()[:100]
            elif key == "og:title" and not self.title:
                self.title = (a.get("content") or "").strip()[:300]
        if tag in SKIP:
            self._skip += 1
            return
        if self._skip:
            return
        if tag == "article":
            self._flush(); self._article += 1
        elif tag == "main" or a.get("role") == "main":
            self._flush(); self._main += 1
        if tag in BLOCK:
            self._flush()
            if tag in HEADINGS:
                self._type = HEADINGS[tag]
            elif tag == "li":
                self._type = "li"
            elif tag == "blockquote":
                self._quote += 1
                self._type = "quote"
            elif tag == "pre":
                self._pre += 1
                self._type = "pre"
            if tag == "hr":
                pass
        elif tag == "img":
            src = urljoin(self.base, (a.get("src") or "").strip())
            tiny = any((a.get(k) or "").isdigit() and int(a[k]) < 50 for k in ("width", "height"))  # tracking pixels, icons
            if urlparse(src).scheme in ("http", "https") and len(src) < 2000 and not tiny:
                self._flush()
                if len(self.blocks) < MAX_BLOCKS:
                    self.blocks.append({"t": "img", "x": " ".join((a.get("alt") or "").split())[:300], "src": src, "a": bool(self._article), "m": bool(self._main)})

    def handle_endtag(self, tag):
        if tag == "title":
            self._in_title = False
        if tag in SKIP:
            if self._skip:
                self._skip -= 1
            return
        if self._skip:
            return
        if tag in BLOCK:
            self._flush()
            if tag == "blockquote" and self._quote:
                self._quote -= 1
            if tag == "pre" and self._pre:
                self._pre -= 1
        if tag == "article" and self._article:
            self._article -= 1
        if tag == "main" and self._main:
            self._main -= 1

    def handle_data(self, data):
        if self._in_title and not self.title:
            self.title = " ".join(data.split())[:300]
            return
        if self._skip:
            return
        self._buf.append(data if self._pre else data.replace("\n", " "))

    def close(self):
        super().close()
        self._flush()


def parse(html: str, base_url: str) -> dict:
    """{"title", "site", "blocks": [{"t", "x", "src"?}]} with the main content chosen heuristically."""
    p = _Reader(base_url)
    try:
        p.feed(html)
        p.close()
    except Exception:  # noqa: BLE001 (broken markup must not break saving)
        pass

    def size(blocks):
        return sum(len(b["x"]) for b in blocks if b["t"] != "img")

    article = [b for b in p.blocks if b["a"]]
    main = [b for b in p.blocks if b["m"]]
    if size(article) >= 400:
        chosen = article
    elif size(main) >= 400:
        chosen = main
    else:  # no semantic container: keep real paragraphs and headings, drop menu crumbs
        chosen = [b for b in p.blocks if b["t"] in ("h1", "h2", "h3", "h4", "pre", "img") or len(b["x"]) >= 40]
    blocks = [{k: v for k, v in b.items() if k not in ("a", "m")} for b in chosen]
    return {"title": p.title, "site": p.site, "blocks": blocks}


def plain_text(blocks: list[dict], limit: int = 20000) -> str:
    return " ".join(b["x"] for b in blocks if b["t"] != "img")[:limit]
