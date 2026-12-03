/*
 * local.js — comandi della versione locale (scripts/local.js): salvataggio dei livelli blu nei file di
 * configurazione e aggiornamento dei dati. Su GitHub Pages /api/local non esiste e l'app resta com'è.
 */
let probe = null;

/** true se l'app gira con il server locale (una sola richiesta, poi la risposta resta in memoria) */
export function isLocal() {
  if (!probe) {
    probe = fetch('api/local', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null)).then((j) => !!(j && j.local)).catch(() => false);
  }
  return probe;
}

async function post(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

/** Scrive i livelli blu: file 'thresholds' (settori e industrie) o 'indices'. → {changed: string[]} */
export const saveBlueLevels = (file, blue) => post(`api/config/${file}`, { blue });

export const startUpdate = (rapido = false) => post('api/update', { rapido });
export const updateStatus = () => fetch('api/update', { cache: 'no-store' }).then((r) => r.json());
