import { ZONES, damageProfile, damageAt, hitsToKill, killRange, cardDamage, falloffAt, ammoDamageDelta } from './damage.js';
import { renderChart } from './chart.js';
import { makeScorer, modelFor, samplesFor, presetOf, isFull, BANDS, BAND_IDS, FULL, RANGE_MIN, RANGE_MAX, RANGE_STEP } from './score.js';
import { renderIndexPanel, renderStatsTable } from './compare-panels.js';

const SECTIONS = [['all', 'All'], ['rifle', 'Rifles'], ['pistol', 'Pistols'], ['shotgun', 'Shotguns'],
  ['special', 'Specials'], ['melee', 'Melee'], ['thrown', 'Thrown'], ['world', 'World']];
const SECTION_LABEL = { rifle: 'Rifle', pistol: 'Pistol', shotgun: 'Shotgun', special: 'Special', melee: 'Melee', thrown: 'Thrown' };
// Ammo categories: everything that is not a standard cartridge or buckshot (derringer, bolts, arrows, nitro...) is "Special"
const AMMO_CATS = [['all', 'All'], ['compact', 'Compact'], ['medium', 'Medium'], ['long', 'Long'],
  ['special-long', 'Special Long'], ['buckshot', 'Buckshot'], ['special', 'Special'], ['thrown', 'Thrown']];
const AMMO_CAT_OF = { compact: 'compact', medium: 'medium', long: 'long', 'special-long': 'special-long',
  shotgun: 'buckshot', special: 'special', derringer: 'special' };
const AMMO_CAT_LABEL = Object.fromEntries(AMMO_CATS);
const AMMO_FILTERS = AMMO_CATS.filter(([id]) => id !== 'thrown'); // thrown weapons are a Type now; the ammo chips leave them out
// Special ammo (FMJ, High Velocity, Dumdum...): any ammo option of a weapon that is not its standard cartridge
const specialKey = (name) => name.replace(/ Ammo$/, '').toLowerCase().replace(/\s+/g, '-'); // "High Velocity Ammo" -> "high-velocity"
const specialLabel = (name) => name.replace(/ Ammo$/, '');
const isSilenced = (w) => /\bsilencer\b/i.test(w.name); // the silenced variants are named "... Silencer"
const isSilent = (w) => w.weaponType === 'Bow'; // bows are silent by nature
const isQuiet = (w) => isSilenced(w) || isSilent(w); // the Silent filter: silenced weapons and bows
const SLOT_OPTS = [['all', 'All'], ...[1, 2, 3, 4, 5].map((n) => [String(n), String(n)]), ['tool', 'Tool']];
const isTool = (w) => !w.world && w.slots == null; // tools (derringers, knives, throwables...) take a tool slot
const ammoCat = (w) => (w.actionType === 'throw' || w.throwable ? 'thrown' : w.ammo ? AMMO_CAT_OF[w.ammo] || 'special' : null); // thrown weapons have no ammo
const HTK_DIST = [5, 10, 15, 20, 25, 30, 40, 50, 60, 75, 100, 125, 150, 200, 250, 300];
const MAX_SEL = 4;
const CHART_STEP = 5; // every chart samples the curve every 5 m
const COLORS = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)'];
const LEGACY_VIEWS = { armas: 'weapons', comparar: 'compare' }; // old Spanish routes keep working

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const DASH = '<span class="dash">—</span>';
// melee damage; `heavyAtLeast` = only a lower bound is known (e.g. ">150")
const meleeLight = (w) => w.cardStats?.Melee ?? w.meleeDamage?.light ?? w.meleeDamage?.lightAtLeast ?? null;
const meleeHeavy = (w) => w.cardStats?.['Heavy Melee'] ?? w.meleeDamage?.heavy ?? w.meleeDamage?.heavyAtLeast ?? null;
const heavyText = (w) => (meleeHeavy(w) == null ? null : `${meleeHeavy(w)}${w.cardStats?.['Heavy Melee'] == null && w.meleeDamage?.heavy == null ? '+' : ''}`);
const fmt = (v, unit = '', dec = 0) => (v == null ? DASH : `${Number(v).toFixed(dec)}${unit}`);
const thumb = (w, cls = 'thumb') => (w.img
  ? `<img class="${cls}" src="${esc(w.img)}" alt="" loading="lazy" decoding="async" width="96" height="24">`
  : `<span class="${cls} none" aria-hidden="true"></span>`);

// sort: ordered levels — the first is the primary sort, the next ones break its ties
const DEFAULT_SORT = [{ key: 'name', dir: 1 }];
const defaultDir = (k) => (k === 'name' || k === 'ammo' ? 1 : -1);
const S = { view: 'weapons', q: '', section: 'all', ammo: 'all', special: 'all', silent: false, slots: 'all', sort: [...DEFAULT_SORT],
  sel: [], zone: 'torso_upper', rng: { ...FULL }, open: new Set(), cols: null };
// engagement range of the compare tab: drives the index, the time-to-kill rows and the shots-to-kill distances
// compare filters: engagement range (5–200 m, presets for the three reference ranges) and hit zone; they drive every chart and table
const BAND_OPTS = [...BAND_IDS.map((b) => [b, BANDS[b].label, `${BANDS[b].from}–${BANDS[b].to} m`]), ['all', 'All', 'versatility']];
const presetRange = (id) => (id === 'all' ? { ...FULL } : { from: BANDS[id].from, to: BANDS[id].to });
/** Chart window: the selected range plus some context on both sides (the full range starts at 0 m). */
function chartDomain() {
  if (isFull(S.rng)) return { minD: 0, maxD: RANGE_MAX };
  const pad = Math.max(5, Math.round(((S.rng.to - S.rng.from) * 0.25) / 5) * 5);
  return { minD: Math.max(0, S.rng.from - pad), maxD: S.rng.to + pad };
}
let D = null; // { list, byKey, consts, meta }

/* ---------- one-shot (upper torso, 150 HP) ---------- */
// kinds (one color each): range = kills up to N m (cyan) · hit = thrown, kills on hit (cyan-violet) · melee = normal/heavy hit (violet)
function oneShotInfo(w, consts) {
  const hp = consts.hunterHealth || 150, cs = w.cardStats || {};
  if (cardDamage(w) == null) {
    const light = meleeLight(w), heavy = meleeHeavy(w);
    if (light >= hp) return { kind: 'melee', label: 'Normal hit', sort: 0.2, tip: `A normal melee hit kills (${light})` };
    if (heavy >= hp) return { kind: 'melee', label: 'Heavy hit', sort: 0.1, tip: `Only the heavy (charged) hit kills (${heavyText(w)})` };
    if (w.throwKills) return { kind: 'hit', label: 'On throw', sort: 0.3, tip: 'Thrown, it kills a hunter on hit' };
    return null;
  }
  if (!w.profile) return null;
  if (!w.falloffCurve?.length) { // thrown: no damage falloff
    const d = damageAt(w.profile, consts, 'torso_upper', 0);
    return d >= hp ? { kind: 'hit', label: 'On hit', sort: 0.3, tip: `Thrown, no damage falloff: a hit to the upper torso kills (${d})` } : null;
  }
  const r = killRange(w.profile, consts, 'torso_upper', hp, 1, 500);
  if (r == null) return null;
  const bow = cs['Variable Damage'] != null;
  return { kind: 'range', label: `${r >= 500 ? '500+' : r} m`, sort: r,
    tip: `One hit to the upper torso kills up to ${r >= 500 ? '500+' : r} m${bow ? ' (full draw)' : ''}${w.pellets ? ' (all pellets hit)' : ''}` };
}

/* ---------- data ---------- */
async function load() {
  const inline = window.__HDL_DATA__; // single-file preview (tools/build_preview.py)
  const FILES = ['weapons.json', 'world.json', 'constants.json', 'meta.json'];
  const fetchAll = (base) => Promise.all(FILES.map((f) => fetch(`${base}${f}`, { cache: 'no-cache' })
    .then((r) => { if (!r.ok) throw new Error(`${base}${f}: HTTP ${r.status}`); return r.json(); })));
  // live data from the gist (updated daily); the data bundled with the site is the fallback
  const live = document.querySelector('meta[name="hdl-data"]')?.content.trim();
  let data;
  if (inline) data = FILES.map((f) => inline[f]);
  else if (live) data = await fetchAll(live).catch((e) => { console.warn('Live data unavailable, using the bundled copy.', e); return null; });
  data ||= await fetchAll('data/');
  const [weapons, world, consts, meta] = data;
  const list = [
    ...weapons.map((w) => ({ ...w, key: w.slug, world: false })),
    ...world.filter((w) => w.kind === 'ranged' || w.kind === 'melee').map((w) => ({ ...w, key: `world/${w.slug}`, world: true })),
  ];
  for (const w of list) {
    w.profile = damageProfile(w, consts);
    w.oneShot = oneShotInfo(w, consts);
  }
  // special ammo choices: every ammo option that is not a standard cartridge or buckshot, with how many weapons carry it
  const STANDARD = new Set(['Compact Ammo', 'Medium Ammo', 'Long Ammo', 'Special Long Ammo', 'Special Medium Ammo', 'Shell']);
  const specials = new Map();
  for (const w of list) {
    for (const k of new Set((w.ammoOptions || []).filter((a) => !STANDARD.has(a.name)).map((a) => specialKey(a.name)))) {
      const name = w.ammoOptions.find((a) => specialKey(a.name) === k).name;
      specials.set(k, { key: k, label: specialLabel(name), count: (specials.get(k)?.count || 0) + 1 });
    }
  }
  return { list, byKey: new Map(list.map((w) => [w.key, w])), consts, meta, score: makeScorer(list, consts),
    specials: [...specials.values()].sort((a, b) => a.label.localeCompare(b.label)) };
}

