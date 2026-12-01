/*
 * members.js — liste dei membri degli indici della pagina Indici, con i simboli di Yahoo.
 * Fonti: tabelle di Wikipedia (wikitext), CSV dei pesi di Nikkei, holdings di iShares, selection list pubblica di STOXX
 * per lo STOXX Europe 600 (dalla 1.14.1) e API di Nasdaq per il Nasdaq-100. Ogni lettore restituisce un array di simboli;
 * la validazione (numero di titoli, sovrapposizione con l'ultima lista buona) sta in fetch_indices.js.
 */

// Divide `s` su `sep` fuori da [[...]] e {{...}}
export function splitTop(s, sep) {
  const out = [];
  let depth = 0, cur = '';
  for (let i = 0; i < s.length; i++) {
    const two = s.slice(i, i + 2);
    if (two === '[[' || two === '{{') { depth++; cur += two; i++; continue; }
    if ((two === ']]' || two === '}}') && depth > 0) { depth--; cur += two; i++; continue; }
    if (depth === 0 && s.startsWith(sep, i)) { out.push(cur); cur = ''; i += sep.length - 1; continue; }
    cur += s[i];
  }
  out.push(cur);
  return out;
}

// Testo di una cella: senza attributi (style=…|), note, link e modelli ({{NYSE link|MMM}} → MMM)
export function cellText(raw) {
  let s = raw.replace(/<ref[^>]*\/>/g, '').replace(/<ref[^>]*>[\s\S]*?<\/ref>/g, '');
  const parts = splitTop(s, '|');
  if (parts.length > 1 && /=/.test(parts[0]) && !/[[{]/.test(parts[0])) s = parts.slice(1).join('|');
  else if (parts.length > 1 && parts[0].trim() === '') s = parts.slice(1).join('|');
  s = s.replace(/\{\{([^{}]*)\}\}/g, (m, inner) => { const p = inner.split('|'); return p.length > 1 ? p[p.length - 1] : ''; });
  s = s.replace(/\[https?:\/\/\S+\s+([^\]]+)\]/g, '$1');
  s = s.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1');
  return s.replace(/<[^>]+>/g, ' ').replace(/'''?/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * Colonna `col` (regex sull'intestazione) della prima tabella di wikitext che la contiene.
 * @returns {string[]|null}
 */
export function wikiColumn(text, col, raw = false) {
  const tables = text.split(/^\{\|/m).slice(1).map((t) => t.split(/^\|\}/m)[0]);
  for (const t of tables) {
    const rows = t.split(/^\|-.*$/m).map((r) => r.split('\n').filter((l) => /^[|!]/.test(l)));
    let header = null, idx = -1;
    const out = [];
    for (const lines of rows) {
      if (!lines.length) continue;
      const cells = [];
      for (const l of lines) {
        const body = l.slice(1).replace(/^\|/, '');
        const sep = l[0] === '!' && l.includes('!!') ? '!!' : '||';
        for (const c of splitTop(body, sep)) cells.push(c);
      }
      if (!header && lines.every((l) => l[0] === '!')) {
        header = cells.map(cellText);
        idx = header.findIndex((h) => col.test(h));
        if (idx < 0) break;
        continue;
      }
      if (header && cells.length > idx) out.push(raw ? cells[idx].trim() : cellText(cells[idx]));
    }
    if (idx >= 0 && out.length) return out;
  }
  return null;
}

const dash = (s) => s.replace(/\./g, '-');
export const PARSERS = {
  // Dow Jones: colonna Symbol, {{NYSE link|MMM}}
  DJI: (text) => wikiColumn(text, /^Symbol$/i).map((s) => dash(s.toUpperCase())),
  // DAX: {{FWB link|ADS.DE}}, già con il suffisso di Yahoo
  DAX: (text) => wikiColumn(text, /^Ticker$/i).map((s) => s.toUpperCase()),
  // CAC 40: AC.PA, MT.AS
  CAC: (text) => wikiColumn(text, /^Ticker$/i).map((s) => s.toUpperCase()),
  // SMI: {{SWX3|NOVN}} → NOVN.SW
  SMI: (text) => wikiColumn(text, /^Ticker$/i).map((s) => dash(s.toUpperCase()) + '.SW'),
  // FTSE 100: BT.A → BT-A.L, RR. → RR.L
  UKX: (text) => wikiColumn(text, /^Ticker$/i).map((s) => dash(s.toUpperCase().replace(/\.$/, '')) + '.L'),
  // FTSE MIB e IBEX 35: A2A.MI, ACS.MC (IBEX con il link alla scheda di Borsa di Madrid)
  FTSEMIB: (text) => wikiColumn(text, /^Ticker$/i).map((s) => s.toUpperCase()),
  IBEX: (text) => wikiColumn(text, /^Ticker$/i).map((s) => s.toUpperCase()),
  // Euro Stoxx 50: ADS.DE, ADYEN.AS
  SX5E: (text) => wikiColumn(text, /^Ticker$/i).map((s) => s.toUpperCase()),
  // Hang Seng: {{SEHK|5}} → 0005.HK
  HSI: (text) => wikiColumn(text, /^Ticker$/i, true).map((c) => { const m = c.match(/SEHK\|\s*(\d+)/); return m ? m[1].padStart(4, '0') + '.HK' : null; }).filter(Boolean),
  // KOSPI 200: 090430 → 090430.KS
  KOSPI200: (text) => wikiColumn(text, /^Symbol$/i).filter((s) => /^[0-9A-Z]{6}$/.test(s)).map((s) => s + '.KS'), // anche i codici nuovi alfanumerici (0126Z0)
  // S&P/TSX 60: {{TSX link|BIP.UN}} → BIP-UN.TO
  TSX60: (text) => wikiColumn(text, /^Symbol$/i).map((s) => dash(s.toUpperCase()) + '.TO'),
  // Nifty 50: ADANIENT → ADANIENT.NS (la prima tabella con la colonna Symbol: quella dei membri)
  NIFTY50: (text) => wikiColumn(text, /^Symbol$/i).map((s) => s.toUpperCase() + '.NS'),
  // CSI 300: {{SSE|600519}} → 600519.SS, {{SZSE|000858}} → 000858.SZ
  CSI300: (text) => wikiColumn(text, /^Ticker$/i, true).map((c) => { const m = c.match(/(SSE|SZSE)\|\s*(\d{6})/); return m ? m[2] + (m[1] === 'SSE' ? '.SS' : '.SZ') : null; }).filter(Boolean),
  // S&P/ASX 200: 360 → 360.AX
  ASX200: (text) => wikiColumn(text, /^Code$/i).map((s) => s.split('|').pop().trim().toUpperCase() + '.AX'), // qualche riga è scritta «|FPH|FPH»
};

// Nikkei 225: CSV ufficiale dei pesi (Shift-JIS), colonna Code → 7203.T
export function parseNikkei(buf) {
  const text = new TextDecoder('shift_jis').decode(buf);
  const lines = text.split(/\r?\n/).filter(Boolean);
  const head = lines[0].split(',').map((h) => h.replace(/"/g, '').trim());
  const k = head.indexOf('Code');
  if (k < 0) return null;
  return lines.slice(1).map((l) => l.split(',')[k].replace(/"/g, '').trim()).filter((c) => /^[0-9A-Z]{4}$/.test(c)).map((c) => c + '.T');
}

// STOXX Europe 600: selection list pubblica mensile di STOXX (dalla 1.14.1, decisione dell'utente del 01/12/2026; prima il
// file delle holdings di iShares EXSA, che risponde 404 dal 12/11/2026). Il file `slpublic_<indice>_AAAAMMGG.csv` esce il
// primo giorno di borsa del mese sulla pagina «Selection lists» di stoxx.com; i membri sono le righe con `Index Membership`
// piena (Large, Mid o Small). Nei mesi di revisione (marzo, giugno, settembre, dicembre) la colonna è vuota in tutte le righe
// (4 file su 4 tra dicembre 2025 e settembre 2026, ricerca/qa/1.14.1/controllo/rapporto.md, R1): quel file si salta con un
// avviso e resta la selection list del mese prima, quindi la lista cambia 8 volte l'anno. Il file grezzo non si salva mai:
// se ne ricava solo la lista dei simboli Yahoo.
// Ricerca e procedura: ricerca/fonti-stoxx600/manuale/nota.md e ricerca/fonti-stoxx600/sviluppo.md
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const slUrl = (sym, iso) => `https://www.stoxx.com/documents/stoxxnet/Documents/Reports/STOXXSelectionList/${iso.slice(0, 4)}/${MONTHS[+iso.slice(5, 7) - 1]}/slpublic_${sym}_${iso.replace(/-/g, '')}.csv`;

/**
 * Indirizzi da provare, dal più recente: i giorni feriali da 1 a `days` del mese di `today` (non oltre oggi) e del mese prima.
 * Con days = 12 sono al massimo SL_MAX_TRIES richieste (10 giorni feriali per mese), ognuna con un redirect di stoxx.com.
 * @returns {{date: string, url: string}[]}
 */
export const SL_DAYS = 12, SL_MAX_TRIES = 20;
export function slCandidates(sym, today, days = SL_DAYS) {
  const [y, m, d] = today.split('-').map(Number);
  const out = [];
  for (const [yy, mm, last] of [[y, m, Math.min(days, d)], m === 1 ? [y - 1, 12, days] : [y, m - 1, days]]) {
    for (let g = last; g >= 1; g--) {
      const dt = new Date(Date.UTC(yy, mm - 1, g));
      if (dt.getUTCDay() === 0 || dt.getUTCDay() === 6) continue;
      const iso = dt.toISOString().slice(0, 10);
      out.push({ date: iso, url: slUrl(sym, iso) });
    }
  }
  return out;
}

// Campi di una riga con il punto e virgola; un campo tra virgolette può contenere `;` e `""` (virgoletta)
export function splitSemi(line) {
  const out = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch;
    } else if (ch === '"' && cur.trim() === '') { q = true; cur = ''; } else if (ch === ';') { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

/**
 * Membri di una selection list (CSV con il punto e virgola, campi anche tra virgolette). Una riga con un numero di campi diverso
 * dall'intestazione si salta e si conta in `badRows` (le colonne sarebbero spostate).
 * @returns {{date: string|null, rows: number, badRows: number, members: {ric: string, isin: string}[]}|null}
 *   null se il testo non è una selection list (mancano le colonne RIC o Index Membership)
 */
export function parseSelectionList(text) {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return null;
  const head = splitSemi(lines[0]);
  const k = (name) => head.indexOf(name);
  const iRic = k('RIC'), iIsin = k('ISIN'), iMem = k('Index Membership'), iDate = k('Creation_Date');
  if (iRic < 0 || iMem < 0) return null;
  const members = [];
  let date = null, badRows = 0;
  for (const l of lines.slice(1)) {
    const c = splitSemi(l);
    if (c.length !== head.length) { badRows++; continue; }
    if (iDate >= 0 && !date && /^\d{8}$/.test(c[iDate] || '')) date = `${c[iDate].slice(0, 4)}-${c[iDate].slice(4, 6)}-${c[iDate].slice(6, 8)}`;
    if (c[iMem]) members.push({ ric: c[iRic] || '', isin: iIsin >= 0 ? c[iIsin] || '' : '' });
  }
  return { date, rows: lines.length - 1, badRows, members };
}

// Suffisso del RIC → suffisso di Yahoo (le 17 borse dello STOXX Europe 600 nella selection list del 02/11/2026)
export const RIC_SUFFIX = {
  AS: '.AS', S: '.SW', L: '.L', DE: '.DE', PA: '.PA', ST: '.ST', MI: '.MI', MC: '.MC', CO: '.CO',
  OL: '.OL', HE: '.HE', WA: '.WA', BR: '.BR', AT: '.AT', VI: '.VI', I: '.IR', LS: '.LS',
};
/**
 * Simbolo Yahoo di un membro: prima la tabella delle eccezioni (config/sxxp_ric_yahoo.json, per RIC o per ISIN), poi la
 * regola: suffisso tradotto e lettera minuscola finale della classe → trattino e maiuscola (SKFb.ST → SKF-B.ST).
 * @param {{ric: string, isin?: string}} m
 * @param {Object<string, string>} exc
 * @returns {string|null} null = non si sa convertire (borsa sconosciuta, caratteri fuori regola)
 */
export function ricToYahoo(m, exc = {}) {
  if (m.ric && exc[m.ric]) return exc[m.ric];
  if (m.isin && exc[m.isin]) return exc[m.isin];
  const r = /^([A-Z0-9]+?)([a-z])?\.([A-Z]+)$/.exec(m.ric || '');
  if (!r || !RIC_SUFFIX[r[3]]) return null;
  return r[1] + (r[2] ? '-' + r[2].toUpperCase() : '') + RIC_SUFFIX[r[3]];
}

export const SL_MAX_UNMAPPED = 5;
/**
 * Simboli Yahoo dei membri di una selection list letta con parseSelectionList.
 * @returns {{list: string[], unmapped: string[]}} unmapped = codici (RIC, o ISIN se manca il RIC) dei membri non convertiti
 */
export function slSymbols(sl, exc = {}) {
  const list = [], unmapped = [];
  for (const m of sl.members) {
    const y = ricToYahoo(m, exc);
    if (y) list.push(y);
    else unmapped.push(m.ric || m.isin || '?');
  }
  return { list, unmapped };
}

/**
 * Lista dello STOXX Europe 600 dalla selection list più recente. Funzioni passate da chi chiama (fetch_indices.js; i test
 * le simulano): get(url) → testo o errore, hasPrices(simbolo) → true se Yahoo ha una chiusura recente.
 * Un file scaricato ma illeggibile o senza membri segnati (mesi di revisione) si salta con un avviso e si passa al precedente.
 * I simboli nuovi (non nell'ultima lista buona `prev` né tra i valori della tabella) senza prezzi su Yahoo contano come non
 * convertiti. Con più di SL_MAX_UNMAPPED membri non convertiti la lista si scarta (errore: resta l'ultima buona); con meno
 * si tengono gli altri con un avviso. Avviso anche se i membri segnati non sono `expect` o se ci sono righe illeggibili.
 * @returns {Promise<{list: string[], meta: {source: string, slDate: string|null}, warnings: string[], url: string}>}
 */
export async function loadSelectionList({ sym, today, prev, exc = {}, get, hasPrices, expect = null }) {
  const dIT = (iso) => iso.split('-').reverse().join('/');
  let sl = null, used = null, tried = 0;
  const skipped = []; // file scaricati ma non usabili: {date, why}
  for (const c of slCandidates(sym, today)) {
    tried++;
    let text;
    try { text = await get(c.url); } catch { continue; } // 404 o rete: file non uscito
    const p = parseSelectionList(text);
    if (p && p.members.length) { sl = p; used = c; break; }
    const rev = [3, 6, 9, 12].includes(+c.date.slice(5, 7));
    skipped.push({ date: c.date, why: !p ? 'illeggibile (mancano le colonne RIC o Index Membership)' : `senza membri segnati${rev ? ' (mese di revisione)' : ''}` });
  }
  const sk = skipped.map((x) => `selection list del ${dIT(x.date)} ${x.why}`);
  if (!sl) {
    throw new Error(skipped.length ? `nessuna selection list di STOXX con i membri segnati: ${sk.join('; ')} (${tried} indirizzi provati)`
      : `selection list di STOXX non trovata (${tried} indirizzi provati)`);
  }
  const slD = sl.date || used.date;
  const warnings = sk.map((x) => `${x}: uso quella del ${dIT(used.date)}`);
  if (sl.badRows) warnings.push(`selection list del ${dIT(slD)}: ${sl.badRows} righe con un numero di campi diverso dall'intestazione, saltate`);
  if (expect && sl.members.length !== expect) warnings.push(`la selection list del ${dIT(slD)} segna ${sl.members.length} membri invece di ${expect}`);
  const url = used.url;
  const { list, unmapped } = slSymbols(sl, exc);
  const known = new Set([...(prev && prev.tickers) || [], ...Object.values(exc)]);
  const byY = new Map(sl.members.map((m) => [ricToYahoo(m, exc), m.ric || m.isin]));
  const fresh = list.filter((s) => !known.has(s));
  const ok = [];
  for (const s of fresh) ok.push(await hasPrices(s));
  const noPx = fresh.filter((s, i) => !ok[i]);
  const bad = [...unmapped, ...noPx.map((s) => `${byY.get(s)} (${s} senza prezzi su Yahoo)`)];
  if (bad.length > SL_MAX_UNMAPPED) throw new Error(`${bad.length} membri della selection list non convertiti in simboli Yahoo: ${bad.join(', ')}${warnings.length ? ` (${warnings.join('; ')})` : ''}`);
  if (bad.length) warnings.push(`membri della selection list non convertiti in simboli Yahoo, lasciati fuori: ${bad.join(', ')} (aggiungerli a config/sxxp_ric_yahoo.json)`);
  const d = sl.date || null;
  return {
    list: list.filter((s) => !noPx.includes(s)),
    meta: { source: `STOXX selection list del ${d ? d.split('-').reverse().join('/') : '—'} (membri), simboli Yahoo ricavati`, slDate: d },
    warnings, url,
  };
}

// Holdings di un ETF iShares USA (CSV): azioni con il simbolo di Yahoo. `suffix`: borsa → suffisso
// (null = titoli USA, dove punti e spazi diventano trattini: BRK.B → BRK-B, MOG A → MOG-A)
const ISHARES_SUFFIX = {
  'Shanghai Stock Exchange': '.SS', 'Shenzhen Stock Exchange': '.SZ', 'National Stock Exchange Of India': '.NS', 'Bse Ltd': '.BO',
  'Hong Kong Exchanges And Clearing Ltd': '.HK', 'Korea Exchange (Stock Market)': '.KS', 'Korea Exchange (Kosdaq)': '.KQ',
  'Taiwan Stock Exchange': '.TW', 'Gretai Securities Market': '.TWO', 'XBSP': '.SA', 'Saudi Stock Exchange': '.SR',
  'Johannesburg Stock Exchange': '.JO', 'Bolsa Mexicana De Valores': '.MX', 'Bursa Malaysia': '.KL', 'Stock Exchange Of Thailand': '.BK',
  'Warsaw Stock Exchange/Equities/Main Market': '.WA', 'Istanbul Stock Exchange': '.IS', 'Qatar Exchange': '.QA',
  'Athens Exchange S.A. Cash Market': '.AT', 'Santiago Stock Exchange': '.SN', 'Abu Dhabi Securities Exchange': '.AD',
  'Dubai Financial Market': '.AE', 'Indonesia Stock Exchange': '.JK', 'Philippine Stock Exchange Inc.': '.PS', 'Kuwait Stock Exchange': '.KW',
  'NASDAQ': '', 'NYSE': '', 'Budapest Stock Exchange': '.BD', 'Bolsa De Valores De Colombia': '.CL', 'Prague Stock Exchange': '.PR',
  'Egyptian Exchange': '.CA', 'Standard-Classica-Forts': '.ME',
};
export function parseIShares(text, parseCSV, foreign = false) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const h = lines.findIndex((l) => l.startsWith('Ticker,'));
  if (h < 0) return null;
  const out = [];
  for (const r of parseCSV(lines.slice(h).join('\n'))) {
    if (r['Asset Class'] !== 'Equity') continue;
    let t = (r.Ticker || '').trim();
    if (!t || t === '-') continue;
    if (!foreign) { out.push(t.replace(/[ .]/g, '-').toUpperCase()); continue; }
    const suf = ISHARES_SUFFIX[r.Exchange];
    if (suf == null) continue; // borsa senza suffisso noto: il titolo resta fuori
    if (suf === '.HK') t = t.padStart(4, '0');
    if (suf === '.BK') t = t.replace(/\.R$/, '');
    if (suf === '.IS') t = t.replace(/\.E$/, '');
    t = ['', '.SN', '.MX', '.NS', '.BO'].includes(suf) ? t.replace(/[ .]/g, '-').replace(/\*$/, '') : t.replace(/ /g, '-'); // BAJAJ.AUTO → BAJAJ-AUTO.NS
    out.push(t + suf);
  }
  return [...new Set(out)]; // lo stesso titolo può comparire su due righe (es. con un diritto)
}

/**
 * Holdings di un ETF iShares USA con nomi, pesi e azioni (industrie: SOXX). Righe "Equity" con il simbolo di Yahoo come
 * parseIShares (titoli USA e ADR: punti e spazi diventano trattini); lo stesso titolo su due righe si somma.
 * @returns {{asOf: string|null, rows: {s: string, name: string, w: number|null, q: number|null, location: string, exchange: string}[]}|null}
 *   asOf = data delle holdings («Fund Holdings as of»), w = peso nell'ETF in %, q = azioni detenute; null se il file non ha la tabella
 */
export function parseISharesHoldings(text, parseCSV) {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const h = lines.findIndex((l) => l.startsWith('Ticker,'));
  if (h < 0) return null;
  const raw = (/Fund Holdings as of,"([^"]+)"/.exec(text) || [])[1];
  const dt = raw ? new Date(`${raw} 12:00 UTC`) : null;
  const asOf = dt && !Number.isNaN(dt.getTime()) ? dt.toISOString().slice(0, 10) : null;
  const num = (v) => { const x = Number(String(v ?? '').replace(/,/g, '')); return String(v ?? '').trim() !== '' && Number.isFinite(x) ? x : null; };
  const rows = [], by = new Map();
  for (const r of parseCSV(lines.slice(h).join('\n'))) {
    if (r['Asset Class'] !== 'Equity') continue;
    const t = (r.Ticker || '').trim();
    if (!t || t === '-') continue;
    const s = t.replace(/[ .]/g, '-').toUpperCase(), w = num(r['Weight (%)']), q = num(r.Quantity);
    const old = by.get(s);
    if (old) { if (w != null) old.w = Math.round(((old.w || 0) + w) * 100) / 100; if (q != null) old.q = (old.q || 0) + q; continue; }
    const row = { s, name: (r.Name || '').trim(), w, q, location: (r.Location || '').trim(), exchange: (r.Exchange || '').trim() };
    by.set(s, row);
    rows.push(row);
  }
  return { asOf, rows };
}

// Lista nuova accettabile? `prev` = ultima lista buona (stesse regole per gli indici e per le industrie)
export const MIN_OVERLAP = 0.8;
export function checkList(list, prev, { min, max }) {
  const problems = [];
  if (!Array.isArray(list) || !list.length) return ['lista vuota o illeggibile'];
  if (new Set(list).size !== list.length) problems.push('simboli doppi');
  if (list.length < min || list.length > max) problems.push(`${list.length} titoli (attesi ${min}-${max})`);
  if (prev && prev.length) {
    const s = new Set(list), same = prev.filter((t) => s.has(t)).length;
    if (same < prev.length * MIN_OVERLAP) problems.push(`solo ${same} titoli su ${prev.length} in comune con l'ultima lista`);
  }
  return problems;
}

/**
 * Lista di oggi contro l'ultima buona: se `list` passa checkList diventa la lista (ordinata) e i cambi si registrano in
 * `changes` con la data `today`; altrimenti resta `prev`. Funzione pura: chi chiama scrive il file e gli avvisi.
 * @param {string[]|null} list lista appena letta (null = illeggibile)
 * @param {{tickers: string[], changes?: object[]}|null} prev ultima lista buona (forma di data/index_members/*.json)
 * @param {{min: number, max: number}} lim
 * @param {string} today data ISO della lettura
 * @param {object} [base] campi della lista nuova quando non c'è `prev` (per esempio {index: 'NDX'})
 * @param {object} [meta] campi da scrivere quando la lista è accettata (STOXX 600: source e slDate della selection list)
 * @returns {{tickers: string[]|null, out: object|null, problems: string[], added: string[], removed: string[]}}
 *   out = lista da scrivere (null se resta quella di prima)
 */
export function nextList(list, prev, lim, today, base = {}, meta = {}) {
  const problems = checkList(list, prev && prev.tickers, lim);
  if (problems.length) return { tickers: prev ? prev.tickers : null, out: null, problems, added: [], removed: [] };
  const fresh = [...list].sort();
  const out = prev ? { ...prev } : { ...base, changes: [] };
  const before = new Set(prev ? prev.tickers : []), after = new Set(fresh);
  const added = fresh.filter((t) => !before.has(t)), removed = [...before].filter((t) => !after.has(t));
  if (prev && (added.length || removed.length)) out.changes = [...(prev.changes || []), { date: today, added, removed }];
  Object.assign(out, meta);
  out.asOf = today; out.count = fresh.length; out.tickers = fresh;
  return { tickers: fresh, out, problems: [], added: prev ? added : [], removed };
}

// Ibovespa: portafoglio del giorno di B3 (campo cod) → ABEV3.SA
export function parseB3(json) {
  const rows = json && json.results;
  return Array.isArray(rows) ? rows.map((r) => String(r.cod).trim().toUpperCase() + '.SA') : null;
}
const B3_QUERY = Buffer.from(JSON.stringify({ language: 'en-us', pageNumber: 1, pageSize: 120, index: 'IBOV', segment: '1' })).toString('base64');

// Nasdaq-100: API di nasdaq.com
export function parseNasdaq(json) {
  const rows = json && json.data && json.data.data && json.data.data.rows;
  return Array.isArray(rows) ? rows.map((r) => dash(String(r.symbol).trim().toUpperCase())) : null;
}

export const SOURCES = {
  NDX: { url: 'https://api.nasdaq.com/api/quote/list-type/nasdaq100', kind: 'nasdaq', min: 98, max: 104,
    // l'API rifiuta gli User-Agent che non sembrano un browser
    headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', Origin: 'https://www.nasdaq.com', Referer: 'https://www.nasdaq.com/' } },
  DJI: { wiki: 'List_of_Dow_Jones_Industrial_Average_companies', min: 30, max: 30 },
  N225: { url: 'https://indexes.nikkei.co.jp/nkave/archives/file/nikkei_stock_average_weight_en.csv', kind: 'nikkei', min: 225, max: 225 },
  // selection list mensile di STOXX (prima iShares EXSA, 404 dal 12/11/2026); eccezioni RIC → Yahoo in config/sxxp_ric_yahoo.json
  SXXP: { kind: 'stoxx-sl', sl: 'sxxp', exc: 'sxxp_ric_yahoo.json', members: 600, min: 580, max: 620 },
  UKX: { wiki: 'FTSE_100_Index', min: 99, max: 102 },
  DAX: { wiki: 'DAX', min: 40, max: 40 },
  CAC: { wiki: 'CAC_40', min: 40, max: 40 },
  SMI: { wiki: 'Swiss_Market_Index', min: 20, max: 20 },
  // indici con limiti (F4)
  RUT: { url: 'https://www.ishares.com/us/products/239710/x/latest-holdings.csv', kind: 'ishares', min: 1850, max: 2100 },
  EEM: { url: 'https://www.ishares.com/us/products/239637/x/latest-holdings.csv', kind: 'ishares', foreign: true, min: 1000, max: 1400 },
  TWN: { url: 'https://www.ishares.com/us/products/239686/x/latest-holdings.csv', kind: 'ishares', foreign: true, min: 60, max: 100 },
  FTSEMIB: { wiki: 'FTSE_MIB', min: 40, max: 40 },
  IBEX: { wiki: 'IBEX_35', min: 34, max: 36 },
  SX5E: { wiki: 'EURO_STOXX_50', min: 50, max: 50 },
  HSI: { wiki: 'Hang_Seng_Index', min: 75, max: 110 },
  KOSPI200: { wiki: 'KOSPI_200', min: 195, max: 205 },
  TSX60: { wiki: 'S%26P/TSX_60', min: 58, max: 62 },
  NIFTY50: { wiki: 'NIFTY_50', min: 50, max: 51 },
  CSI300: { wiki: 'CSI_300_Index', min: 295, max: 305 },
  ASX200: { wiki: 'S%26P/ASX_200', min: 190, max: 205 },
  IBOV: { url: `https://sistemaswebb3-listados.b3.com.br/indexProxy/indexCall/GetPortfolioDay/${B3_QUERY}`, kind: 'b3', min: 70, max: 95 },
};
