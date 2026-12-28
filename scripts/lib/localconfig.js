/*
 * localconfig.js — scrittura dei livelli blu nei file di configurazione per la versione locale (scripts/local.js).
 *
 * I file si modificano in modo mirato, sostituendo solo i numeri dei livelli: commenti, ordine delle chiavi e
 * impaginazione restano quelli scritti a mano. Livelli ammessi: interi da 0 a 60, come nell'app.
 *  - config/thresholds.json: blocco "blue": { "XLK": 6, … } (settori e industrie)
 *  - config/indices.json: campo "blue" della riga di ogni indice
 */

export const validLevel = (v) => Number.isInteger(v) && v >= 0 && v <= 60;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Nuovo testo di config/thresholds.json con i livelli `blue` ({chiave: livello}).
 * @returns {{text: string, changed: string[]}} changed = chiavi con un livello diverso da prima
 * @throws se una chiave non è nel file o un livello non è valido
 */
export function setThresholdsBlue(text, blue) {
  const cfg = JSON.parse(text);
  const m = /"blue"\s*:\s*\{[^}]*\}/.exec(text);
  if (!m || !cfg.blue) throw new Error('config/thresholds.json: blocco "blue" non trovato');
  let block = m[0];
  const changed = [];
  for (const [k, v] of Object.entries(blue || {})) {
    if (!(k in cfg.blue)) throw new Error(`livello blu: chiave sconosciuta ${k}`);
    if (!validLevel(v)) throw new Error(`livello blu di ${k} non valido: ${v}`);
    if (cfg.blue[k] === v) continue;
    const re = new RegExp(`("${esc(k)}"\\s*:\\s*)-?\\d+(?:\\.\\d+)?`);
    if (!re.test(block)) throw new Error(`livello blu di ${k} non trovato nel testo`);
    block = block.replace(re, `$1${v}`);
    changed.push(k);
  }
  const out = text.slice(0, m.index) + block + text.slice(m.index + m[0].length);
  check(out, (c) => Object.entries(blue || {}).every(([k, v]) => c.blue[k] === v));
  return { text: out, changed };
}

/**
 * Nuovo testo di config/indices.json con i livelli `blue` degli indici ({chiave: livello}).
 * @returns {{text: string, changed: string[]}}
 */
export function setIndicesBlue(text, blue) {
  const cfg = JSON.parse(text);
  if (!cfg.indices) throw new Error('config/indices.json: campo "indices" non trovato');
  let out = text;
  const changed = [];
  for (const [k, v] of Object.entries(blue || {})) {
    if (!cfg.indices[k]) throw new Error(`livello blu: indice sconosciuto ${k}`);
    if (!validLevel(v)) throw new Error(`livello blu di ${k} non valido: ${v}`);
    if (cfg.indices[k].blue === v) continue;
    // la riga dell'indice comincia con "K": { ; il primo "blue": dopo è il suo (ogni indice ha il proprio oggetto)
    const start = new RegExp(`"${esc(k)}"\\s*:\\s*\\{`).exec(out);
    if (!start) throw new Error(`indice ${k} non trovato nel testo`);
    const from = start.index + start[0].length;
    const re = /("blue"\s*:\s*)-?\d+(?:\.\d+)?/;
    const rest = out.slice(from);
    const hit = re.exec(rest);
    const close = rest.indexOf('}');
    if (!hit || (close >= 0 && hit.index > close)) throw new Error(`livello blu di ${k} non trovato nel testo`);
    out = out.slice(0, from) + rest.replace(re, `$1${v}`);
    changed.push(k);
  }
  check(out, (c) => Object.entries(blue || {}).every(([k, v]) => c.indices[k].blue === v));
  return { text: out, changed };
}

// Il testo nuovo deve essere JSON valido e avere davvero i livelli chiesti
function check(text, ok) {
  let c;
  try { c = JSON.parse(text); } catch (e) { throw new Error(`il file modificato non è JSON valido: ${e.message}`); }
  if (!ok(c)) throw new Error('il file modificato non ha i livelli chiesti');
}
