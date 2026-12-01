"""Offline tests: devalue, normalization, diff, damage model and the incremental cycle against a local HTTP server.

Run:  python -m unittest -v
"""
from __future__ import annotations

import copy
import functools
import json
import os
import tempfile
import threading
import time
import unittest
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from scraper import config
from scraper import run as runner
from scraper.assets import icon_filename
from scraper.damage import damage_at, falloff_at, floor_f32, hits_to_kill
from scraper.devalue import unflatten
from scraper.diff import diff_records, record_hash
from scraper.jsmodule import parse_json_module
from scraper.sources import primary as src
from scraper.sources import secondary as sec


def flatten(root):
    """Simple inverse of unflatten (builds fixtures in devalue format)."""
    values: list = []

    def add(v):
        idx = len(values)
        values.append(None)
        if isinstance(v, dict):
            values[idx] = {k: add(x) for k, x in v.items()}
        elif isinstance(v, list):
            values[idx] = [add(x) for x in v]
        else:
            values[idx] = v
        return idx

    add(root)
    return values


# Real Krag values (patch 2.9.1.35)
KRAG = {
    "id": "krag", "gameName": "Krag", "names": {"en": "Krag"}, "section": "rifle", "weaponType": "Rifle",
    "slots": 4, "ammo": "special-long", "baseDamage": 97, "displayDamage": 126, "torsoMultiplier": 1.3,
    "damageSource": "LongBullet", "perHitDamage": 97, "pellets": None, "dropRange": 140, "zeroRange": 70,
    "muzzleVelocity": 610, "damageFalloff": 40, "falloffCurve": [[40, 1], [90, 0.62], [200, 0.53]],
    "ammoLoaded": 5, "ammoReserve": 10, "penetration": 4, "priceDollars": 450, "familyId": "krag_1892",
    "familyName": "Krag", "actionType": "bolt", "reloadTime": 11.1, "icon": "/icons/39f758feedcdce1c.png",
    "handling": {"cycleTime": 1.367, "rpm": 48.4, "hipSpread": 12, "sway": 1, "recoil": 3},
    "meleeDamage": {"light": 27, "heavy": 54},
    "cardStats": {"Damage": 126, "Drop Range": 140, "Muzzle Velocity": 610},
    "ammoOverrides": [{
        "id": "1FAB4490C20000", "name": "special_krag_long_fullmetaljacket", "names": {"en": "FMJ Ammo"},
        "ammoType": "Special_LongFullmetaljacket", "damageSource": "LongBullet", "damageFalloff": 50,
        "falloffCurve": [[50, 1], [100, 0.62], [200, 0.55]], "penetrationAmmo": "long_fullmetaljacket",
        "priceDollars": 60, "stats": {"Drop Range": -15, "Muzzle Velocity": -152, "Recoil": 3},
    }],
}

TABLES = {
    "buildId": "25681199", "generatedAt": "2026-11-17", "extractorVersion": 52, "hunterHealth": 150,
    "hunterZones": {
        "torso_upper": {"multipliers": {"LongBullet": 1.3, "Bolt": 1.3}, "instaKill": [], "byAttacker": {}},
        "head": {"multipliers": {"LongBullet": 30}, "instaKill": ["LongBullet"], "byAttacker": {}},
    },
}
WEBP = b"RIFF\x1a\x00\x00\x00WEBPVP8 fake-image-bytes"


def js_module(obj: dict) -> str:
    # serialized like the site does it: JSON inside a template literal (\\ and ` escaped)
    body = json.dumps(obj).replace("\\", "\\\\").replace("`", "\\`")
    return f"export default JSON.parse(`{body}`);"


def world_json(kind: str, obj: dict) -> str:
    root = {"world": {"x": 1}, "page": {"weapon": obj}, "gear": None} if kind == "weapon" else \
        {"world": {"x": 1}, "page": None, "gear": {"row": obj}}
    return json.dumps({"type": "data", "nodes": [
        {"type": "data", "data": flatten({"latestPatchHref": "/patches/2-9-1-35/"}), "uses": {}},
        {"type": "data", "data": flatten(root), "uses": {}},
    ]})


