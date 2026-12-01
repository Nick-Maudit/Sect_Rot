#!/usr/bin/env node
/*
 * check_fresh.js — ultimo passo del workflow: segnala i dati rimasti indietro.
 *
 * Gli script tengono i dati della sera prima quando una fonte non risponde o cambia formato (lista dei
 * costituenti, tabella dei cambi di Wikipedia, holdings di IVV, liste dei membri degli indici, ETF). Per una
 * sera va bene; se succede per giorni l'app mostra dati vecchi senza dirlo. Qui si controllano le date e,
 * oltre i limiti, il passo fallisce e l'Esito del workflow lo segnala (mail di GitHub).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DAY = 864e5;
const age = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);
export const MEMBERS_WARN = 14, MEMBERS_MAX = 45;

/**
 * Avviso (non errore) per il crack spread della vista 0 (dalla 1.14.0, `crack` di ath.json): è solo un riferimento, quindi
 * un future mancante o fermo per una notte non fa fallire la corsa; l'app mostra «—». Stesso limite del petrolio.
 * @returns {string|null}
 */
export function crackWarning(ath, B, maxAge = 4) {
  if (!ath || ath.crack === undefined || !B) return null; // file scritto prima della 1.14.0: nessun controllo
  const c = ath.crack;
  if (!c || !c.asOf) return `ath.json: crack spread (RB=F, HO=F, CL=F) senza dati${c && c.why ? ` (${c.why})` : ''}`;
  const a = age(c.asOf, B);
  return a > maxAge ? `ath.json: crack spread fermo al ${c.asOf} (${a} giorni)` : null;
}

/** Avvisi (non errori) per le liste dei membri ferme da più di MEMBERS_WARN giorni e non oltre MEMBERS_MAX. */
export function memberWarnings(indexMembers, today) {
  const out = [];
  for (const [k, m] of Object.entries(indexMembers || {})) {
    const a = m && m.asOf ? age(m.asOf, today) : null;
    if (a != null && a > MEMBERS_WARN && a <= MEMBERS_MAX) out.push(`index_members/${k}.json: lista ferma al ${m.asOf} (${a} giorni; errore oltre ${MEMBERS_MAX})`);
  }
  return out;
}

/**
 * @param {object} d {breadth, sectors, members, history, sectorMembers, indices, capitulation, indexMembers: {k: {asOf}},
 *   prices, pricesGlobal, pricesMacro, indexLast: {k: ultima seduta con la breadth}, capLast: {k: ultima seduta con i cali forti},
 *   industries, industryMembers (undefined = file non ancora creato: nessun controllo)}
 * @param {string} today data ISO di oggi
 * @returns {string[]} problemi
 */
