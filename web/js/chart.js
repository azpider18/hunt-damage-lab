// Dependency-free SVG line chart: damage vs distance, kill thresholds, crosshair + tooltip.
import { hitsToKill } from './damage.js';

const escSvg = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function niceStep(max) {
  if (max <= 200) return 25;
  if (max <= 400) return 50;
  if (max <= 1000) return 100;
  return 250;
}

/**
 * @param {HTMLElement} el container
 * @param {{series:{key:string,name:string,color:string,values:(number|null)[],ohk?:number|null,r125?:number|null}[], minD?:number, maxD:number, step?:number, hp:number, tooltip:HTMLElement, band?:{from:number,to:number,label:string}}} o
 *   The x axis spans minD..maxD (default 0); values[i] is the damage at minD + i × step meters.
 *   values[i] is the damage at i × step meters (default step 1).
 *   ohk / r125: farthest meter where the series still deals hp / 125 damage (marked like the falloff mini chart).
 *   at(m): exact damage at any meter; knots: falloff breakpoints. The hover snaps to every breakpoint.
 */
export function renderChart(el, o) {
  const { series, maxD, hp, tooltip } = o;
  const minD = o.minD || 0, spanD = Math.max(1, maxD - minD);
  const step = o.step || 1;
  const W = Math.max(240, el.clientWidth - 16);
  const narrow = W < 560;
  const H = Math.round(Math.max(250, Math.min(430, W * 0.46)));
  const M = { t: 14, r: narrow ? 14 : 128, b: 36, l: 44 };
  const iw = W - M.l - M.r, ih = H - M.t - M.b;
  const maxV = Math.max(0, ...series.flatMap((s) => s.values.filter((v) => v != null)));
  const yStep = niceStep(Math.max(hp * 1.08, maxV * 1.06));
  const yMax = Math.ceil(Math.max(hp * 1.08, maxV * 1.06) / yStep) * yStep;
  const xStep = spanD <= 30 ? 5 : spanD <= 50 ? 10 : spanD <= 100 ? 20 : spanD <= 200 ? 25 : 50;
  const x = (m) => M.l + ((m - minD) / spanD) * iw;
  const first = (k) => Math.ceil(minD / k) * k;
  const y = (v) => M.t + ih - (v / yMax) * ih;

  let g = '';
  for (let v = 0; v <= yMax; v += yStep) {
    g += `<line class="gridline" x1="${M.l}" x2="${M.l + iw}" y1="${y(v)}" y2="${y(v)}"/>`;
    g += `<text class="tick" x="${M.l - 8}" y="${y(v) + 3.5}" text-anchor="end">${v}</text>`;
  }
  for (let m = first(5); m <= maxD; m += 5) { // minor guide every 5 m
    if (m % xStep) g += `<line class="minor" x1="${x(m)}" x2="${x(m)}" y1="${M.t}" y2="${M.t + ih}"/>`;
  }
  for (let m = first(xStep); m <= maxD; m += xStep) {
    g += `<line class="vgrid" x1="${x(m)}" x2="${x(m)}" y1="${M.t}" y2="${M.t + ih}"/>`;
    g += `<text class="tick" x="${x(m)}" y="${M.t + ih + 16}" text-anchor="middle">${m}</text>`;
  }
  g += `<text class="axis-title" x="${M.l + iw}" y="${H - 2}" text-anchor="end">Distance (m)</text>`;

  // thresholds: minimum damage to kill in n hits (1 shot in cyan) + 125 damage (yellow, a hunter at 125 HP)
  const L125 = 125;
  const levels = [1, 2, 3, 4].map((n) => ({ t: hp / n, cls: n === 1 ? 'ohk' : '', text: `${n === 1 ? '1 SHOT' : n + ' SHOTS'} ≥ ${Number.isInteger(hp / n) ? hp / n : (hp / n).toFixed(1)}` }));
  if (L125 < hp) levels.splice(1, 0, { t: L125, cls: 'l125', text: `${L125}` });
  let thr = '', lastLabelY = -Infinity;
  for (const lv of levels) {
    const ty = y(lv.t);
    if (lv.t > yMax || ty - M.t > ih - 8) continue;
    thr += `<line class="thr ${lv.cls}" x1="${M.l}" x2="${M.l + iw}" y1="${ty}" y2="${ty}"/>`;
    if (ty - lastLabelY >= 12) { // label only when it does not overlap the previous one
      thr += `<text class="thr-label ${lv.cls}" x="${M.l + 6}" y="${ty - 4}">${lv.text}</text>`;
      lastLabelY = ty;
    }
  }
  // per series: where the curve leaves the 1-shot (cyan) and 125 (yellow) lines
  let marks = '';
  const reachLabels = [];
  const mark = (s, r, level, cls) => {
    if (r == null || r >= maxD || r < minD || level > yMax) return;
    const mx = x(r), my = y(level);
    marks += `<line class="reach ${cls}" x1="${mx}" x2="${mx}" y1="${my}" y2="${M.t + ih}"/>`
      + `<circle class="reach-pt ${cls}" cx="${mx}" cy="${my}" r="3.6" style="stroke:${s.color}"><title>${escSvg(s.name)}: ${level === hp ? '1 shot' : level + ' damage'} up to ${r} m</title></circle>`
;
    reachLabels.push({ x: mx, cls, r });
  };
  for (const s of series) { mark(s, s.r125, L125, 'l125'); mark(s, s.ohk, hp, 'ohk'); }
  // distance labels along the bottom: stacked upwards when they would collide
  reachLabels.sort((a, b) => a.x - b.x);
  const rowEnd = [];
  for (const l of reachLabels) {
    let row = rowEnd.findIndex((end) => l.x - end >= 18);
    if (row < 0) row = rowEnd.length;
    rowEnd[row] = l.x;
    marks += `<text class="reach-label ${l.cls}" x="${l.x}" y="${M.t + ih - 4 - row * 11}" text-anchor="middle">${l.r}</text>`;
  }

  // series
  let paths = '';
  const ends = [];
  for (const s of series) {
    let d = '', pen = false;
    let dots = '';
    s.values.forEach((v, i) => {
      if (v == null) { pen = false; return; }
      const m = minD + i * step;
      d += `${pen ? 'L' : 'M'}${x(m).toFixed(1)} ${y(v).toFixed(1)}`;
      if (step > 1) dots += `<circle class="pt" cx="${x(m).toFixed(1)}" cy="${y(v).toFixed(1)}" r="2.2" style="fill:${s.color}"/>`;
      pen = true;
    });
    paths += `<path class="series" data-key="${escSvg(s.key)}" d="${d}" style="stroke:${s.color}"/><g class="pts">${dots}</g>`;
    const last = [...s.values].reverse().find((v) => v != null);
    if (last != null) ends.push({ s, v: last, y: y(last) });
  }
  // direct labels at the end of each line, without overlapping
  ends.sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 26) ends[i].y = ends[i - 1].y + 26;
  let labels = '';
  for (const e of ends) {
    labels += `<text class="end-label" x="${M.l + iw + 10}" y="${e.y}">${escSvg(e.s.name.length > 16 ? e.s.name.slice(0, 15) + '…' : e.s.name)}</text>`;
    labels += `<text class="end-val" x="${M.l + iw + 10}" y="${e.y + 12}">${e.v} @ ${maxD} m</text>`;
  }

  // selected engagement range: shaded band
  const bnd = o.band && o.band.from < maxD && o.band.to > minD
    ? `<rect class="band-shade" x="${x(Math.max(minD, o.band.from))}" y="${M.t}" width="${x(Math.min(maxD, o.band.to)) - x(Math.max(minD, o.band.from))}" height="${ih}"/><text class="band-label" x="${x(o.band.from) + 6}" y="${M.t + 12}">${escSvg(o.band.label.toUpperCase())} ${o.band.from}–${o.band.to} M</text>`
    : '';
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="Damage per hit by distance">
    <g>${bnd}</g><g class="axis">${g}</g><g>${thr}</g><g>${paths}</g><g class="reach-g">${marks}</g><g>${labels}</g>
    <g class="hover" visibility="hidden"><line class="cross" y1="${M.t}" y2="${M.t + ih}"/>${series.map((s) => `<circle class="dot" r="4.5" style="fill:${s.color}"/>`).join('')}</g>
    <rect class="hit" x="${M.l}" y="${M.t}" width="${iw}" height="${ih}" fill="transparent"/>
  </svg>`;

  // draw-in animation only for new series
  el._drawn = el._drawn || new Set();
  const now = new Set(series.map((s) => s.key));
  el.querySelectorAll('path.series').forEach((p) => {
    if (el._drawn.has(p.dataset.key)) return;
    p.style.setProperty('--len', p.getTotalLength());
    p.classList.add('draw');
  });
  el._drawn = now;

  // breakpoints the crosshair snaps to: one-shot limit, 125 limit and falloff knots of every series
  const BP_NAME = { ohk: '1-shot limit', l125: '125 limit', knot: 'falloff change' };
  const bps = [];
  series.forEach((s) => {
    if (s.ohk != null && s.ohk < maxD && s.ohk >= minD) bps.push({ m: s.ohk, kind: 'ohk', s });
    if (s.r125 != null && s.r125 < maxD && s.r125 >= minD) bps.push({ m: s.r125, kind: 'l125', s });
    for (const k of s.knots || []) if (k > minD && k < maxD) bps.push({ m: k, kind: 'knot', s });
  });
  const valueAt = (s, m) => ((m - minD) % step === 0 ? s.values[(m - minD) / step] : s.at ? s.at(m) : null);

  // hover
  const svg = el.querySelector('svg'), hit = el.querySelector('.hit'), hov = el.querySelector('.hover');
  const cross = hov.querySelector('.cross'), dots = hov.querySelectorAll('.dot');
  const move = (ev) => {
    const r = svg.getBoundingClientRect();
    const px = ((ev.clientX - r.left) / r.width) * W;
    const raw = minD + ((px - M.l) / iw) * spanD;
    const snapM = (8 * W / r.width) / iw * spanD; // 8 screen px around a breakpoint
    const grid = Math.max(minD, Math.min(maxD, minD + Math.round((raw - minD) / step) * step));
    let near = bps.reduce((b, p) => (Math.abs(p.m - raw) <= snapM && (!b || Math.abs(p.m - raw) < Math.abs(b.m - raw)) ? p : b), null);
    if (near && Math.abs(grid - raw) < Math.abs(near.m - raw)) near = null; // the 5 m sample is closer
    const m = near ? near.m : grid; // nearest breakpoint or sampling step
    const here = near ? bps.filter((p) => p.m === m && p.kind !== 'knot') : [];
    hov.setAttribute('visibility', 'visible');
    cross.setAttribute('x1', x(m)); cross.setAttribute('x2', x(m));
    cross.classList.toggle('bp', !!near);
    const rowList = [];
    series.forEach((s, i) => {
      const v = valueAt(s, m);
      if (v == null) { dots[i].setAttribute('visibility', 'hidden'); return; }
      dots[i].setAttribute('visibility', 'visible');
      dots[i].setAttribute('cx', x(m)); dots[i].setAttribute('cy', y(v));
      const k = hitsToKill(v, hp);
      rowList.push({ v, html: `<div class="tt-r"><span class="sw" style="background:${s.color}"></span><span>${escSvg(s.name)}</span><span class="v${v >= hp ? ' ohk' : v >= L125 ? ' l125' : ''}">${v}</span><span class="k">${k} ${k === 1 ? 'shot' : 'shots'}</span></div>` });
    });
    const rows = rowList.sort((a, b) => b.v - a.v).map((r) => r.html).join(''); // highest damage first
    const tag = here.map((p) => `<div class="tt-bp ${p.kind}">${escSvg(p.s.name)} · ${BP_NAME[p.kind]}</div>`).join('')
      || (near ? `<div class="tt-bp knot">${BP_NAME.knot}</div>` : '');
    tooltip.innerHTML = `<div class="tt-h"><span class="label">Distance</span><span class="mono">${m} m</span></div>${tag}${rows}`;
    tooltip.hidden = false;
    const tw = tooltip.offsetWidth, th = tooltip.offsetHeight;
    let tx = ev.clientX + 16, ty = ev.clientY + 16;
    if (tx + tw > window.innerWidth - 8) tx = ev.clientX - tw - 16;
    if (ty + th > window.innerHeight - 8) ty = ev.clientY - th - 16;
    tooltip.style.left = `${tx}px`; tooltip.style.top = `${ty}px`;
  };
  const leave = () => { hov.setAttribute('visibility', 'hidden'); tooltip.hidden = true; };
  hit.addEventListener('pointermove', move);
  hit.addEventListener('pointerdown', move);
  hit.addEventListener('pointerleave', leave);
}
