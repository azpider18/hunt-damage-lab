"""Incremental ETL run (primary source).

Collections:
  weapons    active weapons        -> data/current/weapons.json
  world      world weapons         -> data/current/world.json
  constants  hunterZones / health  -> data/current/constants.json (+ snapshot per patch)
  world_extra (secondary source)   world melee weapons, throwable flag -> data/current/world_extra.json
Pictures: web/img/weapons/<hash>.webp (only missing ones are downloaded).

Usage:
    python -m scraper.run                 # incremental (default)
    python -m scraper.run --full          # force a full download (no conditional GET)
    python -m scraper.run --reparse       # rebuild records from the local cache, no network
                                          # (use it after changing what gets normalized)
    python -m scraper.run --limit 5       # at most N detail pages per collection (testing)
    python -m scraper.run --dry-run       # write nothing to disk
"""
from __future__ import annotations

import argparse
import sys
from datetime import datetime, timezone
from typing import Callable

from . import config
from .assets import sync_icons, sync_secondary_icons
from .diff import diff_records, opaque_id, record_hash
from .export_web import export as export_web
from .httpclient import HttpClient
from .sources import primary as src
from .sources import secondary as sec
from .state import JsonStore, write_json
from .validate import validate_card_damage

SOURCE = "primary"


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _empty() -> dict:
    return {"added": [], "changed": [], "removed": []}


class Ctx:
    def __init__(self, full: bool, dry_run: bool, reparse: bool, log):
        self.base = config.SOURCE_URL
        self.full, self.dry_run, self.reparse, self.log = full, dry_run, reparse, log
        self.http_meta = JsonStore(config.STATE_DIR / "http_cache.json")
        self.rec_state = JsonStore(config.STATE_DIR / "records.json")
        self.client = HttpClient(self.http_meta)
        self.patch: str | None = None

    def body(self, url: str, conditional: bool = True):
        """(body, not_modified). In --reparse mode it only reads the local cache."""
        if self.reparse:
            return self.client.cached(url), False
        resp = self.client.get(url, conditional=conditional)
        return resp.body, resp.not_modified


def _apply(ctx: Ctx, coll: str, current: JsonStore, slug: str, rec: dict, changes: dict,
           source: str = SOURCE) -> None:
    st = ctx.rec_state.data.setdefault(f"{source}:{coll}", {}).setdefault(slug, {})
    h = record_hash(rec)
    if slug not in current.data:
        changes["added"].append({"slug": slug, "name": rec.get("name")})
    elif h != st.get("hash"):
        fields = diff_records(current.data[slug], rec)
        if not fields:
            st["hash"] = h
            return
        changes["changed"].append({"slug": slug, "name": rec.get("name"), "fields": fields})
    else:
        return
    current.data[slug] = rec
    st["hash"] = h


def sync_collection(ctx: Ctx, coll: str, listing_path: str, parse_slugs: Callable[[str], list[str]],
                    detail_path: Callable[[str], str], page_path: Callable[[str], str],
                    build: Callable[[list, str | None, str], dict], triggered: bool,
                    rotation: int, limit: int | None) -> tuple[JsonStore, dict, int]:
    current = JsonStore(config.DATA_DIR / "current" / f"{coll}.json")
    states = ctx.rec_state.data.setdefault(f"{SOURCE}:{coll}", {})
    known = set(current.data)
    if ctx.reparse:
        slugs, new_slugs, gone = sorted(known), [], []
        ctx.log(f"[{coll}] reparse of {len(slugs)} cached items (no network)")
    else:
        listing, _ = ctx.body(ctx.base + listing_path)
        slugs = parse_slugs(listing.decode("utf-8", errors="replace"))
        if not slugs:
            raise RuntimeError(f"[{coll}] listing {listing_path} returned no items: site layout may have changed, aborting")
        new_slugs = [s for s in slugs if s not in known]
        gone = sorted(known - set(slugs))
        ctx.log(f"[{coll}] listing {len(slugs)} | new {len(new_slugs)} | removed {len(gone)}")

    if ctx.reparse or triggered or not known:
        to_check = list(slugs)
    else:
        pool = sorted((s for s in slugs if s in known), key=lambda s: states.get(s, {}).get("checked_at", ""))
        to_check = new_slugs + pool[:rotation]
    if limit is not None:
        to_check = to_check[:limit]

    changes = _empty()
    for i, slug in enumerate(to_check, 1):
        url = ctx.base + detail_path(slug)
        body, not_modified = ctx.body(url, conditional=not ctx.full)
        st = states.setdefault(slug, {})
        if not ctx.reparse:
            st["checked_at"] = _now()
        if body is None:
            ctx.log(f"  [skip] {coll}/{slug}: not in local cache")
            continue
        if not_modified and slug in current.data:
            continue
        try:
            nodes = src.parse_data_json(body)
            ctx.patch = src.patch_version(nodes) or ctx.patch
            rec = build(nodes, ctx.patch, page_path(slug))
        except Exception as e:  # tolerant parser: log and keep going
            ctx.log(f"  [error] {coll}/{slug}: {e}")
            st["error"] = str(e)
            continue
        st.pop("error", None)
        _apply(ctx, coll, current, slug, rec, changes)
        if i % 25 == 0:
            ctx.log(f"  ... {i}/{len(to_check)}")

    for slug in gone:
        last = current.data.pop(slug)
        states.pop(slug, None)
        changes["removed"].append({"slug": slug, "name": last.get("name")})
    return current, changes, len(to_check)


