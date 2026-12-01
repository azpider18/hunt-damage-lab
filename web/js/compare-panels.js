// Compare tab extras: effectiveness index (two radars + cards) and the side-by-side stats table.
// Everything follows the compare filters: engagement range (5–200 m) and hit zone.
import { PARTS, BANDS, BAND_IDS, PELLET_CAP_M, statsWith, shotInterval, timeToKill, reach, coverage, velocityPenalty } from './score.js';
import { damageAt } from './damage.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const DASH = '<span class="dash">—</span>';
const pctW = (w) => `${Math.round(w * 100)}%`;
const span = (r) => `${r.from}–${r.to} m`;
const VERSATILITY_TIP = 'Versatility: the average of the close, medium and long indexes, pulled halfway toward the weakest one (a weapon that is useless at one range cannot score high).';

/** Text grade for an index value. */
const grade = (v) => (v >= 80 ? 'Elite' : v >= 65 ? 'Strong' : v >= 50 ? 'Solid' : v >= 35 ? 'Niche' : 'Weak');

/**
 * ctx: { range, zone, zoneLabel, model (modelFor(range)), samples, full (5–200 m: versatility view) }
 * item: { key, name, sub, color, w, ammo, profile, res (score result) }
 */
const partAxes = (ctx) => PARTS.map((p) => (ctx.full
  ? { id: p.id, label: p.label, tip: 'Average of this part over the close, medium and long ranges.' }
  : { id: p.id, label: p.label, weight: ctx.model.parts[p.id].w,
    tip: `${ctx.model.parts[p.id].tip} Weight in the ${span(ctx.range)} index: ${pctW(ctx.model.parts[p.id].w)}.` }));
const rangeAxes = (ctx) => BAND_IDS.map((b) => ({ id: b, label: BANDS[b].label,
  on: !ctx.full && Math.min(ctx.range.to, BANDS[b].to) > Math.max(ctx.range.from, BANDS[b].from),
  tip: `${BANDS[b].label} range index (${span(BANDS[b])}).` }));

/** Index + part scores shown for one weapon: the selected range, or versatility over the full range. */
function view(res, ctx) {
  if (!res) return null;
  if (!ctx.full) return { index: res.index, parts: res.parts };
  const parts = {};
  for (const p of PARTS) {
    const v = BAND_IDS.map((b) => res.bands[b]?.parts[p.id]).filter((x) => x != null);
    if (v.length) parts[p.id] = Math.round(v.reduce((a, b) => a + b, 0) / v.length);
  }
  return { index: res.versatility, parts };
}

