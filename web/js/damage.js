// Damage model — 1:1 port of scraper/damage.py.
// hit = floor_f32(perHit × zone[damageSource] × falloff(d)) ; total = hit × pellets
// Validated against the real in-game card (cardStats.Damage, torso_upper at 10 m): 116/122 single-projectile weapons
// exact (6 special-mechanics exceptions). Shotguns: the card reflects pellet spread, so total = every pellet hits.

export const CARD_DISTANCE_M = 10;

export const ZONES = [
  { id: 'torso_upper', label: 'Upper torso' },
  { id: 'torso',       label: 'Torso' },
  { id: 'arm_left',    label: 'Arms' },
  { id: 'leg_left',    label: 'Legs' },
  { id: 'head',        label: 'Head' },
];

const f = Math.fround;
/** float32 product, truncated — the game's arithmetic. */
export const floorF32 = (a, b, c) => Math.floor(f(f(f(a) * f(b)) * f(c)));
/** In-game card damage (cardStats.Damage), falling back to the source's computed value. */
export const cardDamage = (w) => w.cardStats?.Damage ?? w.displayDamage ?? null;

export function falloffAt(curve, m) {
  if (!curve || !curve.length) return 1;
  if (m <= curve[0][0]) return curve[0][1];
  for (let i = 1; i < curve.length; i++) {
    const [x0, y0] = curve[i - 1], [x1, y1] = curve[i];
    if (m <= x1) return y0 + (y1 - y0) * (m - x0) / (x1 - x0);
  }
  return curve[curve.length - 1][1];
}

export function zoneMult(consts, zone, src) {
  if (!src) return null;
  const v = consts.zones?.[zone]?.[src];
  return v ?? null;
}

/** Damage profile of a weapon with a given ammo (basic ammo when ammo is null).
 *  Custom ammo: its stats.Damage is a delta over the card → perHit is derived so the
 *  card (torso_upper at 10 m) comes out exact, and that ammo's own falloff curve is used.
 *  Returns null when it cannot be modeled (melee, throwables, special shotgun ammo). */
export function damageProfile(weapon, consts, ammo = null) {
  const base = {
    perHit: weapon.perHitDamage ?? weapon.baseDamage,
    pellets: weapon.pellets || 1,
    src: weapon.damageSource,
    curve: weapon.falloffCurve,
    estimated: false,
  };
  if (base.perHit == null || !base.src || zoneMult(consts, 'torso_upper', base.src) == null) return null;
  if (!ammo || isBasicAmmo(weapon, ammo)) return base;
  if (weapon.pellets) return null; // slug/flechette/penny: pellet count changes (not in the data)
  const src = ammo.damageSource || base.src;
  const curve = ammo.falloffCurve || base.curve;
  const m = zoneMult(consts, 'torso_upper', src);
  const card = cardDamage(weapon);
  if (m == null || card == null) return null;
  const target = card + ammoDamageDelta(ammo); // ammo stats.Damage is a delta over the in-game card
  // +0.5 keeps floor() on the target at 10 m despite float error; elsewhere it is within ±1 (shown as EST.)
  return { perHit: (target + 0.5) / (m * falloffAt(curve, CARD_DISTANCE_M)), pellets: 1, src, curve, estimated: true };
}

/** Ammo damage modifier: 'Damage', or 'Variable Damage' on charged weapons (bows). */
export const ammoDamageDelta = (ammo) => ammo?.stats?.Damage ?? ammo?.stats?.['Variable Damage'] ?? 0;

export function isBasicAmmo(weapon, ammo) {
  return ammo === weapon.ammoOptions?.[0] || (!ammo.priceDollars && !Object.keys(ammo.stats || {}).length);
}

export function hitDamage(profile, consts, zone, m) {
  const mult = zoneMult(consts, zone, profile.src);
  if (mult == null) return null;
  return floorF32(profile.perHit, mult, falloffAt(profile.curve, m));
}

export function damageAt(profile, consts, zone, m) {
  const h = hitDamage(profile, consts, zone, m);
  return h == null ? null : h * profile.pellets;
}

export const hitsToKill = (dmg, hp) => (!dmg || dmg <= 0 ? null : Math.ceil(hp / dmg - 1e-9));

/** Distance (m) up to which the weapon kills in n hits, or null. */
export function killRange(profile, consts, zone, hp, n, maxM = 500) {
  let last = null;
  for (let m = 0; m <= maxM; m++) {
    const d = damageAt(profile, consts, zone, m);
    if (d != null && d * n >= hp - 1e-9) last = m; else if (last != null) break;
  }
  return last;
}
