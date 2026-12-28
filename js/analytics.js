/*
 * analytics.js — calcoli della scheda Analisi: backtest dei segnali con livelli presi solo dal passato, metriche di
 * rischio (volatilità, beta, correlazioni) e indicatori di flussi e derivati (volumi relativi, put/call, volatilità
 * implicita). Funzioni pure, senza DOM: le usano la vista (js/analysis-view.js) e i test.
 *
 * Nessuno sguardo al futuro: ogni valore alla seduta t usa solo dati fino a t, tranne i rendimenti «dopo il segnale»
 * del backtest, che sono per definizione futuri rispetto al segnale.
 */
import { median } from './signals.js';

// ---------- backtest ----------

/**
 * Livello blu «walk-forward»: per ogni seduta il quantile `q` della breadth di tutte le sedute fino a quella compresa,
 * arrotondato a un decimale, solo dopo `minHistory` sedute di storia (prima null: nessun segnale). È la regola p3 già
 * usata per gli indici senza un livello di Rea (config/indices.json), applicata giorno per giorno.
 */
export function walkForwardLevel(b, { q = 0.03, minHistory = 756 } = {}) {
  const out = new Array(b.length).fill(null), v = [];
  for (let t = 0; t < b.length; t++) {
    const x = b[t];
    if (x != null) {
      let lo = 0, hi = v.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (v[mid] <= x) lo = mid + 1; else hi = mid; }
      v.splice(lo, 0, x);
    }
    if (v.length >= minHistory) out[t] = Math.round(v[Math.floor(q * (v.length - 1))] * 10) / 10;
  }
  return out;
}

/**
 * Livello robusto per i settori con pochi titoli: mai sotto un titolo (100/n punti). Con 21 titoli il livello 1%
 * vorrebbe dire «nessun titolo sopra la media 200»; così vuol dire «al massimo uno». L numero o array, n array.
 */
export function stockFloorLevel(L, n) {
  return n.map((k, t) => {
    const l = Array.isArray(L) ? L[t] : L;
    if (l == null) return null;
    return k ? Math.max(l, Math.round((1000 / k)) / 10) : l;
  });
}

/** Rendimento % da t a t+h (null se il futuro non c'è ancora) */
export function fwd(close, t, h) {
  return t + h < close.length && close[t] && close[t + h] != null ? (close[t + h] / close[t] - 1) * 100 : null;
}

/**
 * Esiti dei trigger: rendimento a `h` sedute del settore e di un benchmark negli stessi giorni, e la differenza.
 * @param {{t: number, code: string}[]} events eventi di runMachine
 * @returns {{t: number, r: number|null, b: number|null, x: number|null}[]}
 */
export function triggerOutcomes(events, close, bench, h = 63) {
  return events.filter((e) => e.code === 'trig').map(({ t }) => {
    const r = fwd(close, t, h), b = bench ? fwd(bench, t, h) : null;
    return { t, r, b, x: r == null || b == null ? null : r - b };
  });
}

/**
 * Raggruppa in episodi i segnali vicini nel tempo, anche di settori diversi: un segnale apre un episodio nuovo se cade
 * oltre `gap` sedute dall'inizio dell'episodio in corso. Marzo 2020 con 8 settori in trigger conta come un episodio.
 * @param {{t: number}[]} items
 * @returns {number[]} indice dell'episodio di ogni elemento, nello stesso ordine
 */
export function clusterEpisodes(items, gap = 63) {
  const order = items.map((x, i) => i).sort((a, b) => items[a].t - items[b].t);
  const ep = new Array(items.length);
  let id = -1, start = -Infinity;
  for (const i of order) {
    if (items[i].t - start > gap) { id++; start = items[i].t; }
    ep[i] = id;
  }
  return ep;
}

// generatore pseudo-casuale con seme fisso: lo stesso intervallo a ogni apertura della pagina
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let z = s; z = Math.imul(z ^ (z >>> 15), z | 1); z ^= z + Math.imul(z ^ (z >>> 7), z | 61); return ((z ^ (z >>> 14)) >>> 0) / 4294967296; };
}

