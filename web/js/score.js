// Effectiveness index for any engagement range (5–200 m, 5 m steps) and any hit zone.
//
// Every metric is ranked against the whole firearm pool for the same range and zone
// (percentile: 0 = worst in the game, 100 = best), so a score means "better than X% of the weapons".
// Three reference ranges carry the weights (close, medium, long). A custom range blends them by how
// much of it falls in each one: up close the one-shot, cycle time and magazine decide fights; at medium
// range the reserve ammo and sway start to matter; at long range the muzzle velocity and drop do.
// The full range (5–200 m) is shown as a versatility index: the average of the three reference ranges
// pulled halfway toward the weakest one.
import { damageAt, hitsToKill, killRange } from './damage.js';

// The damage model assumes every pellet hits; pellet spread makes that unrealistic far away,
// so shotgun kills beyond this distance count as impossible.
export const PELLET_CAP_M = 25;
export const effectiveCap = (w) => (w.pellets ? PELLET_CAP_M : Infinity);

export const RANGE_MIN = 5, RANGE_MAX = 200, RANGE_STEP = 5;
export const BANDS = {
  close:  { label: 'Close',  from: 5,  to: 15 },
  medium: { label: 'Medium', from: 15, to: 75 },
  long:   { label: 'Long',   from: 75, to: 200 },
};
export const BAND_IDS = ['close', 'medium', 'long'];
export const FULL = { from: RANGE_MIN, to: RANGE_MAX };
export const isFull = (r) => r.from === FULL.from && r.to === FULL.to;
/** 'close' | 'medium' | 'long' | 'all' when the range matches a preset, else null. */
export const presetOf = (r) => (isFull(r) ? 'all' : BAND_IDS.find((b) => BANDS[b].from === r.from && BANDS[b].to === r.to) ?? null);

/** Distances (multiples of 5) where shots / time to kill are measured: every 5 m, at most `max`, ends included. */
export function samplesFor(from, to, max = 8) {
  const all = [];
  for (let m = from; m <= to; m += RANGE_STEP) all.push(m);
  if (all.length <= max) return all;
  return [...new Set(Array.from({ length: max }, (_, i) => all[Math.round((i * (all.length - 1)) / (max - 1))]))];
}

/** Share of the range that falls in each reference range. */
export function bandMix(r) {
  const len = Math.max(1, r.to - r.from);
  return Object.fromEntries(BAND_IDS.map((b) => [b, Math.max(0, Math.min(r.to, BANDS[b].to) - Math.max(r.from, BANDS[b].from)) / len]));
}

export const PARTS = [
  { id: 'lethality', label: 'Lethality' },
  { id: 'ttk', label: 'Time to kill' },
  { id: 'fire', label: 'Fire rate' },
  { id: 'ammo', label: 'Ammo & reload' },
  { id: 'handling', label: 'Handling' },
  { id: 'ballistics', label: 'Ballistics' },
];

// weights of every reference range: part weight + metric weights inside the part
// (cov1 / cov2 = share of the range where 1 / 2 hits kill; stk / ttk = shots / time to kill at the sample distances)
export const MODEL = {
  close: { // up close a one-shot is worth much more than anything else
    lethality: { w: 0.35, m: { cov1: 0.7, stk: 0.3 } },
    ttk: { w: 0.20, m: { ttk: 1 } },
    fire: { w: 0.18, m: { interval: 1 } },
    ammo: { w: 0.12, m: { mag: 0.7, reload: 0.3 } },
    handling: { w: 0.10, m: { spread: 1 } },        // most close shots are hip-fired
    ballistics: { w: 0.05, m: { velocity: 1 } },
  },
  medium: {
    minVelocity: 300, // slower projectiles are really hard to land at this range
    lethality: { w: 0.25, m: { cov1: 0.3, cov2: 0.3, stk: 0.4 } },
    ttk: { w: 0.20, m: { ttk: 1 } },
    fire: { w: 0.10, m: { interval: 1 } },
    ammo: { w: 0.15, m: { total: 0.5, mag: 0.3, reload: 0.2 } },
    handling: { w: 0.15, m: { sway: 0.4, recoil: 0.4, spread: 0.2 } },
    ballistics: { w: 0.15, m: { velocity: 0.5, drop: 0.5 } },
  },
  long: {
    minVelocity: 400,
    lethality: { w: 0.25, m: { cov2: 0.5, stk: 0.5 } },
    ttk: { w: 0.15, m: { ttk: 1 } },
    fire: { w: 0.05, m: { interval: 1 } },
    ammo: { w: 0.10, m: { total: 0.7, reload: 0.3 } },
    handling: { w: 0.15, m: { sway: 0.6, recoil: 0.4 } },
    ballistics: { w: 0.30, m: { velocity: 0.6, drop: 0.4 } },
  },
};