export function staleData(d, today) {
  const out = [];
  const B = d.breadth && d.breadth.asOf;
  if (!B) return ['breadth.json senza data'];
  // [file, data, riferimento, giorni massimi]: 4 giorni coprono i ponti festivi di Borsa (es. Thanksgiving)
  const checks = [
    ['breadth.json', B, today, 6],
    ['sectors.json', d.sectors && d.sectors.asOf, B, 4],
    ['sp500_members.json (lista dei costituenti)', d.members && d.members.asOf, today, 7],
    ['sp500_history.json (cambi di Wikipedia)', d.history && d.history.changesAsOf, B, 7],
    ['sector_members.json', d.sectorMembers && d.sectorMembers.asOf, B, 4],
    ['sector_members.json (holdings IVV)', d.sectorMembers && d.sectorMembers.weightsAsOf, B, 10],
    ['indices.json', d.indices && d.indices.asOf, B, 4],
    ['capitulation.json (cali forti)', d.capitulation && d.capitulation.asOf, B, 4],
    ['prices.json (rotazione USA)', d.prices && d.prices.asOf, B, 4],
    ['prices_global.json (ETF in euro)', d.pricesGlobal && d.pricesGlobal.asOf, today, 6],
    ['prices_macro.json (asset reali)', d.pricesMacro && d.pricesMacro.asOf, B, 4],
    // vista 7 Emergenti: cambi ed ETF come gli altri prezzi; FRED H.10 esce una volta alla settimana (con un lunedì festivo il
    // martedì, a fine anno può saltare una settimana)
    ['emerging.json (cambi)', d.emerging && d.emerging.asOf && d.emerging.asOf.fx, B, 4],
    ['emerging.json (ETF in dollari)', d.emerging && d.emerging.asOf && d.emerging.asOf.etf, B, 4],
    ['emerging.json (FRED DTWEXEMEGS)', d.emerging && d.emerging.asOf && d.emerging.asOf.fred, today, 14],
  ];
  // ogni indice e ogni serie dei cali forti con la sua ultima seduta: le borse hanno feste diverse, e le più lunghe
  // (Capodanno cinese, Golden Week) tengono chiuse Shanghai e Hong Kong fino a 11 giorni di calendario
  for (const [k, at] of Object.entries(d.indexLast || {})) checks.push([`indici: ${k}`, at, B, 12]);
  for (const [k, at] of Object.entries(d.capLast || {})) checks.push([`cali forti: ${k}`, at, B, 12]);
  for (const [k, at] of Object.entries(d.emergingLast || {})) checks.push([`emerging.json: ${k}`, at, B, 6]);
  // cambi: la parte della Fed (H.10, settimanale) non deve fermarsi, altrimenti la coda provvisoria di Yahoo si allunga
  for (const [k, at] of Object.entries(d.emergingFed || {})) checks.push([`emerging.json: ${k} (Fed)`, at, today, 14]);
  // vista 8 VIX: VIX e indici come gli altri prezzi; la parte di FRED (aggiornata ogni mattina) al massimo 6 giorni
  if (d.vix !== undefined) {
    checks.push(['vix.json (VIX)', d.vix && d.vix.asOf && d.vix.asOf.vix, B, 4], ['vix.json (S&P 500)', d.vix && d.vix.asOf && d.vix.asOf.spx, B, 4],
      ['vix.json (Nasdaq-100)', d.vix && d.vix.asOf && d.vix.asOf.ndx, B, 4], ['vix.json (FRED)', d.vix && d.vix.asOf && d.vix.asOf.fred, today, 6],
      // dalla 1.6.0: VIX3M come il VIX, credito HYG/IEF come gli altri prezzi di Yahoo (null = serie facoltativa mai arrivata)
      ['vix.json (VIX3M)', d.vix && d.vix.asOf && d.vix.asOf.vix3m, B, 4], ['vix.json (FRED VIX3M)', d.vix && d.vix.asOf && d.vix.asOf.fred3m, today, 6],
      ['vix.json (HYG/IEF)', d.vix && d.vix.asOf && d.vix.asOf.credit, B, 4]);
  }
  // industrie (dalla 1.9.0, scripts/fetch_industries.js): breadth e vista 5 come i settori, lista come quelle degli indici,
  // holdings iShares come IVV
  if (d.industries !== undefined) {
    checks.push(['industries.json (industrie)', d.industries && d.industries.asOf, B, 4]);
    for (const [k, l] of Object.entries((d.industries && d.industries.lists) || {})) checks.push([`industries.json: lista ${k}`, l && l.asOf, today, 14]);
  }
  if (d.industryMembers !== undefined) {
    checks.push(['industry_members.json', d.industryMembers && d.industryMembers.asOf, B, 4],
      ['industry_members.json (holdings iShares)', d.industryMembers && d.industryMembers.weightsAsOf, B, 10]);
  }
  // distanza dal massimo dei 3 anni (dalla 1.10.0, scripts/fetch_ath.js): ogni mercato con il suo limite (config/ath.json,
  // maxAge: 4 giorni come gli altri prezzi, 12 per il KOSPI per le feste coreane); un mercato senza dati è segnalato
  if (d.ath !== undefined) {
    const lim = d.athMaxAge || {};
    if (!d.ath || !Array.isArray(d.ath.markets)) out.push('ath.json: illeggibile o senza mercati');
    else for (const m of d.ath.markets) checks.push([`ath.json: ${m.id}`, m.stats ? m.stats.lastDate : null, B, lim[m.id] || 4]);
    // crack spread 3-2-1 dei future (dalla 1.14.0): solo riferimento, quindi un avviso e non un errore (crackWarning)
  }
  // profilo dei volumi degli ultimi 12 mesi (dalla 1.11.0, `profiles` di ath_history.json): fetch_ath.js tiene il profilo
  // pubblicato quando lo strumento dei volumi non arriva e non fallisce mai per questo; qui, oltre lo stesso limite del
  // mercato, un profilo fermo o mancante (null) fa fallire il passo. athProfiles: {id: data di fine | null}, solo i mercati
  // con `profile` in config/ath.json; undefined = file non ancora con i profili (nessun controllo)
  if (d.athProfiles !== undefined) {
    const lim = d.athMaxAge || {};
    for (const [k, to] of Object.entries(d.athProfiles)) checks.push([`ath_history.json: profilo dei volumi ${k}`, to, B, lim[k] || 4]);
  }
  // serie che non sono mai arrivate (prima corsa con qualche fonte giù): senza data, quindi segnalate
  for (const k of (d.emerging && d.emerging.missing) || []) checks.push([`emerging.json: ${k} (mancante)`, null, B, 6]);
  // liste dei membri degli indici: cambiano solo alle revisioni (di solito trimestrali); una lista ferma da oltre
  // MEMBERS_WARN giorni è un avviso (memberWarnings), da oltre MEMBERS_MAX un errore (dal 01/12/2026: prima 14 giorni,
  // che con la fonte dello STOXX 600 giù dal 12/11 facevano fallire ogni corsa con i dati aggiornati)
  for (const [k, m] of Object.entries(d.indexMembers || {})) checks.push([`index_members/${k}.json`, m && m.asOf, today, MEMBERS_MAX]);
  for (const [name, at, ref, max] of checks) {
    if (at === undefined) continue; // campo non ancora scritto (prima sera con questo controllo)
    if (!at) out.push(`${name}: senza data`);
    else if (age(at, ref) > max) out.push(`${name}: fermo al ${at} (${age(at, ref)} giorni)`);
  }
  return out;
}