def sync_constants(ctx: Ctx) -> tuple[JsonStore, dict, int]:
    current = JsonStore(config.DATA_DIR / "current" / "constants.json")
    changes = _empty()
    prev_id = (current.data.get("hunter") or {}).get("_source_id")
    if ctx.reparse:
        # the upstream path is not stored (only its opaque id), so a reparse cannot rebuild the constants
        return current, changes, 0
    else:
        boot = ctx.client.get(f"{ctx.base}/_app/boot.js")
        if boot.not_modified and current.data and not ctx.full:
            ctx.log("[constants] boot.js unchanged")
            return current, changes, 0
        rel = src.weapon_tables_path(boot.body.decode("utf-8", errors="replace"))
        if not rel:
            raise RuntimeError("[constants] data-weapon-tables not found in boot.js: the site may have changed")
        path = f"/_app/{rel}"
        if opaque_id(path) == prev_id and not ctx.full:
            ctx.log("[constants] same module (same hash), no changes")
            return current, changes, 0
    body, _ = ctx.body(ctx.base + path, conditional=False)  # immutable: the file name changes when the content does
    if body is None:
        return current, changes, 0
    rec = src.normalize_constants(src.parse_json_module_text(body), ctx.patch, path)
    _apply(ctx, "constants", current, "hunter", rec, changes)
    ctx.log(f"[constants] module {path.rsplit('/', 1)[-1]} | build {rec.get('_buildId')}")
    return current, changes, 1


def sync_secondary(ctx: Ctx) -> tuple[JsonStore, dict, int]:
    """World melee weapons from the secondary source: the listing page plus one article page per item,
    with conditional GET. Never fatal: if the source is down or changed, the primary data is still exported."""
    current = JsonStore(config.DATA_DIR / "current" / "world_extra.json")
    changes, base = _empty(), config.SECONDARY_URL
    if not base:
        return current, changes, 0
    try:
        listing, _ = ctx.body(base + sec.LISTING_PATH, conditional=not ctx.full)
        if listing is None:
            return current, changes, 0
        paths = sec.parse_melee_paths(listing.decode("utf-8", errors="replace"))
        if not paths:
            raise RuntimeError("no melee weapons in the listing: page layout may have changed")
        seen = set()
        for path in paths:
            body, _ = ctx.body(base + path, conditional=not ctx.full)
            if body is None:
                continue
            rec = sec.normalize_world_melee(path, body.decode("utf-8", errors="replace"))
            seen.add(rec["id"])
            _apply(ctx, "world_extra", current, rec["id"], rec, changes, source="secondary")
        if not ctx.reparse:
            for slug in sorted(set(current.data) - seen):
                last = current.data.pop(slug)
                changes["removed"].append({"slug": slug, "name": last.get("name")})
        ctx.log(f"[world_extra] {len(paths)} items | +{len(changes['added'])} ~{len(changes['changed'])} -{len(changes['removed'])}")
        return current, changes, len(paths)
    except Exception as e:
        ctx.log(f"[world_extra] skipped: {e}")
        return current, _empty(), 0


