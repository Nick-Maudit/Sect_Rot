/*
 * crack.js — crack spread 3-2-1 dei future di Yahoo per la vista 0 (1.14.0, solo riferimento: nessun segnale).
 *
 * Crack 3-2-1 in dollari al barile = 14 × (2 × RB + HO) − CL, con RB (benzina RBOB, RB=F) e HO (gasolio ULSD, HO=F) in
 * dollari al gallone e CL (WTI, CL=F) in dollari al barile: 2 barili di benzina e 1 di gasolio meno 3 di greggio, diviso
 * 3, con 42 galloni al barile (42 / 3 = 14). Stessa formula del confronto con i future in ricerca/crack-spread/.
 *
 * Regole (ricerca/crack-spread/sviluppo.md):
 * - solo le sedute con tutte e tre le chiusure, dalla prima seduta comune; le chiusure mancanti si contano per future
 *   (sedute in cui almeno un altro future ha la chiusura), nessun riempimento;
 * - una seduta con un prezzo ≤ 0 si toglie e si elenca (CL=F il 20/04/2020, −37,63 $, scadenza del contratto di maggio);
 * - percentile dell'ultimo valore su tutta la storia comune con il rango medio, (sotto + uguali / 2) / n, come «oggi» di
 *   ricerca/crack-spread/script/backtest.mjs;
 * - massimo dei 12 mesi tra le sedute dopo asOf − 365 giorni (come la ricerca), distanza = ultimo / massimo − 1;
 * - 3 mesi: partenza all'ultima seduta ≤ asOf − 91 giorni, non più vecchia di 31 giorni oltre (lag3m della ricerca);
 *   la variazione in % solo con una partenza positiva;
 * - un future non arrivato, senza sedute comuni o fermo oltre maxAge giorni rispetto all'ultima seduta del file: tutti i
 *   campi a null e il motivo in `why` (l'app mostra «—» e il motivo; check_fresh.js segnala la data mancante).
 */
import { encodeDates, deltaEncode } from '../../js/indexdata.js';

export const SYMBOLS = { RB: 'RB=F', HO: 'HO=F', CL: 'CL=F' };
export const GALLONS = 42;
const DAY = 86400000;
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
const addDays = (d, n) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);
const r = (x, k) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** k) / 10 ** k);

/** Crack 3-2-1 in $/barile da RB e HO in $/gallone e CL in $/barile */
export const crack321 = (rb, ho, cl) => (GALLONS / 3) * (2 * rb + ho) - cl;

/**
 * Serie del crack sulle sedute comuni.
 * @param {{RB: {dates: string[], close: number[]}, HO: object, CL: object}} s chiusure dei tre future (date crescenti)
 * @returns {{dates: string[], values: number[], legs: {RB: number[], HO: number[], CL: number[]}, missing: {[sym: string]: number}, nonPositive: string[]}}
 */
export function crackSeries(s) {
  const K = ['RB', 'HO', 'CL'];
  const m = Object.fromEntries(K.map((k) => [k, new Map(s[k].dates.map((d, i) => [d, s[k].close[i]]))]));
  const ok = (v) => v != null && Number.isFinite(v);
  const all = [...new Set(K.flatMap((k) => s[k].dates))].sort();
  const first = all.find((d) => K.every((k) => ok(m[k].get(d))));
  const out = { dates: [], values: [], legs: { RB: [], HO: [], CL: [] }, missing: Object.fromEntries(K.map((k) => [SYMBOLS[k], 0])), nonPositive: [] };
  if (!first) return out;
  for (const d of all) {
    if (d < first) continue;
    const v = Object.fromEntries(K.map((k) => [k, m[k].get(d)]));
    const miss = K.filter((k) => !ok(v[k]));
    if (miss.length) { for (const k of miss) out.missing[SYMBOLS[k]]++; continue; }
    if (K.some((k) => v[k] <= 0)) { out.nonPositive.push(d); continue; }
    out.dates.push(d); out.values.push(crack321(v.RB, v.HO, v.CL));
    for (const k of K) out.legs[k].push(v[k]);
  }
  return out;
}

/** Percentile di x tra i valori v con il rango medio: (sotto + uguali / 2) / n × 100 */
export function midPercentile(v, x) {
  let below = 0, eq = 0;
  for (const y of v) { if (y < x) below++; else if (y === x) eq++; }
  return v.length ? (100 * (below + eq / 2)) / v.length : null;
}

/** Indice della partenza «3 mesi prima» di dates[i] (ultima data ≤ d − 91, non prima di d − 122), −1 se manca */
export function lag3m(dates, i, days = 91, tol = 31) {
  const t = addDays(dates[i], -days);
  let j = -1;
  for (let k = i; k >= 0; k--) if (dates[k] <= t) { j = k; break; }
  return j >= 0 && daysBetween(dates[j], dates[i]) <= days + tol ? j : -1;
}

