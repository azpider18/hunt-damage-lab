"""Primary source (SvelteKit site; its URL lives only in config.SOURCE_URL).

- Cheap triggers: /updated.json ({"updatedOn": ...}) and /_app/version.json (site build).
- Listing: /weapons/ (HTML) -> slugs of active weapons.
- Detail: /weapons/<slug>/__data.json (devalue) -> 'weapon' object with stats, falloffCurve and ammo options.
- World: /weapons/world/ (HTML) -> slugs; /weapons/world/<slug>/__data.json -> 'page.weapon' (weapons) or 'gear.row' (traps/utilities).
- Constants: /_app/boot.js (fixed URL) maps 'data-weapon-tables' -> hashed JS module holding hunterZones and hunterHealth.
- Removed weapons: out of scope (no longer in the game).
"""
from __future__ import annotations

import json
import re
from typing import Any

from ..devalue import unflatten
from ..diff import opaque_id
from ..jsmodule import parse_json_module

SLUG_RE = re.compile(r'href="/weapons/([a-z0-9][a-z0-9-]*)/"')
NOT_WEAPONS = {"world", "removed"}
PATCH_RE = re.compile(r"/patches/([0-9-]+)/?")
WORLD_SLUG_RE = re.compile(r'href="/weapons/world/([a-z0-9][a-z0-9-]*)/"')
WEAPON_TABLES_RE = re.compile(r'"data-weapon-tables"\s*:\s*"\./(immutable/content/data-weapon-tables\.[^"]+\.js)"')


def parse_weapon_slugs(html: str) -> list[str]:
    seen: dict[str, None] = {}
    for slug in SLUG_RE.findall(html):
        if slug not in NOT_WEAPONS:
            seen.setdefault(slug, None)
    return list(seen)


def parse_world_slugs(html: str) -> list[str]:
    return list(dict.fromkeys(WORLD_SLUG_RE.findall(html)))


def weapon_tables_path(boot_js: str) -> str | None:
    """Path (relative to /_app/) of the data-weapon-tables module (its hash changes with every build)."""
    m = WEAPON_TABLES_RE.search(boot_js)
    return m.group(1) if m else None


def parse_data_json(body: bytes) -> list[Any]:
    doc = json.loads(body.decode("utf-8"))
    nodes = []
    for node in doc.get("nodes", []):
        if isinstance(node, dict) and node.get("type") == "data":
            nodes.append(unflatten(node["data"]))
        else:
            nodes.append(None)
    return nodes


def find_weapon(nodes: list[Any]) -> dict:
    for node in nodes:
        if isinstance(node, dict) and isinstance(node.get("weapon"), dict):
            return node["weapon"]
    raise ValueError("'weapon' node not found in __data.json")


def find_world_entry(nodes: list[Any]) -> tuple[str, dict]:
    """('weapon', obj) for world weapons or ('gear', row) for traps/utilities."""
    for node in nodes:
        if not isinstance(node, dict):
            continue
        page = node.get("page")
        if isinstance(page, dict) and isinstance(page.get("weapon"), dict):
            return "weapon", page["weapon"]
        gear = node.get("gear")
        if isinstance(gear, dict) and isinstance(gear.get("row"), dict):
            return "gear", gear["row"]
    raise ValueError("neither 'page.weapon' nor 'gear.row' found in __data.json")


def patch_version(nodes: list[Any]) -> str | None:
    for node in nodes:
        if isinstance(node, dict) and isinstance(node.get("latestPatchHref"), str):
            m = PATCH_RE.search(node["latestPatchHref"])
            if m:
                return m.group(1).replace("-", ".")
    return None


def _en(d: Any, fallback: Any = None) -> Any:
    return d.get("en", fallback) if isinstance(d, dict) else fallback


def _curve(c: Any) -> list[list[float]] | None:
    if not isinstance(c, list):
        return None
    return [[p[0], p[1]] for p in c if isinstance(p, list) and len(p) == 2]