/**
 * Intervallo di confidenza della mediana di `key` con un bootstrap a blocchi: si ricampionano gli episodi interi,
 * non i singoli segnali, perché i segnali dello stesso episodio non sono indipendenti.
 * @returns {[number, number]|null} percentili 5 e 95
 */
export function bootstrapMedianCI(items, ep, key = 'x', { reps = 2000, seed = 7 } = {}) {
  const groups = new Map();
  items.forEach((x, i) => { if (x[key] != null) { if (!groups.has(ep[i])) groups.set(ep[i], []); groups.get(ep[i]).push(x[key]); } });
  const g = [...groups.values()];
  if (g.length < 3) return null;
  const R = rng(seed), meds = [];
  for (let r = 0; r < reps; r++) {
    const vals = [];
    for (let k = 0; k < g.length; k++) vals.push(...g[Math.floor(R() * g.length)]);
    meds.push(median(vals));
  }
  meds.sort((a, b) => a - b);
  return [meds[Math.floor(0.05 * (reps - 1))], meds[Math.floor(0.95 * (reps - 1))]];
}

/**
 * Riepilogo di un insieme di esiti: numero di segnali e di episodi, mediane, quante volte positivo e quante volte meglio
 * del benchmark, intervallo al 90% della mediana dell'extra-rendimento.
 */
export function summarize(items, gap = 63) {
  const ep = clusterEpisodes(items, gap);
  const r = items.map((x) => x.r).filter((v) => v != null), x = items.map((v) => v.x).filter((v) => v != null);
  return {
    n: items.length, episodes: new Set(ep).size, measured: x.length,
    medR: median(r), posR: r.length ? (100 * r.filter((v) => v > 0).length) / r.length : null,
    medX: median(x), hitX: x.length ? (100 * x.filter((v) => v > 0).length) / x.length : null,
    ciX: bootstrapMedianCI(items, ep, 'x'),
  };
}

/** Termine di paragone: tutte le sedute con uno stato (da `from`), rendimento e extra-rendimento a h sedute */
export function baseline(close, bench, from, h = 63) {
  const r = [], x = [];
  for (let t = Math.max(0, from); t < close.length; t++) {
    const a = fwd(close, t, h); if (a == null) continue;
    r.push(a);
    const b = bench ? fwd(bench, t, h) : null;
    if (b != null) x.push(a - b);
  }
  return { r, x };
}

// ---------- rischio ----------

/** Rendimenti logaritmici giornalieri (null dove manca un prezzo) */
export function logReturns(close) {
  return close.map((v, i) => (i && v && close[i - 1] ? Math.log(v / close[i - 1]) : null));
}

/** Volatilità realizzata annualizzata in % su `w` sedute, seduta per seduta (null senza w rendimenti validi) */
export function realizedVol(close, w = 21) {
  const r = logReturns(close), out = new Array(close.length).fill(null);
  let s = 0, s2 = 0, k = 0;
  for (let i = 0; i < r.length; i++) {
    if (r[i] != null) { s += r[i]; s2 += r[i] * r[i]; k++; }
    if (i >= w && r[i - w] != null) { s -= r[i - w]; s2 -= r[i - w] * r[i - w]; k--; }
    if (k === w) { const m = s / w, v = Math.max(0, s2 / w - m * m) * (w / (w - 1)); out[i] = Math.sqrt(v * 252) * 100; }
  }
  return out;
}

/** Volatilità dei soli giorni di calo (semi-deviazione) annualizzata in %, all'ultima seduta, su w sedute */
export function downsideVol(close, w = 63) {
  const r = logReturns(close).slice(-w).filter((v) => v != null);
  if (r.length < w * 0.9) return null;
  const s = r.reduce((a, v) => a + Math.min(0, v) ** 2, 0);
  return Math.sqrt((s / r.length) * 252) * 100;
}

