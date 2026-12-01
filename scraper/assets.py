"""Weapon pictures: downloaded once from the source into web/img/weapons/ (served by GitHub Pages).

The source names icons by content hash (/icons/<hash>.png, served as .webp), so a file that
already exists never changes: only new pictures are downloaded (incremental by design).
"""
from __future__ import annotations

import hashlib
import re
from pathlib import Path

from . import config

_ICON_RE = re.compile(r"^/icons/([0-9a-f]{8,})\.(?:png|webp|jpg)$")


def icon_filename(icon: str | None) -> str | None:
    m = _ICON_RE.match(icon or "")
    return f"{m.group(1)}.webp" if m else None


def local_icon(icon: str | None) -> Path | None:
    name = icon_filename(icon)
    return config.WEB_IMG_DIR / name if name else None


def secondary_icon_stem(image_path: str | None) -> str | None:
    """Local name (without extension) for a picture of the secondary source (its path carries a content hash)."""
    return f"w-{hashlib.sha1(image_path.encode('utf-8')).hexdigest()[:16]}" if image_path else None


def local_secondary_icon(image_path: str | None) -> Path | None:
    """Existing local copy (.webp when Pillow converted it, else the original .png)."""
    stem = secondary_icon_stem(image_path)
    if not stem:
        return None
    for ext in (".webp", ".png"):
        if (p := config.WEB_IMG_DIR / f"{stem}{ext}").exists():
            return p
    return None


def _to_webp(raw: bytes, dest_stem: Path) -> Path:
    """Saves a PNG as trimmed WEBP (with Pillow) or as is (without it)."""
    try:
        from PIL import Image
    except ImportError:
        out = dest_stem.with_suffix(".png")
        out.write_bytes(raw)
        return out
    import io
    out = dest_stem.with_suffix(".webp")
    with Image.open(io.BytesIO(raw)) as im:
        im.convert("RGBA").save(out, "WEBP", quality=92, method=6)
    trim_padding(out)
    return out


def trim_padding(path: Path, min_fill: float = 0.10, pad: float = 0.04) -> bool:
    """Crops the transparent margin of pictures whose content fills less than `min_fill` of the canvas
    (a few world items come as 1024x1024 with the object in the middle, so they look tiny).
    Optional: needs Pillow; without it nothing happens. Returns True if the file was rewritten."""
    try:
        from PIL import Image
    except ImportError:
        return False
    try:
        return _trim(Image, path, min_fill, pad)
    except Exception:  # unreadable picture: leave it untouched
        return False


def _trim(Image, path: Path, min_fill: float, pad: float) -> bool:
    with Image.open(path) as im:
        if im.mode != "RGBA":
            return False
        bbox = im.getchannel("A").getbbox()
        if not bbox:
            return False
        w, h = im.size
        if (bbox[2] - bbox[0]) * (bbox[3] - bbox[1]) >= min_fill * w * h:
            return False
        px, py = int((bbox[2] - bbox[0]) * pad), int((bbox[3] - bbox[1]) * pad)
        box = (max(0, bbox[0] - px), max(0, bbox[1] - py), min(w, bbox[2] + px), min(h, bbox[3] + py))
        cropped = im.crop(box)
    cropped.save(path, "WEBP", quality=92, method=6)
    return True


def trim_all(log=print) -> int:
    """One-off pass over the pictures already downloaded."""
    done = sum(trim_padding(p) for p in sorted(config.WEB_IMG_DIR.glob("*.webp")))
    log(f"[icons] trimmed {done} picture(s)")
    return done


def sync_icons(records: list[dict], client, log=print) -> int:
    """Downloads missing pictures. Returns how many were added."""
    config.WEB_IMG_DIR.mkdir(parents=True, exist_ok=True)
    added, failed = 0, 0
    for rec in records:
        name = icon_filename(rec.get("icon"))
        if not name or (config.WEB_IMG_DIR / name).exists():
            continue
        try:
            resp = client.get(f"{config.SOURCE_URL}/icons/{name}", conditional=False)
            if not resp.body.startswith(b"RIFF"):  # not a webp: skip rather than store an error page
                raise ValueError("response is not a webp image")
            (config.WEB_IMG_DIR / name).write_bytes(resp.body)
            trim_padding(config.WEB_IMG_DIR / name)
            added += 1
        except Exception as e:
            failed += 1
            log(f"  [icon error] {rec.get('id')}: {e}")
    if added or failed:
        log(f"[icons] +{added} downloaded" + (f" | {failed} failed" if failed else ""))
    return added


def sync_secondary_icons(records: list[dict], client, log=print) -> int:
    """Downloads missing pictures of the secondary source (new or changed pictures only)."""
    config.WEB_IMG_DIR.mkdir(parents=True, exist_ok=True)
    missing = sorted({r["imagePath"] for r in records if r.get("imagePath") and not local_secondary_icon(r["imagePath"])})
    if not missing or not config.SECONDARY_URL:
        return 0
    added, failed = 0, 0
    for path in missing:
        try:
            raw = client.get(config.SECONDARY_URL + path, conditional=False).body
            if not raw.startswith(b"\x89PNG"):
                raise ValueError("response is not a png image")
            _to_webp(raw, config.WEB_IMG_DIR / secondary_icon_stem(path))
            added += 1
        except Exception as e:
            failed += 1
            log(f"  [icon error] {path}: {e}")
    if added or failed:
        log(f"[icons] secondary +{added} downloaded" + (f" | {failed} failed" if failed else ""))
    return added


if __name__ == "__main__":
    trim_all()