/* ---------- radars ---------- */
function radarSvg(items, axes, valuesOf, aria) {
  const S = 300, c = S / 2, R = 104, n = axes.length;
  const ang = (i) => -Math.PI / 2 + (i * 2 * Math.PI) / n;
  const pt = (i, v) => [c + Math.cos(ang(i)) * R * (v / 100), c + Math.sin(ang(i)) * R * (v / 100)];
  const ring = (v) => axes.map((_, i) => pt(i, v).map((k) => k.toFixed(1)).join(',')).join(' ');
  let g = [25, 50, 75, 100].map((v) => `<polygon class="ring" points="${ring(v)}"/>`).join('');
  g += axes.map((a, i) => {
    const [x, y] = pt(i, 100), [lx, ly] = pt(i, 120);
    const anchor = Math.abs(lx - c) < 8 ? 'middle' : lx > c ? 'start' : 'end';
    return `<line class="spoke${a.on ? ' on' : ''}" x1="${c}" y1="${c}" x2="${x}" y2="${y}"/><text class="axis-l${a.on ? ' on' : ''}" x="${lx}" y="${ly + 4}" text-anchor="${anchor}" data-tip="${esc(a.tip)}">${a.label.toUpperCase()}${a.weight != null ? ` <tspan class="wt">${pctW(a.weight)}</tspan>` : ''}</text>`;
  }).join('');
  const shapes = items.map((it) => ({ it, v: valuesOf(it.res) })).filter(({ v }) => v).map(({ it, v }) => {
    const pts = axes.map((a, i) => pt(i, v[a.id] ?? 0));
    return `<g class="shape" style="--c:${it.color}"><polygon points="${pts.map((q) => q.map((k) => k.toFixed(1)).join(',')).join(' ')}"/>${
      pts.map(([x, y], i) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.2"><title>${esc(it.name)} · ${axes[i].label}: ${v[axes[i].id] ?? '—'}</title></circle>`).join('')}</g>`;
  }).join('');
  return `<svg class="radar" viewBox="-46 -8 ${S + 92} ${S + 16}" role="img" aria-label="${esc(aria)}">${g}${shapes}</svg>`;
}

/** Two radars: the index at each reference range (triangle) and the parts of the selected range. */
function radarsHTML(items, ctx) {
  const byRange = radarSvg(items, rangeAxes(ctx), (res) => (res ? Object.fromEntries(BAND_IDS.map((b) => [b, res.bands[b]?.index ?? null])) : null), 'Index by range');
  const byPart = radarSvg(items, partAxes(ctx), (res) => view(res, ctx)?.parts, 'Score by part');
  const partTitle = ctx.full ? 'By part · average of the 3 ranges' : `By part · ${span(ctx.range)}`;
  return `<figure class="radar-fig"><figcaption class="label">By range · ${esc(ctx.zoneLabel.toLowerCase())}</figcaption>${byRange}</figure>
    <figure class="radar-fig"><figcaption class="label">${partTitle}</figcaption>${byPart}</figure>`;
}

/* ---------- index cards ---------- */
function cardHTML(it, ctx) {
  const v = view(it.res, ctx);
  if (!v) {
    return `<div class="icard none" style="--c:${it.color}"><div class="ic-head"><span class="ic-name">${esc(it.name)}</span></div>
      <div class="mute ic-na">No index: melee and thrown weapons are not scored.</div></div>`;
  }
  const res = it.res;
  // projectiles too slow for the range (versatility: for any of the reference ranges)
  const slows = ctx.full ? BAND_IDS.map((b) => [BANDS[b].label, res.bands[b]?.slow]).filter(([, x]) => x) : res.slow ? [[span(ctx.range), res.slow]] : [];
  const warn = slows.length ? `<div class="ic-warn" data-tip="${esc(slows.map(([l, x]) => `${l}: ${x.velocity} m/s is below the ${x.min} m/s minimum, index ×${x.factor}`).join(' · '))}">LOW VELOCITY · ${slows.map(([l, x]) => `${l.toUpperCase()} ×${x.factor}`).join(' · ')}</div>` : '';
  const rows = ctx.full
    ? BAND_IDS.map((b) => ({ label: BANDS[b].label, tip: `${BANDS[b].label} range index (${span(BANDS[b])}).`, v: res.bands[b]?.index }))
    : partAxes(ctx).map((a) => ({ label: a.label, weight: a.weight, tip: a.tip, v: v.parts[a.id] }));
  const foot = ctx.full ? '' : `<div class="ic-foot">${BAND_IDS.map((b) => `<span data-tip="${esc(`${BANDS[b].label} range index (${span(BANDS[b])})`)}">${BANDS[b].label[0]} <b>${res.bands[b]?.index ?? '—'}</b></span>`).join('')}<span data-tip="${esc(VERSATILITY_TIP)}">Vers. <b>${res.versatility ?? '—'}</b></span></div>`;
  return `<div class="icard" style="--c:${it.color}">
    <div class="ic-head"><span class="ic-name">${esc(it.name)}${it.sub ? ` <span class="mute">(${esc(it.sub)})</span>` : ''}</span>
      <span class="ic-score"><b class="count" data-key="${esc(it.key)}" data-to="${v.index}">${v.index}</b><small>/100</small></span></div>
    <div class="ic-grade"><span>${grade(v.index)}</span><span class="mute"${ctx.full ? ` data-tip="${esc(VERSATILITY_TIP)}"` : ''}>${ctx.full ? 'Versatility' : span(ctx.range)}</span></div>${warn}
    ${rows.map((r) => `<div class="ic-row"><span class="ic-l" data-tip="${esc(r.tip)}">${r.label}${r.weight != null ? `<small>${pctW(r.weight)}</small>` : ''}</span>
        <span class="ic-bar"><i style="width:${r.v ?? 0}%"></i></span><span class="ic-v">${r.v ?? '—'}</span></div>`).join('')}
    ${foot}
  </div>`;
}

export function renderIndexPanel(radarEl, cardsEl, items, ctx) {
  // entry animations only when the weapons change, never while dragging the range
  const sig = items.map((it) => it.key).join('|');
  const animate = sig !== cardsEl._sig;
  cardsEl._sig = sig;
  radarEl.innerHTML = items.some((it) => it.res) ? radarsHTML(items, ctx) : '';
  cardsEl.innerHTML = items.map((it) => cardHTML(it, ctx)).join('');
  radarEl.classList.toggle('anim', animate);
  cardsEl.classList.toggle('anim', animate);
  // count-up only for new weapons (dragging the range updates the numbers instantly)
  const prev = cardsEl._prev || {}, next = {};
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  cardsEl.querySelectorAll('.count').forEach((el) => {
    const key = el.dataset.key, to = +el.dataset.to;
    next[key] = to;
    if (key in prev || still) return;
    const t0 = performance.now();
    const step = (now) => {
      const p = Math.min(1, (now - t0) / 500), e = 1 - (1 - p) ** 3;
      el.textContent = Math.round(to * e);
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  cardsEl._prev = next;
}

/* ---------- stats side by side ---------- */
function rowsFor(it, consts, ctx) {
  const { w, profile: p, ammo } = it, { range: r, zone } = ctx;
  const fire = !!p && !!w.falloffCurve?.length;
  const st = statsWith(w, ammo);
  const out = {
    dFrom: p ? damageAt(p, consts, zone, r.from) : null, dTo: p ? damageAt(p, consts, zone, r.to) : null,
    ohk: fire ? reach(w, p, consts, 1, zone) : null, r2: fire ? reach(w, p, consts, 2, zone) : null,
    full: p?.curve?.[0]?.[0] ?? w.falloffCurve?.[0]?.[0] ?? null,
    cov1: fire ? coverage(w, p, consts, r.from, r.to, 1, zone) : null,
    cov2: fire ? coverage(w, p, consts, r.from, r.to, 2, zone) : null,
    interval: shotInterval(w), mag: st.mag, reserve: st.reserve, reload: st.reload,
    spread: st.spread, sway: st.sway, recoil: st.recoil, velocity: st.velocity, drop: st.drop,
    slots: w.slots ?? null, price: w.priceDollars ?? null,
  };
  for (const m of ctx.samples) out[`ttk${m}`] = fire ? timeToKill(w, p, consts, m, zone) : null;
  return out;
}

const num = (unit) => (v) => (v == null ? null : { sort: v, html: `${v}${unit ? `<small> ${unit}</small>` : ''}` });
const meters = (v) => (v == null ? null : { sort: v, html: v ? `${v >= 300 ? '300+' : v}<small> m</small>` : '<span class="mute">never</span>' });
const share = (v) => (v == null ? null : { sort: v, html: `${Math.round(v * 100)}<small>%</small>` });
const ttkCell = (v) => {
  if (v == null || v.shots == null) return null;
  if (v.shots === Infinity) return { sort: Infinity, html: `<span class="mute" data-tip="Beyond the ${PELLET_CAP_M} m shotgun reach used here (pellet spread)">out of range</span>` };
  if (v.time == null) return { sort: Infinity, html: `${v.shots} shots` };
  if (v.shots === 1) return { sort: 0, html: '<span class="ohk">1 shot</span>' };
  return { sort: v.time, html: `${v.time}<small> s</small> <span class="mute">· ${v.shots} shots</span>` };
};

// [key, label, direction (+1 higher is better, -1 lower, 0 neutral), formatter, tip, metrics that feed the index]
function groups(ctx) {
  const z = ctx.zoneLabel.toLowerCase(), r = span(ctx.range);
  return [
    ['lethality', 'Lethality', [
      ['dFrom', `Damage at ${ctx.range.from} m`, 1, num(''), `Damage of one hit to the ${z} at ${ctx.range.from} m (selected ammo, every pellet hits).`, []],
      ['dTo', `Damage at ${ctx.range.to} m`, 1, num(''), `Damage of one hit to the ${z} at ${ctx.range.to} m.`, []],
      ['cov1', `One-shot coverage ${r}`, 1, share, `Share of ${r} where one hit to the ${z} kills.`, ['cov1']],
      ['cov2', `Two-shot coverage ${r}`, 1, share, `Share of ${r} where two hits to the ${z} kill.`, ['cov2']],
      ['ohk', 'One-shot reach', 1, meters, `Farthest distance where one hit to the ${z} kills (150 HP). Shotguns capped at ${PELLET_CAP_M} m.`, []],
      ['r2', 'Two-shot reach', 1, meters, `Farthest distance where two hits to the ${z} kill.`, []],
      ['full', 'Full damage up to', 1, num('m'), 'Distance before falloff starts.', []],
    ]],
    ['ttk', `Time to kill · ${z}`, ctx.samples.map((m) => [`ttk${m}`, `${m} m`, -1, ttkCell,
      'Seconds from the first shot to the kill, counting cycle time and reloads. Assumes every shot hits.', ['ttk', 'stk']])],
    ['fire', 'Fire rate', [['interval', 'Time between shots', -1, num('s'), 'Cycle time (single-shot weapons: includes the reload).', ['interval']]]],
    ['ammo', 'Ammo & reload', [
      ['mag', 'Magazine / reserve', 1, null, 'Rounds loaded / reserve ammo.', ['mag', 'total']],
      ['reload', 'Reload time', -1, num('s'), 'Seconds for a full reload.', ['reload']],
    ]],
    ['handling', 'Handling', [
      ['spread', 'Spread', -1, num(''), 'Hip-fire spread (lower is better).', ['spread']],
      ['sway', 'Sway', -1, num(''), 'Aim sway (lower is better).', ['sway']],
      ['recoil', 'Recoil', -1, num(''), 'Vertical recoil (lower is better).', ['recoil']],
    ]],
    ['ballistics', 'Ballistics', [
      ['velocity', 'Muzzle velocity', 1, num('m/s'), 'Projectile speed.', ['velocity']],
      ['drop', 'Drop range', 1, num('m'), 'Distance the projectile flies flat.', ['drop']],
    ]],
    [null, 'Inventory', [
      ['slots', 'Slots', 0, num(''), 'Inventory slots.', []],
      ['price', 'Price', -1, (v) => (v == null ? null : { sort: v, html: `$${v}` }), 'Cost in Hunt Dollars.', []],
    ]],
  ];
}

export function renderStatsTable(tableEl, items, consts, ctx) {
  if (!items.length) { tableEl.innerHTML = ''; return; }
  const data = items.map((it) => rowsFor(it, consts, ctx));
  // metrics that weigh in the index of the selected range
  const used = new Set(PARTS.flatMap((p) => (ctx.model.parts[p.id].w ? Object.entries(ctx.model.parts[p.id].m).filter(([, x]) => x > 0).map(([k]) => k) : [])));
  const head = `<colgroup><col class="st-label">${items.map(() => '<col>').join('')}</colgroup><thead><tr><th></th>${
    items.map((it) => `<th class="st-w" style="--c:${it.color}">${esc(it.name)}${it.sub ? `<small>${esc(it.sub)}</small>` : ''}</th>`).join('')}</tr></thead>`;
  let body = '';
  for (const [part, group, rows] of groups(ctx)) {
    const cells = rows.map(([key, label, dir, fmt, tip, feeds]) => {
      const vals = data.map((d) => {
        const raw = d[key];
        const slow = key === 'velocity' ? velocityPenalty(ctx.range, raw) : null;
        if (slow) return { sort: raw, html: `<span class="slow" data-tip="Below the ${slow.min} m/s minimum for this range: hard to land, index ×${slow.factor}">${raw}<small> m/s</small> ▼</span>` };
        if (key === 'mag') return raw == null ? null : { sort: raw, html: `${raw}<small> / ${d.reserve ?? 0}</small>` };
        return fmt ? fmt(raw) : raw == null ? null : { sort: raw, html: String(raw) };
      });
      if (vals.every((v) => v == null)) return '';
      // best value: only when it means something (2+ values, not all equal)
      const nums = vals.filter((v) => v != null && Number.isFinite(v.sort)).map((v) => v.sort);
      const best = dir && nums.length > 1 && new Set(nums).size > 1 ? (dir > 0 ? Math.max(...nums) : Math.min(...nums)) : null;
      const counts = !feeds.length ? true : feeds.some((k) => used.has(k));
      const why = counts ? tip : `${tip} Does not weigh in the ${span(ctx.range)} index.`;
      return `<tr class="${counts ? '' : 'unused'}"><td class="st-l" data-tip="${esc(why)}">${label}</td>${vals.map((v) =>
        `<td class="${v && best != null && v.sort === best ? 'best' : ''}">${v ? v.html : DASH}</td>`).join('')}</tr>`;
    }).join('');
    const weight = part && !ctx.full ? `<span class="st-wt">${pctW(ctx.model.parts[part].w)} of the ${span(ctx.range)} index</span>` : '';
    if (cells) body += `<tr class="st-g"><td colspan="${items.length + 1}">${group}${weight}</td></tr>${cells}`;
  }
  tableEl.innerHTML = `${head}<tbody>${body}</tbody>`;
}
