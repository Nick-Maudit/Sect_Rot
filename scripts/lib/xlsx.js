/*
 * xlsx.js — lettore minimo dei file Excel (.xlsx) senza dipendenze: apre lo zip (directory centrale + inflateRaw di
 * node:zlib) e legge le celle del primo foglio, con le stringhe condivise. Basta per i file di dati di SSGA
 * (navhist-us-en-<etf>.xlsx: data, NAV, quote in circolazione, patrimonio), non per formule o formati complessi.
 */
import zlib from 'node:zlib';

/** File dello zip: Map nome → Buffer (solo i metodi «stored» e «deflate», gli unici usati da Excel) */
export function unzip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('xlsx: non è un file zip');
  const n = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let k = 0; k < n; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('xlsx: directory centrale rovinata');
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    const lnlen = buf.readUInt16LE(off + 26), lxlen = buf.readUInt16LE(off + 28);
    const data = buf.subarray(off + 30 + lnlen + lxlen, off + 30 + lnlen + lxlen + csize);
    if (method === 0) out.set(name, Buffer.from(data));
    else if (method === 8) out.set(name, zlib.inflateRawSync(data));
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

const unesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d)).replace(/&amp;/g, '&');

// "AB12" → indice di colonna 27 (da 0)
function colIndex(ref) {
  const m = /^([A-Z]+)/.exec(ref || '');
  if (!m) return null;
  let c = 0;
  for (const ch of m[1]) c = c * 26 + (ch.charCodeAt(0) - 64);
  return c - 1;
}

/** Fogli del file: [{name, rows}], righe come array di celle (stringa, numero o null) */
export function readXlsxSheets(buf) {
  const files = unzip(buf);
  const names = [...files.keys()].filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort((a, b) => a.match(/\d+/)[0] - b.match(/\d+/)[0]);
  if (!names.length) throw new Error('xlsx: nessun foglio');
  const shared = sharedStrings(files);
  return names.map((name) => ({ name, rows: sheetRows(files.get(name).toString('utf8'), shared) }));
}

/** Righe del primo foglio */
export function readXlsxRows(buf) {
  return readXlsxSheets(buf)[0].rows;
}

function sharedStrings(files) {
  const shared = [];
  const ss = files.get('xl/sharedStrings.xml');
  if (ss) for (const si of ss.toString('utf8').match(/<si>[\s\S]*?<\/si>/g) || []) shared.push(unesc((si.match(/<t[^>]*>([\s\S]*?)<\/t>/g) || []).map((t) => t.replace(/<[^>]+>/g, '')).join('')));
  return shared;
}

function sheetRows(xml, shared) {
  const rows = [];
  for (const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row = [];
    for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1], body = cm[2] || '';
      const ref = (/\br="([A-Z]+\d+)"/.exec(attrs) || [])[1];
      const type = (/\bt="(\w+)"/.exec(attrs) || [])[1];
      const v = (/<v>([\s\S]*?)<\/v>/.exec(body) || [])[1];
      let val = null;
      if (type === 's') val = v != null ? shared[+v] ?? null : null;
      else if (type === 'inlineStr') val = unesc(((/<t[^>]*>([\s\S]*?)<\/t>/.exec(body) || [])[1]) || '');
      else if (type === 'str' || type === 'e') val = v != null ? unesc(v) : null;
      else if (type === 'b') val = v === '1';
      else if (v != null) val = Number(v);
      const ci = colIndex(ref);
      if (ci == null) row.push(val); else row[ci] = val;
    }
    rows.push(Array.from(row, (x) => (x === undefined ? null : x)));
  }
  return rows;
}

const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
/** Data di una cella: "02-Dec-2026", "2026-12-02", "12/02/2026" (mese/giorno, come SSGA) o numero seriale di Excel → ISO */
export function cellDate(v) {
  if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Date.UTC(1899, 11, 30) + v * 86400000).toISOString().slice(0, 10);
  if (typeof v !== 'string') return null;
  let m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(v.trim());
  if (m && MON[m[2].toLowerCase()]) return `${m[3]}-${String(MON[m[2].toLowerCase()]).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v.trim());
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v.trim());
  if (m) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  return null;
}

/**
 * Storia di un ETF SPDR dal file navhist di SSGA: {dates, nav, so} in ordine di data (so = quote in circolazione).
 * Cerca la riga d'intestazione con «Date» e «Shares Outstanding», così regge colonne aggiunte o spostate.
 */
export function parseNavHist(rows) {
  const h = rows.findIndex((r) => r.some((c) => typeof c === 'string' && /^date$/i.test(c.trim())) && r.some((c) => typeof c === 'string' && /shares outstanding/i.test(c)));
  if (h < 0) throw new Error('navhist: intestazione non trovata');
  const head = rows[h].map((c) => (typeof c === 'string' ? c.trim().toLowerCase() : ''));
  const iD = head.indexOf('date'), iN = head.indexOf('nav'), iS = head.findIndex((c) => c.includes('shares outstanding'));
  const num = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(+v.replace(/,/g, '')) ? +v.replace(/,/g, '') : null);
  const recs = [];
  for (const r of rows.slice(h + 1)) {
    const d = cellDate(r[iD]), nav = num(r[iN]), so = num(r[iS]);
    if (d && nav != null && so != null && nav > 0 && so > 0) recs.push([d, nav, so]);
  }
  recs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const dedup = recs.filter((x, i) => i === recs.length - 1 || recs[i + 1][0] !== x[0]);
  return { dates: dedup.map((x) => x[0]), nav: dedup.map((x) => x[1]), so: dedup.map((x) => x[2]) };
}