/** Percentuale delle sedute precedenti con un valore ≤ dell'ultimo (quanto è alto oggi rispetto alla sua storia) */
export function lastPercentile(arr) {
  let L = arr.length - 1;
  while (L >= 0 && arr[L] == null) L--;
  if (L < 0) return null;
  let n = 0, le = 0;
  for (let i = 0; i < L; i++) if (arr[i] != null) { n++; if (arr[i] <= arr[L]) le++; }
  return n ? (100 * le) / n : null;
}

/** Correlazione e beta di a rispetto a b sugli ultimi w rendimenti fino a `end` compreso */
export function corrBeta(a, b, w = 63, end = a.length - 1) {
  const ra = logReturns(a), rb = logReturns(b), x = [], y = [];
  for (let i = Math.max(1, end - w + 1); i <= end; i++) if (ra[i] != null && rb[i] != null) { x.push(ra[i]); y.push(rb[i]); }
  if (x.length < w * 0.8) return { corr: null, beta: null };
  const mx = x.reduce((s, v) => s + v, 0) / x.length, my = y.reduce((s, v) => s + v, 0) / y.length;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < x.length; i++) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) ** 2; syy += (y[i] - my) ** 2; }
  return { corr: sxx && syy ? sxy / Math.sqrt(sxx * syy) : null, beta: syy ? sxy / syy : null };
}

/** Matrice delle correlazioni dei rendimenti giornalieri sugli ultimi w rendimenti: {keys, m: number[][]} */
export function corrMatrix(series, keys, w = 63, end) {
  const m = keys.map((a) => keys.map((b) => (a === b ? 1 : null)));
  for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) {
    const c = corrBeta(series[keys[i]], series[keys[j]], w, end ?? series[keys[i]].length - 1).corr;
    m[i][j] = m[j][i] = c;
  }
  return { keys, m };
}

/**
 * Correlazione media tra le coppie di settori nel tempo, ogni `step` sedute (finestra w): sale nelle fasi di stress,
 * quando tutto scende insieme e la diversificazione tra settori smette di funzionare.
 * @returns {{t: number[], v: number[]}}
 */
export function avgCorrSeries(series, keys, w = 63, step = 5) {
  const n = series[keys[0]].length, R = Object.fromEntries(keys.map((k) => [k, logReturns(series[k])]));
  const t = [], v = [];
  for (let e = w; e < n; e += step) {
    let s = 0, c = 0;
    for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) {
      const a = R[keys[i]], b = R[keys[j]];
      let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0, k = 0;
      for (let d = e - w + 1; d <= e; d++) if (a[d] != null && b[d] != null) { sa += a[d]; sb += b[d]; saa += a[d] * a[d]; sbb += b[d] * b[d]; sab += a[d] * b[d]; k++; }
      if (k < w * 0.8) continue;
      const cov = sab - (sa * sb) / k, va = saa - (sa * sa) / k, vb = sbb - (sb * sb) / k;
      if (va > 0 && vb > 0) { s += cov / Math.sqrt(va * vb); c++; }
    }
    if (c >= 3) { t.push(e); v.push(s / c); }
  }
  return { t, v };
}

/** Massimo calo % negli ultimi w prezzi (dal picco al minimo successivo) */
export function maxDrawdown(close, w = 252) {
  let peak = null, worst = 0;
  for (let i = Math.max(0, close.length - w); i < close.length; i++) {
    const v = close[i]; if (v == null) continue;
    if (peak == null || v > peak) peak = v;
    worst = Math.min(worst, (v / peak - 1) * 100);
  }
  return worst;
}

// ---------- flussi e derivati ----------

/** Volume relativo: volume della seduta diviso la media delle `w` sedute precedenti (1 = normale, 2 = doppio) */
export function relVolume(vol, w = 50) {
  const out = new Array(vol.length).fill(null);
  let s = 0, k = 0;
  for (let i = 0; i < vol.length; i++) {
    if (i >= 1 && vol[i - 1] != null) { s += vol[i - 1]; k++; }
    if (i - 1 - w >= 0 && vol[i - 1 - w] != null) { s -= vol[i - 1 - w]; k--; }
    if (k === w && vol[i] != null && s > 0) out[i] = vol[i] / (s / w);
  }
  return out;
}

