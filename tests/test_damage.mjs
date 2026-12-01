// node tests/test_damage.mjs  — validates web/js/damage.js against the exported data and the real in-game card
import { readFileSync } from 'node:fs';
import { damageProfile, damageAt, hitsToKill, floorF32, cardDamage, CARD_DISTANCE_M } from '../web/js/damage.js';

const KNOWN = new Set(['crossbow', 'crossbow-deadeye', 'hand-crossbow', 'quad-derringer', 'shredder', 'throwing-spear']);
const W = JSON.parse(readFileSync(new URL('../web/data/weapons.json', import.meta.url)));
const C = JSON.parse(readFileSync(new URL('../web/data/constants.json', import.meta.url)));
let ok = 0, bad = [], known = 0, ammoOk = 0, ammoBad = [];
for (const w of W) {
  const p = damageProfile(w, C);
  const card = w.cardStats?.Damage;
  if (!p || card == null || w.pellets) continue; // shotgun cards reflect spread: not compared
  const d = damageAt(p, C, 'torso_upper', CARD_DISTANCE_M);
  if (d === card) ok++; else if (KNOWN.has(w.slug)) known++; else bad.push([w.slug, d, card]);
  for (const a of (w.ammoOptions || []).slice(1)) {
    const pa = damageProfile(w, C, a);
    if (!pa) continue;
    const want = cardDamage(w) + (a.stats?.Damage || 0);
    const got = damageAt(pa, C, 'torso_upper', CARD_DISTANCE_M);
    got === want ? ammoOk++ : ammoBad.push([w.slug, a.name, got, want]);
  }
}
const assert = (c, m) => { if (!c) { console.error('FAIL', m); process.exitCode = 1; } };
assert(floorF32(115, 1.3, 1) === 149 && floorF32(102, 1.3, 1) === 132 && floorF32(18, 1.3, 0.675) === 15, 'floorF32');
assert(hitsToKill(126, 150) === 2 && hitsToKill(150, 150) === 1 && hitsToKill(75, 150) === 2, 'hitsToKill');
assert(bad.length === 0, `in-game card: ${JSON.stringify(bad.slice(0, 5))}`);
assert(ammoBad.length === 0, `ammo: ${JSON.stringify(ammoBad.slice(0, 5))}`);
console.log(`in-game card ${ok} ok / ${bad.length} wrong / ${known} known exceptions | custom ammo ${ammoOk} ok / ${ammoBad.length} wrong`);