def normalize_weapon(w: dict, patch: str | None, source_path: str) -> dict:
    h = w.get("handling") or {}
    ammo_options = []
    for a in w.get("ammoOverrides") or []:
        if not isinstance(a, dict):
            continue
        ammo_options.append({
            "id": a.get("id"),
            "code": a.get("name"),
            "name": _en(a.get("names"), a.get("name")),
            "ammoType": a.get("ammoType"),
            "damageSource": a.get("damageSource"),
            "damageFalloff": a.get("damageFalloff"),
            "falloffCurve": _curve(a.get("falloffCurve")),
            "penetrationAmmo": a.get("penetrationAmmo"),
            "priceDollars": a.get("priceDollars"),
            "stats": a.get("stats") or {},
        })
    return {
        "id": w.get("id"),
        "name": _en(w.get("names"), w.get("gameName")),
        "gameName": w.get("gameName"),
        "familyId": w.get("familyId"),
        "familyName": w.get("familyName"),
        "icon": w.get("icon"),
        "section": w.get("section"),
        "weaponType": w.get("weaponType"),
        "actionType": w.get("actionType"),
        "slots": w.get("slots"),
        "ammo": w.get("ammo"),
        "damageSource": w.get("damageSource"),
        "baseDamage": w.get("baseDamage"),
        "displayDamage": w.get("displayDamage"),
        "torsoMultiplier": w.get("torsoMultiplier"),
        "perHitDamage": w.get("perHitDamage"),
        "pellets": w.get("pellets"),
        "dropRange": w.get("dropRange"),
        "zeroRange": w.get("zeroRange"),
        "muzzleVelocity": w.get("muzzleVelocity"),
        "damageFalloff": w.get("damageFalloff"),
        "falloffCurve": _curve(w.get("falloffCurve")),
        "ammoLoaded": w.get("ammoLoaded"),
        "ammoReserve": w.get("ammoReserve"),
        "penetration": w.get("penetration"),
        "priceDollars": w.get("priceDollars"),
        "unlockRank": w.get("unlockRank"),
        "releasePack": w.get("releasePack"),
        "unobtainable": w.get("unobtainable"),
        "customAmmoSlots": w.get("customAmmoSlots"),
        "reloadTime": w.get("reloadTime"),
        "cycleTime": h.get("cycleTime"),
        "rpm": h.get("rpm"),
        "hipSpread": h.get("hipSpread"),
        "sway": h.get("sway"),
        "recoil": h.get("recoil"),
        "meleeDamage": w.get("meleeDamage"),
        "cardStats": w.get("cardStats") or {},
        "ammoOptions": ammo_options,
        "_patch": patch,
        "_source_id": opaque_id(source_path),
    }


def normalize_world(kind: str, obj: dict, patch: str | None, source_path: str) -> dict:
    if kind == "weapon":
        rec = normalize_weapon(obj, patch, source_path)
        rec["kind"] = "melee" if rec.get("section") == "melee" else "ranged"
        return rec
    return {
        "id": obj.get("id"),
        "name": _en(obj.get("names"), obj.get("gameName")),
        "gameName": obj.get("gameName"),
        "kind": obj.get("kind"),
        "icon": obj.get("icon"),
        "description": _en(obj.get("description")),
        "attacks": obj.get("attacks"),
        "payload": obj.get("payload"),
        "characteristics": obj.get("characteristics"),
        "throwPhysics": obj.get("throwPhysics"),
        "burnIntensity": obj.get("burnIntensity"),
        "traitEffects": obj.get("traitEffects"),
        "_patch": patch,
        "_source_id": opaque_id(source_path),
    }


def normalize_constants(tables: dict, patch: str | None, source_path: str) -> dict:
    zones = tables.get("hunterZones") or {}
    return {
        "hunterHealth": tables.get("hunterHealth"),
        "hunterHeadSize": tables.get("hunterHeadSize"),
        "zones": {z: (v or {}).get("multipliers") or {} for z, v in zones.items()},
        "instaKill": {z: (v or {}).get("instaKill") or [] for z, v in zones.items()},
        "byAttacker": {z: (v or {}).get("byAttacker") or {} for z, v in zones.items()},
        "hunterFlat": tables.get("hunterFlat") or {},
        "hunterTypeFlat": tables.get("hunterTypeFlat") or {},
        "hunterTraitEffects": tables.get("hunterTraitEffects") or [],
        "_buildId": tables.get("buildId"),
        "_generatedAt": tables.get("generatedAt"),
        "_extractorVersion": tables.get("extractorVersion"),
        "_patch": patch,
        "_source_id": opaque_id(source_path),
    }


def parse_json_module_text(body: bytes) -> dict:
    return parse_json_module(body.decode("utf-8"))