def data_json(weapon: dict, patch_slug: str = "2-9-1-35") -> str:
    return json.dumps({"type": "data", "nodes": [
        {"type": "data", "data": flatten({"latestPatchHref": f"/patches/{patch_slug}/"}), "uses": {}},
        {"type": "data", "data": flatten({"rosterCount": {"all": 2}}), "uses": {}},
        {"type": "data", "data": flatten({"weapon": weapon, "reference": {"id": "x"}}), "uses": {}},
    ]})


class UnitTests(unittest.TestCase):
    def test_unflatten_specials_and_refs(self):
        out = unflatten([{"a": 1, "b": 2, "c": -1, "d": -3}, "hello", [1, 1]])
        self.assertEqual(out["a"], "hello")
        self.assertEqual(out["b"], ["hello", "hello"])
        self.assertIsNone(out["c"])
        self.assertNotEqual(out["d"], out["d"])  # NaN

    def test_normalize_krag(self):
        nodes = src.parse_data_json(data_json(KRAG).encode())
        self.assertEqual(src.patch_version(nodes), "2.9.1.35")
        rec = src.normalize_weapon(src.find_weapon(nodes), "2.9.1.35", "u")
        self.assertEqual(rec["baseDamage"], 97)
        self.assertEqual(rec["icon"], "/icons/39f758feedcdce1c.png")
        self.assertEqual(rec["falloffCurve"], [[40, 1], [90, 0.62], [200, 0.53]])
        self.assertEqual(rec["ammoOptions"][0]["name"], "FMJ Ammo")

    def test_slugs_exclude_views(self):
        html = '<a href="/weapons/world/">w</a><a href="/weapons/krag/">k</a><a href="/weapons/krag/">k</a><a href="/weapons/removed/">r</a>'
        self.assertEqual(src.parse_weapon_slugs(html), ["krag"])

    def test_icon_filename(self):
        self.assertEqual(icon_filename("/icons/39f758feedcdce1c.png"), "39f758feedcdce1c.webp")
        self.assertIsNone(icon_filename(None))
        self.assertIsNone(icon_filename("/icons/../../etc/passwd"))

    def test_js_module_roundtrip(self):
        obj = {"a": "line1\nline2 `tick` $x \\ slash", "n": [1, 2.5]}
        self.assertEqual(parse_json_module(js_module(obj)), obj)

    def test_falloff_and_htk(self):
        c = [[40, 1], [90, 0.62], [200, 0.53]]
        self.assertEqual(falloff_at(c, 10), 1)
        self.assertAlmostEqual(falloff_at(c, 65), 0.81)
        self.assertEqual(falloff_at(c, 500), 0.53)
        self.assertEqual(hits_to_kill(126, 150), 2)
        self.assertEqual((floor_f32(115, 1.3, 1), floor_f32(102, 1.3, 1), floor_f32(18, 1.3, 0.675)), (149, 132, 15))

    def test_damage_model_real_cases(self):
        consts = {"zones": {"torso_upper": {"LongBullet": 1.3, "Shotgun": 1.3, "PennyShot": 1.3}}}
        sparks = {"perHitDamage": 115, "damageSource": "LongBullet", "falloffCurve": [[40, 1]]}
        romero = {"perHitDamage": 18, "pellets": 15, "damageSource": "Shotgun",
                  "falloffCurve": [[5, 1], [15, 0.35], [50, 0.33], [80, 0.3]]}
        penny = {"perHitDamage": 75, "pellets": 5, "damageSource": "PennyShot",
                 "falloffCurve": [[2, 1], [5, 0.35], [10, 0.2], [15, 0.15], [25, 0.1]]}
        lebel = {"perHitDamage": 102, "damageSource": "LongBullet", "falloffCurve": [[40, 1]]}
        self.assertEqual(damage_at(sparks, consts, "torso_upper", 10), 149)   # in-game card: 149
        self.assertEqual(damage_at(lebel, consts, "torso_upper", 10), 132)    # in-game card: 132
        self.assertEqual(damage_at(romero, consts, "torso_upper", 10), 225)   # upper bound, every pellet hits
        self.assertEqual(damage_at(penny, consts, "torso_upper", 10), 95)

    def test_world_and_tables_parsers(self):
        html = '<a href="/weapons/world/shovel/">s</a><a href="/weapons/world/bear-trap/">b</a><a href="/weapons/world/shovel/">s</a>'
        self.assertEqual(src.parse_world_slugs(html), ["shovel", "bear-trap"])
        boot = '{"x": "./immutable/content/x.js",\n\t"data-weapon-tables": "./immutable/content/data-weapon-tables.qSLbqDokmD.js",}'
        self.assertEqual(src.weapon_tables_path(boot), "immutable/content/data-weapon-tables.qSLbqDokmD.js")
        rec = src.normalize_constants(TABLES, "2.9.1.35", "u")
        self.assertEqual(rec["zones"]["torso_upper"]["LongBullet"], 1.3)
        self.assertEqual(rec["hunterHealth"], 150)

    def test_secondary_world_melee(self):
        listing = ('<h4><span class="mw-headline" id="Melee_Weapons">Melee Weapons</span></h4>'
                   '<a href="/wiki/World_Items/Sledgehammer">a</a><a href="/wiki/World_Items/Wood_Axe" title="b">b</a>'
                   '<h4><span id="Weapons">Weapons</span></h4><a href="/wiki/World_Items/Maxim_M1895">m</a>')
        self.assertEqual(sec.parse_melee_paths(listing), ["/wiki/World_Items/Sledgehammer", "/wiki/World_Items/Wood_Axe"])
        page = ('<div class="mw-content-ltr mw-parser-output" lang="en"><div class="druid-infobox">'
                '<div class="druid-title">Pitchfork</div>'
                '<div class="druid-main-image"><a href="/wiki/File:P.png"><img alt="p" src="/images/P.png?33c881"></a></div>'
                '<div class="druid-label druid-label-MeleeDamage">Melee Damage</div><div class="druid-data druid-data-MeleeDamage">\n27</div>'
                '<div class="druid-label druid-label-HeavyMeleeDamage">Heavy Melee Damage</div><div class="druid-data">\n&gt;150</div>'
                '<div class="druid-label">Throw Range</div><div class="druid-data">\n?</div></div>'
                '<p>Pitchforks are found all over the world. In addition, they can be thrown.\n</p>'
                '<table><tr><td>Thrown Pitchforks consistently kill Hunters who are hit</td></tr></table></div>')
        rec = sec.normalize_world_melee("/wiki/World_Items/Pitchfork", page)
        self.assertEqual((rec["id"], rec["throwable"], rec["throwKills"]), ("pitchfork", True, True))
        self.assertEqual(rec["meleeDamage"], {"light": 27, "heavyAtLeast": 150})
        self.assertEqual(rec["imagePath"], "/images/P.png?33c881")
        self.assertTrue(rec["description"].startswith("Pitchforks are found"))
        self.assertEqual(sec.damage_value("?"), (None, None))

    def test_gist_sync(self):
        from scraper import gist
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            saved = (config.DATA_DIR, config.WEB_DATA_DIR, os.environ.get("GIST_ID"), os.environ.get("GIST_TOKEN"))
            config.DATA_DIR, config.WEB_DATA_DIR = root / "data", root / "web-data"
            os.environ["GIST_ID"], os.environ["GIST_TOKEN"] = "abc", "t"
            remote = {"weapons.json": {"content": "[]"}, "baseline--weapons.json": {"content": '{"krag": {}}'},
                      "changelog.json": {"content": "[]"}}
            sent = []
            def fake(method, url, token, body=None):
                if method == "PATCH":
                    sent.append(body)
                return {"files": remote}
            real, gist._request = gist._request, fake
            try:
                self.assertEqual(gist.pull(log=lambda *a: None), 2)  # baseline + changelog, never the site files
                self.assertEqual(json.loads((config.DATA_DIR / "current/weapons.json").read_text()), {"krag": {}})
                (config.WEB_DATA_DIR).mkdir(parents=True)
                (config.WEB_DATA_DIR / "weapons.json").write_text("[]")      # unchanged: not sent
                (config.WEB_DATA_DIR / "meta.json").write_text('{"patch": "x"}')  # new: sent
                self.assertEqual(gist.push(log=lambda *a: None), ["meta.json"])
                self.assertEqual(list(sent[0]["files"]), ["meta.json"])
            finally:
                gist._request = real
                config.DATA_DIR, config.WEB_DATA_DIR = saved[0], saved[1]
                for k, v in (("GIST_ID", saved[2]), ("GIST_TOKEN", saved[3])):
                    os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v)

    def test_diff_ignores_meta(self):
        a = {"x": 1, "n": {"y": 2}, "_patch": "1"}
        b = {"x": 1, "n": {"y": 3}, "_patch": "2"}
        self.assertEqual(diff_records(a, b), [{"field": "n.y", "old": 2, "new": 3}])
        self.assertEqual(record_hash({"x": 1, "_p": 1}), record_hash({"x": 1, "_p": 2}))


