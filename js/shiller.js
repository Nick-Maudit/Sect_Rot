/*
 * shiller.js — verifica storica dell'S&P 500 sui dati mensili di Robert Shiller (dal 1871): prezzo, utili e dividendi degli
 * ultimi 12 mesi, inflazione, decennale, CAPE. Funzioni pure, usate dalla scheda P Previsioni, da scripts/fetch_shiller.js
 * e dai test. Che cosa verifica: se, a 3, 6 e 12 mesi, ritorno alla media e Gordon hanno previsto meglio di «utili di
 * tendenza × multiplo fermo». Che cosa non può verificare: settori e utili attesi, che in questi dati non ci sono.
 *
 * Nessuno sguardo al futuro: gli utili si usano con `LAG` mesi di ritardo (il trimestre si conosce dopo) e ogni media con i
 * soli mesi già passati. Limiti: i prezzi sono medie del mese e gli utili sono quelli rivisti, non quelli visti allora.
 */
import { reversion, quantile } from './forecast.js';

export const LAG = 3;
export const STUDY_H = { '3M': 3, '6M': 6, '12M': 12 };
export const STUDY_METHODS = {
  still: { label: 'Prezzo fermo', note: 'il prezzo resta quello di oggi' },
  flat: { label: 'Multiplo fermo', note: 'utili di tendenza, P/E di oggi' },
  mean: { label: 'Ritorno alla media', note: 'P/E verso la media della finestra scelta' },
  cape: { label: 'CAPE verso la media', note: 'P/E sugli utili di 10 anni, verso la media a 20 anni' },
  gordon: { label: 'Gordon calibrato', note: 'premio implicito verso la sua media a 20 anni' },
  mix: { label: 'Media dei metodi', note: 'multiplo fermo, ritorno alla media e Gordon con pesi uguali, come nel modello' },
};

const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const avg = (a) => a.reduce((s, x) => s + x, 0) / a.length;

/** Riconosce e legge la tabella dei dati (foglio «Data» di ie_data): {m0, p, d, e, cpi, y10, cape}; null se non è lei */
export function parseShiller(rows) {
  const h = rows.findIndex((r) => r && String(r[0]).trim() === 'Date' && r.some((x) => String(x).trim() === 'CPI'));
  if (h < 0) return null;
  const head = rows[h].map((x) => String(x ?? '').trim()), col = (t) => head.findIndex((x) => x === t || x.startsWith(`${t} `));
  const C = { p: col('P'), d: col('D'), e: col('E'), cpi: col('CPI'), y10: col('Rate'), cape: col('CAPE') };
  const missing = Object.entries(C).filter(([, i]) => i < 0).map(([k]) => k);
  if (missing.length) throw new Error(`Shiller: colonne mancanti (${missing.join(', ')})`);
  const out = { m0: null, p: [], d: [], e: [], cpi: [], y10: [], cape: [] };
  let prev = null;
  for (const r of rows.slice(h + 1)) {
    const t = r && num(r[0]);
    if (t == null || t < 1800 || t > 2200 || !(num(r[C.p]) > 0)) continue;
    const y = Math.floor(t), m = Math.round((t - y) * 100), k = y * 12 + m - 1;   // 1871.1 è ottobre
    if (m < 1 || m > 12) throw new Error(`Shiller: mese non valido (${t})`);
    if (prev != null && k !== prev + 1) throw new Error(`Shiller: mesi non consecutivi a ${t}`);
    prev = k; out.m0 ||= `${y}-${String(m).padStart(2, '0')}`;
    for (const [c, i] of Object.entries(C)) { const v = num(r[i]); out[c].push(v == null || v <= 0 ? null : Math.round(v * 1e4) / 1e4); }
  }
  return out.p.length ? out : null;
}

