#!/usr/bin/env python3
"""Renders the logo (docs/logo.svg geometry) to the PNG sizes the extension, PWA and README need.
Pure standard library, supersampled; keep in sync with the SVG if the logo ever changes."""

import math
import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
C1, C2, STAR = (0x25, 0x63, 0xEB), (0x7C, 0x3A, 0xED), (0x4F, 0x46, 0xE5)
STAR_PTS = [(256, 140), (273, 187), (320, 204), (273, 221), (256, 268), (239, 221), (192, 204), (239, 187)]


def in_rounded_rect(x, y, x0, y0, x1, y1, r):
    if not (x0 <= x <= x1 and y0 <= y <= y1):
        return False
    cx = min(max(x, x0 + r), x1 - r)
    cy = min(max(y, y0 + r), y1 - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r


def in_polygon(x, y, pts):
    inside = False
    for i in range(len(pts)):
        (ax, ay), (bx, by) = pts[i], pts[i - 1]
        if (ay > y) != (by > y) and x < (bx - ax) * (y - ay) / (by - ay) + ax:
            inside = not inside
    return inside


def in_bookmark(x, y):
    if not (144 <= x <= 368 and 92 <= y):
        return False
    bottom = 424 - 82 * (1 - abs(x - 256) / 112)  # the V notch
    if y > bottom:
        return False
    # rounded top corners, radius 20
    cx = min(max(x, 164), 348)
    return not (y < 112 and (x - cx) ** 2 + (y - 112) ** 2 > 400)


def sample(x, y):
    """RGBA of the logo at a point of the 512x512 canvas."""
    if not in_rounded_rect(x, y, 0, 0, 512, 512, 112):
        return (0, 0, 0, 0)
    if in_polygon(x, y, STAR_PTS):
        return (*STAR, 255)
    if in_bookmark(x, y):
        return (255, 255, 255, 255)
    t = (x + y) / 1024
    return (*(round(a + (b - a) * t) for a, b in zip(C1, C2)), 255)


def render(size, ss=4):
    rows = []
    step = 512 / size
    for py in range(size):
        row = bytearray([0])
        for px in range(size):
            acc = [0, 0, 0, 0]
            for sy in range(ss):
                for sx in range(ss):
                    r, g, b, a = sample((px + (sx + 0.5) / ss) * step, (py + (sy + 0.5) / ss) * step)
                    acc[0] += r * a; acc[1] += g * a; acc[2] += b * a; acc[3] += a
            n = ss * ss
            alpha = acc[3] / n
            if acc[3]:
                row += bytes([round(acc[0] / acc[3]), round(acc[1] / acc[3]), round(acc[2] / acc[3]), round(alpha)])
            else:
                row += bytes([0, 0, 0, 0])
        rows.append(bytes(row))
    return rows


def png(size):
    raw = b"".join(render(size))

    def chunk(kind, data):
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)

    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


TARGETS = {
    ROOT / "extension/icons/16.png": 16, ROOT / "extension/icons/32.png": 32, ROOT / "extension/icons/48.png": 48, ROOT / "extension/icons/128.png": 128,
    ROOT / "backend/app/static/web/icon-192.png": 192, ROOT / "backend/app/static/web/icon-512.png": 512,
    ROOT / "backend/app/static/web/apple-touch-icon.png": 180, ROOT / "docs/logo.png": 512,
}

if __name__ == "__main__":
    cache = {}
    for path, size in TARGETS.items():
        cache.setdefault(size, png(size))
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(cache[size])
        print("wrote", path.relative_to(ROOT), size)