async function main() {
  const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'data', f), 'utf-8')); } catch { return null; } };
  const dir = path.join(ROOT, 'data', 'index_members');
  const indexMembers = fs.existsSync(dir) ? Object.fromEntries(fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => [f.slice(0, -5), read('index_members/' + f)])) : {};
  const { indexSeries } = await import('../js/indexdata.js');
  const { capSeries } = await import('../js/capitulation.js');
  const last = (dates, a) => { let t = a.length - 1; while (t >= 0 && a[t] == null) t--; return t >= 0 ? dates[t] : null; };
  const ix = { ...((read('indices_more.json') || {}).series || {}), ...((read('indices.json') || {}).series || {}) };
  const indexLast = Object.fromEntries(Object.entries(ix).map(([k, x]) => { const s = indexSeries(x); return [k, last(s.dates, s.pct200)]; }));
  const cap = read('capitulation.json');
  const capLast = cap && cap.series ? Object.fromEntries(Object.entries(cap.series).map(([k, x]) => { const s = capSeries(x); return [k, last(s.dates, s.n)]; })) : {};
  const em = read('emerging.json');
  // ultima seduta di ogni serie degli emergenti (tranne FRED, controllato sopra)
  const emergingLast = em && em.series ? Object.fromEntries(Object.entries(em.series).filter(([k]) => !/^DTW/.test(k)).map(([k, x]) => [k, x.last || null])) : {};
  const problems = staleData({
    breadth: read('breadth.json'), sectors: read('sectors.json'), members: read('sp500_members.json'), history: read('sp500_history.json'),
    sectorMembers: read('sector_members.json'), indices: read('indices.json'), capitulation: cap, indexMembers,
    prices: read('prices.json'), pricesGlobal: read('prices_global.json'), pricesMacro: read('prices_macro.json'), indexLast, capLast,
    emerging: em || undefined, emergingLast,
    vix: read('vix.json') || undefined,
    industries: read('industries.json') || undefined, industryMembers: read('industry_members.json') || undefined,
    // ath.json: assente = non ancora creato (nessun controllo); presente ma illeggibile = segnalato
    ath: read('ath.json') || (fs.existsSync(path.join(ROOT, 'data', 'ath.json')) ? {} : undefined),
    athProfiles: (() => {
      const h = read('ath_history.json');
      if (!h || !h.profiles) return undefined;
      try { return Object.fromEntries(JSON.parse(fs.readFileSync(path.join(ROOT, 'config/ath.json'), 'utf-8')).markets.filter((m) => m.profile).map((m) => [m.id, h.profiles[m.id] ? h.profiles[m.id].to || null : null])); } catch { return undefined; }
    })(),
    athMaxAge: (() => { try { return Object.fromEntries(JSON.parse(fs.readFileSync(path.join(ROOT, 'config/ath.json'), 'utf-8')).markets.map((m) => [m.id, m.maxAge])); } catch { return {}; } })(),
    emergingFed: em && em.series ? Object.fromEntries(Object.entries(em.series).filter(([, x]) => x.fred).map(([k, x]) => [k, x.fred])) : {},
  }, new Date().toISOString().slice(0, 10));
  for (const w of memberWarnings(indexMembers, new Date().toISOString().slice(0, 10))) console.log(`::warning::${w}`);
  { const ath = read('ath.json'), bd = read('breadth.json'), cw = crackWarning(ath, bd && bd.asOf); if (cw) console.log(`::warning::${cw}`); }
  for (const p of problems) console.log(`::error::Dati non aggiornati: ${p}`);
  if (problems.length) process.exit(1);
  console.log('Dati aggiornati.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
