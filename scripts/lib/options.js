/*
 * options.js — catene di opzioni degli ETF settoriali da Yahoo Finance (endpoint v7/finance/options) e put/call di Cboe.
 *
 * Yahoo chiede un «crumb» legato a un cookie: si prende il cookie da fc.yahoo.com, poi il crumb da
 * /v1/test/getcrumb, e lo si passa a ogni richiesta. Se Yahoo cambia il meccanismo la funzione fallisce e
 * fetch_flows.js tiene i dati già pubblicati (le opzioni sono facoltative).
 *
 * Dalla catena si ricavano, per ogni ETF e seduta:
 *  - iv: volatilità implicita at-the-money (media di call e put allo strike più vicino al prezzo) della prima scadenza
 *    ad almeno `minDays` giorni, in % annua: la «paura» attesa sul settore per il mese dopo;
 *  - pcVol e pcOI: rapporto put/call dei volumi e dell'open interest sommati sulle scadenze scaricate (la più vicina e
 *    quella dell'iv): sopra 1 più put che call, cioè protezione o scommesse al ribasso.
 * È una fotografia: la storia si costruisce giorno per giorno a ogni aggiornamento.
 */

const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36' };
const T = () => AbortSignal.timeout(30000);

/** Cookie e crumb di Yahoo: {cookie, crumb} */
export async function yahooSession(fetchFn = fetch) {
  const r1 = await fetchFn('https://fc.yahoo.com/', { headers: UA, redirect: 'manual', signal: T() });
  const set = typeof r1.headers.getSetCookie === 'function' ? r1.headers.getSetCookie() : [r1.headers.get('set-cookie')].filter(Boolean);
  const cookie = set.map((c) => c.split(';')[0]).join('; ');
  if (!cookie) throw new Error('Yahoo: nessun cookie da fc.yahoo.com');
  const r2 = await fetchFn('https://query2.finance.yahoo.com/v1/test/getcrumb', { headers: { ...UA, cookie }, signal: T() });
  const crumb = (await r2.text()).trim();
  if (!r2.ok || !crumb || crumb.length > 40 || /[<{\s]/.test(crumb)) throw new Error(`Yahoo: crumb non valido (HTTP ${r2.status})`);
  return { cookie, crumb };
}

async function chain(sym, sess, date, fetchFn) {
  const q = `crumb=${encodeURIComponent(sess.crumb)}${date ? `&date=${date}` : ''}`;
  const r = await fetchFn(`https://query2.finance.yahoo.com/v7/finance/options/${encodeURIComponent(sym)}?${q}`, { headers: { ...UA, cookie: sess.cookie }, signal: T() });
  if (!r.ok) throw new Error(`Yahoo opzioni ${sym}: HTTP ${r.status}`);
  const j = await r.json();
  const res = j && j.optionChain && j.optionChain.result && j.optionChain.result[0];
  if (!res) throw new Error(`Yahoo opzioni ${sym}: risposta vuota`);
  return res;
}

const okIV = (v) => typeof v === 'number' && v > 0.01 && v < 3;

/** Strike più vicino al prezzo con una IV credibile in una lista di contratti */
function atm(list, spot) {
  let best = null;
  for (const c of list || []) if (okIV(c.impliedVolatility) && (best == null || Math.abs(c.strike - spot) < Math.abs(best.strike - spot))) best = c;
  return best;
}

/**
 * Indicatori da una o più risposte della catena (result[0] di Yahoo). `target` = scadenza (timestamp) per l'iv.
 * @returns {{spot: number|null, exp: string|null, days: number|null, iv: number|null, pcVol: number|null, pcOI: number|null}}
 */
export function summarizeChain(results, target, nowSec = Date.now() / 1000) {
  const spot = results.map((r) => r.quote && r.quote.regularMarketPrice).find((v) => typeof v === 'number') ?? null;
  let cv = 0, pv = 0, co = 0, po = 0, iv = null, exp = null, days = null;
  for (const r of results) for (const o of r.options || []) {
    for (const c of o.calls || []) { cv += c.volume || 0; co += c.openInterest || 0; }
    for (const p of o.puts || []) { pv += p.volume || 0; po += p.openInterest || 0; }
    if (o.expirationDate === target && spot != null) {
      const c = atm(o.calls, spot), p = atm(o.puts, spot);
      const v = [c, p].filter(Boolean).map((x) => x.impliedVolatility);
      if (v.length) iv = Math.round((v.reduce((s, x) => s + x, 0) / v.length) * 1000) / 10;
      exp = new Date(o.expirationDate * 1000).toISOString().slice(0, 10);
      days = Math.round((o.expirationDate - nowSec) / 86400);
    }
  }
  const r2 = (a, b) => (b > 0 ? Math.round((a / b) * 100) / 100 : null);
  return { spot, exp, days, iv, pcVol: r2(pv, cv), pcOI: r2(po, co) };
}

/** Prima scadenza ad almeno minDays giorni (timestamp), o l'ultima disponibile */
export function pickExpiry(expirations, minDays = 20, nowSec = Date.now() / 1000) {
  const e = (expirations || []).slice().sort((a, b) => a - b);
  return e.find((x) => x - nowSec >= minDays * 86400) ?? e[e.length - 1] ?? null;
}

/** Indicatori delle opzioni di un ETF (due richieste: la scadenza più vicina e quella a circa un mese) */
export async function optionSnapshot(sym, sess, { minDays = 20, fetchFn = fetch } = {}) {
  const first = await chain(sym, sess, null, fetchFn);
  const target = pickExpiry(first.expirationDates, minDays);
  const nearest = first.options && first.options[0] && first.options[0].expirationDate;
  const res = [first];
  if (target != null && target !== nearest) res.push(await chain(sym, sess, target, fetchFn));
  return summarizeChain(res, target);
}

// ---------- put/call di Cboe ----------
const CBOE_KEYS = { 'TOTAL PUT/CALL RATIO': 'total', 'EQUITY PUT/CALL RATIO': 'equity', 'INDEX PUT/CALL RATIO': 'index', 'EXCHANGE TRADED PRODUCTS PUT/CALL RATIO': 'etp' };

/** Rapporti put/call della statistica giornaliera di Cboe: {total, equity, index, etp} (null se mancano) */
export function parseCboeDaily(j) {
  const out = { total: null, equity: null, index: null, etp: null };
  for (const r of (j && j.ratios) || []) {
    const k = CBOE_KEYS[String(r.name).toUpperCase()];
    const v = Number(r.value);
    if (k && Number.isFinite(v) && v > 0) out[k] = v;
  }
  return out;
}

export const cboeDailyUrl = (iso) => `https://cdn.cboe.com/data/us/options/market_statistics/daily/${iso}_daily_options`;