export const METHOD = 'Crack spread 3-2-1 dei future di Yahoo (solo riferimento): 14 × (2 × RB=F + HO=F) − CL=F in $/barile (benzina RBOB e gasolio ULSD in $/gallone, 42 galloni al barile), solo nelle sedute con tutte e tre le chiusure, dalla prima comune; sedute con un prezzo ≤ 0 tolte (nonPositive), chiusure mancanti contate per future (missing), nessun riempimento. pct = percentile dell\'ultimo valore su tutta la storia comune (rango medio); max12 = massimo delle sedute dopo asOf − 365 giorni, distPct = last / max12 − 1; legs = chiusure dei tre future in asOf (4 decimali); chg3m dalla seduta ≤ asOf − 91 giorni (non oltre 31 giorni prima), pct solo con partenza positiva; series = ultimi 12 mesi, date compatte (d0, gaps), valori in centesimi come differenze (cd, ps). Ricerca e verifica: ricerca/crack-spread/.';

/** Oggetto `crack` con tutti i campi a null e il motivo */
export function emptyCrack(why) {
  return { method: METHOD, symbols: Object.values(SYMBOLS), why, asOf: null, last: null, legs: null, from: null, sessions: null, pct: null, max12: null, max12Date: null, distPct: null, chg3m: null, missing: null, nonPositive: null, series: null };
}

/**
 * Oggetto `crack` di data/ath.json.
 * @param {{RB: object|null, HO: object|null, CL: object|null}} s serie dei tre future ({dates, close}); null = non arrivato
 * @param {{ref?: string|null, maxAge?: number}} [o] ref = ultima seduta del file (asOf di data/ath.json), maxAge in giorni
 * @returns {object}
 */
export function buildCrack(s, { ref = null, maxAge = 4 } = {}) {
  const gone = Object.keys(SYMBOLS).filter((k) => !s[k] || !Array.isArray(s[k].dates) || !s[k].dates.length).map((k) => SYMBOLS[k]);
  if (gone.length) return emptyCrack(`${gone.join(', ')} non ${gone.length > 1 ? 'arrivati' : 'arrivato'} da Yahoo`);
  const c = crackSeries(s), n = c.dates.length;
  if (!n) return emptyCrack('nessuna seduta con tutte e tre le chiusure');
  const asOf = c.dates[n - 1];
  if (ref && daysBetween(asOf, ref) > maxAge) {
    const lastOf = Object.entries(SYMBOLS).map(([k, sym]) => `${sym} al ${s[k].dates.at(-1)}`).join(', ');
    return emptyCrack(`ultima seduta comune ${asOf}, oltre ${maxAge} giorni prima del ${ref} (${lastOf})`);
  }
  const last = c.values[n - 1], lo = addDays(asOf, -365);
  let i0 = n - 1; while (i0 > 0 && c.dates[i0 - 1] > lo) i0--;
  let iMax = i0; for (let i = i0; i < n; i++) if (c.values[i] > c.values[iMax]) iMax = i;
  const mx = c.values[iMax], j = lag3m(c.dates, n - 1);
  const dates = c.dates.slice(i0), vals = c.values.slice(i0);
  // date compatte: un buco di oltre 35 giorni tra due sedute comuni fa lanciare encodeDates; il crack resta vuoto con il
  // motivo e la corsa continua (controllo della 1.14.0)
  let enc;
  try { enc = encodeDates(dates); } catch (e) { return emptyCrack(`serie dell'ultimo anno non codificabile: ${e.message}`); }
  return {
    method: METHOD, symbols: Object.values(SYMBOLS), why: null,
    asOf, last: r(last, 2), legs: { 'RB=F': r(c.legs.RB[n - 1], 4), 'HO=F': r(c.legs.HO[n - 1], 4), 'CL=F': r(c.legs.CL[n - 1], 4) }, // chiusure di asOf (Yahoo le dà in float32)
    from: c.dates[0], sessions: n, pct: r(midPercentile(c.values, last), 1),
    max12: r(mx, 2), max12Date: c.dates[iMax], distPct: mx > 0 ? r((last / mx - 1) * 100, 1) : null,
    chg3m: j >= 0 ? { from: c.dates[j], value: r(c.values[j], 2), chg: r(last - c.values[j], 2), pct: c.values[j] > 0 ? r((last / c.values[j] - 1) * 100, 1) : null } : null,
    missing: c.missing, nonPositive: c.nonPositive,
    series: { ...enc, cd: deltaEncode(vals, 100), ps: 100 },
  };
}