/**
 * Rapporto tra il volume dei giorni di rialzo e quello dei giorni di ribasso nelle ultime w sedute: sopra 1 prevalgono
 * gli acquisti, sotto 1 le vendite. Un indicatore di flusso grezzo (non sono flussi di creazione/rimborso dell'ETF).
 */
export function upDownVolume(close, vol, w = 20) {
  let up = 0, dn = 0, k = 0;
  for (let i = close.length - 1; i >= 1 && k < w; i--) {
    if (close[i] == null || close[i - 1] == null || vol[i] == null) continue;
    if (close[i] > close[i - 1]) up += vol[i]; else if (close[i] < close[i - 1]) dn += vol[i];
    k++;
  }
  return k < w * 0.8 || !dn ? null : up / dn;
}

/** z-score dell'ultimo valore rispetto alle ultime w osservazioni (ultima esclusa) */
export function zLast(arr, w = 252) {
  const v = arr.filter((x) => x != null);
  if (v.length < 30) return null;
  const last = v[v.length - 1], h = v.slice(Math.max(0, v.length - 1 - w), v.length - 1);
  const m = h.reduce((s, x) => s + x, 0) / h.length, sd = Math.sqrt(h.reduce((s, x) => s + (x - m) ** 2, 0) / h.length);
  return sd ? (last - m) / sd : null;
}

/** Media mobile semplice degli ultimi w valori non nulli (per il put/call a 10 sedute, più leggibile del dato del giorno) */
export function smaTail(arr, w) {
  const v = arr.filter((x) => x != null).slice(-w);
  return v.length === w ? v.reduce((s, x) => s + x, 0) / w : null;
}

// ---------- rotazione e regime ----------

/**
 * Classifica relativa: rendimento di ogni settore meno quello del benchmark su più orizzonti e posizione (1 = il
 * migliore). «Accelera» chi a 6 mesi è nella parte bassa e a 1 mese tra i primi: una rotazione in corso; «frena» il contrario.
 * @returns {{k: string, ex: Record<number, number|null>, rank: Record<number, number|null>, signal: 'acc'|'dec'|null}[]}
 */
export function relativeRanking(closes, keys, bench, horizons = [21, 63, 126]) {
  const N = bench.length - 1;
  const ret = (c, h) => (N - h >= 0 && c[N] != null && c[N - h] ? (c[N] / c[N - h] - 1) * 100 : null);
  const rows = keys.map((k) => ({ k, ex: Object.fromEntries(horizons.map((h) => { const a = ret(closes[k], h), b = ret(bench, h); return [h, a == null || b == null ? null : a - b]; })), rank: {} }));
  for (const h of horizons) {
    const sorted = rows.filter((r) => r.ex[h] != null).sort((a, b) => b.ex[h] - a.ex[h]);
    rows.forEach((r) => { r.rank[h] = r.ex[h] == null ? null : sorted.indexOf(r) + 1; });
  }
  const short = horizons[0], long = horizons[horizons.length - 1], n = rows.filter((r) => r.rank[long] != null).length, third = Math.ceil(n / 3);
  for (const r of rows) {
    r.signal = r.rank[short] == null || r.rank[long] == null ? null
      : r.rank[long] > n - third && r.rank[short] <= third ? 'acc'
        : r.rank[long] <= third && r.rank[short] > n - third ? 'dec' : null;
  }
  return rows;
}

/** Rapporto tra due serie di prezzi (null dove manca uno dei due) */
export function ratioSeries(a, b) {
  return a.map((v, i) => (v != null && b[i] ? v / b[i] : null));
}

/**
 * Lettura di un rapporto (XLY/XLP, RSP/SPY, SPHB/SPLV): posizione rispetto alle medie a 50 e 200 sedute, variazione a
 * 3 mesi e direzione. up = il numeratore guadagna terreno (risk-on per XLY/XLP e SPHB/SPLV, ampiezza per RSP/SPY).
 */
