#!/usr/bin/env node
/*
 * fetch_forecast.js — dati della scheda P Previsioni. Scrive data/forecast.json e aggiorna data/forecast_log.json.
 *
 *  1. rates: rendimento del decennale (DGS10) e del decennale indicizzato all'inflazione (DFII10) da FRED.
 *  2. assets: P/E atteso a 12 mesi di S&P 500 e 11 settori calcolato dai titoli: somma delle capitalizzazioni diviso somma
 *     degli utili attesi (media armonica pesata, come fanno i fornitori di indici). Stime degli analisti da Yahoo
 *     (quoteSummary, earningsTrend): anno fiscale in corso e successivo, uniti in proporzione ai mesi dei prossimi 12 che
 *     cadono in ciascuno. rev90 = variazione delle stesse stime negli ultimi 90 giorni.
 *  3. calib: rapporto tra il P/E di FactSet (config/forecast.json, portato a oggi con il prezzo) e quello calcolato qui, finché
 *     la fotografia di FactSet è recente. Serve a passare poi alle stime di Yahoo senza salti di scala.
 *  4. registro: al più una volta alla settimana le previsioni con i parametri predefiniti, per misurarne poi l'errore.
 *
 * Ogni parte è indipendente: se una fonte non risponde resta quella già scritta. Capitalizzazione intera, non solo flottante.
 * Uso: node scripts/fetch_forecast.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mapLimit, yahooSymbol } from './lib/yahoo.js';
import { yahooSession } from './lib/options.js';
import { fetchFred, parseFredDaily } from './fetch_data.js';
import { decodeDates, deltaDecode } from '../js/indexdata.js';
import { ASSETS, SECTORS, buildInputs, logEntry } from '../js/forecast.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'data/forecast.json'), LOG = path.join(ROOT, 'data/forecast_log.json');
const readJSON = (f) => { try { return JSON.parse(fs.readFileSync(path.resolve(ROOT, f), 'utf-8')); } catch { return null; } };
// seconda classe di azioni della stessa società: Yahoo dà a entrambe la capitalizzazione intera, contarle due volte la raddoppia
export const DUPLICATES = new Set(['GOOG', 'FOX', 'NWS']);
const MIN_COVER = 0.8;   // quota minima dei titoli di un settore con dati utilizzabili
const LOG_EVERY = 7;     // giorni tra due righe del registro
const LOG_KEEP = 520;    // circa dieci anni

const num = (x) => { const v = x && typeof x === 'object' ? x.raw : x; return typeof v === 'number' && Number.isFinite(v) ? v : null; };

/**
 * Utili attesi a 12 mesi di un titolo da earningsTrend di Yahoo, oggi e 90 giorni fa.
 * @returns {{now: number, ago: number|null}|null}
 */
export function ntmEPS(trend, nowMs = Date.now()) {
  const y0 = (trend || []).find((t) => t.period === '0y'), y1 = (trend || []).find((t) => t.period === '+1y');
  if (!y0 || !y1 || !y0.endDate) return null;
  const f = Math.max(0, Math.min(1, (Date.parse(y0.endDate) - nowMs) / (365 * 86400000)));
  const mix = (a, b) => (a == null || b == null ? null : f * a + (1 - f) * b);
  const now = mix(num(y0.earningsEstimate && y0.earningsEstimate.avg), num(y1.earningsEstimate && y1.earningsEstimate.avg));
  const ago = mix(num(y0.epsTrend && y0.epsTrend['90daysAgo']), num(y1.epsTrend && y1.epsTrend['90daysAgo']));
  return now == null ? null : { now, ago };
}

/** Riga di un titolo dalla risposta di quoteSummary: capitalizzazione e utili attesi totali in dollari; null se incompleta */
export function memberRow(sym, sector, res, nowMs = Date.now()) {
  const price = num(res && res.price && res.price.regularMarketPrice), cap = num(res && res.price && res.price.marketCap);
  const trend = res && res.earningsTrend && res.earningsTrend.trend;
  const cur = ((trend || []).find((t) => t.period === '0y') || {}).earningsEstimate;
  if (cur && cur.earningsCurrency && cur.earningsCurrency !== 'USD') return null; // stime in un'altra valuta: non sommabili
  const e = ntmEPS(trend, nowMs);
  if (!price || !cap || !e) return null;
  const shares = cap / price;
  return { sym, sector, cap, earn: shares * e.now, earnAgo: e.ago == null ? null : shares * e.ago };
}

/** Somma i titoli per settore e per l'S&P 500. `counts` = membri attesi per settore, per la copertura */
export function aggregate(rows, counts) {
  const total = rows.reduce((s, r) => s + r.cap, 0), out = {};
  for (const k of ASSETS) {
    const x = k === 'SPX' ? rows : rows.filter((r) => r.sector === k);
    const want = k === 'SPX' ? Object.values(counts).reduce((a, b) => a + b, 0) : counts[k];
    const cap = x.reduce((s, r) => s + r.cap, 0), earn = x.reduce((s, r) => s + r.earn, 0);
    if (!want || x.length / want < MIN_COVER || !(earn > 0)) continue;
    const both = x.filter((r) => r.earnAgo != null), now = both.reduce((s, r) => s + r.earn, 0), ago = both.reduce((s, r) => s + r.earnAgo, 0);
    out[k] = { pe: Math.round((cap / earn) * 100) / 100, weight: Math.round((1000 * cap) / total) / 10, rev90: ago > 0 && both.length / x.length >= MIN_COVER ? Math.round(1000 * (now / ago - 1)) / 10 : null, n: x.length, of: want };
  }
  return out;
}