/* ---------- stat descriptions (tooltips) ---------- */
const TIPS = {
  compare: 'Add the weapon to the comparison (max 4).',
  weapon: 'Weapon name, type and action.',
  damage: 'In-game card damage: one hit to the upper torso at 10 m. Shotguns: the card already accounts for pellet spread.',
  range: 'Distance over which the weapon deals 100% damage, before falloff starts.',
  ammo: 'Ammo class. Special covers bolts, arrows, Nitro, Dolch, Derringer and other weapon-specific rounds.',
  slots: 'Inventory slots the weapon takes, out of 5.',
  price: 'Cost in Hunt Dollars.',
  perHit: 'Base damage of one projectile before the hit-zone multiplier (one pellet for shotguns).',
  pellets: 'Projectiles fired per shot.',
  maxDamage: 'Damage at 10 m to the upper torso if every pellet hits (upper bound).',
  damageType: 'Damage type: it sets the multiplier of each hit zone.',
  minDamage: 'Lowest damage the weapon can deal to the upper torso, once falloff stops.',
  stk: 'Hits to the upper torso needed to kill a 150 HP hunter at that distance.',
  oneShot: 'Distance up to which one hit to the upper torso kills a 150 HP hunter (bows: full draw).',
  velocity: 'Projectile speed. Faster rounds need less lead on moving targets.',
  drop: 'Distance the projectile flies flat before gravity pulls it down.',
  zero: 'Distance the iron sights are zeroed at.',
  penetration: 'Penetration power through cover and bodies (higher goes through more).',
  rof: 'Maximum rounds per minute (in-game card).',
  cycle: 'Seconds between shots: lever, bolt or pump cycling (in-game card).',
  reload: 'Seconds for a full reload (in-game card).',
  spread: 'Hip-fire spread. Lower is more accurate (in-game card).',
  sway: 'Aim sway while aiming down sights. Lower is steadier (in-game card).',
  recoil: 'Vertical recoil per shot (in-game card).',
  magazine: 'Rounds loaded (magazine + chamber) and reserve ammo.',
  unlock: 'Bloodline rank needed to unlock it.',
  ammoSlots: 'Custom ammo types the weapon can carry at once.',
  meleeLight: 'Light melee damage to the upper torso.',
  meleeHeavy: 'Heavy (charged) melee damage to the upper torso.',
  stamina: 'Stamina used by a heavy melee attack.',
  throw: 'World melee weapons can be thrown; a thrown hit kills a hunter.',
  mag: 'Rounds loaded (magazine + chamber) / reserve ammo.',
  falloff: 'Damage multiplier by distance (100% = full damage). Cyan line: one-shot reach (150). Yellow line: 125 damage reach (kills a hunter at 125 HP).',
  ammoDamage: 'Card damage with this ammo (base card + the ammo modifier).',
};

/* ---------- table columns (user can reorder and resize; widths never change on sort) ---------- */
const cardDmg = (w) => cardDamage(w);
const tableDamage = (w) => cardDmg(w) ?? meleeHeavy(w);
const fullRange = (w) => w.falloffCurve?.[0]?.[0] ?? null;
const muzzleVelocity = (w) => w.cardStats?.['Muzzle Velocity'] ?? w.muzzleVelocity ?? null;
const slotsBoxes = (n) => (n == null ? DASH
  : `<span class="slots" data-tip="${n} of 5 inventory slots">${[1, 2, 3, 4, 5].map((i) => `<i class="${i <= n ? 'on' : ''}"></i>`).join('')}</span>`);
const COLS = {
  name: { label: 'Weapon', tip: 'weapon', width: 280, min: 160, get: (w) => w.name,
    render: (w) => `<span class="wcell">${thumb(w)}<span class="wtext"><span class="wname">${esc(w.name)}</span><span class="wsub">${esc(w.world ? 'World' : SECTION_LABEL[w.section] || '')}${w.actionType ? ' · ' + esc(w.actionType) : ''}</span></span></span>` },
  damage: { label: 'Damage', tip: 'damage', width: 150, min: 96, num: true, get: (w) => cardDmg(w), render: (w) => damageCell(w) },
  oneshot: { label: 'One-shot', tip: 'oneShot', width: 124, min: 84, get: (w) => w.oneShot?.sort ?? null,
    render: (w) => (w.oneShot ? `<span class="os os-${w.oneShot.kind}" data-tip="${esc(w.oneShot.tip)}">${w.oneShot.label}</span>` : DASH) },
  range: { label: 'Full dmg', tip: 'range', width: 112, min: 84, num: true, get: fullRange,
    render: (w) => (fullRange(w) == null ? DASH : `${fullRange(w)} m`) },
  ammo: { label: 'Ammo', tip: 'ammo', width: 124, min: 84, get: (w) => (ammoCat(w) ? AMMO_CATS.findIndex(([id]) => id === ammoCat(w)) : null),
    render: (w) => (w.shownAmmo ? `<span class="ammo-tag special" data-tip="Stats shown with this special ammo">${esc(w.shownAmmo)}</span>`
      : ammoCat(w) ? `<span class="ammo-tag">${esc(AMMO_CAT_LABEL[ammoCat(w)])}</span>` : DASH) },
  slots: { label: 'Slots', tip: 'slots', width: 108, min: 84, get: (w) => w.slots ?? (isTool(w) ? 0 : null),
    render: (w) => (isTool(w) ? '<span class="tool-tag" data-tip="Tool: takes a tool slot, not a weapon slot">Tool</span>' : slotsBoxes(w.slots)) },
  mag: { label: 'Mag', tip: 'mag', width: 92, min: 72, num: true, get: (w) => w.ammoLoaded ?? null,
    render: (w) => (w.ammoLoaded == null ? DASH : `<span class="mag" data-tip="${w.ammoLoaded} loaded · ${w.ammoReserve ?? 0} reserve">${w.ammoLoaded}<small>/${w.ammoReserve ?? 0}</small></span>`) },
  velocity: { label: 'Velocity', tip: 'velocity', width: 118, min: 84, num: true, get: (w) => muzzleVelocity(w),
    render: (w) => (muzzleVelocity(w) == null ? DASH : `${muzzleVelocity(w)}<small> m/s</small>`) },
  price: { label: 'Price', tip: 'price', width: 92, min: 70, num: true, get: (w) => w.priceDollars,
    render: (w) => (w.priceDollars == null ? DASH : `$${w.priceDollars}`) },
};
const DEFAULT_ORDER = ['name', 'damage', 'range', 'oneshot', 'velocity', 'ammo', 'mag', 'slots', 'price'];

/* Damage cell. Bar scale: a one-shot (hunter HP). Segments:
   cyan = normal damage · violet = extra damage from the heavy melee hit (or a full bow draw)
   yellow track = damage still missing for a one-shot. The bar glows when it reaches a one-shot. */
function damageCell(w) {
  const hp = D.consts.hunterHealth || 150, cs = w.cardStats || {};
  const isMelee = cardDmg(w) == null && meleeLight(w) != null;
  let v, heavy = null, kind, tip;
  if (isMelee) {
    v = meleeLight(w); heavy = meleeHeavy(w);
    if (v >= hp) { kind = 'ohk'; tip = `Normal melee hit: one-shot (${v}). Heavy hit: ${heavyText(w)}`; }
    else if (heavy >= hp) { kind = 'cond'; tip = `One-shot only with the heavy (charged) hit: ${heavyText(w)}. Normal hit: ${v} (${hp - v} short)`; }
    else { kind = 'melee'; tip = `Normal hit ${v} · heavy hit ${heavy} · ${hp - heavy} short of a one-shot (yellow)`; }
    if (w.throwKills) tip += ' · thrown: kills on hit';
  } else {
    v = tableDamage(w);
    if (v == null) return DASH;
    const variable = cs['Variable Damage'] != null;
    if (v >= hp) {
      kind = variable ? 'cond' : 'ohk';
      const r = w.profile ? killRange(w.profile, D.consts, 'torso_upper', hp, 1, 500) : null;
      const reach = r == null ? '' : ` up to ${r >= 500 ? '500+' : r} m`;
      tip = variable ? `One-shot${reach} at full draw (${v} at 10 m); less when not fully charged` : `One-shot kill${reach}: ${hp}+ damage kills a ${hp} HP hunter`;
    } else { kind = ''; tip = `${hp - v} short of a one-shot (yellow) · ${Math.ceil(hp / v)} hits to kill a ${hp} HP hunter`; }
  }
  const pct = (x) => Math.min(100, (x / hp) * 100);
  const isBow = !isMelee && kind === 'cond'; // only the full-draw value is known: the whole bar is conditional
  const base = isBow ? 0 : pct(v);
  const top = isMelee ? pct(Math.max(v, heavy ?? v)) : pct(v);
  const segs = `<i style="width:${base}%"></i>${top > base ? `<b class="extra" style="left:${base}%;width:${top - base}%"></b>` : ''}`;
  const extra = isMelee ? `<small class="hv" data-tip="Heavy hit">${heavyText(w) ?? ''}</small>` : '<small class="hv"></small>';
  return `<span class="dmg-cell" data-tip="${esc(tip)}"><span class="dmg-bar ${kind}">${segs}</span><span class="dv">${v}</span>${extra}</span>`;
}
const ACT_W = 64;
const COLS_KEY = 'hdl-cols-v1';
function loadCols() {
  try {
    const v = JSON.parse(localStorage.getItem(COLS_KEY) || 'null');
    if (v && Array.isArray(v.order) && v.order.every((c) => COLS[c])) {
      DEFAULT_ORDER.forEach((c, i) => { if (!v.order.includes(c)) v.order.splice(Math.min(i, v.order.length), 0, c); });
      return { order: v.order, widths: v.widths || {} };
    }
  } catch {}
  return { order: [...DEFAULT_ORDER], widths: {} };
}
function saveCols() { try { localStorage.setItem(COLS_KEY, JSON.stringify(S.cols)); } catch {} }
const colWidth = (id) => S.cols.widths[id] || COLS[id].width;
const narrow = () => window.innerWidth < 640;
const visibleCols = () => (narrow() ? S.cols.order.filter((c) => c === 'name' || c === 'damage') : S.cols.order);