export function ratioRegime(r) {
  const v = r.filter((x) => x != null);
  if (v.length < 210) return null;
  const last = v[v.length - 1], sma = (w, off = 0) => v.slice(v.length - w - off, v.length - off).reduce((s, x) => s + x, 0) / w;
  const m50 = sma(50), m200 = sma(200), m50p = sma(50, 10);
  const ch63 = (last / v[v.length - 64] - 1) * 100;
  const score = (last > m200 ? 1 : -1) + (last > m50 ? 1 : -1) + (m50 > m50p ? 1 : -1);
  return { last, m50, m200, ch63, vs200: (last / m200 - 1) * 100, rising: m50 > m50p, trend: score >= 2 ? 'up' : score <= -2 ? 'down' : 'mixed' };
}

/**
 * Salti di breadth: variazione in punti della % di titoli sopra una media in `h` sedute. Un salto è una risalita di
 * almeno `min` punti partendo da sotto `from`: una partecipazione che si allarga di colpo in un settore trascurato.
 * @returns {{delta: (number|null)[], jumps: number[]}} jumps = sedute in cui il salto comincia (non ripetute nei giorni dopo)
 */
export function breadthJumps(b, { h = 10, min = 30, from = 40 } = {}) {
  const delta = b.map((v, t) => (t >= h && v != null && b[t - h] != null ? v - b[t - h] : null));
  const jumps = [];
  let on = false;
  for (let t = h; t < b.length; t++) {
    let lo = Infinity;
    for (let k = t - h; k < t; k++) if (b[k] != null) lo = Math.min(lo, b[k]);
    const hit = b[t] != null && lo <= from && b[t] - lo >= min;
    if (hit && !on) jumps.push(t);
    on = hit;
  }
  return { delta, jumps };
}

/**
 * Dispersione tra settori: deviazione standard dei rendimenti a `w` sedute degli 11 settori e distanza tra il migliore e
 * il peggiore, seduta per seduta. Alta = rotazione interna forte; bassa = tutto si muove insieme (macro o panico).
 */
export function dispersionSeries(closes, keys, w = 21) {
  const n = closes[keys[0]].length, sd = new Array(n).fill(null), spread = new Array(n).fill(null);
  for (let t = w; t < n; t++) {
    const r = keys.map((k) => { const c = closes[k]; return c[t] != null && c[t - w] ? (c[t] / c[t - w] - 1) * 100 : null; }).filter((x) => x != null);
    if (r.length < 5) continue;
    const m = r.reduce((s, x) => s + x, 0) / r.length;
    sd[t] = Math.sqrt(r.reduce((s, x) => s + (x - m) ** 2, 0) / (r.length - 1));
    spread[t] = Math.max(...r) - Math.min(...r);
  }
  return { sd, spread };
}

/**
 * Correlazione mobile con il benchmark seduta per seduta (finestra w) sulle ultime `span` sedute, e il crollo: differenza
 * tra la correlazione di oggi e la più alta delle `look` sedute prima. Un crollo forte = il settore si sgancia dal mercato.
 */
export function corrDrop(a, b, { w = 63, span = 504, look = 63 } = {}) {
  const n = a.length, corr = new Array(n).fill(null);
  for (let e = Math.max(w, n - span); e < n; e++) corr[e] = corrBeta(a, b, w, e).corr;
  const N = n - 1;
  let peak = null;
  for (let k = Math.max(0, N - look); k < N; k++) if (corr[k] != null) peak = peak == null ? corr[k] : Math.max(peak, corr[k]);
  return { corr, now: corr[N], peak, drop: corr[N] != null && peak != null ? corr[N] - peak : null };
}

// ---------- accumulazione/distribuzione ----------

/** Moltiplicatore della seduta: +1 chiusura sul massimo, −1 sul minimo, 0 a metà (null senza range) */
const mfm = (h, l, c) => (h == null || l == null || c == null || h <= l ? null : ((c - l) - (h - c)) / (h - l));

