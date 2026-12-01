"""Exports data/current/* to web/data/*.json (compact, only what the front end uses).

Usage:  python -m scraper.export_web
Also runs at the end of `python -m scraper.run` whenever data or pictures changed.
A file is only rewritten when its content changed (no empty commits).
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

from . import config
from .assets import local_icon, local_secondary_icon

WEAPON_FIELDS = ("id", "name", "familyId", "familyName", "section", "weaponType", "actionType", "slots", "ammo",
                 "damageSource", "baseDamage", "perHitDamage", "pellets", "displayDamage", "falloffCurve",
                 "damageFalloff", "dropRange", "muzzleVelocity", "cycleTime", "rpm", "reloadTime", "ammoLoaded",
                 "ammoReserve", "priceDollars", "meleeDamage", "cardStats", "zeroRange", "penetration",
                 "unlockRank", "customAmmoSlots")
AMMO_FIELDS = ("id", "name", "damageSource", "falloffCurve", "priceDollars", "stats")
WORLD_FIELDS = ("id", "name", "kind", "section", "weaponType", "damageSource", "baseDamage", "perHitDamage",
                "pellets", "displayDamage", "falloffCurve", "damageFalloff", "meleeDamage", "payload", "description",
                "throwable", "throwKills")
# filled from the secondary source when the primary one lacks them
EXTRA_FIELDS = ("name", "kind", "section", "meleeDamage", "throwable", "throwKills", "description")


def _load(name: str):
    p = config.DATA_DIR / "current" / name
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}


def _pick(rec: dict, fields) -> dict:
    return {k: rec.get(k) for k in fields if rec.get(k) not in (None, [], {})}


def _img(rec: dict) -> str | None:
    """Relative path of the local picture, only if it was already downloaded."""
    p = local_icon(rec.get("icon"))
    return f"img/weapons/{p.name}" if p and p.exists() else None


def _write_if_changed(path: Path, data) -> bool:
    text = json.dumps(data, ensure_ascii=False, separators=(",", ":"), sort_keys=True) + "\n"
    if path.exists() and path.read_text(encoding="utf-8") == text:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8", newline="\n")
    return True


def _stamp() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def export(log=print) -> list[str]:
    web_data = config.WEB_DATA_DIR  # read on every call (tests redirect it)
    weapons = _load("weapons.json")
    world = _load("world.json")
    extra = _load("world_extra.json")
    hunter = _load("constants.json").get("hunter", {})
    if not weapons or not hunter:
        raise RuntimeError("data/current is missing data: run `python -m scraper.run` first")

    w_out = []
    for slug, w in sorted(weapons.items()):
        rec = _pick(w, WEAPON_FIELDS)
        rec["slug"] = slug
        rec["ammoOptions"] = [_pick(a, AMMO_FIELDS) for a in w.get("ammoOptions") or []]
        if img := _img(w):
            rec["img"] = img
        w_out.append(rec)
    world_out = []
    for slug, w in sorted(world.items()):
        rec = _pick(w, WORLD_FIELDS)
        rec["slug"] = slug
        if img := _img(w):
            rec["img"] = img
        world_out.append(rec)
    by_slug = {r["slug"]: r for r in world_out}
    for slug, x in sorted(extra.items()):
        rec = by_slug.get(slug)
        if rec is None:  # item the primary source does not list
            rec = {"id": slug, "slug": slug}
            world_out.append(rec)
        for k in EXTRA_FIELDS:  # the primary source wins; the secondary only fills gaps
            if rec.get(k) in (None, [], {}) and x.get(k) not in (None, [], {}):
                rec[k] = x[k]
        if "img" not in rec and (p := local_secondary_icon(x.get("imagePath"))):
            rec["img"] = f"img/weapons/{p.name}"
    world_out.sort(key=lambda r: r["slug"])
    constants = {"hunterHealth": hunter.get("hunterHealth"), "zones": hunter.get("zones"),
                 "instaKill": hunter.get("instaKill")}
    patch = hunter.get("_patch") or next((w.get("_patch") for w in weapons.values() if w.get("_patch")), None)
    meta = {"patch": patch, "buildId": hunter.get("_buildId"), "dataGeneratedAt": hunter.get("_generatedAt"),
            "counts": {"weapons": len(w_out), "world": len(world_out)}}

    written = []
    for name, data in (("weapons.json", w_out), ("world.json", world_out), ("constants.json", constants)):
        if _write_if_changed(web_data / name, data):
            written.append(name)
    if written or not (web_data / "meta.json").exists():  # exportedAt only moves when data moved
        meta["exportedAt"] = _stamp()
        _write_if_changed(web_data / "meta.json", meta)
        written.append("meta.json")
    log(f"[web] {'updated: ' + ', '.join(written) if written else 'no changes'} -> web/data/")
    return written


if __name__ == "__main__":
    export()