class IncrementalCycleTest(unittest.TestCase):
    """Simulates the source site with http.server (supports If-Modified-Since -> 304)."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.site = root / "site"
        (self.site / "_app").mkdir(parents=True)
        self.clock = time.time() - 1000
        self._w("updated.json", '{"updatedOn":"2026-11-17"}')
        self._w("_app/version.json", '{"version":"aaa"}')
        self._listing(["krag", "test-gun"])
        self._weapon("krag", KRAG)
        gun = copy.deepcopy(KRAG)
        gun.update(id="test-gun", names={"en": "Test Gun"}, baseDamage=50, perHitDamage=50, icon="/icons/aaaabbbbccccdddd.png")
        self._weapon("test-gun", gun)
        self._w("weapons/world/index.html", '<a href="/weapons/world/maxim-m1895/">m</a><a href="/weapons/world/bear-trap/">b</a>')
        maxim = copy.deepcopy(KRAG)
        maxim.update(id="maxim-m1895", names={"en": "Maxim M1895"}, icon=None)
        self._w("weapons/world/maxim-m1895/__data.json", world_json("weapon", maxim))
        self._w("weapons/world/bear-trap/__data.json", world_json("gear", {
            "id": "bear-trap-world", "names": {"en": "Bear Trap"}, "kind": "trap",
            "payload": {"source": "Beartrap", "damage": 54}}))
        self._tables("qSLbqDokmD", TABLES)
        self._wb("icons/39f758feedcdce1c.webp", WEBP)
        self._wb("icons/aaaabbbbccccdddd.webp", WEBP)

        handler = functools.partial(SimpleHTTPRequestHandler, directory=str(self.site))
        SimpleHTTPRequestHandler.log_message = lambda *a, **k: None
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

        keys = ("STATE_DIR", "CACHE_DIR", "DATA_DIR", "WEB_DATA_DIR", "WEB_IMG_DIR", "SOURCE_URL",
                "MIN_INTERVAL_S", "RETRIES", "ROTATION_SIZE", "SECONDARY_URL")
        self._saved = {k: getattr(config, k) for k in keys}
        config.STATE_DIR, config.CACHE_DIR, config.DATA_DIR = root / "state", root / "cache", root / "data"
        config.WEB_DATA_DIR, config.WEB_IMG_DIR = root / "web-data", root / "web-img"
        config.SOURCE_URL = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        config.MIN_INTERVAL_S, config.RETRIES, config.ROTATION_SIZE = 0, 1, 10
        config.SECONDARY_URL = ""  # secondary source covered by its own test

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        for k, v in self._saved.items():
            setattr(config, k, v)
        self.tmp.cleanup()

    # helpers: every write moves mtime forward so If-Modified-Since notices it
    def _w(self, rel, text):
        self._wb(rel, text.encode("utf-8"))

    def _wb(self, rel, data: bytes):
        p = self.site / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data)
        self.clock += 10
        os.utime(p, (self.clock, self.clock))

    def _tables(self, hash_, tables):
        self._w(f"_app/immutable/content/data-weapon-tables.{hash_}.js", js_module(tables))
        self._w("_app/boot.js", 'const m = {\n\t"data-weapon-tables": "./immutable/content/data-weapon-tables.' + hash_ + '.js",\n};')

    def _listing(self, slugs):
        links = "".join(f'<a href="/weapons/{s}/">{s}</a>' for s in ["world", "removed", *slugs])
        self._w("weapons/index.html", f"<html><body>{links}</body></html>")

    def _weapon(self, slug, w, indent=None):
        body = data_json(w) if indent is None else json.dumps(json.loads(data_json(w)), indent=indent)
        self._w(f"weapons/{slug}/__data.json", body)

    def _run(self, **kw):
        return runner.run_etl(log=lambda *a: None, **kw)

    def _web(self, name):
        return json.loads((config.WEB_DATA_DIR / name).read_text(encoding="utf-8"))

    def test_cycle(self):
        r1 = self._run()
        bc = r1["summary"]["by_collection"]
        self.assertEqual((bc["weapons"]["added"], bc["world"]["added"], bc["constants"]["added"]), (2, 2, 1))
        current = json.loads((config.DATA_DIR / "current/weapons.json").read_text(encoding="utf-8"))
        self.assertEqual(set(current), {"krag", "test-gun"})
        world = json.loads((config.DATA_DIR / "current/world.json").read_text(encoding="utf-8"))
        self.assertEqual(world["bear-trap"]["kind"], "trap")
        self.assertEqual(world["maxim-m1895"]["baseDamage"], 97)
        self.assertTrue((config.DATA_DIR / "constants/hunter_2-9-1-35.json").exists())
        # validation: krag 97 x 1.3 x falloff(10m)=1 -> 126 ok; test-gun 50 -> 65 vs card 126 -> mismatch
        self.assertEqual(r1["validation"]["ok"], 1)
        self.assertEqual([m["slug"] for m in r1["validation"]["mismatch"]], ["test-gun"])
        # pictures: downloaded once and referenced by the export
        self.assertEqual(r1["icons"], 2)
        self.assertEqual((config.WEB_IMG_DIR / "39f758feedcdce1c.webp").read_bytes(), WEBP)
        krag_web = next(w for w in self._web("weapons.json") if w["slug"] == "krag")
        self.assertEqual(krag_web["img"], "img/weapons/39f758feedcdce1c.webp")

        # No changes: everything 304, nothing new written, no picture downloaded again
        r2 = self._run()
        self.assertEqual((r2["summary"]["added"], r2["summary"]["changed"], r2["summary"]["removed"]), (0, 0, 0))
        self.assertEqual(r2["summary"]["http"]["downloaded"], 0)
        self.assertEqual(r2["icons"], 0)
        self.assertEqual(len(list((config.DATA_DIR / "changes").glob("*.json"))), 1)

        # JSON formatting changes but data does not -> not a change
        self._weapon("krag", KRAG, indent=2)
        self.assertEqual(self._run()["summary"]["changed"], 0)

        # Patch: Krag base damage goes up
        k2 = copy.deepcopy(KRAG)
        k2["baseDamage"] = 100
        k2["perHitDamage"] = 100
        self._weapon("krag", k2)
        self._w("updated.json", '{"updatedOn":"2026-12-01"}')
        r4 = self._run()
        self.assertEqual(r4["summary"]["changed"], 1)
        self.assertEqual(r4["changes"]["weapons"]["changed"][0]["fields"],
                         [{"field": "baseDamage", "old": 97, "new": 100},
                          {"field": "perHitDamage", "old": 97, "new": 100}])

        # Weapon removed from the listing
        self._listing(["krag"])
        self.assertEqual(self._run()["summary"]["removed"], 1)

        # New weapon without a trigger and without rotation: still picked up through the listing
        g = copy.deepcopy(KRAG)
        g.update(id="lancaster", names={"en": "Lancaster"})
        self._weapon("lancaster", g)
        self._listing(["krag", "lancaster"])
        r6 = self._run(rotation=0)
        self.assertEqual(r6["summary"]["added"], 1)
        self.assertEqual(r6["summary"]["by_collection"]["weapons"]["checked"], 1)

        # New site build: module hash changes along with one multiplier
        t2 = copy.deepcopy(TABLES)
        t2["hunterZones"]["torso_upper"]["multipliers"]["LongBullet"] = 1.25
        self._tables("NEWHASH123", t2)
        r7 = self._run(rotation=0)
        self.assertEqual(r7["changes"]["constants"]["changed"][0]["fields"],
                         [{"field": "zones.torso_upper.LongBullet", "old": 1.3, "new": 1.25}])

        # Reparse: rebuilds from the local cache with the server down (no network)
        self.httpd.shutdown()
        r8 = self._run(reparse=True)
        self.assertEqual(r8["summary"]["http"]["requests"], 0)
        self.assertEqual(r8["summary"]["changed"], 0)

        self.assertTrue((config.WEB_DATA_DIR / "weapons.json").exists())  # export goes to the test dir, not the real one
        log = json.loads((config.DATA_DIR / "changelog.json").read_text(encoding="utf-8"))
        self.assertEqual(len(log), 5)  # r1, r4, r5, r6, r7


if __name__ == "__main__":
    unittest.main()