/** Chaikin Money Flow a w sedute: somma di moltiplicatore × volume diviso il volume. Sopra +0,1 accumulazione, sotto −0,1 distribuzione */
export function chaikinMoneyFlow(high, low, close, vol, w = 20) {
  const n = close.length, out = new Array(n).fill(null);
  for (let t = w - 1; t < n; t++) {
    let num = 0, den = 0, k = 0;
    for (let i = t - w + 1; i <= t; i++) { const m = mfm(high[i], low[i], close[i]); if (m == null || vol[i] == null) continue; num += m * vol[i]; den += vol[i]; k++; }
    if (k >= w * 0.8 && den > 0) out[t] = num / den;
  }
  return out;
}

/** Linea di accumulazione/distribuzione (somma cumulata di moltiplicatore × volume) */
export function adLine(high, low, close, vol) {
  let s = 0;
  return close.map((c, i) => { const m = mfm(high[i], low[i], c); if (m != null && vol[i] != null) s += m * vol[i]; return s; });
}

// ---------- flussi degli ETF ----------

/**
 * Flussi netti di un ETF dalle quote in circolazione: flusso del giorno = (quote − quote del giorno prima) × NAV, in
 * dollari. Riassunto per settimane (lunedì–venerdì): ultima settimana, ultime 4, media e deviazione delle 20 settimane
 * prima dell'ultima, z-score dell'ultima e flusso delle ultime 4 settimane in % del patrimonio.
 * @param {{dates: string[], nav: number[], so: number[]}} s
 */
export function etfFlows(s) {
  const daily = [];
  for (let i = 1; i < s.dates.length; i++) daily.push({ d: s.dates[i], f: (s.so[i] - s.so[i - 1]) * s.nav[i] });
  const week = (iso) => { const t = Date.parse(iso + 'T00:00:00Z') / 86400000; return Math.floor((t + 3) / 7); }; // settimane da lunedì
  const weeks = [];
  for (const x of daily) { const w = week(x.d); if (!weeks.length || weeks[weeks.length - 1].w !== w) weeks.push({ w, d: x.d, f: 0 }); const last = weeks[weeks.length - 1]; last.f += x.f; last.d = x.d; }
  if (weeks.length < 6) return null;
  const last = weeks[weeks.length - 1], prev = weeks.slice(-21, -1).map((x) => x.f);
  const m = prev.reduce((a, x) => a + x, 0) / prev.length, sd = Math.sqrt(prev.reduce((a, x) => a + (x - m) ** 2, 0) / prev.length);
  const aum = s.so[s.so.length - 1] * s.nav[s.nav.length - 1];
  const f4 = weeks.slice(-4).reduce((a, x) => a + x.f, 0);
  return { asOf: s.dates[s.dates.length - 1], week: last.f, weekEnd: last.d, f4, f4pct: aum ? (100 * f4) / aum : null, avg20: m, z: sd ? (last.f - m) / sd : null, aum, weeks };
}

// ---------- put/call per settore ----------

/**
 * Put/call di un ETF su più finestre: ultimo valore, media delle ultime 21 e 63 sedute con un dato, media e massimo di
 * tutta la storia disponibile, posizione dell'ultimo valore nella storia. n* = sedute davvero usate (la storia delle
 * opzioni cresce di una seduta a ogni aggiornamento, quindi all'inizio le finestre sono incomplete).
 */
export function pcWindows(dates, vals, wins = [21, 63]) {
  const pts = dates.map((d, i) => [d, vals[i]]).filter(([, v]) => v != null && Number.isFinite(v));
  if (!pts.length) return null;
  const mean = (a) => a.reduce((s, [, v]) => s + v, 0) / a.length;
  const out = { last: pts[pts.length - 1][1], lastDate: pts[pts.length - 1][0], nAll: pts.length, mAll: mean(pts), win: {} };
  for (const w of wins) { const a = pts.slice(-w); out.win[w] = { m: mean(a), n: a.length, full: a.length >= w }; }
  let mx = pts[0];
  for (const p of pts) if (p[1] >= mx[1]) mx = p;
  out.max = mx[1]; out.maxDate = mx[0];
  out.pct = pts.length >= 20 ? (100 * pts.filter(([, v]) => v < out.last).length) / (pts.length - 1 || 1) : null;
  return out;
}