/** Mese «AAAA-MM» in posizione i */
export function monthAt(m0, i) { const k = +m0.slice(0, 4) * 12 + +m0.slice(5, 7) - 1 + i; return `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, '0')}`; }
const indexOf = (m0, m) => (+m.slice(0, 4) - +m0.slice(0, 4)) * 12 + +m.slice(5, 7) - +m0.slice(5, 7);

/** Media degli ultimi n valori, mese compreso; null se ne manca anche uno solo */
export function rolling(a, n) {
  const out = []; let s = 0, c = 0;
  a.forEach((x, i) => { if (x != null) { s += x; c++; } if (i >= n && a[i - n] != null) { s -= a[i - n]; c--; } out.push(i >= n - 1 && c === n ? s / n : null); });
  return out;
}

/** Serie di partenza, tutte note nel mese in cui stanno */
function base(D) {
  const N = D.p.length, e = D.e.map((_, i) => (i >= LAG ? D.e[i - LAG] : null)), e12 = rolling(e, 12);
  const pe = D.p.map((p, i) => (e[i] ? p / e[i] : null)), ln = (a) => a.map((x) => (x > 0 ? Math.log(x) : null));
  const growth = Array.from({ length: N }, (_, i) => (i >= 720 && e12[i] && e12[i - 720] ? Math.log(e12[i] / e12[i - 720]) / 60 : null));
  // premio implicito: utili/prezzo meno rendimento reale del decennale (nominale meno inflazione media a 10 anni)
  const erp = pe.map((x, i) => (x && D.y10[i] && i >= 120 && D.cpi[i] ? 1 / x - (D.y10[i] / 100 - Math.log(D.cpi[i] / D.cpi[i - 120]) / 10) : null));
  const lpe = ln(pe), lcape = ln(D.cape);
  return { N, pe, growth, erp, lpe, lcape, pe10: rolling(lpe, 120), pe20: rolling(lpe, 240), cape20: rolling(lcape, 240), erp20: rolling(erp, 240) };
}

/** Funzione i → previsioni a n mesi (rendimento logaritmico del prezzo) di ogni metodo, con i soli dati noti nel mese i; null se manca storia */
export function forecastsAt(D, n, { halfLife = 8, window = 'mix' } = {}, B = base(D)) {
  const w = reversion(n / 12, halfLife);
  return (i) => {
    const ref = window === '10' ? B.pe10[i] : window === '20' ? B.pe20[i] : B.pe10[i] == null || B.pe20[i] == null ? null : (B.pe10[i] + B.pe20[i]) / 2;
    if ([ref, B.growth[i], B.erp20[i], B.cape20[i]].some((x) => x == null)) return null;
    const g = B.growth[i] * (n / 12), ey = 1 / B.pe[i];
    const f = { still: 0, flat: g, mean: g + w * (ref - B.lpe[i]), cape: g + w * (B.cape20[i] - B.lcape[i]), gordon: g + Math.log(ey / Math.max(Math.min(ey, 0.01), ey + w * (B.erp20[i] - B.erp[i]))) };
    f.mix = (f.flat + f.mean + f.gordon) / 3;
    return f;
  };
}

/**
 * Previsioni mese per mese dal mese `start` (scadute prima della posizione `end`) e loro errori (rendimento logaritmico vero meno previsto).
 * @returns {{from, to, h: {[k]: {n, methods: {[m]: {mae, r2, bias}}, flatErr: {p10, p90}}}, last: object[]}}
 *   r2 = quanto si riduce l'errore quadratico rispetto al multiplo fermo (Campbell e Thompson 2008): negativo = peggio
 */
