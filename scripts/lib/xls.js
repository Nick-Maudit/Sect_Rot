/*
 * xls.js — lettore minimo dei vecchi file Excel (.xls, formato BIFF8) senza dipendenze: apre il contenitore OLE, trova il
 * flusso «Workbook» e legge numeri, risultati delle formule e testi di ogni foglio. Serve per ie_data.xls di Robert Shiller,
 * non per formati, grafici o file protetti da password.
 */
const END = 0xfffffffe;

/** Flusso «Workbook» del contenitore OLE */
function workbookStream(buf) {
  if (buf.length < 512 || buf.readUInt32LE(0) !== 0xe011cfd0) throw new Error('xls: non è un file Excel 97-2003');
  const size = 1 << buf.readUInt16LE(30), at = (s) => (s + 1) * size, per = size / 4;
  const fat = [], difat = [];
  for (let i = 0; i < 109; i++) difat.push(buf.readUInt32LE(76 + 4 * i));
  for (let s = buf.readUInt32LE(68), k = 0; s < END - 1 && k < 1000; k++) { for (let i = 0; i < per - 1; i++) difat.push(buf.readUInt32LE(at(s) + 4 * i)); s = buf.readUInt32LE(at(s) + size - 4); }
  for (const s of difat) if (s < END - 1) for (let i = 0; i < per; i++) { const o = at(s) + 4 * i; fat.push(o + 4 <= buf.length ? buf.readUInt32LE(o) : END); }
  const chain = (s) => { const out = [], seen = new Set(); while (s < END - 1 && !seen.has(s)) { seen.add(s); out.push(buf.subarray(at(s), at(s) + size)); s = fat[s] ?? END; } return Buffer.concat(out); };
  const dir = chain(buf.readUInt32LE(48));
  for (let p = 0; p + 128 <= dir.length; p += 128) {
    const n = dir.readUInt16LE(p + 64), name = n > 2 ? dir.toString('utf16le', p, p + n - 2) : '';
    if (name !== 'Workbook') continue;
    const len = dir.readUInt32LE(p + 120);
    if (len < 4096) throw new Error('xls: cartella di lavoro troppo piccola');
    return chain(dir.readUInt32LE(p + 116)).subarray(0, len);
  }
  throw new Error('xls: formato non riconosciuto (salva il file come .xlsx)');
}

// numero compresso RK: 30 bit, intero o parte alta di un double, con eventuale divisione per 100
function rk(v) {
  let x;
  if (v & 2) x = v >> 2;
  else { const b = Buffer.alloc(8); b.writeUInt32LE((v & 0xfffffffc) >>> 0, 4); x = b.readDoubleLE(0); }
  return v & 1 ? x / 100 : x;
}

// tabella dei testi condivisi: può continuare in più record, e a ogni continuazione il testo ripete il byte della codifica
function sharedStrings(parts) {
  const out = [], total = parts[0].readUInt32LE(4);
  let k = 0, p = 8;
  const next = () => { while (k < parts.length && p >= parts[k].length) { p -= parts[k].length; k++; } };
  const skip = (n) => { while (n > 0) { next(); if (k >= parts.length) return; const s = Math.min(n, parts[k].length - p); p += s; n -= s; } };
  while (out.length < total) {
    next();
    if (k >= parts.length) break;
    const b = parts[k];
    let left = b.readUInt16LE(p), fl = b[p + 2], runs = 0, ext = 0, s = '';
    p += 3;
    if (fl & 8) { runs = b.readUInt16LE(p); p += 2; }
    if (fl & 4) { ext = b.readUInt32LE(p); p += 4; }
    while (left > 0) {
      if (p >= parts[k].length) { k++; p = 0; if (k >= parts.length) break; fl = parts[k][p++]; }
      const w = fl & 1 ? 2 : 1, n = Math.min(left, Math.floor((parts[k].length - p) / w));
      if (!n) break;
      s += parts[k].toString(w === 2 ? 'utf16le' : 'latin1', p, p + n * w);
      p += n * w; left -= n;
    }
    skip(4 * runs + ext);
    out.push(s);
  }
  return out;
}

/** Fogli del file: [{name, rows}] con le celle come numero, stringa o null */
export function readXlsSheets(buf) {
  const w = workbookStream(buf), sheets = [], sst = [];
  const read = (p, f) => { while (p + 4 <= w.length) { const id = w.readUInt16LE(p), n = w.readUInt16LE(p + 2); if (f(id, w.subarray(p + 4, p + 4 + n)) === false) return; p += 4 + n; } };
  let inSst = false;
  read(0, (id, d) => {
    if (id === 0x2f) throw new Error('xls: file protetto da password');
    if (id === 0x85) { const n = d[6]; sheets.push({ pos: d.readUInt32LE(0), type: d[5], name: d.toString(d[7] & 1 ? 'utf16le' : 'latin1', 8, 8 + n * (d[7] & 1 ? 2 : 1)) }); }
    if (id === 0xfc) { sst.push(d); inSst = true; } else if (id === 0x3c && inSst) sst.push(d); else inSst = false;
    return id !== 0x0a;
  });
  const text = sst.length ? sharedStrings(sst) : [];
  return sheets.filter((s) => s.type === 0).map(({ pos, name }) => {
    const rows = [], put = (r, c, v) => { (rows[r] ||= [])[c] = v; };
    let depth = 0;
    read(pos, (id, d) => {
      if (id === 0x809) depth++;                                   // i grafici dentro il foglio aprono un blocco proprio
      else if (id === 0x0a) { if (--depth === 0) return false; }
      else if (depth !== 1) return true;
      else if (id === 0x203) put(d.readUInt16LE(0), d.readUInt16LE(2), d.readDoubleLE(6));
      else if (id === 0x27e) put(d.readUInt16LE(0), d.readUInt16LE(2), rk(d.readInt32LE(6)));
      else if (id === 0xbd) { const c = d.readUInt16LE(2); for (let i = 0; 4 + 6 * i + 6 <= d.length - 2; i++) put(d.readUInt16LE(0), c + i, rk(d.readInt32LE(4 + 6 * i + 2))); }
      else if (id === 0xfd) put(d.readUInt16LE(0), d.readUInt16LE(2), text[d.readUInt32LE(6)] ?? null);
      else if (id === 0x06 && d.readUInt16LE(12) !== 0xffff) put(d.readUInt16LE(0), d.readUInt16LE(2), d.readDoubleLE(6));
      return true;
    });
    return { name, rows: Array.from(rows, (r) => Array.from(r || [], (x) => (x === undefined ? null : x))) };
  });
}