/* ---------- URL (shareable state) ---------- */
function readHash() {
  const [rawPath, qs = ''] = location.hash.replace(/^#\/?/, '').split('?');
  const path = LEGACY_VIEWS[rawPath] || rawPath;
  const p = new URLSearchParams(qs);
  S.view = path === 'compare' ? 'compare' : 'weapons';
  if (S.view === 'weapons') {
    S.section = SECTIONS.some(([id]) => id === p.get('s')) ? p.get('s') : 'all';
    S.ammo = AMMO_FILTERS.some(([id]) => id === p.get('a')) ? p.get('a') : 'all';
    S.special = D?.specials.some((s) => s.key === p.get('sa')) ? p.get('sa') : 'all';
    S.silent = p.get('st') === '1';
    S.slots = SLOT_OPTS.some(([id]) => id === p.get('sl')) ? p.get('sl') : 'all';
    S.q = p.get('q') || '';
    const levels = (p.get('o') || '').split(',').filter((t) => COLS[t.replace(/^-/, '')])
      .map((t) => ({ key: t.replace(/^-/, ''), dir: t.startsWith('-') ? -1 : 1 }));
    S.sort = levels.length ? levels.filter((l, i) => levels.findIndex((x) => x.key === l.key) === i) : [...DEFAULT_SORT];
  }
  if (p.has('w')) {
    S.sel = p.get('w').split(',').filter(Boolean).slice(0, MAX_SEL).map((t, i) => {
      const [key, ammo] = t.split('~');
      return { key, ammo: ammo || null, slot: i };
    }).filter((s) => D?.byKey.get(s.key)?.profile);
  }
  if (p.has('z') && ZONES.some((z) => z.id === p.get('z'))) S.zone = p.get('z');
  const m = /^(\d+)-(\d+)$/.exec(p.get('r') || '');
  const from = m ? +m[1] : NaN, to = m ? +m[2] : NaN;
  S.rng = m && from % RANGE_STEP === 0 && to % RANGE_STEP === 0 && from >= RANGE_MIN && to <= RANGE_MAX && from < to ? { from, to } : { ...FULL };
}
function writeHash() {
  const p = new URLSearchParams();
  if (S.view === 'weapons') {
    if (S.section !== 'all') p.set('s', S.section);
    if (S.ammo !== 'all') p.set('a', S.ammo);
    if (S.special !== 'all') p.set('sa', S.special);
    if (S.silent) p.set('st', '1');
    if (S.slots !== 'all') p.set('sl', S.slots);
    if (S.q) p.set('q', S.q);
    const o = S.sort.map((l) => (l.dir < 0 ? '-' : '') + l.key).join(',');
    if (o !== '-damage') p.set('o', o);
  }
  if (S.sel.length) p.set('w', S.sel.map((s) => s.key + (s.ammo ? '~' + s.ammo : '')).join(','));
  if (S.view === 'compare') { if (S.zone !== 'torso_upper') p.set('z', S.zone); if (!isFull(S.rng)) p.set('r', `${S.rng.from}-${S.rng.to}`); }
  const h = `#/${S.view}${p.toString() ? '?' + p.toString().replace(/%2C/g, ',').replace(/%7E/g, '~') : ''}`;
  if (location.hash !== h) history.replaceState(null, '', h);
}

/* ---------- selection ---------- */
function toggleSel(key) {
  const i = S.sel.findIndex((s) => s.key === key);
  if (i >= 0) S.sel.splice(i, 1);
  else {
    if (S.sel.length >= MAX_SEL) { flash($('#sel-count')); return; }
    S.open.delete(key); // it leaves the list and gets pinned
    const used = new Set(S.sel.map((s) => s.slot));
    S.sel.push({ key, ammo: null, slot: [0, 1, 2, 3].find((n) => !used.has(n)) });
  }
  if (S.view === 'weapons') { writeHash(); renderTabs(); patchSelection(); } else update();
}
// compared weapons stay pinned under the sticky header, whatever the filter or scroll position
function rowCells(w, cols, sel) {
  const btn = D.byKey.get(w.key)?.profile // the view of a special ammo may have no curve (pellets): the comparison still uses the base weapon
    ? `<button class="add-btn" type="button" data-add="${esc(w.key)}" aria-pressed="${!!sel}" data-tip="${sel ? 'Remove from comparison' : 'Add to comparison'}">${sel ? ICON_CHECK : ICON_PLUS}</button>`
    : `<span class="add-btn off" data-tip="No damage-over-distance curve (melee / throwable)">${ICON_PLUS}</span>`;
  return `${cols.map((c) => `<td class="c-${c}">${COLS[c].render(w)}</td>`).join('')}<td class="act">${btn}</td>`;
}
function renderPinned() {
  const thead = $('#weapons-thead'), cols = S.visibleCols || visibleCols();
  thead.querySelectorAll('tr.pinned').forEach((tr) => tr.remove());
  const shown = new Set(thead._pinned || []);
  thead.insertAdjacentHTML('beforeend', S.sel.map((s) => {
    const w = viewOf(D.byKey.get(s.key));
    return `<tr class="pinned${shown.has(s.key) ? '' : ' enter'}" style="--sel:${COLORS[s.slot]}" data-key="${esc(s.key)}" title="Click to find it in the table">${rowCells(w, cols, s)}</tr>`;
  }).join(''));
  thead._pinned = S.sel.map((s) => s.key);
}
// selection changed on the weapons view: re-render the list (compared weapons move to the pinned rows).
// Cheap and safe: bars only animate on filter/sort changes and details only animate when freshly opened.
function patchSelection() { renderWeapons(); }
function flash(el) { el.classList.remove('changed'); void el.offsetWidth; el.classList.add('changed'); }

/* ---------- render: chrome ---------- */
function countTo(el, to, ms = 500) {
  const from = parseFloat(el.dataset.v || 0), t0 = performance.now();
  const ease = (t) => 1 - Math.pow(1 - t, 3);
  (function step(now) {
    const p = Math.min(1, (now - t0) / ms);
    el.textContent = Math.round(from + (to - from) * ease(p));
    if (p < 1) requestAnimationFrame(step); else el.dataset.v = to;
  })(t0);
}
function renderMeta() {
  const m = D.meta;
  $('#meta-patch').textContent = `PATCH ${m.patch || '—'}`;
  $('#meta-patch').classList.add('live');
  countTo($('#kpi-weapons'), m.counts?.weapons || 0);
  countTo($('#kpi-hp'), D.consts.hunterHealth || 0);
  $('#foot-meta').textContent = `patch ${m.patch} · build ${m.buildId} · data from ${m.dataGeneratedAt}`;
}
function renderTabs() {
  document.querySelectorAll('.tabs a').forEach((a) => a.classList.toggle('active', a.dataset.view === S.view));
  const act = document.querySelector('.tabs a.active'), ink = $('.tab-ink');
  if (act) { ink.style.width = `${act.offsetWidth}px`; ink.style.transform = `translateX(${act.offsetLeft}px)`; }
  $('#sel-count').textContent = `${S.sel.length}/${MAX_SEL}`;
  document.querySelectorAll('.clear-sel').forEach((b) => { b.disabled = !S.sel.length; b.querySelector('.n').textContent = S.sel.length; });
  document.querySelectorAll('.go-compare').forEach((a) => { a.setAttribute('aria-disabled', String(!S.sel.length)); a.querySelector('.n').textContent = S.sel.length; });
  $('#view-weapons').hidden = S.view !== 'weapons';
  $('#view-compare').hidden = S.view !== 'compare';
}

/* ---------- render: WEAPONS ---------- */
let lastFilterSig = '';
// thrown weapons are their own Type (they sit in the data's special section, so the other types leave them out)
const inSection = (w, id) => (id === 'all' ? !w.world : id === 'world' ? w.world
  : id === 'thrown' ? !w.world && ammoCat(w) === 'thrown' : !w.world && w.section === id && ammoCat(w) !== 'thrown');
const inAmmo = (w, id) => id === 'all' || ammoCat(w) === id;
const inSlots = (w, id) => id === 'all' || (id === 'tool' ? isTool(w) : String(w.slots) === id);
const inSpecial = (w, key) => key === 'all' || !!w.ammoOptions?.some((a) => specialKey(a.name) === key);
// every filter in one place; `over` swaps one of them (used for the chip counts)
const passes = (w, f = S) => inSection(w, f.section) && inAmmo(w, f.ammo) && inSlots(w, f.slots) && inSpecial(w, f.special) && (!f.silent || isQuiet(w));
const matchesQ = (w, q = S.q.trim().toLowerCase()) => !q || w.name.toLowerCase().includes(q) || (w.familyName || '').toLowerCase().includes(q);
const countFor = (f) => D.list.filter((w) => passes(w, f) && matchesQ(w)).length; // every count applies all the other filters and the search
/* Special ammo: the weapon as it shoots that ammo (card damage, falloff, velocity, drop, recoil, spread, one-shot).
   Stats come from the same rules as the ammo table in the expanded row. Weapons without that ammo stay as they are. */
const SHIFT_KEYS = ['Muzzle Velocity', 'Drop Range', 'Recoil', 'Spread'];
function ammoView(w, a) {
  const shift = (v, d) => Math.round((v + d) * 100) / 100, st = a.stats || {}, cs = { ...(w.cardStats || {}) };
  if (cardDamage(w) != null) cs.Damage = shift(cardDamage(w), ammoDamageDelta(a));
  for (const k of SHIFT_KEYS) {
    const b = cs[k] ?? (k === 'Muzzle Velocity' ? w.muzzleVelocity : k === 'Drop Range' ? w.dropRange : null);
    if (b != null) cs[k] = shift(b, st[k] || 0);
  }
  const v = { ...w, cardStats: cs, falloffCurve: a.falloffCurve || w.falloffCurve, shownAmmo: specialLabel(a.name) };
  v.profile = damageProfile(w, D.consts, a); // null when the ammo cannot be modeled (pellet weapons)
  v.oneShot = oneShotInfo(v, D.consts);
  return v;
}
/** The row object for a weapon under the special ammo filter (the weapon itself when it does not have that ammo). */
function viewOf(w) {
  const a = S.special !== 'all' && w?.ammoOptions?.find((x) => specialKey(x.name) === S.special);
  return a ? ammoView(w, a) : w;
}
function filtered() {
  return D.list.filter((w) => passes(w) && matchesQ(w)).map(viewOf);
}
/** Special ammo choices under the other filters: only the ammo that some weapon left in the list has, with its count. */
function renderSpecialOptions() {
  const known = new Set(D.specials.map((s) => s.key)), avail = new Map();
  for (const w of D.list) {
    if (!passes(w, { ...S, special: 'all' }) || !matchesQ(w)) continue;
    for (const k of new Set((w.ammoOptions || []).map((a) => specialKey(a.name)))) if (known.has(k)) avail.set(k, (avail.get(k) || 0) + 1);
  }
  const opts = D.specials.filter((s) => avail.has(s.key) || s.key === S.special)
    .map((s) => `<option value="${esc(s.key)}">${esc(s.label)} (${avail.get(s.key) || 0})</option>`).join('');
  const html = `<option value="all">Any special ammo</option>${opts}`;
  const sel = $('#special-ammo');
  if (sel.dataset.sig !== html) { sel.innerHTML = html; sel.dataset.sig = html; }
  sel.value = S.special;
  $('#clear-special').style.visibility = S.special === 'all' ? 'hidden' : 'visible'; // hidden, not display:none: keeps its space in the row
}
function chips(items, current, attr, countFn) {
  return items.map(([id, label]) =>
    `<button class="chip" type="button" data-${attr}="${id}" aria-pressed="${current === id}">${label}<span class="n">${countFn(id)}</span></button>`).join('');
}
/** Each filter count gets the width it would have with 999 in it, so the boxes never resize when the number changes. */
function reserveCountWidths() {
  for (const el of document.querySelectorAll('#filters .chip .n, #filters #silent-count')) {
    el.style.minWidth = '';
    const shown = el.textContent;
    el.textContent = '999';
    const w = el.getBoundingClientRect().width;
    el.textContent = shown;
    if (w) el.style.minWidth = `${Math.ceil(w)}px`;
  }
}
function renderWeapons() {
  // each chip count applies the other active filters
  $('#section-chips').innerHTML = chips(SECTIONS, S.section, 'section', (id) => countFor({ ...S, section: id }));
  $('#ammo-chips').innerHTML = chips(AMMO_FILTERS, S.ammo, 'ammo', (id) => countFor({ ...S, ammo: id }));
  // slot chips use the same display as the Slots column: five boxes, or the Tool tag
  const slotLabel = (id) => (id === 'all' ? 'All' : id === 'tool' ? '<span class="tool-tag">Tool</span>' : slotsBoxes(Number(id)));
  $('#slot-chips').innerHTML = chips(SLOT_OPTS.map(([id]) => [id, slotLabel(id)]), S.slots, 'slots', (id) => countFor({ ...S, slots: id }));
  $('#silent-toggle').checked = S.silent;
  $('#silent-count').textContent = countFor({ ...S, silent: true });
  renderSpecialOptions();
  reserveCountWidths();
  if ($('#q').value !== S.q) $('#q').value = S.q;

  // widths: the user's (or default); the name column absorbs spare room so the table always fits the panel.
  // When it does not fit: shrink the other columns proportionally, then hide them by priority.
  const wrapW = ($('#weapons-wrap').clientWidth || 1000) - 6; // minus the collapsed borders
  let cols = visibleCols();
  const widths = Object.fromEntries(cols.map((c) => [c, colWidth(c)]));
  if (narrow()) widths.damage = 92; // phones: fit the screen
  const NAME_COMFORT = narrow() ? 120 : 220;
  const sumOthers = () => cols.filter((c) => c !== 'name').reduce((a, c) => a + widths[c], 0);
  const room = wrapW - ACT_W - NAME_COMFORT;
  if (sumOthers() > room) {
    const k = room / sumOthers();
    cols.forEach((c) => { if (c !== 'name') widths[c] = Math.max(COLS[c].min, Math.floor(widths[c] * k)); });
    for (const drop of ['price', 'mag', 'velocity', 'range', 'slots', 'ammo', 'oneshot']) {
      if (sumOthers() <= room) break;
      cols = cols.filter((c) => c !== drop);
    }
  }
  const others = sumOthers();
  widths.name = Math.max(narrow() ? 120 : COLS.name.min, wrapW - ACT_W - others);
  const table = $('#weapons-table');
  table.style.width = `${Math.max(wrapW, others + widths.name + ACT_W)}px`;
  $('#weapons-cols').innerHTML = cols.map((c) => `<col data-col="${c}" style="width:${widths[c]}px">`).join('') + `<col style="width:${ACT_W}px">`;
  $('#weapons-head').innerHTML = cols.map((c) => {
    const col = COLS[c], lv = S.sort.findIndex((l) => l.key === c), on = lv >= 0, dir = on ? S.sort[lv].dir : 0;
    const rank = on && S.sort.length > 1 ? `<sup class="sort-n">${lv + 1}</sup>` : '';
    return `<th class="c-${c}${on ? ' sorted' : ''}" data-col="${c}" draggable="true" aria-sort="${on && lv === 0 ? (dir > 0 ? 'ascending' : 'descending') : 'none'}">`
      + `<span class="th-in"><span class="grip" aria-hidden="true"></span><span class="th-label" data-tip="${esc(TIPS[col.tip])}">${col.label}</span><span class="arrow">${on ? (dir > 0 ? '▲' : '▼') : ''}${rank}</span></span>`
      + `<span class="resizer" data-resize="${c}" aria-hidden="true"></span></th>`;
  }).join('') + `<th class="act"><span class="th-label" data-tip="${esc(TIPS.compare)}">Compare</span></th>`;

  S.visibleCols = cols;
  renderPinned();

  const pinned = new Set(S.sel.map((x) => x.key));
  const levels = S.sort.filter((l) => COLS[l.key]);
  const rows = filtered().filter((w) => !pinned.has(w.key)).sort((a, b) => {
    for (const { key, dir } of levels) { // first level decides; the next ones only break ties
      const va = COLS[key].get(a), vb = COLS[key].get(b);
      if (va == null && vb == null) continue;
      if (va == null) return 1; if (vb == null) return -1; // missing values always last
      const d = (typeof va === 'string' ? va.localeCompare(vb) : va - vb) * dir;
      if (d) return d;
    }
    return a.name.localeCompare(b.name);
  });
  $('#reset-sort').hidden = S.sort.length === 1 && S.sort[0].key === DEFAULT_SORT[0].key && S.sort[0].dir === DEFAULT_SORT[0].dir;
  const sig = `${S.section}|${S.ammo}|${S.special}|${S.silent}|${S.slots}|${S.q}|${S.sort.map((l) => l.key + l.dir).join(',')}`;
  const animate = sig !== lastFilterSig; lastFilterSig = sig;
  const selMap = new Map(S.sel.map((x) => [x.key, x]));
  const n = cols.length + 1;
  const pinnedDetails = S.sel.filter((x) => S.open.has(x.key)).map((x) =>
    `<tr class="detail pinned-detail" data-key="${esc(x.key)}" style="--sel:${COLORS[x.slot]}"><td colspan="${n}">${detailHTML(D.byKey.get(x.key), x)}</td></tr>`).join('');
  $('#weapons-body').innerHTML = pinnedDetails + rows.map((w, i) => {
    const sel = selMap.get(w.key), open = S.open.has(w.key);
    const cls = ['row', sel ? 'selected' : '', open ? 'open' : '', animate ? 'enter' : ''].join(' ');
    const style = `--i:${Math.min(i, 12)};${sel ? `--sel:${COLORS[sel.slot]}` : ''}`;
    const row = `<tr class="${cls}" style="${style}" data-key="${esc(w.key)}" aria-expanded="${open}">${rowCells(w, cols, sel)}</tr>`;
    return open ? row + `<tr class="detail"><td colspan="${n}">${detailHTML(D.byKey.get(w.key), sel)}</td></tr>` : row; // the expanded row keeps the base stats and its ammo table
  }).join('');
  $('#weapons-empty').hidden = rows.length > 0;
}

const compareButton = (w, sel) => (w.profile
  ? `<button class="btn ${sel ? '' : 'btn-primary'}" type="button" data-add="${esc(w.key)}">${sel ? ICON_CHECK + ' In comparison' : ICON_PLUS + ' Add to comparison'}</button>` : '');
const ICON_PLUS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const ICON_CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

/* ---------- expanded row: every stat ---------- */
const stat = (label, value, tip) => `<div class="stat"><span class="label" ${tip ? `data-tip="${esc(TIPS[tip])}"` : ''}>${label}</span><span class="sv mono">${value ?? DASH}</span></div>`;
const unit = (v, u, dec = 0) => (v == null ? null : `${Number(v).toFixed(dec)}<small> ${u}</small>`);
function falloffSvg(w) {
  const curve = w.falloffCurve, key = w.key;
  if (!curve?.length) return '<span class="mute">No falloff (melee / thrown)</span>';
  // one-shot range (upper torso): marked with a vertical line and a shaded band
  const r1 = w.profile ? killRange(w.profile, D.consts, 'torso_upper', D.consts.hunterHealth, 1, 500) : null;
  // 125 damage: kills a hunter already down to 125 HP — yellow dashed line
  const r125 = w.profile ? killRange(w.profile, D.consts, 'torso_upper', 125, 1, 500) : null;
  const reach = (r) => (r != null && r < 500 ? Math.ceil((r + 10) / 10) * 10 : 0);
  const maxM = Math.max(60, Math.ceil(curve[curve.length - 1][0] * 1.25 / 10) * 10, reach(r1), reach(r125));
  const W = 300, H = 104, L = 30, R = 8, T = 10, B = 20, iw = W - L - R, ih = H - T - B;
  const x = (m) => L + (m / maxM) * iw, y = (v) => T + ih - v * ih;
  const pts = Array.from({ length: Math.floor(maxM / CHART_STEP) + 1 }, (_, i) => [i * CHART_STEP, falloffAt(curve, i * CHART_STEP)]);
  const d = pts.map(([m, v], i) => `${i ? 'L' : 'M'}${x(m).toFixed(1)} ${y(v).toFixed(1)}`).join('');
  const labelEvery = maxM <= 80 ? 10 : maxM <= 160 ? 20 : 50;
  const knots = new Set(curve.map(([m]) => m));
  // breakpoints the hover snaps to: falloff knots + one-shot and 125 limits
  const bps = [...[...knots].filter((m) => m <= maxM).map((m) => `${m}:knot`),
    ...(r1 != null && r1 < maxM ? [`${r1}:ohk`] : []), ...(r125 != null && r125 < maxM && r125 !== r1 ? [`${r125}:l125`] : [])];
  const bpDot = (m, cls) => `<circle class="bp-pt ${cls}" cx="${x(m)}" cy="${y(falloffAt(curve, m))}" r="3.2"/>`;
  return `<svg class="curve" viewBox="0 0 ${W} ${H}" role="img" aria-label="Damage falloff by distance, every ${CHART_STEP} m" data-key="${esc(key)}" data-bp="${bps.join(',')}" data-max="${maxM}" data-l="${L}" data-iw="${iw}" data-t="${T}" data-ih="${ih}" data-w="${W}">
    ${pts.map(([m]) => `<line class="minor" x1="${x(m)}" x2="${x(m)}" y1="${T}" y2="${T + ih}"/>`).join('')}
    ${[0, 0.5, 1].map((v) => `<line class="gridline" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="tick" x="${L - 5}" y="${y(v) + 3}" text-anchor="end">${v * 100}%</text>`).join('')}
    ${pts.filter(([m]) => m % labelEvery === 0).map(([m]) => `<text class="tick" x="${x(m)}" y="${H - 5}" text-anchor="middle">${m}</text>`).join('')}
    ${r1 == null ? '' : r1 >= 500
      ? `<rect class="ohk-band" x="${L}" y="${T}" width="${iw}" height="${ih}"/><text class="ohk-label" x="${L + 6}" y="${T + 11}">1 SHOT AT ANY RANGE</text>`
      : `<rect class="ohk-band" x="${L}" y="${T}" width="${x(r1) - L}" height="${ih}"/><line class="ohk-line" x1="${x(r1)}" x2="${x(r1)}" y1="${T}" y2="${T + ih}"/><text class="ohk-label" x="${x(r1) + (r1 / maxM > 0.7 ? -5 : 5)}" y="${T + 11}" text-anchor="${r1 / maxM > 0.7 ? 'end' : 'start'}">1 SHOT ≤ ${r1} m</text>`}
    ${r125 == null || r125 >= 500 || r125 === r1 ? '' : `<line class="l125" x1="${x(r125)}" x2="${x(r125)}" y1="${T}" y2="${T + ih}"><title>125 damage up to ${r125} m (kills a hunter at 125 HP)</title></line><text class="l125-label" x="${x(r125) + (r125 / maxM > 0.7 ? -5 : 5)}" y="${T + ih - 5}" text-anchor="${r125 / maxM > 0.7 ? 'end' : 'start'}">125 ≤ ${r125} m</text>`}
    <path class="series" d="${d}"/>
    ${pts.map(([m, v]) => `<circle class="${knots.has(m) ? 'pt knot' : 'pt'}" cx="${x(m)}" cy="${y(v)}" r="${knots.has(m) ? 3 : 1.8}"/>`).join('')}
    ${[...knots].filter((m) => m <= maxM && m % CHART_STEP).map((m) => `<circle class="pt knot" cx="${x(m)}" cy="${y(falloffAt(curve, m))}" r="3"/>`).join('')}
    ${r1 != null && r1 < maxM ? bpDot(r1, 'ohk') : ''}${r125 != null && r125 < maxM && r125 !== r1 ? bpDot(r125, 'l125') : ''}
    <g class="hov" visibility="hidden"><line class="cross" y1="${T}" y2="${T + ih}"/><circle class="dot" r="4"/></g>
    <rect class="hit" x="${L}" y="${T - 4}" width="${iw}" height="${ih + 8}" fill="transparent"/>
  </svg>`;
}
// stat direction: +1 higher is better, -1 lower is better, 0 neutral
const BETTER = { 'Damage': 1, 'Muzzle Velocity': 1, 'Drop Range': 1, 'Recoil': -1, 'Spread': -1, 'Rate of Fire': 1,
  'Radius': 1, 'Duration': 1, 'Variable Damage': 1, 'Damage per Second': 1, 'Fuse Timer': 0, range: 1 };
const AMMO_COLS = [['Damage', 'Damage', 'ammoDamage', ''], ['range', 'Full dmg', 'range', ' m'], ['Muzzle Velocity', 'Velocity', 'velocity', ' m/s'],
  ['Drop Range', 'Drop', 'drop', ' m'], ['Recoil', 'Recoil', 'recoil', ''], ['Spread', 'Spread', 'spread', '']];
function compared(final, base, key, unitTxt = '') {
  if (final == null) return DASH;
  const dir = BETTER[key] ?? 0;
  const delta = base == null ? 0 : Math.round((final - base) * 100) / 100;
  if (!delta) return `${final}${unitTxt ? `<small>${unitTxt}</small>` : ''}`;
  const cls = dir === 0 ? '' : (delta > 0) === (dir > 0) ? 'up' : 'down';
  const tip = `${delta > 0 ? '+' : ''}${delta}${unitTxt} vs base${cls ? (cls === 'up' ? ' (better)' : ' (worse)') : ''}`;
  return `<span class="cmp ${cls}" data-tip="${esc(tip)}">${final}${unitTxt ? `<small>${unitTxt}</small>` : ''}<i aria-hidden="true">${delta > 0 ? '▲' : '▼'}</i></span>`;
}
function ammoTable(w) {
  const opts = w.ammoOptions || [];
  if (opts.length < 2) return '';
  const cs = w.cardStats || {};
  const base = { Damage: cardDamage(w), range: fullRange(w), 'Muzzle Velocity': cs['Muzzle Velocity'] ?? w.muzzleVelocity,
    'Drop Range': cs['Drop Range'] ?? w.dropRange, Recoil: cs.Recoil, Spread: cs.Spread };
  const known = new Set([...AMMO_COLS.map(([k]) => k), 'Variable Damage']); // variable damage is shown as Damage
  // final value = base card value + the ammo modifier (or the ammo's own falloff start)
  const finalOf = (a, k) => (k === 'range' ? (a.falloffCurve?.[0]?.[0] ?? base.range)
    : base[k] == null ? null : Math.round((base[k] + (k === 'Damage' ? ammoDamageDelta(a) : (a.stats?.[k] || 0))) * 100) / 100);
  const cols = AMMO_COLS.filter(([k]) => base[k] != null);
  const other = (a) => Object.entries(a.stats || {}).filter(([k]) => !known.has(k))
    .map(([k, v]) => `${esc(k)} ${compared(v, 0, k)}`).join(' · ');
  const hasOther = opts.some((a) => other(a));
  const cc = (k) => `am-${String(k).toLowerCase().replace(/\s+/g, '-')}`;
  return `<table class="grid mini ammo"><thead><tr><th class="am-name">Ammo</th><th class="am-price">Price</th>${cols.map(([k, label, tip]) => `<th class="${cc(k)}"><span data-tip="${esc(TIPS[tip])}">${label}</span></th>`).join('')}${hasOther ? '<th class="am-other">Other</th>' : ''}</tr></thead><tbody>${
    opts.map((a, i) => `<tr><td class="am-name">${esc(a.name)}${i === 0 ? ' <span class="mute">(base)</span>' : ''}</td><td class="am-price">${a.priceDollars ? '$' + a.priceDollars : DASH}</td>${
      cols.map(([k, , , u]) => `<td class="${cc(k)}">${compared(finalOf(a, k), i === 0 ? null : base[k], k, u)}</td>`).join('')}${hasOther ? `<td class="mods am-other">${other(a) || DASH}</td>` : ''}</tr>`).join('')}</tbody></table>`;
}
function detailHTML(w, sel) {
  const C = D.consts, hp = C.hunterHealth, cs = w.cardStats || {}, p = w.profile;
  const card = cardDamage(w);
  const last = w.falloffCurve?.[w.falloffCurve.length - 1];
  const minDmg = p && last ? damageAt(p, C, 'torso_upper', last[0]) : null;
  const stk = p ? [10, 50, 100].map((m) => `${m} m: <b>${hitsToKill(damageAt(p, C, 'torso_upper', m), hp)}</b>`).join(' · ') : null;
  const r1 = p ? killRange(p, C, 'torso_upper', hp, 1, 500) : null;
  const oneShot = !p ? null : r1 == null ? '<span class="mute">never</span>' : `${r1 >= 500 ? '500+' : r1}<small> m</small>`;
  const groups = [
    ['Damage', [
      stat('Card damage', card, 'damage'),
      stat('Per-hit damage', w.perHitDamage ?? w.baseDamage, 'perHit'),
      w.pellets ? stat('Pellets', w.pellets, 'pellets') : '',
      w.pellets && p ? stat('Max (all pellets)', damageAt(p, C, 'torso_upper', 10), 'maxDamage') : '',
      stat('Damage type', w.damageSource ? esc(w.damageSource) : null, 'damageType'),
      stat('Full dmg', fullRange(w) == null ? null : `${fullRange(w)}<small> m</small>`, 'range'),
      stat('Min damage', minDmg == null ? null : `${minDmg}<small> from ${last[0]} m (${Math.round(last[1] * 100)}%)</small>`, 'minDamage'),
      stat('One-shot range', oneShot, 'oneShot'),
      stat('Shots to kill', stk, 'stk'),
    ]],
    ['Ballistics', [
      stat('Muzzle velocity', unit(cs['Muzzle Velocity'] ?? w.muzzleVelocity, 'm/s'), 'velocity'),
      stat('Drop range', unit(cs['Drop Range'] ?? w.dropRange, 'm'), 'drop'),
      stat('Zero range', unit(w.zeroRange, 'm'), 'zero'),
      stat('Penetration', w.penetration, 'penetration'),
    ]],
    ['Handling', [
      stat('Rate of fire', unit(cs['Rate of Fire'], 'rpm'), 'rof'),
      stat('Cycle time', unit(cs['Cycle Time'], 's', 2), 'cycle'),
      stat('Reload time', unit(cs['Reload Time'], 's', 1), 'reload'),
      stat('Spread', cs.Spread, 'spread'),
      stat('Sway', cs.Sway, 'sway'),
      stat('Recoil', cs.Recoil, 'recoil'),
    ]],
    ['Inventory', [
      stat('Magazine', w.ammoLoaded == null ? null : `${w.ammoLoaded}<small> + ${w.ammoReserve ?? 0} reserve</small>`, 'magazine'),
      stat('Slots', isTool(w) ? '<span class="tool-tag">Tool</span>' : slotsBoxes(w.slots), 'slots'),
      stat('Price', w.priceDollars == null ? null : `$${w.priceDollars}`, 'price'),
      stat('Custom ammo slots', w.customAmmoSlots, 'ammoSlots'),
      stat('Unlock rank', w.unlockRank, 'unlock'),
    ]],
    ['Melee', [
      stat('Light', meleeLight(w), 'meleeLight'),
      stat('Heavy', heavyText(w), 'meleeHeavy'),
      stat('Throw', w.throwable ? (w.throwKills ? 'Kills on hit' : 'Yes') : null, 'throw'),
      stat('Heavy stamina', cs['Heavy Stamina Consumption'], 'stamina'),
    ]],
  ];
  const cmp = compareButton(w, sel);
  return `<div class="detail-in">
    <div class="d-head">${w.img ? `<img class="thumb lg" src="${esc(w.img)}" alt="" loading="lazy" width="256" height="64">` : ''}
      <div class="d-title"><span class="d-name">${esc(w.name)}</span><span class="wsub">${esc(w.world ? 'World' : SECTION_LABEL[w.section] || '')}${w.actionType ? ' · ' + esc(w.actionType) : ''}${w.familyName && w.familyName !== w.name ? ' · ' + esc(w.familyName) + ' family' : ''}</span></div>
      <div class="d-actions">${cmp}</div></div>
    <div class="d-grid">${groups.map(([g, items]) => `<section class="d-group"><h4 class="label">${g}</h4>${items.join('')}</section>`).join('')}</div>
    <div class="d-bottom"><section class="d-group"><h4 class="label" data-tip="${esc(TIPS.falloff)}">Falloff <span class="mute">· hover for details</span></h4>${falloffSvg(w)}</section>
      ${ammoTable(w) ? `<section class="d-group wide"><h4 class="label">Ammo options</h4>${ammoTable(w)}</section>` : ''}</div>
  </div>`;
}

/* ---------- render: COMPARE ---------- */
const selWeapon = (s) => D.byKey.get(s.key);
function selProfile(s) {
  const w = selWeapon(s);
  const ammo = s.ammo ? w.ammoOptions?.find((a) => a.id === s.ammo) : null;
  return (ammo && damageProfile(w, D.consts, ammo)) || w.profile;
}
function ammoLabel(s) {
  const w = selWeapon(s); const a = s.ammo && w.ammoOptions?.find((x) => x.id === s.ammo);
  return a ? a.name : null;
}
function renderCompare() {
  const C = D.consts, hp = C.hunterHealth;
  $('#selected').innerHTML = S.sel.map((s) => {
    const w = selWeapon(s), p = selProfile(s);
    const opts = (w.ammoOptions || []).filter((a, i) => i === 0 || damageProfile(w, C, a));
    const sel = opts.length > 1 ? `<select class="input" data-ammo="${esc(s.key)}" aria-label="Ammo">${opts.map((a, i) =>
      `<option value="${i === 0 ? '' : esc(a.id)}" ${((s.ammo || '') === (i === 0 ? '' : a.id)) ? 'selected' : ''}>${esc(a.name)}${a.priceDollars ? ' · $' + a.priceDollars : ''}</option>`).join('')}</select>` : '';
    const note = w.pellets && (w.ammoOptions || []).length > 1 ? '<span class="est" title="Special shotgun ammo: coming soon">BASE</span>' : '';
    return `<div class="wchip" style="--c:${COLORS[s.slot]}"><span class="sw"></span>${thumb(w, 'thumb sm')}<span class="nm">${esc(w.name)}</span>${sel}${p.estimated ? '<span class="est" title="Per-hit damage derived from the ammo card (±1)">EST.</span>' : ''}${note}
      <button class="icon-btn x" type="button" data-remove="${esc(s.key)}" aria-label="Remove ${esc(w.name)}"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>`;
  }).join('') || '<span class="mute">No weapons selected.</span>';

  $('#weapon-list').innerHTML = D.list.filter((w) => w.profile && !S.sel.some((s) => s.key === w.key))
    .map((w) => `<option value="${esc(w.name)}">`).join('');
  $('#zone-seg').innerHTML = ZONES.map((z) => `<button type="button" data-zone="${z.id}" aria-pressed="${S.zone === z.id}">${z.label}</button>`).join('');
  renderRangeControl();

  const zoneLabel = ZONES.find((z) => z.id === S.zone).label;
  const rangeTxt = isFull(S.rng) ? 'full range' : `${S.rng.from}–${S.rng.to} m`;
  $('#chart-sub').textContent = `${zoneLabel} · ${hp} HP · ${rangeTxt}`;
  $('#htk-sub').textContent = `${zoneLabel} · ${rangeTxt} · all pellets hit · damage | shots`;
  const has = S.sel.length > 0;
  $('#chart-empty').hidden = has;
  $('#chart').hidden = !has;
  if (has) drawChart();

  // effectiveness index + side-by-side stats (selected ammo included)
  const items = S.sel.map((s) => {
    const w = selWeapon(s), ammo = s.ammo ? w.ammoOptions?.find((a) => a.id === s.ammo) : null, p = selProfile(s);
    return { key: `${s.key}~${s.ammo || ''}`, name: w.name, sub: ammo ? ammoLabel(s) : null, color: COLORS[s.slot], w, ammo, profile: p,
      res: D.score(w, p, ammo, S.zone, S.rng) };
  });
  const ctx = { range: S.rng, zone: S.zone, zoneLabel, model: modelFor(S.rng), samples: samplesFor(S.rng.from, S.rng.to), full: isFull(S.rng) };
  $('#index-sub').textContent = ctx.full
    ? `versatility across close, medium and long · ${zoneLabel.toLowerCase()} · vs every firearm in the game`
    : `${S.rng.from}–${S.rng.to} m · ${zoneLabel.toLowerCase()} · vs every firearm in the game · every shot hits`;
  $('#index-panel').hidden = !has;
  $('#stats-panel').hidden = !has;
  if (has) { renderIndexPanel($('#radar'), $('#index-cards'), items, ctx); renderStatsTable($('#stats-table'), items, C, ctx); }

  const dists = htkDistances();
  const wideHtk = !narrow();
  $('#htk-table').innerHTML = has ? `<colgroup><col style="width:${wideHtk ? 180 : 132}px">${dists.map(() => '<col>').join('')}${wideHtk ? '<col style="width:190px">' : ''}</colgroup><thead><tr><th>Weapon</th>${dists.map((d) => `<th class="c">${d} m</th>`).join('')}${wideHtk ? '<th>Range</th>' : ''}</tr></thead><tbody>${
    S.sel.map((s) => {
      const w = selWeapon(s), p = selProfile(s);
      const cells = dists.map((d) => {
        const dmg = damageAt(p, C, S.zone, d), k = hitsToKill(dmg, hp);
        const lvl = dmg >= hp ? 'ohk' : dmg >= 125 ? 'l125' : '';
        return `<td class="c ${k === 1 ? 'one' : ''}"><span class="pair" data-tip="${dmg ?? '—'} damage · ${k ?? '—'} ${k === 1 ? 'shot' : 'shots'} to kill"><span class="d ${lvl}">${dmg ?? '—'}</span><span class="n">${k ?? '—'}</span></span></td>`;
      }).join('');
      const ranges = [1, 2, 3].map((n) => {
        const r = killRange(p, C, S.zone, hp, n, 500);
        return r == null ? null : `${n} ${n === 1 ? 'shot' : 'shots'} ≤ ${r >= 500 ? '500+' : r} m`;
      }).filter(Boolean).slice(0, 2).join(' · ');
      const nm = ammoLabel(s) ? `${esc(w.name)} <span class="mute">(${esc(ammoLabel(s))})</span>` : esc(w.name);
      return wideHtk
        ? `<tr><td class="rowname" style="--c:${COLORS[s.slot]}">${nm}</td>${cells}<td class="ranges">${ranges || '—'}</td></tr>`
        : `<tr><td class="rowname" style="--c:${COLORS[s.slot]}">${nm}<span class="ranges">${ranges || ''}</span></td>${cells}</tr>`;
    }).join('')}</tbody>` : '';
}
// distances shown in the shots-to-kill table: as many as fit, picked by priority, then sorted
const HTK_PRIORITY = [10, 50, 100, 25, 75, 150, 200, 300, 30, 40, 5, 15, 20, 60, 125, 250];
function htkDistances() {
  const W = ($('#htk-table').parentElement.clientWidth || 1000);
  const fixed = narrow() ? 132 : 180 + 190; // weapon column (+ range column on wide screens)
  const n = Math.max(3, Math.floor((W - fixed) / 76)); // damage and shots side by side
  if (!isFull(S.rng)) return samplesFor(S.rng.from, S.rng.to, n); // the selected range: as many 5 m steps as fit
  return HTK_PRIORITY.filter((d) => d <= RANGE_MAX).slice(0, n).sort((a, b) => a - b);
}
function drawChart() {
  const { minD, maxD } = chartDomain();
  const series = S.sel.map((s) => {
    const w = selWeapon(s), p = selProfile(s), a = ammoLabel(s);
    return { key: `${s.key}~${s.ammo || ''}~${S.zone}`, name: a ? `${w.name} ${a.replace(/ Ammo$/, '')}` : w.name,
      color: COLORS[s.slot], values: Array.from({ length: (maxD - minD) / CHART_STEP + 1 }, (_, i) => damageAt(p, D.consts, S.zone, minD + i * CHART_STEP)),
      at: (m) => damageAt(p, D.consts, S.zone, m),
      knots: (p?.curve || []).map(([m]) => m),
      ohk: p ? killRange(p, D.consts, S.zone, D.consts.hunterHealth || 150, 1, maxD) : null,
      r125: p ? killRange(p, D.consts, S.zone, 125, 1, maxD) : null };
  });
  renderChart($('#chart'), { series, minD, maxD, step: CHART_STEP, hp: D.consts.hunterHealth, tooltip: $('#tooltip'),
    band: isFull(S.rng) ? null : { ...S.rng, label: presetOf(S.rng) ? BANDS[presetOf(S.rng)].label : 'Range' } });
}
/** Range presets + the two-handle slider (5–200 m, 5 m steps). */
function renderRangeControl() {
  const preset = presetOf(S.rng);
  $('#band-seg').innerHTML = BAND_OPTS.map(([id, label, sub]) => `<button type="button" data-band="${id}" aria-pressed="${preset === id}">${label}<small>${sub}</small></button>`).join('');
  $('#rng-from').value = S.rng.from; $('#rng-to').value = S.rng.to;
  const pos = (m) => ((m - RANGE_MIN) / (RANGE_MAX - RANGE_MIN)) * 100;
  $('#rng-fill').style.left = `${pos(S.rng.from)}%`; $('#rng-fill').style.width = `${pos(S.rng.to) - pos(S.rng.from)}%`;
  $('#rng-out').textContent = `${S.rng.from}–${S.rng.to} m`;
  const dirty = !isFull(S.rng) || S.zone !== 'torso_upper';
  $('#clear-filters').disabled = !dirty;
}

/* ---------- loop ---------- */
function update() {
  writeHash();
  renderTabs();
  if (S.view === 'weapons') renderWeapons(); else renderCompare();
}

function bind() {
  window.addEventListener('hashchange', () => { const prev = S.view; readHash(); update(); if (S.view !== prev) window.scrollTo({ top: 0 }); });
  document.querySelectorAll('.go-compare').forEach((a) => a.addEventListener('click', (e) => { if (!S.sel.length) e.preventDefault(); }));
  $('#section-chips').addEventListener('click', (e) => { const b = e.target.closest('[data-section]'); if (b) { S.section = S.section === b.dataset.section ? 'all' : b.dataset.section; update(); } });
  $('#ammo-chips').addEventListener('click', (e) => { const b = e.target.closest('[data-ammo]'); if (b) { S.ammo = S.ammo === b.dataset.ammo ? 'all' : b.dataset.ammo; update(); } });
  $('#special-ammo').addEventListener('change', (e) => { S.special = e.target.value; update(); });
  $('#clear-special').addEventListener('click', () => { S.special = 'all'; update(); });
  $('#silent-toggle').addEventListener('change', (e) => { S.silent = e.target.checked; update(); });
  $('#slot-chips').addEventListener('click', (e) => { const b = e.target.closest('[data-slots]'); if (b) { S.slots = S.slots === b.dataset.slots ? 'all' : b.dataset.slots; update(); } });
  let t; $('#q').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => { S.q = e.target.value; update(); }, 120); });
  // header: sort on click; drag a header to reorder; drag the right edge to resize
  let justResized = false;
  $('#weapons-head').addEventListener('click', (e) => {
    const th = e.target.closest('th[data-col]');
    if (!th || justResized || e.target.closest('.resizer')) return;
    // click: adds the column as the next sort level; again: flips it; a third time: removes it
    const k = th.dataset.col, i = S.sort.findIndex((l) => l.key === k);
    if (i < 0) S.sort = [...S.sort, { key: k, dir: defaultDir(k) }];
    else if (S.sort[i].dir === defaultDir(k)) S.sort = S.sort.map((l, j) => (j === i ? { ...l, dir: -l.dir } : l));
    else S.sort = S.sort.filter((_, j) => j !== i);
    if (!S.sort.length) S.sort = [...DEFAULT_SORT];
    update();
  });
  let dragCol = null;
  $('#weapons-head').addEventListener('dragstart', (e) => {
    const th = e.target.closest('th[data-col]'); if (!th) return;
    dragCol = th.dataset.col; th.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragCol);
  });
  $('#weapons-head').addEventListener('dragover', (e) => {
    const th = e.target.closest('th[data-col]'); if (!th || !dragCol) return;
    e.preventDefault();
    const r = th.getBoundingClientRect(), after = e.clientX > r.left + r.width / 2;
    document.querySelectorAll('#weapons-head th').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
    if (th.dataset.col !== dragCol) th.classList.add(after ? 'drop-after' : 'drop-before');
  });
  $('#weapons-head').addEventListener('drop', (e) => {
    const th = e.target.closest('th[data-col]'); if (!th || !dragCol) return;
    e.preventDefault();
    const target = th.dataset.col, after = th.classList.contains('drop-after');
    if (target !== dragCol) {
      const order = S.cols.order.filter((c) => c !== dragCol);
      order.splice(order.indexOf(target) + (after ? 1 : 0), 0, dragCol);
      S.cols.order = order; saveCols(); update();
    }
  });
  $('#weapons-head').addEventListener('dragend', () => {
    dragCol = null;
    document.querySelectorAll('#weapons-head th').forEach((x) => x.classList.remove('dragging', 'drop-before', 'drop-after'));
  });
  $('#weapons-head').addEventListener('pointerdown', (e) => {
    const h = e.target.closest('.resizer'); if (!h) return;
    e.preventDefault(); e.stopPropagation();
    const id = h.dataset.resize, th = h.closest('th');
    const colEl = document.querySelector(`#weapons-cols col[data-col="${id}"]`), nameEl = document.querySelector('#weapons-cols col[data-col="name"]');
    const startX = e.clientX, startW = colEl.getBoundingClientRect().width;
    // the name column gives / takes the width, so the table never outgrows the panel
    const wrapW = $('#weapons-wrap').clientWidth;
    const fixed = [...document.querySelectorAll('#weapons-cols col[data-col]')].filter((c) => c.dataset.col !== 'name' && c.dataset.col !== id)
      .reduce((a, c) => a + c.getBoundingClientRect().width, 0);
    const maxW = id === 'name' ? wrapW - ACT_W - fixed : wrapW - ACT_W - fixed - COLS.name.min;
    const clampW = (x) => Math.max(COLS[id].min, Math.min(maxW, Math.round(startW + x - startX)));
    th.draggable = false; h.setPointerCapture(e.pointerId); h.classList.add('active');
    const move = (ev) => {
      const w = clampW(ev.clientX);
      colEl.style.width = `${w}px`;
      if (id !== 'name') nameEl.style.width = `${wrapW - ACT_W - fixed - w}px`;
    };
    const up = (ev) => {
      h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up);
      h.classList.remove('active'); th.draggable = true;
      if (id === 'name') { // widening the name column narrows the others proportionally
        const w = clampW(ev.clientX), scale = (wrapW - ACT_W - w) / fixed;
        document.querySelectorAll('#weapons-cols col[data-col]').forEach((c) => {
          const k = c.dataset.col; if (k !== 'name') S.cols.widths[k] = Math.max(COLS[k].min, Math.round(c.getBoundingClientRect().width * scale));
        });
      } else S.cols.widths[id] = clampW(ev.clientX);
      saveCols();
      justResized = true; setTimeout(() => { justResized = false; }, 0);
      update();
    };
    h.addEventListener('pointermove', move); h.addEventListener('pointerup', up);
  });
  document.querySelectorAll('.clear-sel').forEach((b) => b.addEventListener('click', () => {
    S.sel = [];
    if (S.view === 'weapons') { writeHash(); renderTabs(); patchSelection(); } else update();
  }));
  $('#weapons-thead').addEventListener('click', (e) => {
    const tr = e.target.closest('tr.pinned'); if (!tr) return;
    const add = e.target.closest('[data-add]');
    if (add) { toggleSel(add.dataset.add); return; }
    // pinned rows are not in the list: their detail opens at the top of the table
    const k = tr.dataset.key, opening = !S.open.has(k);
    opening ? S.open.add(k) : S.open.delete(k);
    renderWeapons();
    if (opening) {
      document.querySelector(`#weapons-body tr.pinned-detail[data-key="${CSS.escape(k)}"] .detail-in`)?.classList.add('anim');
      const top = $('#weapons-wrap').getBoundingClientRect().top + scrollY - (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--filters-h')) || 0) - 8;
      if (scrollY > top) window.scrollTo({ top, behavior: 'smooth' });
    }
  });
  const tt = $('#tooltip');
  document.addEventListener('pointermove', (e) => {
    const hit = e.target.closest?.('svg.curve .hit');
    if (!hit) return;
    const svg = hit.ownerSVGElement, ds = svg.dataset, w = D.byKey.get(ds.key);
    const r = svg.getBoundingClientRect(), scale = r.width / +ds.w;
    const maxM = +ds.max, L = +ds.l, iw = +ds.iw, T = +ds.t, ih = +ds.ih;
    const raw = ((e.clientX - r.left) / scale - L) / iw * maxM, snapM = (8 / scale) / iw * maxM; // 8 screen px
    let near = (ds.bp ? ds.bp.split(',') : []).map((b) => { const [bm, kind] = b.split(':'); return { m: +bm, kind }; })
      .filter((b) => Math.abs(b.m - raw) <= snapM).sort((a, b) => Math.abs(a.m - raw) - Math.abs(b.m - raw) || (a.kind === 'knot') - (b.kind === 'knot'))[0];
    const grid = Math.max(0, Math.min(maxM, Math.round(raw / CHART_STEP) * CHART_STEP));
    const m = near && Math.abs(near.m - raw) <= Math.abs(grid - raw) ? near.m : grid; // nearest breakpoint or 5 m sample
    if (m !== near?.m) near = null;
    const f = falloffAt(w.falloffCurve, m), px = L + (m / maxM) * iw, py = T + ih - f * ih;
    const hov = svg.querySelector('.hov'); hov.setAttribute('visibility', 'visible');
    hov.querySelector('.cross').setAttribute('x1', px); hov.querySelector('.cross').setAttribute('x2', px);
    hov.querySelector('.cross').classList.toggle('bp', !!near);
    hov.querySelector('.dot').setAttribute('cx', px); hov.querySelector('.dot').setAttribute('cy', py);
    const hp = D.consts.hunterHealth, p = w.profile;
    const rows = p ? ZONES.map((z) => {
      const dmg = damageAt(p, D.consts, z.id, m), k = hitsToKill(dmg, hp);
      return dmg == null ? '' : `<div class="tt-r"><span class="sw" style="background:${k === 1 ? 'var(--neon)' : 'var(--line-2)'}"></span><span>${z.label}</span><span class="v">${dmg}</span><span class="k">${k} ${k === 1 ? 'shot' : 'shots'}</span></div>`;
    }).join('') : '';
    const bpTag = near ? `<div class="tt-bp ${near.kind}">${{ ohk: '1-shot limit (upper torso)', l125: '125 damage limit (upper torso)', knot: 'Falloff change' }[near.kind]}</div>` : '';
    tt.innerHTML = `<div class="tt-h"><span class="label">${esc(w.name)}</span><span class="mono">${m} m · ${Math.round(f * 100)}%</span></div>${bpTag}${rows}${w.pellets ? '<div class="tt-note mute">All pellets hit</div>' : ''}`;
    tt.hidden = false;
    const tw = tt.offsetWidth, th = tt.offsetHeight;
    let x = e.clientX + 16, y = e.clientY + 16;
    if (x + tw > innerWidth - 8) x = e.clientX - tw - 16;
    if (y + th > innerHeight - 8) y = e.clientY - th - 16;
    tt.style.left = `${x}px`; tt.style.top = `${y}px`;
  });
  document.addEventListener('pointerout', (e) => {
    const hit = e.target.closest?.('svg.curve .hit'); if (!hit) return;
    hit.ownerSVGElement.querySelector('.hov').setAttribute('visibility', 'hidden'); tt.hidden = true;
  });
  $('#reset-sort').addEventListener('click', () => { S.sort = [...DEFAULT_SORT]; update(); });
  $('#reset-cols').addEventListener('click', () => { S.cols = { order: [...DEFAULT_ORDER], widths: {} }; saveCols(); update(); });
  // rows: the + button toggles the comparison; any other click expands / collapses the row
  $('#weapons-body').addEventListener('click', (e) => {
    const add = e.target.closest('[data-add]');
    if (add) { e.stopPropagation(); toggleSel(add.dataset.add); return; }
    if (e.target.closest('a, button, select, input')) return;
    const tr = e.target.closest('tr.row'); if (!tr) return;
    const k = tr.dataset.key, next = tr.nextElementSibling;
    if (S.open.has(k)) {
      S.open.delete(k);
      if (next?.classList.contains('detail')) next.remove();
    } else {
      S.open.add(k);
      const sel = S.sel.find((x) => x.key === k);
      tr.insertAdjacentHTML('afterend', `<tr class="detail"><td colspan="${tr.children.length}">${detailHTML(D.byKey.get(k), sel)}</td></tr>`);
      tr.nextElementSibling.querySelector('.detail-in').classList.add('anim');
    }
    tr.classList.toggle('open', S.open.has(k));
    tr.setAttribute('aria-expanded', String(S.open.has(k)));
  });
  // tooltips for every stat label / header / marked value
  const tip = $('#tip'); let tipTimer;
  document.addEventListener('pointerover', (e) => {
    const el = e.target.closest('[data-tip]'); clearTimeout(tipTimer);
    if (!el || !el.dataset.tip) { tip.hidden = true; return; }
    tipTimer = setTimeout(() => {
      tip.textContent = el.dataset.tip; tip.hidden = false;
      const r = el.getBoundingClientRect(), tw = tip.offsetWidth, th = tip.offsetHeight;
      let x = Math.min(Math.max(8, r.left + r.width / 2 - tw / 2), window.innerWidth - tw - 8);
      let y = r.top - th - 8; if (y < 8) y = r.bottom + 8;
      tip.style.left = `${x}px`; tip.style.top = `${y}px`;
    }, 180);
  });
  document.addEventListener('pointerout', (e) => { if (e.target.closest('[data-tip]')) { clearTimeout(tipTimer); tip.hidden = true; } });
  $('#view-compare').addEventListener('click', (e) => {
    const rm = e.target.closest('[data-remove]'); if (rm) { toggleSel(rm.dataset.remove); return; }
    const z = e.target.closest('[data-zone]'); if (z) { S.zone = z.dataset.zone; update(); return; }
    const b = e.target.closest('[data-band]'); if (b) { S.rng = presetRange(b.dataset.band); update(); return; }
    if (e.target.closest('#clear-filters')) { S.rng = { ...FULL }; S.zone = 'torso_upper'; update(); } // keeps the weapons
  });
  // range slider: two handles, 5 m steps, at least 5 m apart; renders once per frame while dragging
  let rngRaf;
  const onRange = (e) => {
    let from = +$('#rng-from').value, to = +$('#rng-to').value;
    if (from >= to) { if (e.target.id === 'rng-from') from = to - RANGE_STEP; else to = from + RANGE_STEP; }
    S.rng = { from: Math.max(RANGE_MIN, from), to: Math.min(RANGE_MAX, to) };
    if (S.rng.from >= S.rng.to) S.rng = S.rng.from >= RANGE_MAX ? { from: RANGE_MAX - RANGE_STEP, to: RANGE_MAX } : { from: S.rng.from, to: S.rng.from + RANGE_STEP };
    cancelAnimationFrame(rngRaf); rngRaf = requestAnimationFrame(update);
  };
  $('#rng-from').addEventListener('input', onRange);
  $('#rng-to').addEventListener('input', onRange);
  // weapons tab: clear the filters, keep the comparison
  $('#clear-weapon-filters').addEventListener('click', () => { S.q = ''; S.section = 'all'; S.ammo = 'all'; S.special = 'all'; S.silent = false; S.slots = 'all'; update(); });
  $('#view-compare').addEventListener('change', (e) => {
    const sel = e.target.closest('select[data-ammo]');
    if (sel) { const s = S.sel.find((x) => x.key === sel.dataset.ammo); s.ammo = sel.value || null; update(); }
  });
  $('#add-weapon').addEventListener('change', (e) => {
    const v = e.target.value.trim().toLowerCase();
    const w = D.list.find((x) => x.profile && x.name.toLowerCase() === v);
    if (w && !S.sel.some((s) => s.key === w.key)) toggleSel(w.key);
    e.target.value = '';
  });
  $('#theme-toggle').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('hdl-theme', next); } catch {}
  });
  const filters = $('#filters');
  new ResizeObserver(() => document.documentElement.style.setProperty('--filters-h', `${filters.offsetHeight}px`)).observe(filters);
  // panel width, not window width: the page scrollbar appearing after the first render also changes it
  const panelW = () => $('#weapons-wrap').clientWidth;
  let raf, lastW = panelW(); new ResizeObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => {
    if (S.view === 'compare' && S.sel.length) renderCompare();
    if (S.view === 'weapons' && panelW() !== lastW) renderWeapons();
    lastW = panelW(); renderTabs();
  }); }).observe(document.body);
}

(async function main() {
  try { const t = localStorage.getItem('hdl-theme'); if (t) document.documentElement.dataset.theme = t; } catch {}
  try {
    S.cols = loadCols();
    D = await load();
    readHash();
    bind(); renderMeta(); update();
  } catch (err) {
    document.querySelector('main').innerHTML = `<div class="panel empty">Could not load the data (${esc(err.message)}). If you opened the file directly, serve the <code>web/</code> folder with <code>py -m http.server</code>.</div>`;
    console.error(err);
  } finally { $('#loading').classList.add('done'); }
})();