async function quotes(members) {
  const sess = await yahooSession(), rows = [];
  let fail = 0;
  await mapLimit(members, 4, async (m) => {
    const url = `https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(yahooSymbol(m.s))}?modules=price,earningsTrend&crumb=${encodeURIComponent(sess.crumb)}`;
    for (let k = 0; k < 3; k++) {
      try {
        const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', cookie: sess.cookie }, signal: AbortSignal.timeout(30000) });
        if (r.status === 404) break;
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const j = await r.json(), row = memberRow(m.s, m.sector, j.quoteSummary && j.quoteSummary.result && j.quoteSummary.result[0]);
        if (row) { rows.push(row); return; }
        break;
      } catch { await new Promise((ok) => setTimeout(ok, 1500 * 2 ** k)); }
    }
    fail++;
  }, 100);
  return { rows, fail };
}

async function main() {
  const config = readJSON('config/forecast.json'), sectors = readJSON('data/sectors.json'), mem = readJSON('data/sp500_members.json'), vix = readJSON('data/vix.json');
  if (!config || !sectors) { console.error('Mancano config/forecast.json o data/sectors.json'); process.exit(1); }
  const prev = readJSON(OUT) || {}, out = { generated: new Date().toISOString(), rates: prev.rates || null, assets: prev.assets || null, assetsDate: prev.assetsDate || null, calib: prev.calib || null, missing: [] };

  try {
    const since = new Date(Date.now() - 60 * 86400000).toISOString().slice(0, 10);
    const a = await fetchFred('DGS10', since, parseFredDaily), b = await fetchFred('DFII10', since, parseFredDaily);
    const d = a.dates.filter((x) => b.dates.includes(x)).at(-1);
    if (!d) throw new Error('nessuna data comune');
    out.rates = { date: d, y10: a.val[a.dates.indexOf(d)], tips10: b.val[b.dates.indexOf(d)] };
    console.log(`Tassi FRED al ${d}: decennale ${out.rates.y10}%, reale ${out.rates.tips10}%`);
  } catch (e) { out.missing.push('rates'); console.warn(`::warning::tassi FRED: ${e.message}`); }

  try {
    const members = ((mem && mem.members) || []).filter((m) => SECTORS.includes(m.sector) && !DUPLICATES.has(m.s));
    if (members.length < 400) throw new Error('lista dei membri assente');
    const counts = {}; for (const m of members) counts[m.sector] = (counts[m.sector] || 0) + 1;
    const { rows, fail } = await quotes(members), agg = aggregate(rows, counts);
    if (!agg.SPX) throw new Error(`copertura insufficiente (${rows.length} titoli su ${members.length})`);
    out.assets = agg; out.assetsDate = sectors.asOf;
    console.log(`Utili attesi (Yahoo): ${rows.length} titoli, ${fail} senza stime; P/E dell'S&P 500 ${agg.SPX.pe}`);
  } catch (e) { out.missing.push('assets'); console.warn(`::warning::utili attesi: ${e.message}`); }

  const spx = vix && vix.series && vix.series.SPX ? { dates: decodeDates(vix.series.SPX.d0, vix.series.SPX.gaps), val: deltaDecode(vix.series.SPX.cd, vix.series.SPX.ps || 1) } : null;
  // scala tra le due fonti: solo con stime di Yahoo appena scaricate, fotografia recente e prezzi che la coprono
  const fs0 = buildInputs({ config, live: out, sectors, spx, source: 'factset' });
  if (out.assets && !out.missing.includes('assets') && fs0.age >= 0 && fs0.age <= config.snapshot.maxAgeDays) {
    out.calib = Object.fromEntries(ASSETS.filter((s) => out.assets[s]).map((s) => [s, Math.round((fs0.assets[s].pe / out.assets[s].pe) * 1000) / 1000]));
    out.calibDate = sectors.asOf;
  } else if (prev.calibDate) out.calibDate = prev.calibDate;

  if (!out.rates && !out.assets) { console.error('Nessun dato per le previsioni: file non scritto.'); process.exit(1); }
  fs.writeFileSync(OUT, JSON.stringify(out));
  console.log(`Scritto data/forecast.json${out.missing.length ? ` (mancano: ${out.missing.join(', ')})` : ''}`);

  // registro: solo con prezzi che coprono le stime, altrimenti P/E e prezzo sarebbero di giorni diversi
  const inp = buildInputs({ config, live: out, sectors, spx }), log = readJSON(LOG) || { entries: [] }, last = log.entries.at(-1);
  if (inp.age >= 0 && (!last || (Date.parse(inp.sectorsAsOf) - Date.parse(last.date)) / 86400000 >= LOG_EVERY)) {
    log.entries.push(logEntry(inp, config)); log.entries = log.entries.slice(-LOG_KEEP);
    fs.writeFileSync(LOG, JSON.stringify(log));
    console.log(`Registro delle previsioni: ${log.entries.length} righe, ultima ${inp.sectorsAsOf}`);
  }
  if (out.missing.length === 2) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
