#!/usr/bin/env node
/*
 * fetch_flows.js — dati della sezione «Flussi e derivati» della scheda Analisi. Scrive data/flows.json.
 *
 *  1. volume: chiusure, massimi, minimi e volumi giornalieri degli 11 ETF settoriali SPDR, di SOXX, SPY, SPHB (alto beta) e
 *     SPLV (bassa volatilità) da Yahoo (5 anni), per il volume relativo, il rapporto tra volume dei rialzi e dei ribassi,
 *     l'accumulazione/distribuzione e il rapporto SPHB/SPLV.
 *  2. pcr: rapporti put/call giornalieri di Cboe (totale, azioni, indici, ETF), dalla statistica giornaliera pubblica.
 *     Alla prima corsa si scaricano le ultime BACKFILL sedute, poi solo quelle mancanti.
 *  4. spdr: quote in circolazione e NAV giornalieri degli 11 ETF SPDR dai file pubblici di SSGA (navhist-us-en-<etf>.xlsx,
 *     tutta la storia): flusso netto = variazione delle quote × NAV. SSGA pubblica le quote con circa un giorno di ritardo.
 *  3. options: per ogni ETF, volatilità implicita at-the-money a circa un mese e put/call di volumi e open interest dalla
 *     catena di opzioni di Yahoo (fotografia della seduta: la storia cresce di un giorno a ogni aggiornamento).
 *
 * Ogni parte è indipendente: se una fonte non risponde resta quella già scritta e il nome finisce in `missing`.
 * Non esistono indici gratuiti di volatilità implicita per settore (il VXXLE di Cboe, energia, è stato sospeso nel 2022):
 * l'iv si ricava quindi dalle opzioni degli ETF.
 * Uso: node scripts/fetch_flows.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchDaily, mapLimit } from './lib/yahoo.js';
import { readXlsxRows, parseNavHist } from './lib/xlsx.js';
import { yahooSession, optionSnapshot, parseCboeDaily, cboeDailyUrl } from './lib/options.js';
import { expectedSession, isTradingDay } from '../js/calendar.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'data/flows.json');
export const ETFS = ['XLK', 'XLC', 'XLY', 'XLP', 'XLE', 'XLF', 'XLV', 'XLI', 'XLB', 'XLRE', 'XLU', 'SOXX', 'SPY'];
export const VOL_ETFS = [...ETFS, 'SPHB', 'SPLV'];
export const SPDR = ['XLK', 'XLC', 'XLY', 'XLP', 'XLE', 'XLF', 'XLV', 'XLI', 'XLB', 'XLRE', 'XLU'];
const SPDR_KEEP = 1300; // sedute di quote e NAV tenute (circa 5 anni)
export const navhistUrl = (etf) => `https://www.ssga.com/library-content/products/fund-data/etfs/us/navhist-us-en-${etf.toLowerCase()}.xlsx`;
const BACKFILL = 520; // circa due anni di sedute alla prima corsa
const KEEP = 1300; // sedute tenute nelle serie che crescono giorno per giorno (circa 5 anni)
const PCR_KEYS = ['total', 'equity', 'index', 'etp'];
const OPT_KEYS = ['iv', 'pcVol', 'pcOI'];

const readJSON = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf-8')); } catch { return null; } };

/** Sedute NYSE da `from` (esclusa) a `to` (compresa); senza `from`, le ultime `n` fino a `to` */
export function sessionsAfter(from, to, n = BACKFILL) {
  const out = [];
  const d = new Date(to + 'T12:00:00Z');
  for (let guard = 0; guard < 4000; guard++) {
    const iso = d.toISOString().slice(0, 10);
    if (from ? iso <= from : out.length >= n) break;
    if (isTradingDay(iso)) out.push(iso);
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return out.reverse();
}

/** Aggiunge (o sostituisce) la riga di `date` a una serie per colonne {dates, k1: [], k2: []}, tenendo le ultime KEEP */
export function upsert(table, keys, date, row) {
  const t = table && table.dates ? table : { dates: [], ...Object.fromEntries(keys.map((k) => [k, []])) };
  let i = t.dates.indexOf(date);
  if (i < 0) {
    i = t.dates.findIndex((d) => d > date);
    if (i < 0) i = t.dates.length;
    t.dates.splice(i, 0, date);
    for (const k of keys) (t[k] = t[k] || []).splice(i, 0, null);
  }
  for (const k of keys) t[k][i] = row[k] ?? null;
  if (t.dates.length > KEEP) { const cut = t.dates.length - KEEP; t.dates.splice(0, cut); for (const k of keys) t[k].splice(0, cut); }
  return t;
}

async function volumes() {
  const out = {};
  await mapLimit(VOL_ETFS, 4, async (s) => {
    try { out[s] = await fetchDaily(s, { range: '5y', withVolume: true }); } catch (e) { console.warn(`::warning::volumi ${s}: ${e.message}`); }
  });
  if (!out.SPY) throw new Error('SPY non scaricato');
  // calendario di SPY; gli altri ETF allineati alle sue date (null dove manca una barra)
  const dates = out.SPY.dates, series = {};
  const r2 = (v) => (v == null ? null : Math.round(v * 100) / 100);
  for (const s of VOL_ETFS) {
    const x = out[s]; if (!x) continue;
    const pos = new Map(x.dates.map((d, i) => [d, i]));
    const at = (arr, d) => (pos.has(d) ? arr[pos.get(d)] : null);
    // chiusure rettificate per i dividendi (per i rapporti); massimo, minimo e chiusura della seduta sulla stessa scala
    // di Yahoo (solo split) per la posizione della chiusura nel range
    series[s] = {
      close: dates.map((d) => r2(at(x.adjclose, d))), raw: dates.map((d) => r2(at(x.close, d))),
      high: dates.map((d) => r2(at(x.high, d))), low: dates.map((d) => r2(at(x.low, d))), volume: dates.map((d) => at(x.volume, d)),
    };
  }
  return { dates, series };
}

async function spdrFlows(prev) {
  const out = { ...((prev && prev.series) ? prev.series : {}) };
  let ok = 0;
  await mapLimit(SPDR, 2, async (s) => {
    try {
      const r = await fetch(navhistUrl(s), { headers: { 'User-Agent': 'Mozilla/5.0 (sector-monitor data fetch)' }, signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const h = parseNavHist(readXlsxRows(Buffer.from(await r.arrayBuffer())));
      if (h.dates.length < 30) throw new Error('storia troppo corta');
      const k = Math.max(0, h.dates.length - SPDR_KEEP);
      out[s] = { dates: h.dates.slice(k), nav: h.nav.slice(k).map((v) => Math.round(v * 10000) / 10000), so: h.so.slice(k) };
      ok++;
    } catch (e) { console.warn(`::warning::SSGA ${s}: ${e.message}`); }
  }, 300);
  if (!ok) throw new Error('nessun file SSGA scaricato');
  return { series: out, ok };
}

async function putCall(prev, expected) {
  const last = prev && prev.dates && prev.dates.length ? prev.dates[prev.dates.length - 1] : null;
  const days = sessionsAfter(last, expected);
  let t = prev, ok = 0;
  await mapLimit(days, 4, async (iso) => {
    try {
      const r = await fetch(cboeDailyUrl(iso), { headers: { 'User-Agent': 'Mozilla/5.0 (sector-monitor data fetch)' }, signal: AbortSignal.timeout(30000) });
      if (!r.ok) return; // giorno senza file (festa non in calendario o file non ancora pubblicato)
      const row = parseCboeDaily(await r.json());
      if (row.total == null && row.equity == null) return;
      t = upsert(t, PCR_KEYS, iso, row); ok++;
    } catch { /* un giorno mancante non ferma gli altri */ }
  }, 100);
  return { table: t, fetched: ok, asked: days.length };
}

async function options(prev, date) {
  const sess = await yahooSession();
  const series = (prev && prev.series) || {};
  const dates = new Set((prev && prev.dates) || []);
  let ok = 0;
  for (const s of ETFS) {
    try {
      const snap = await optionSnapshot(s, sess);
      series[s] = upsert(series[s], OPT_KEYS, date, snap);
      ok++;
    } catch (e) { console.warn(`::warning::opzioni ${s}: ${e.message}`); }
    await new Promise((r) => setTimeout(r, 300));
  }
  if (!ok) throw new Error('nessuna catena di opzioni scaricata');
  dates.add(date);
  return { dates: [...dates].sort().slice(-KEEP), series, ok };
}

async function main() {
  const prev = readJSON(OUT) || {};
  const expected = expectedSession();
  const out = { generated: new Date().toISOString(), asOf: prev.asOf || null, volume: prev.volume || null, pcr: prev.pcr || null, options: prev.options || null, spdr: prev.spdr || null, missing: [] };

  try {
    const v = await volumes();
    if (!prev.volume || v.dates[v.dates.length - 1] >= prev.volume.dates[prev.volume.dates.length - 1]) out.volume = v;
    console.log(`Volumi: ${Object.keys(v.series).length} ETF, ultima seduta ${v.dates[v.dates.length - 1]}`);
  } catch (e) { out.missing.push('volume'); console.warn(`::warning::volumi: ${e.message}`); }

  try {
    const p = await putCall(prev.pcr, expected);
    out.pcr = p.table;
    console.log(`Put/call Cboe: ${p.fetched} sedute nuove su ${p.asked} chieste${p.table ? `, ultima ${p.table.dates[p.table.dates.length - 1]}` : ''}`);
    if (!p.table) out.missing.push('pcr');
  } catch (e) { out.missing.push('pcr'); console.warn(`::warning::put/call Cboe: ${e.message}`); }

  try {
    const f = await spdrFlows(prev.spdr);
    out.spdr = { series: f.series };
    console.log(`Flussi SPDR (SSGA): ${f.ok} ETF su ${SPDR.length}`);
  } catch (e) { out.missing.push('spdr'); console.warn(`::warning::flussi SPDR: ${e.message}`); }

  try {
    const o = await options(prev.options, expected);
    out.options = o;
    console.log(`Opzioni Yahoo: ${o.ok} ETF su ${ETFS.length}, seduta ${expected}`);
  } catch (e) { out.missing.push('options'); console.warn(`::warning::opzioni Yahoo: ${e.message}`); }

  const lasts = [out.volume && out.volume.dates.at(-1), out.pcr && out.pcr.dates.at(-1)].filter(Boolean).sort();
  out.asOf = lasts.length ? lasts[lasts.length - 1] : out.asOf;
  if (!out.volume && !out.pcr && !out.options && !out.spdr) { console.error('Nessun dato di flussi e derivati: file non scritto.'); process.exit(1); }
  fs.writeFileSync(OUT, JSON.stringify(out));
  console.log(`Scritto data/flows.json${out.missing.length ? ` (mancano: ${out.missing.join(', ')})` : ''}`);
  if (out.missing.length === 4) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