const METRIC_LABEL = { cov1: 'one-shot coverage', cov2: 'two-shot coverage', stk: 'shots to kill', ttk: 'time to kill',
  interval: 'time between shots', mag: 'rounds loaded', total: 'total ammo', reload: 'reload time', spread: 'hip-fire spread',
  sway: 'aim sway', recoil: 'recoil', velocity: 'muzzle velocity', drop: 'drop range' };
// +1 higher is better, -1 lower is better (key prefix before "@")
const DIR = { stk: -1, ttk: -1, cov1: 1, cov2: 1, interval: -1, mag: 1, total: 1, reload: -1,
  spread: -1, sway: -1, recoil: -1, velocity: 1, drop: 1 };
const dirOf = (k) => DIR[k.split('@')[0]];

/** Blended weights for a range: {mix, parts: {id: {w, m: {metric: weight inside the part}, tip}}}. */
export function modelFor(r) {
  const mix = bandMix(r), parts = {};
  for (const p of PARTS) {
    let w = 0;
    const m = {};
    for (const b of BAND_IDS) {
      if (!mix[b]) continue;
      const def = MODEL[b][p.id];
      w += mix[b] * def.w;
      for (const [k, x] of Object.entries(def.m)) m[k] = (m[k] || 0) + mix[b] * def.w * x;
    }
    for (const k in m) m[k] /= w || 1;
    const tip = Object.entries(m).sort((a, b) => b[1] - a[1])
      .map(([k, x]) => `${METRIC_LABEL[k]} ${Math.round(x * 100)}%`).join(' · ');
    parts[p.id] = { w, m, tip: tip.charAt(0).toUpperCase() + tip.slice(1) + '.' };
  }
  return { mix, parts };
}

/** Penalty for projectiles slower than the minimum of the ranges covered: index × Σ share × √(velocity / minimum). */
export function velocityPenalty(r, velocity) {
  if (velocity == null) return null;
  const mix = bandMix(r);
  let factor = 0, min = 0;
  for (const b of BAND_IDS) {
    const need = MODEL[b].minVelocity;
    const slow = need && velocity < need;
    factor += mix[b] * (slow ? Math.sqrt(velocity / need) : 1);
    if (slow && mix[b] > 0) min = Math.max(min, need);
  }
  factor = Math.round(factor * 100) / 100;
  return factor < 1 ? { min, velocity, factor } : null;
}

/** Ammo-adjusted card stats (base + the ammo modifier). */
export function statsWith(w, ammo) {
  const cs = w.cardStats || {}, mod = ammo?.stats || {};
  const add = (base, k) => (base == null ? null : Math.round((base + (mod[k] || 0)) * 100) / 100);
  return {
    velocity: add(cs['Muzzle Velocity'] ?? w.muzzleVelocity, 'Muzzle Velocity'),
    drop: add(cs['Drop Range'] ?? w.dropRange, 'Drop Range'),
    spread: add(cs.Spread, 'Spread'),
    sway: add(cs.Sway, 'Sway'),
    recoil: add(cs.Recoil, 'Recoil'),
    reload: cs['Reload Time'] ?? w.reloadTime ?? null,
    mag: w.ammoLoaded ?? null,
    reserve: w.ammoReserve ?? null,
  };
}

/** Seconds between two shots without reloading. Single-shot weapons: the card cycle time already includes the reload. */
export function shotInterval(w) {
  const cs = w.cardStats || {};
  if (w.ammoLoaded === 1) return cs['Cycle Time'] ?? w.reloadTime ?? null;
  return w.cycleTime ?? (w.rpm ? 60 / w.rpm : null) ?? cs['Cycle Time'] ?? null;
}

/** {shots, time}: time from the first shot to the killing one (0 for a one-shot). Shotguns past the cap: Infinity. */
export function timeToKill(w, profile, consts, m, zone = 'torso_upper') {
  if (m > effectiveCap(w)) return { shots: Infinity, time: Infinity };
  const hp = consts.hunterHealth || 150;
  const shots = hitsToKill(damageAt(profile, consts, zone, m), hp);
  if (shots == null) return { shots: null, time: null };
  const gap = shotInterval(w), mag = w.ammoLoaded || shots;
  const reload = (w.cardStats || {})['Reload Time'] ?? w.reloadTime ?? 0;
  if (shots > 1 && gap == null) return { shots, time: null };
  let time = 0;
  for (let i = 2; i <= shots; i++) time += mag > 1 && (i - 1) % mag === 0 ? reload : gap;
  return { shots, time: Math.round(time * 100) / 100 };
}

