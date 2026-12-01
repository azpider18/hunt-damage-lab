# Hunt Damage Lab — incremental scraper + web

Keeps a weapon database for *Hunt: Showdown 1896* and **only processes what is new, changed or removed**, then serves it as a static site (GitHub Pages).

## Status
| Phase | Status |
|---|---|
| F1 · HTTP cache + conditional GET + incremental state | ✅ |
| F2 · Primary source: weapons (161) + World (7) + `hunterZones` constants + pictures | ✅ (Removed weapons out of scope: no longer in the game) |
| F3 · Secondary source: world melee weapons (Wood Axe, Pitchfork) + throwable flag | ✅ partial (world melee only) |
| F4 · Source 3 Sheet + merge + checks | ⏳ |
| F5 · Front-end MVP (table, comparison, shots to kill) | ✅ `web/` |
| F6 · GitHub Pages deploy + scheduled scraper | ✅ workflows ready (repo still to be created) |

## Requirements
Python 3.10+ (standard library only). Node 22 only for the JS test.

## Usage (Windows)
```powershell
py -m unittest -v                      # offline tests (no internet)
py -m scraper.run --limit 3 --dry-run  # small real run, writes nothing
py -m scraper.run                      # incremental run (first one: ~161 weapons + pictures, a few minutes at 1 req/s)
py -m scraper.run --reparse            # rebuild records from the local cache, no network
```
Flags: `--full` (ignore ETag/Last-Modified), `--reparse`, `--limit N`, `--rotation N`, `--dry-run`.
Optional env vars: `HSW_SECONDARY_URL` (empty disables the secondary source), `HSW_USER_AGENT`, `HSW_MIN_INTERVAL` (seconds between requests, default 1), `HSW_ROTATION` (default 10).

## How it decides what to download
1. **Triggers** (2 tiny requests): the source's `/updated.json` and `/_app/version.json` (base URL in `scraper/config.py`, `HSW_SOURCE_URL`).
2. **Listings** `/weapons/` and `/weapons/world/` → detect **new** and **removed** weapons.
3. **Constants:** `/_app/boot.js` (almost always 304) → name of the `data-weapon-tables.<hash>.js` module; not downloaded again if the hash is the same.
4. **Details** `/weapons/<slug>/__data.json` (SvelteKit JSON):
   - a trigger changed → revalidate all of them with conditional GET (unchanged ones answer 304);
   - otherwise → only new ones + a rotation of the 10 checked longest ago.
5. The **hash of the normalized record** is compared: a formatting change is not a data change.
6. **Pictures:** `web/img/weapons/<hash>.webp`. File names are content hashes, so only missing ones are downloaded.

## Output
```
data/current/weapons.json              # active weapons (slug -> record)
data/current/world.json                # world weapons: Maxim, shovel, sledgehammer, traps, lantern...
data/current/constants.json            # hunterZones (multiplier per zone and damageSource), 150 HP, instaKill
data/current/world_extra.json          # secondary source: world melee weapons (article pages, conditional GET)
data/constants/hunter_<patch>.json     # constants snapshot per patch (only when they change)
data/current/validation.json           # card damage check against the formula
data/changes/<timestamp>.json          # delta: added / changed (field by field) / removed
data/changelog.json                    # index of runs with changes
web/data/*.json  web/img/weapons/      # what the site consumes
state/  cache/                         # state and raw responses (not committed)
```
A run without changes **does not touch `data/` or `web/`**.

## Damage model (extracted from the game builds)
```
hit_damage   = floor_f32(perHitDamage × multiplier[zone][damageSource] × falloff(d))
total_damage = hit_damage × pellets (1 unless it is a shotgun)
```
- `falloffCurve` = `[meters, multiplier]` points (linear interpolation; flat before the first and after the last).
- The game computes in **float32 and truncates** (Sparks 115 × 1.3 = 149.5 → **149**, Lebel 102 × 1.3 = 132.6 → **132**).
- **Validated against the real in-game card** (`cardStats.Damage` = hit to `torso_upper` at **10 m**): **116/122** single-projectile weapons exact; 6 known exceptions with special mechanics (crossbows, Quad Derringer, Shredder, Throwing Spear).
- Shotguns: the in-game card accounts for pellet spread, so `total_damage` is the upper bound (every pellet hits).
- Note: the source's own computed `displayDamage` rounds differently (off by 1 on ~40 weapons); the site shows the in-game card.


### Effectiveness index (Compare tab)
`web/js/score.js`. Every metric is ranked against every firearm in the game (percentile: 0 = worst, 100 = best).
The compare filters drive every chart and table: a range slider (5–200 m, 5 m steps, presets Close 5–15 m ·
Medium 15–75 m · Long 75–200 m · All) and the hit zone. Pools are re-ranked for the selected range and zone.
The three reference ranges carry the weights below; a custom range blends them by how much of it falls in each one:

| Part | Close | Medium | Long | Metrics |
|---|---|---|---|---|
| Lethality | 35% (one-shot coverage 70%) | 25% | 25% | one/two-shot coverage of the range + shots to kill at its distances |
| Time to kill | 20% | 20% | 15% | seconds to kill at the range distances (cycle time + reloads) |
| Fire rate | 18% | 10% | 5% | time between shots |
| Ammo & reload | 12% (mag) | 15% (reserve) | 10% (reserve) | rounds loaded, total ammo, reload time |
| Handling | 10% (spread) | 15% (sway, recoil) | 15% (sway, recoil) | spread, sway, recoil |
| Ballistics | 5% | 15% | 30% | muzzle velocity, drop range |

**Minimum muzzle velocity**: 300 m/s at medium range, 400 m/s at long range (slower projectiles are really hard to land):
below it the velocity scores 0 and the whole range index is multiplied by √(velocity / minimum).

**All** = versatility: the average of the three ranges pulled halfway toward the weakest one.
Assumptions: upper torso, every shot hits; shotguns cannot kill beyond 25 m (the model assumes every pellet hits).
Melee and thrown weapons are not scored.

## Web (`web/`)
Plain HTML + CSS + JS, no build step, no dependencies.
- **Weapons:** table with search, type, ammo (Compact · Medium · Long · Special Long · Buckshot · Special) and slots (1–5) filters, weapon pictures. Compared weapons stay pinned under the sticky header whatever the filter; click a pinned row to jump to it. "Clear comparison" is always visible. Columns: weapon, damage, full dmg (range at 100%), one-shot (range, or which melee hit kills), ammo, slots (■■■■□), price — drag a header to reorder it, drag its edge to resize it (saved per browser; sorting never moves widths). Damage bars fill at 150 (a one-shot kill on a 150 HP hunter). Click a row to expand every stat (damage, ballistics, handling, inventory, melee, falloff curve, ammo options with **final** values — green ▲ better / red ▼ worse than base); **+** adds it to the comparison (max 4). Filters and the table header stay visible while scrolling; when a resized table does not fit, columns shrink and then hide by priority (price, range, slots). Every stat has a tooltip.
- **Compare:** damage vs distance per zone (upper torso, torso, arms, legs, head), ammo per weapon, 1/2/3/4-shot thresholds, tooltip, shots-to-kill table and kill range per shot count.
- Shareable URL: `#/compare?w=krag,sparks~<ammoId>&z=torso_upper&d=150`.

```powershell
py -m http.server 8000 -d web      # open http://localhost:8000
node tests\test_damage.mjs         # validates the JS model against the in-game card (116/122) and 396 ammo types
py tools\build_preview.py          # dist/preview.html: everything in one file
```

## Publish to GitHub Pages (data in a gist, updated daily)
**Shortcut:** `powershell -ExecutionPolicy Bypass -File .\tools\publish.ps1 -Repo hunt-damage-lab` does every step below
(it logs in to GitHub in the browser and asks for the gist token without showing it).

The site is static (GitHub Pages). Its data lives in a **gist**: a daily workflow scrapes, then updates the gist,
and the site reads the gist directly, so a data update does not need a redeploy. The data bundled in `web/data/`
is the fallback when the gist cannot be reached.

1. **Repository**
   ```powershell
   git init -b main
   git add .
   git commit -m "Hunt Damage Lab: incremental scraper + web"
   gh repo create hunt-damage-lab --public --source . --push
   ```
   On GitHub: **Settings → Pages → Source: GitHub Actions**.
2. **Gist** (secret is fine: the site reads it through its URL): create it with any placeholder file and copy its id (the last part of its URL).
   ```powershell
   "[]" | Out-File -Encoding utf8 placeholder.json
   gh gist create placeholder.json               # secret gist; prints https://gist.github.com/<user>/<GIST_ID>
   ```
3. **Token**: a personal access token with only the **gist** scope (classic) or "Gists: read and write" (fine-grained).
4. **Repository settings → Secrets and variables → Actions**
   - Secret `GIST_TOKEN` = the token.
   - Variable `GIST_ID` = the gist id (and `GIST_OWNER` only if the gist belongs to another account).
5. **First upload** (from your machine, with the data you already have):
   ```powershell
   $env:GIST_ID = "<GIST_ID>"; $env:GIST_TOKEN = "<token>"
   py -m scraper.gist push
   ```
   Then run **Actions → Deploy web a GitHub Pages → Run workflow** so the site points at the gist.

Workflows:
- `scrape.yml` (daily, 06:17 Argentina time, also runnable by hand): pulls the baseline from the gist, runs the
  incremental scraper, pushes only the changed files to the gist. It commits to the repo only when new weapon
  pictures arrive (that redeploys the site). Without `GIST_ID` it falls back to committing the data to the repo.
- `pages.yml`: publishes `web/` on every push that touches it (runs the damage-model test first) and fills in the
  gist URL (`<meta name="hdl-data">` in `index.html`).

Gist files: `weapons.json`, `world.json`, `constants.json`, `meta.json` (what the site loads), `baseline--*.json`
(the incremental baseline, `data/current/`) and `changelog.json`.

## Credits and responsible use
- Data and pictures come from the primary source configured in `scraper/config.py`.
- Secondary source: plain article pages and their pictures only, following its robots.txt (no API, edit, search or file pages).
- Requests use their own User-Agent, 1 req/s, caching and conditional GET.