def run_etl(full: bool = False, limit: int | None = None, rotation: int | None = None,
                   dry_run: bool = False, reparse: bool = False, log=print) -> dict:
    rotation = config.ROTATION_SIZE if rotation is None else rotation
    ctx = Ctx(full, dry_run, reparse, log)

    triggered = False
    if not reparse:
        t_updated = ctx.client.get(f"{ctx.base}/updated.json")
        t_build = ctx.client.get(f"{ctx.base}/_app/version.json")
        triggered = full or t_updated.changed or t_build.changed
        log(f"[trigger] updated.json {'CHANGED' if t_updated.changed else 'same'} | "
            f"version.json {'CHANGED' if t_build.changed else 'same'} | full={full} -> "
            f"{'revalidate everything' if triggered else 'new items + rotation only'}")

    results = {}
    results["weapons"] = sync_collection(
        ctx, "weapons", "/weapons/", src.parse_weapon_slugs,
        lambda s: f"/weapons/{s}/__data.json", lambda s: f"/weapons/{s}/",
        lambda nodes, patch, path: src.normalize_weapon(src.find_weapon(nodes), patch, path),
        triggered, rotation, limit)
    results["world"] = sync_collection(
        ctx, "world", "/weapons/world/", src.parse_world_slugs,
        lambda s: f"/weapons/world/{s}/__data.json", lambda s: f"/weapons/world/{s}/",
        lambda nodes, patch, path: src.normalize_world(*src.find_world_entry(nodes), patch, path),
        triggered, rotation, limit)
    results["constants"] = sync_constants(ctx)
    if config.SECONDARY_URL:
        results["world_extra"] = sync_secondary(ctx)

    by_coll, all_changes = {}, {}
    for coll, (_, ch, checked) in results.items():
        by_coll[coll] = {"added": len(ch["added"]), "changed": len(ch["changed"]),
                         "removed": len(ch["removed"]), "checked": checked}
        all_changes[coll] = ch
    tot = {k: sum(v[k] for v in by_coll.values()) for k in ("added", "changed", "removed", "checked")}
    log(f"[result] +{tot['added']} added | ~{tot['changed']} changed | -{tot['removed']} removed | "
        f"http {ctx.client.stats}")

    weapons, constants = results["weapons"][0], results["constants"][0]
    validation = None
    if constants.data.get("hunter") and weapons.data:
        validation = validate_card_damage(weapons.data, constants.data["hunter"])
        log(f"[validation] in-game card: {validation['ok']} ok | {len(validation['mismatch'])} mismatched | "
            f"{len(validation['known_exceptions'])} known exceptions | {validation['shotguns_not_compared']} shotguns "
            f"(spread, not compared) | {len(validation['skipped'])} without data")
        for m in validation["mismatch"][:10]:
            log(f"  [mismatch] {m['slug']}: calculated {m['calculated']} vs card {m['card']}")

    summary = {"run_at": _now(), "source": SOURCE, "patch": ctx.patch, **tot,
               "by_collection": by_coll, "http": ctx.client.stats}
    if dry_run:
        log("[dry-run] nothing was written")
        return {"summary": summary, "changes": all_changes, "validation": validation}

    has_changes = bool(tot["added"] or tot["changed"] or tot["removed"])
    if has_changes:
        stamp = summary["run_at"].replace(":", "").replace("-", "")
        rel = f"changes/{stamp}.json"
        write_json(config.DATA_DIR / rel, {**summary, "changes": all_changes})
        for coll, (store, ch, _) in results.items():
            if ch["added"] or ch["changed"] or ch["removed"]:
                store.save()
        if all_changes["constants"]["added"] or all_changes["constants"]["changed"]:
            hunter = constants.data["hunter"]
            tag = (hunter.get("_patch") or hunter.get("_buildId") or "unknown").replace(".", "-")
            write_json(config.DATA_DIR / "constants" / f"hunter_{tag}.json", hunter)
        if validation is not None:
            write_json(config.DATA_DIR / "current" / "validation.json", validation)
        changelog = JsonStore(config.DATA_DIR / "changelog.json", default=[])
        changelog.data.append({"run_at": summary["run_at"], "source": SOURCE, "patch": ctx.patch,
                               "added": tot["added"], "changed": tot["changed"], "removed": tot["removed"],
                               "by_collection": by_coll, "file": rel})
        changelog.save()
        log(f"[output] data/{rel}")
    else:
        log("[output] no data changes: nothing written to data/")

    new_icons = 0
    if not reparse:
        new_icons = sync_icons([*results["weapons"][0].data.values(), *results["world"][0].data.values()], ctx.client, log)
        if "world_extra" in results:
            new_icons += sync_secondary_icons(list(results["world_extra"][0].data.values()), ctx.client, log)
    if has_changes or new_icons:
        export_web(log=log)
    ctx.http_meta.save()
    ctx.rec_state.save()
    return {"summary": summary, "changes": all_changes, "validation": validation, "icons": new_icons}


def main(argv: list[str] | None = None) -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8")  # Windows console
    except Exception:
        pass
    p = argparse.ArgumentParser(description="Hunt: Showdown Web incremental ETL")
    p.add_argument("--full", action="store_true", help="download everything, no conditional GET")
    p.add_argument("--reparse", action="store_true", help="rebuild records from the local cache, no network")
    p.add_argument("--limit", type=int, help="max detail pages per collection (testing)")
    p.add_argument("--rotation", type=int, help=f"detail pages revalidated without a trigger (default {config.ROTATION_SIZE})")
    p.add_argument("--dry-run", action="store_true", help="write nothing to disk")
    a = p.parse_args(argv)
    if not config.SOURCE_URL:
        print("HSW_SOURCE_URL is not set (upstream URL comes from the environment, never from the code)", file=sys.stderr)
        return 2
    run_etl(full=a.full, limit=a.limit, rotation=a.rotation, dry_run=a.dry_run, reparse=a.reparse)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