/** Share (0–1) of the meters in [from, to] where the weapon kills in `n` hits or fewer. */
export function coverage(w, profile, consts, from, to, n, zone = 'torso_upper') {
  const hp = consts.hunterHealth || 150, cap = effectiveCap(w);
  let ok = 0;
  for (let m = from; m <= to; m++) {
    const d = m > cap ? null : damageAt(profile, consts, zone, m);
    if (d != null && d * n >= hp - 1e-9) ok++;
  }
  return ok / (to - from + 1);
}

/** Farthest meter where `n` hits kill (shotguns capped). */
export function reach(w, profile, consts, n, zone = 'torso_upper', max = 300) {
  const cap = Math.min(max, effectiveCap(w));
  return Math.min(cap, killRange(profile, consts, zone, consts.hunterHealth || 150, n, cap) ?? 0);
}

const scorable = (w, profile) => !!profile && !!w.falloffCurve?.length;

/** Raw metrics of one weapon for a range and a zone. */
export function rangeMetrics(w, profile, consts, ammo, zone, r, samples) {
  if (!scorable(w, profile)) return null;
  const st = statsWith(w, ammo), out = {
    cov1: coverage(w, profile, consts, r.from, r.to, 1, zone),
    cov2: coverage(w, profile, consts, r.from, r.to, 2, zone),
    interval: shotInterval(w), mag: st.mag, total: st.mag == null ? null : st.mag + (st.reserve || 0), reload: st.reload,
    spread: st.spread, sway: st.sway, recoil: st.recoil, velocity: st.velocity, drop: st.drop,
  };
  for (const d of samples) {
    const t = timeToKill(w, profile, consts, d, zone);
    out[`stk@${d}`] = t.shots;
    out[`ttk@${d}`] = t.time;
  }
  return out;
}

/** Versatility: average of the three reference ranges pulled halfway toward the weakest one. */
export const versatility = (scores) => {
  const v = scores.filter((x) => x != null);
  if (!v.length) return null;
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  return Math.round((mean + Math.min(...v)) / 2);
};

/**
 * Builds the scorer. score(w, profile, ammo, zone, range) ->
 *   { index, parts, slow, bands: {close|medium|long: {index, parts, slow}}, versatility } | null
 * Reference pools are cached per zone and range.
 */
export function makeScorer(list, consts) {
  const pool = list.filter((x) => !x.world && scorable(x, x.profile));
  const cache = new Map();
  function scorerFor(zone, r) {
    const key = `${zone}|${r.from}-${r.to}`;
    if (cache.has(key)) return cache.get(key);
    const samples = samplesFor(r.from, r.to), model = modelFor(r), vals = {};
    for (const w of pool) {
      const m = rangeMetrics(w, w.profile, consts, null, zone, r, samples);
      for (const [k, v] of Object.entries(m)) if (v != null) (vals[k] ||= []).push(v);
    }
    // percentile with ties counted as half: 0 = worst in the game, 100 = best
    const pct = (k, v) => {
      const arr = vals[k]; if (!arr?.length || v == null) return null;
      let below = 0, equal = 0;
      for (const x of arr) { if (x < v) below++; else if (x === v) equal++; }
      const p = ((below + equal / 2) / arr.length) * 100;
      return dirOf(k) > 0 ? p : 100 - p;
    };
    const fn = (w, profile, ammo) => {
      const m = rangeMetrics(w, profile, consts, ammo, zone, r, samples);
      if (!m) return null;
      const slow = velocityPenalty(r, m.velocity);
      const parts = {};
      let sum = 0, wsum = 0;
      for (const part of PARTS) {
        const def = model.parts[part.id];
        if (!def.w) continue;
        let s = 0, ws = 0;
        for (const [k, wt] of Object.entries(def.m)) {
          // stk / ttk: spread over the sample distances
          const keys = k === 'stk' || k === 'ttk' ? samples.map((d) => `${k}@${d}`) : [k];
          for (const kk of keys) {
            const p = slow && kk === 'velocity' ? 0 : pct(kk, m[kk]); // too slow for the range: worst velocity score
            if (p != null) { s += p * (wt / keys.length); ws += wt / keys.length; }
          }
        }
        if (!ws) continue;
        parts[part.id] = Math.round(s / ws);
        sum += (s / ws) * def.w; wsum += def.w;
      }
      return wsum ? { index: Math.round((sum / wsum) * (slow ? slow.factor : 1)), parts, slow } : null;
    };
    cache.set(key, fn);
    if (cache.size > 40) cache.delete(cache.keys().next().value); // keep the cache small while dragging
    return fn;
  }
  return function score(w, profile, ammo, zone, r) {
    if (!scorable(w, profile)) return null;
    const main = scorerFor(zone, r)(w, profile, ammo);
    const bands = Object.fromEntries(BAND_IDS.map((b) => [b, scorerFor(zone, BANDS[b])(w, profile, ammo)]));
    return { ...main, bands, versatility: versatility(BAND_IDS.map((b) => bands[b]?.index)) };
  };
}
