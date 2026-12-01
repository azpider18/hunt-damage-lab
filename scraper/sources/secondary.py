"""Secondary source: regular wiki article pages (rendered HTML, the infobox is parsed).

Used to fill what the primary source does not cover: world melee weapons it does not list
and the fact that world melee weapons can be thrown. Only plain article pages and their
pictures are requested (never the API, edit, search or file-description pages).
"""
from __future__ import annotations

import html as htmllib
import re

from ..diff import opaque_id

LISTING_PATH = "/wiki/World_Items"
MELEE_ANCHOR = "Melee_Weapons"

_HEADING_RE = re.compile(r"<h[1-6][^>]*>", re.I)
_ITEM_LINK_RE = re.compile(r'href="(/wiki/World_Items/[^"#?]+)"')
_TITLE_RE = re.compile(r'class="druid-title"[^>]*>(.*?)</div>', re.S)
_FIELD_RE = re.compile(r'class="druid-label[^"]*"[^>]*>(.*?)</div>\s*<div class="druid-data[^"]*"[^>]*>(.*?)</div>', re.S)
_MAIN_IMG_RE = re.compile(r'class="druid-main-image".*?<img[^>]*\ssrc="([^"]+)"', re.S)
_CONTENT_RE = re.compile(r'<div[^>]*class="[^"]*mw-parser-output[^"]*"[^>]*>(.*)', re.S)
_PARA_RE = re.compile(r"<p>(.*?)</p>", re.S)
_TAG_RE = re.compile(r"<[^>]+>")
_THROWABLE_RE = re.compile(r"can (?:now )?be thrown", re.I)
_THROW_KILLS_RE = re.compile(r"thrown [\w ]+? consistently kill hunters", re.I)


def text(fragment: str) -> str:
    """Plain text of an HTML fragment."""
    return re.sub(r"\s+", " ", htmllib.unescape(_TAG_RE.sub(" ", fragment))).strip()


def parse_melee_paths(listing_html: str) -> list[str]:
    """Item page paths listed under the "Melee Weapons" heading of the world items page."""
    start = listing_html.find(f'id="{MELEE_ANCHOR}"')
    if start < 0:
        return []
    nxt = _HEADING_RE.search(listing_html, listing_html.find(">", start) + 1)
    block = listing_html[start:nxt.start() if nxt else None]
    return list(dict.fromkeys(_ITEM_LINK_RE.findall(block)))


def parse_infobox(page_html: str) -> dict[str, str]:
    """{label: value} of the infobox, plus "Title"."""
    out = {text(k): text(v) for k, v in _FIELD_RE.findall(page_html)}
    if m := _TITLE_RE.search(page_html):
        out["Title"] = text(m.group(1))
    return out


def damage_value(raw: str | None) -> tuple[int | None, int | None]:
    """(exact, at_least): "27" -> (27, None); ">150" -> (None, 150); "?" or empty -> (None, None)."""
    raw = (raw or "").strip()
    if m := re.fullmatch(r"(\d+)", raw):
        return int(m.group(1)), None
    if m := re.fullmatch(r">\s*=?\s*(\d+)", raw):
        return None, int(m.group(1))
    return None, None


def slugify(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def normalize_world_melee(path: str, page_html: str) -> dict:
    box = parse_infobox(page_html)
    body = (_CONTENT_RE.search(page_html) or [None, page_html])[1]
    body_text = text(body)
    name = box.get("Title") or text(path.rsplit("/", 1)[-1].replace("_", " "))
    light, light_min = damage_value(box.get("Melee Damage"))
    heavy, heavy_min = damage_value(box.get("Heavy Melee Damage"))
    melee = {k: v for k, v in (("light", light), ("heavy", heavy), ("lightAtLeast", light_min),
                               ("heavyAtLeast", heavy_min)) if v is not None}
    first_para = next((text(p) for p in _PARA_RE.findall(body) if text(p)), None)
    img = _MAIN_IMG_RE.search(page_html)
    return {
        "id": slugify(name),
        "name": name,
        "kind": "melee",
        "section": "melee",
        "meleeDamage": melee or None,
        "throwable": bool(_THROWABLE_RE.search(body_text)),
        "throwKills": bool(_THROW_KILLS_RE.search(body_text)),
        "description": first_para,
        "imagePath": htmllib.unescape(img.group(1)) if img else None,  # e.g. /images/<file>.png?<hash>
        "_source_id": opaque_id(path),
    }
