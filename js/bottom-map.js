/*
 * bottom-map.js — "mappa dei bottom": come il grafico di rotazione, ma per drawdown e breadth.
 *   X = profondità del drawdown dal massimo a 52 settimane, in percentile della storia del
 *       settore (a sinistra = più profondo);
 *   Y = % di titoli sopra la media 200 meno il livello blu del settore (0 = livello blu).
 * In basso a sinistra l'area della zona blu; il percorso tipico di un bottom scende verso sinistra,
 * poi risale (la breadth recupera) e infine torna verso destra. Il colore del punto finale è lo
 * stato calcolato dalla macchina a stati (per entrare in zona blu servono più chiusure sotto il
 * livello), non la sola posizione nel grafico.
 */
import { placeLabels, SIZE } from './rrg-chart.js';

const NS = 'http://www.w3.org/2000/svg';
function el(tag, attrs, parent) {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
}
export const zoneOf = (x, y, P) => (y <= 0 && x >= P.ddSetup ? 'setup' : y <= P.watchBand || x >= P.ddWatch ? 'watch' : 'normal');
// colore del punto: lo stato della macchina a stati, con gli stessi colori del Monitor
const STATE_ZONE = { setup: 'setup', fail: 'fail', watch: 'watch', normal: 'normal', trig: 'trig', cool: 'cool' };
// zoom sulla zona dei bottom: drawdown oltre il 50° percentile, breadth tra −15 e +40 punti dal livello (assi fissi)
export const ZOOM = { xLo: 50, yMin: -15, yMax: 40 };

/**
 * @param {SVGSVGElement} svg
 * @param {{series: Record<string, {x: number, y: number}[]>, syms: string[], focus?: string|null, params: {ddSetup: number, ddWatch: number, watchBand: number},
 *          states?: Record<string, string>, size?: number, clipId?: string, unit?: string, rings?: string[]}} p  states: stato attuale
 *   di ogni settore (colora il punto finale); clipId: id del ritaglio, diverso per ogni mappa della pagina; unit: «del settore»,
 *   «dell'indice»; rings: settori con l'anello tratteggiato dell'avvicinamento al livello blu; top: massimo dell'asse
 *   verticale fisso (per le date passate e il replay, così l'asse non cambia a ogni settimana); shapes: forma del punto finale
 *   per chiave ('diamond' per le industrie; di default il pallino)
 */