export function study(D, { start = '1950-01', halfLife = 8, window = 'mix', end = D.p.length } = {}) {
  const B = base(D), i0 = Math.max(0, indexOf(D.m0, start)), out = {};
  let to = null;
  for (const [k, n] of Object.entries(STUDY_H)) {
    const at = forecastsAt(D, n, { halfLife, window }, B), err = Object.fromEntries(Object.keys(STUDY_METHODS).map((m) => [m, []]));
    for (let i = i0; i + n < end; i++) {
      const f = at(i);
      if (!f) continue;
      const y = Math.log(D.p[i + n] / D.p[i]);
      for (const m of Object.keys(f)) err[m].push(y - f[m]);
      to = i;
    }
    const sq = (a) => avg(a.map((x) => x * x));
    if (!err.flat.length) { out[k] = null; continue; }
    const s = err.flat.slice().sort((a, b) => a - b);
    out[k] = { n: err.flat.length, methods: Object.fromEntries(Object.entries(err).map(([m, a]) => [m, { mae: avg(a.map(Math.abs)), r2: 1 - sq(a) / sq(err.flat), bias: avg(a) }])), flatErr: { p10: Math.exp(quantile(s, 0.1)) - 1, p90: Math.exp(quantile(s, 0.9)) - 1 } };
  }
  return { from: monthAt(D.m0, i0), to: to == null ? null : monthAt(D.m0, to), h: out };
}

/** Che cosa è successo dopo, per fascia di CAPE di partenza: rendimento del prezzo a 12 mesi e, annuo, a 10 anni */
export function byCape(D, { start = '1950-01', cuts = [15, 20, 25, 30] } = {}) {
  const i0 = Math.max(0, indexOf(D.m0, start)), B = [...cuts, Infinity].map((hi, k) => ({ lo: k ? cuts[k - 1] : 0, hi, y1: [], y10: [] }));
  for (let i = i0; i < D.p.length; i++) {
    const c = D.cape[i], b = c && B.find((x) => c < x.hi);
    if (!b) continue;
    if (i + 12 < D.p.length) b.y1.push(D.p[i + 12] / D.p[i] - 1);
    if (i + 120 < D.p.length) b.y10.push((D.p[i + 120] / D.p[i]) ** 0.1 - 1);
  }
  const q = (a, p) => (a.length ? quantile(a, p) : null);
  return B.map(({ lo, hi, y1, y10 }) => { y1.sort((a, b) => a - b); y10.sort((a, b) => a - b); return { lo, hi, n: y1.length, med: q(y1, 0.5), p10: q(y1, 0.1), up: y1.length ? y1.filter((x) => x > 0).length / y1.length : null, n10: y10.length, med10: q(y10, 0.5) }; });
}

/** Misure storiche accanto alle ipotesi del modello: crescita annua degli utili, volatilità a 12 mesi, dimezzamento del CAPE */
export function calibration(D, start = '1950-01') {
  const i0 = Math.max(0, indexOf(D.m0, start)), last = D.e.findLastIndex((x) => x != null);
  const r = []; for (let i = i0; i + 12 < D.p.length; i++) r.push(Math.log(D.p[i + 12] / D.p[i]));
  const x = [], y = []; for (let i = i0; i + 12 < D.cape.length; i++) if (D.cape[i] && D.cape[i + 12]) { x.push(Math.log(D.cape[i])); y.push(Math.log(D.cape[i + 12])); }
  const mx = avg(x), my = avg(y), b = x.reduce((s, v, i) => s + (v - mx) * (y[i] - my), 0) / x.reduce((s, v) => s + (v - mx) ** 2, 0), m = avg(r);
  return { growth: (D.e[last] / D.e[i0]) ** (12 / (last - i0)) - 1, vol: Math.sqrt(avg(r.map((v) => (v - m) ** 2))), halfLife: b > 0 && b < 1 ? Math.log(0.5) / Math.log(b) : null, lastE: monthAt(D.m0, last) };
}

/** CAPE e sua media a 20 anni per il grafico */
export function capeSeries(D, start = '1950-01') {
  const m = rolling(D.cape, 240), i0 = Math.max(0, indexOf(D.m0, start));
  return D.cape.slice(i0).map((c, k) => ({ month: monthAt(D.m0, i0 + k), cape: c, avg: m[i0 + k] })).filter((x) => x.cape);
}
