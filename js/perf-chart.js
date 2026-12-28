/*
 * perf-chart.js — performance base 100 dei titoli e del benchmark sull'ultimo periodo.
 * Linee grigie, benchmark in bianco, titolo in evidenza nel colore d'accento; etichette solo
 * su benchmark, evidenza, migliore e peggiore. Mirino con i valori di tutti i titoli.
 */
import { fmt, dIT, esc, placeTip, bindTip } from './format.js';
import { sessionTicks } from './zoom.js';

const NS = 'http://www.w3.org/2000/svg';
function el(tag, attrs, parent) {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
}
const MESI = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];

function niceTicks(lo, hi, n) {
  const span = hi - lo || 1, raw = span / n, mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((k) => span / k <= n) || 10 * mag;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(6));
  return out;
}

/**
 * @param {SVGSVGElement} svg
 * @param {{dates: string[], closes: Record<string, number[]>, syms: string[], bench: string, focus?: string|null,
 *          days: number, tipEl: HTMLElement, wrapEl: HTMLElement, legendEl: HTMLElement, labels?: Record<string,string>, width?: number}} p
 *   zoom: gruppo dello zoom (js/zoom.js); nello zoom la base 100 è il primo giorno del tratto
 */
export function drawPerf(svg, p) {
  const { dates: all, closes, syms, bench, focus, days, tipEl, wrapEl, legendEl, labels = {} } = p;
  const lab = (s) => labels[s] || s;
  const w = p.zoom ? p.zoom.idx(all, Math.max(0, all.length - 1 - days), all.length - 1) : { i0: Math.max(0, all.length - 1 - days), i1: all.length - 1, zoomed: false };
  const { i0, i1 } = w;
  const dates = all.slice(i0, i1 + 1), n = dates.length;
  const lines = {}, late = [];
  for (const s of syms.concat([bench])) {
    const c = closes[s];
    if (!c) continue;
    // base 100 al primo prezzo del periodo: un ETF più giovane del periodo parte dopo
    let j = i0;
    while (j <= i1 && c[j] == null) j++;
    if (j >= i1) continue;
    if (j - i0 > 5) late.push([s, all[j]]);
    lines[s] = c.slice(i0, i1 + 1).map((v, k) => (v == null || k < j - i0 ? null : (v / c[j]) * 100));
  }
  // margine destro per le etichette finali (nome breve + valore, carattere monospazio da 11px)
  const longest = Math.max(0, ...Object.keys(lines).map((s) => lab(s).length + 4));
  const W = p.width || 640, H = 300, L = 8, R = Math.max(62, Math.ceil(12 + 6.7 * longest)), T = 12, B = 26;
  const PW = W - L - R, PH = H - T - B;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.replaceChildren();
  let lo = Infinity, hi = -Infinity;
  for (const a of Object.values(lines)) for (const v of a) if (v != null) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  const pad = (hi - lo) * 0.06 || 1;
  lo -= pad; hi += pad;
  const sx = (i) => L + (i / Math.max(1, n - 1)) * PW;
  const sy = (v) => T + (1 - (v - lo) / (hi - lo)) * PH;
  const ticks = niceTicks(lo, hi, 5);
  for (const v of ticks) el('line', { x1: L, x2: L + PW, y1: sy(v), y2: sy(v), class: v === 100 ? 'base' : 'gridl' }, svg);
  // etichette del tempo: inizio di mese, ogni 1, 2, 3 o 6 mesi secondo il periodo e la larghezza
  const every = [1, 2, 3, 6].find((e) => (n / 21 / e) * 48 <= PW) || 6;
  if (w.zoomed) for (const tk of sessionTicks(dates, Math.max(3, Math.floor(PW / 70)))) {
    el('line', { x1: sx(tk.i), x2: sx(tk.i), y1: T, y2: T + PH, class: 'gridl' }, svg);
    el('text', { x: sx(tk.i), y: H - 8, class: 'axt', 'text-anchor': 'middle' }, svg).textContent = tk.label;
  }
  else for (let i = 1; i < n; i++) {
    const m = +dates[i].slice(5, 7), pm = +dates[i - 1].slice(5, 7);
    if (m !== pm && (m - 1) % every === 0) {
      el('line', { x1: sx(i), x2: sx(i), y1: T, y2: T + PH, class: 'gridl' }, svg);
      el('text', { x: sx(i), y: H - 8, class: 'axt', 'text-anchor': 'middle' }, svg).textContent = `${MESI[m - 1]} ${dates[i].slice(2, 4)}`;
    }
  }
  el('rect', { x: L, y: T, width: PW, height: PH, class: 'frame' }, svg);
  const path = (a) => { let d = '', on = false; a.forEach((v, i) => { if (v == null) { on = false; return; } d += (on ? 'L' : 'M') + sx(i).toFixed(1) + ' ' + sy(v).toFixed(1); on = true; }); return d; };
  const order = Object.keys(lines).filter((s) => s !== bench && s !== focus);
  for (const s of order) el('path', { d: path(lines[s]), class: 'ln' }, svg);
  if (lines[bench]) el('path', { d: path(lines[bench]), class: 'ln bench' }, svg);
  if (focus && lines[focus]) el('path', { d: path(lines[focus]), class: 'ln focus' }, svg);

  // etichette finali: benchmark, evidenza, migliore e peggiore (senza sovrapposizioni verticali)
  const endVal = (s) => lines[s][n - 1];
  const others = order.filter((s) => endVal(s) != null).sort((a, b) => endVal(b) - endVal(a));
  const want = [[bench, 'bench'], [focus, 'focus']];
  if (!focus && others.length) { want.push([others[0], ''], [others[others.length - 1], '']); }
  const tags = [];
  for (const [s, cls] of want) if (s && lines[s] && endVal(s) != null && !tags.some((t) => t.s === s)) tags.push({ s, cls, y: sy(endVal(s)) });
  tags.sort((a, b) => a.y - b.y);
  for (let k = 1; k < tags.length; k++) if (tags[k].y - tags[k - 1].y < 12) tags[k].y = tags[k - 1].y + 12;
  for (const t of tags) el('text', { x: L + PW + 6, y: t.y + 4, class: 'endl ' + t.cls }, svg).textContent = `${lab(t.s)} ${fmt(endVal(t.s), 0)}`;
  // valori dell'asse solo dove non coprono un'etichetta finale
  for (const v of ticks) if (!tags.some((t) => Math.abs(t.y - sy(v)) < 13)) el('text', { x: L + PW + 6, y: sy(v) + 3.5, class: 'axt' }, svg).textContent = fmt(v, 0);

  // mirino
  const xh = el('line', { x1: 0, x2: 0, y1: T, y2: T + PH, class: 'xhair', visibility: 'hidden' }, svg);
  // l'area dei tocchi arriva al bordo destro: un tocco sulle etichette dei valori apre l'ultima seduta
  const hit = el('rect', { x: L, y: T, width: PW + R, height: PH, fill: 'transparent' }, svg);
  const show = (e) => {
    const pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY;
    const q = pt.matrixTransform(svg.getScreenCTM().inverse());
    const i = Math.max(0, Math.min(n - 1, Math.round(((q.x - L) / PW) * (n - 1))));
    xh.setAttribute('x1', sx(i)); xh.setAttribute('x2', sx(i)); xh.setAttribute('visibility', 'visible');
    const rows = Object.keys(lines).filter((s) => lines[s][i] != null).sort((a, b) => lines[b][i] - lines[a][i]);
    tipEl.innerHTML = `<div class="row"><b>${dIT(dates[i])}</b><span>base 100</span></div>` + rows.map((s) => {
      const col = s === bench ? 'var(--ink)' : s === focus ? 'var(--amber)' : 'var(--chart-line)';
      return `<div class="row"><span><span class="kl" style="background:${col}"></span>${esc(lab(s))}</span><b>${fmt(lines[s][i], 1)}</b></div>`;
    }).join('');
    placeTip(tipEl, wrapEl, e, -40);
  };
  bindTip(hit, svg, show, () => { xh.setAttribute('visibility', 'hidden'); tipEl.hidden = true; });
  if (p.zoom) p.zoom.geo(svg, { L, PW, top: T, bottom: T + PH, dates });

  legendEl.innerHTML = `<span><span class="kl" style="background:var(--ink)"></span>${esc(lab(bench))} (benchmark)</span>` +
    (focus && lines[focus] ? `<span><span class="kl" style="background:var(--amber)"></span>${esc(lab(focus))} (in evidenza)</span>` : '') +
    `<span><span class="kl" style="background:var(--chart-line)"></span>altri titoli</span><span class="muted">${w.zoomed ? `zoom dal ${dIT(dates[0])} al ${dIT(dates[n - 1])}, base 100 al ${dIT(dates[0])}` : `dal ${dIT(dates[0])}`}</span>` +
    late.map(([s, d]) => `<span class="muted">${esc(lab(s))} quotato dal ${dIT(d)}: base 100 da quel giorno</span>`).join('');
}