export function drawBottomMap(svg, { series, syms, focus, params: P, states = {}, size, clipId = 'bmclip', unit = 'del settore', rings = [], top: fixedTop = null, zoom = false, shapes = {} }) {
  const W = size || SIZE, H = Math.round(W * 0.875), M = { l: 46, r: 14, t: 14, b: 42 };
  const PW = W - M.l - M.r, PH = H - M.t - M.b;
  let top = fixedTop ?? 60;
  if (fixedTop == null) for (const s of syms) for (const q of series[s] || []) top = Math.max(top, q.y);
  const yMin = zoom ? ZOOM.yMin : -12, yMax = zoom ? ZOOM.yMax : Math.ceil((top + 4) / 10) * 10, xLo = zoom ? ZOOM.xLo : 0;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.replaceChildren();
  // le code fuori dagli assi le taglia il ritaglio; i punti di oggi restano sul bordo (sxH, syH)
  const sx = (v) => M.l + ((100 - v) / (100 - xLo)) * PW, sxH = (v) => sx(Math.max(xLo, v));
  const sy = (v) => M.t + (1 - (v - yMin) / (yMax - yMin)) * PH, syH = (v) => sy(Math.max(yMin, Math.min(yMax, v)));
  el('rect', { x: M.l, y: M.t, width: PW, height: PH }, el('clipPath', { id: clipId }, el('defs', {}, svg)));
  // attenzione: drawdown oltre ddWatch, oppure breadth entro watchBand dal livello; la zona blu (sotto il livello,
  // drawdown oltre ddSetup) resta fuori, così i due colori trasparenti non si sommano
  const R = M.l + PW, B = M.t + PH, xW = sx(P.ddWatch), xS = sx(P.ddSetup), y0 = sy(0), yW = sy(P.watchBand);
  const rect = (x1, y1, x2, y2, c) => { if (x2 > x1 && y2 > y1) el('rect', { x: x1, y: y1, width: x2 - x1, height: y2 - y1, class: c }, svg); };
  rect(M.l, M.t, xW, y0, 'bz-watch');
  rect(xS, y0, xW, B, 'bz-watch'); // c'è solo se ddSetup è più profondo di ddWatch
  rect(xW, yW, R, y0, 'bz-watch');
  rect(Math.max(xW, xS), y0, R, B, 'bz-watch');
  rect(M.l, y0, xS, B, 'bz-setup');
  const g = el('g', { class: 'grid' }, svg);
  for (const v of zoom ? [50, 60, 70, 80, 90, 100] : [0, 25, 50, 75, 100]) {
    el('line', { x1: sx(v), x2: sx(v), y1: M.t, y2: M.t + PH }, g);
    el('text', { x: sx(v), y: M.t + PH + 15, class: 'tick', 'text-anchor': 'middle' }, svg).textContent = v + '°';
  }
  for (let v = -10; v <= yMax; v += 10) {
    el('line', { y1: sy(v), y2: sy(v), x1: M.l, x2: M.l + PW }, g);
    el('text', { x: M.l - 7, y: sy(v) + 4, class: 'tick' + (v === 0 ? ' strong' : ''), 'text-anchor': 'end' }, svg).textContent = (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v);
  }
  el('line', { x1: M.l, x2: M.l + PW, y1: sy(0), y2: sy(0), class: 'bm-blue' }, svg);
  el('line', { x1: sx(P.ddSetup), x2: sx(P.ddSetup), y1: M.t, y2: M.t + PH, class: 'axis100' }, svg);
  el('rect', { x: M.l, y: M.t, width: PW, height: PH, class: 'frame' }, svg);
  // nomi delle aree: «ZONA BLU» in basso a destra del suo riquadro, dove di solito non ci sono punti; le etichette dei
  // settori le evitano
  const avoid = [];
  for (const [t, x, y, a, c] of [['ZONA BLU', xS - 6, M.t + PH - 9, 'end', 'bl-setup'], ['ATTENZIONE', M.l + 8, M.t + 16, 'start', 'bl-watch'], ['NORMALE', M.l + PW - 8, M.t + 16, 'end', 'bl-normal']]) {
    el('text', { x, y, 'text-anchor': a, class: 'qlabel ' + c }, svg).textContent = t;
    const w = t.length * 9;
    avoid.push({ x1: a === 'end' ? x - w : x, y1: y - 11, x2: a === 'end' ? x : x + w, y2: y + 2 });
  }
  el('text', { x: M.l + PW - 8, y: sy(0) - 5, 'text-anchor': 'end', class: 'axlabel bl-blue' }, svg).textContent = 'LIVELLO BLU';
  el('text', { x: M.l + PW, y: H - 8, 'text-anchor': 'end', class: 'axlabel' }, svg).textContent = W < 560 ? '←  DRAWDOWN PIÙ PROFONDO' : `←  DRAWDOWN PIÙ PROFONDO (percentile storico ${unit})`;
  el('text', { x: 14, y: M.t + 6, 'text-anchor': 'end', class: 'axlabel', transform: `rotate(-90 14 ${M.t + 6})` }, svg).textContent = 'BREADTH − LIVELLO BLU (punti)  →';

  const plot = el('g', { 'clip-path': `url(#${clipId})` }, svg);
  const headsG = el('g', {}, svg); // punti di oggi fuori dal ritaglio: a drawdown 0 restano interi sul bordo destro
  const heads = [];
  const order = syms.filter((s) => series[s] && series[s].length);
  if (focus && order.includes(focus)) { order.splice(order.indexOf(focus), 1); order.push(focus); }
  for (const s of order) {
    const pts = series[s], n = pts.length - 1;
    const isFocus = focus === s, dim = focus && !isFocus;
    const grp = el('g', { class: 'series' + (dim ? ' dim' : '') + (isFocus ? ' focus' : '') }, plot);
    for (let i = 1; i <= n; i++) {
      el('line', { x1: sx(pts[i - 1].x), y1: sy(pts[i - 1].y), x2: sx(pts[i].x), y2: sy(pts[i].y), class: isFocus ? `seg segz-${zoneOf(pts[i].x, pts[i].y, P)}` : 'seg', 'stroke-opacity': (0.35 + 0.5 * (i / Math.max(1, n))).toFixed(2) }, grp);
    }
    for (let i = 0; i < n; i++) el('circle', { cx: sx(pts[i].x), cy: sy(pts[i].y), r: 1.8, class: 'dot', 'fill-opacity': (0.25 + 0.6 * (i / Math.max(1, n))).toFixed(2) }, grp);
    const q = pts[n], hg = el('g', { class: grp.getAttribute('class') }, headsG);
    if (rings.includes(s)) el('circle', { cx: sxH(q.x), cy: syH(q.y), r: isFocus ? 12 : 10, class: 'appr-ring' }, hg);
    const hc = `head headz-${STATE_ZONE[states[s]] || zoneOf(q.x, q.y, P)}`, hr = isFocus ? 7 : 5.5;
    if (shapes[s] === 'diamond') { const x = sxH(q.x), y = syH(q.y), d = hr * 1.35; el('path', { d: `M${x} ${y - d} L${x + d} ${y} L${x} ${y + d} L${x - d} ${y} Z`, class: hc + ' diamond', 'data-sym': s }, hg); }
    else el('circle', { cx: sxH(q.x), cy: syH(q.y), r: hr, class: hc }, hg);
    heads.push({ sym: s, label: s, px: sxH(q.x), py: syH(q.y), dim });
  }
  placeLabels(heads, { x1: M.l + 2, y1: M.t + 2, x2: M.l + PW - 2, y2: M.t + PH - 2 }, avoid);
  const lg = el('g', {}, svg);
  for (const h of heads) {
    if (h.lab.leader) {
      const r = h.lab.r;
      el('line', { x1: h.px, y1: h.py, x2: Math.max(r.x1, Math.min(h.px, r.x2)), y2: Math.max(r.y1, Math.min(h.py, r.y2)), class: 'leader' + (h.dim ? ' dim' : '') }, lg);
    }
    el('text', { x: h.lab.x, y: h.lab.y, class: 'tlabel' + (h.dim ? ' dim' : '') + (focus === h.sym ? ' focus' : '') }, lg).textContent = h.label;
  }
  return { heads };
}
