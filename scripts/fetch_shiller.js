#!/usr/bin/env node
/*
 * fetch_shiller.js — dati mensili di Robert Shiller sull'S&P 500 (dal 1871) → data/shiller.json, per la verifica storica
 * della scheda P Previsioni. Prende il file Excel più recente nella cartella Shiller_data/ (ie_data.xls o .xlsx, così come
 * si scarica da shillerdata.com) e lo confronta con quello pubblicato sul sito: vince quello che arriva più avanti nel
 * tempo. Senza rete basta il file nella cartella; senza file basta la rete. Se mancano entrambi resta data/shiller.json.
 *
 *   node scripts/fetch_shiller.js             cartella e sito
 *   node scripts/fetch_shiller.js --locale    solo la cartella Shiller_data/
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readXlsSheets } from './lib/xls.js';
import { readXlsxSheets } from './lib/xlsx.js';
import { parseShiller, monthAt } from '../js/shiller.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DIR = 'Shiller_data', SITE = 'https://shillerdata.com/';

/** Dati da un file Excel, vecchio o nuovo formato (riconosciuto dal contenuto, non dall'estensione) */
export function readShiller(buf) {
  const sheets = buf.length > 4 && buf.readUInt32LE(0) === 0x04034b50 ? readXlsxSheets(buf) : readXlsSheets(buf);
  for (const s of sheets) { const d = parseShiller(s.rows); if (d) return d; }
  throw new Error('nessun foglio con le colonne Date, P, D, E, CPI');
}

/** Indirizzo di ie_data.xls nella pagina del sito: cambia a ogni aggiornamento */
export const findLink = (html) => (/https?:[^"'\s<>]*\/ie_data\.xlsx?(?:\?[^"'\s<>]*)?/.exec(html.replace(/\\\//g, '/')) || [])[0]?.replace(/&amp;/g, '&') || null;

const lastMonth = (d) => monthAt(d.m0, d.p.length - 1);

function fromFolder(dir) {
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir).filter((f) => /\.xlsx?$/i.test(f) && !f.startsWith('~$')).map((f) => path.join(dir, f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  for (const f of files) {
    try { return { d: readShiller(fs.readFileSync(f)), source: `${DIR}/${path.basename(f)}` }; } catch (e) { console.warn(`  ${path.basename(f)}: ${e.message}`); }
  }
  return null;
}

async function fromSite() {
  const get = async (u) => { const r = await fetch(u, { signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r; };
  const url = findLink(await (await get(SITE)).text());
  if (!url) throw new Error('collegamento a ie_data non trovato nella pagina');
  return { d: readShiller(Buffer.from(await (await get(url)).arrayBuffer())), source: 'shillerdata.com' };
}

async function main() {
  const got = [fromFolder(path.join(ROOT, DIR))];
  if (!process.argv.includes('--locale')) got.push(await fromSite().catch((e) => { console.warn(`  shillerdata.com: ${e.message}`); return null; }));
  const best = got.filter(Boolean).sort((a, b) => (lastMonth(a.d) < lastMonth(b.d) ? 1 : lastMonth(a.d) > lastMonth(b.d) ? -1 : 0))[0];
  const out = path.join(ROOT, 'data/shiller.json');
  if (!best) {
    if (fs.existsSync(out)) { console.log('Shiller: nessun file nuovo, resta data/shiller.json'); return; }
    throw new Error(`nessun file Excel in ${DIR}/ e sito non raggiungibile`);
  }
  fs.writeFileSync(out, `${JSON.stringify({ generated: new Date().toISOString(), source: best.source, last: lastMonth(best.d), ...best.d })}\n`);
  console.log(`Shiller: ${best.d.p.length} mesi, da ${best.d.m0} a ${lastMonth(best.d)} (${best.source})`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((e) => { console.error(`fetch_shiller: ${e.message}`); process.exit(1); });
