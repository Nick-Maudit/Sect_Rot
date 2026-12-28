#!/usr/bin/env node
/*
 * local.js — versione locale di Sector Monitor: aggiorna i dati sul tuo PC e apre l'app nel browser,
 * senza GitHub Actions né GitHub Pages. Solo Node 20+ (nessuna dipendenza da installare).
 *
 *   node scripts/local.js              aggiorna i dati se manca l'ultima seduta, poi apre l'app
 *   node scripts/local.js --aggiorna   aggiorna comunque i dati
 *   node scripts/local.js --no-dati    non scarica nulla, apre l'app con i dati che ci sono
 *   node scripts/local.js --rapido     salta la breadth degli indici (circa 4.600 titoli, la parte più lenta)
 *   node scripts/local.js --solo-dati  aggiorna i dati ed esce (per l'Utilità di pianificazione o cron)
 *   node scripts/local.js --porta 8080 --no-browser
 *
 * Il server ascolta solo su 127.0.0.1 (nessun altro computer lo raggiunge) e, oltre ai file dell'app, risponde a:
 *   GET  /api/local                      → {local: true, …}: l'app mostra i comandi della versione locale
 *   POST /api/config/thresholds {blue}   → scrive i livelli blu di settori e industrie in config/thresholds.json
 *   POST /api/config/indices {blue}      → scrive i livelli blu degli indici in config/indices.json
 *   POST /api/update {rapido?}           → avvia l'aggiornamento dei dati in sottofondo
 *   GET  /api/update                     → stato dell'aggiornamento (passi ed esito)
 * Gli alert si registrano in data/alerts.json come nella Action; Telegram parte solo se imposti le variabili
 * d'ambiente TELEGRAM_BOT_TOKEN e TELEGRAM_CHAT_ID.
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expectedSession } from '../js/calendar.js';
import { setThresholdsBlue, setIndicesBlue } from './lib/localconfig.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Passi dell'aggiornamento, nello stesso ordine della Action (.github/workflows/update-data.yml)
export const STEPS = [
  { id: 'prices', name: 'Prezzi (rotazione)', script: 'scripts/fetch_data.js' },
  { id: 'emerging', name: 'Cambi ed emergenti', script: 'scripts/fetch_emerging.js' },
  { id: 'vix', name: 'VIX', script: 'scripts/fetch_vix.js' },
  { id: 'ath', name: 'Massimi dei 3 anni', script: 'scripts/fetch_ath.js' },
  { id: 'flows', name: 'Flussi e derivati (volumi, put/call, opzioni)', script: 'scripts/fetch_flows.js' },
  { id: 'breadth', name: 'Breadth dei settori S&P 500', script: 'scripts/fetch_breadth.js' },
  { id: 'forecast', name: 'Previsioni (tassi e utili attesi)', script: 'scripts/fetch_forecast.js' },
  { id: 'shiller', name: 'Storia S&P 500 dal 1871 (Shiller)', script: 'scripts/fetch_shiller.js' },
  { id: 'industries', name: 'Industrie (SOXX)', script: 'scripts/fetch_industries.js' },
  { id: 'indices', name: 'Breadth degli indici', script: 'scripts/fetch_indices.js', slow: true },
  { id: 'alerts', name: 'Registro degli alert', script: 'scripts/send_alerts.js', after: 'breadth' },
];

export function parseArgs(argv) {
  const o = { update: 'auto', rapido: false, browser: true, serve: true, port: 8080 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--aggiorna') o.update = 'always';
    else if (a === '--no-dati') o.update = 'never';
    else if (a === '--rapido') o.rapido = true;
    else if (a === '--no-browser') o.browser = false;
    else if (a === '--solo-dati') { o.serve = false; o.browser = false; if (o.update === 'auto') o.update = 'always'; }
    else if (a === '--porta' || a === '--port') o.port = Number(argv[++i]);
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`opzione sconosciuta: ${a}`);
  }
  if (!Number.isInteger(o.port) || o.port < 1 || o.port > 65535) throw new Error('porta non valida');
  return o;
}

const readJSON = (f) => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf-8')); } catch { return null; } };

/** I dati hanno già l'ultima seduta USA chiusa? (prezzi e breadth, come il controllo della Action) */
export function dataFresh(expected = expectedSession()) {
  const p = (readJSON('data/prices.json') || {}).asOf, b = (readJSON('data/breadth.json') || {}).asOf;
  return { fresh: !!p && !!b && p >= expected && b >= expected, expected, prices: p || null, breadth: b || null };
}

// ---------- aggiornamento dei dati ----------
const job = { running: false, steps: [], startedAt: null, finishedAt: null, log: [] };
const MAX_LOG = 400;
function logLine(s) {
  for (const line of String(s).split(/\r?\n/)) if (line.trim()) { job.log.push(line); if (job.log.length > MAX_LOG) job.log.shift(); }
}

function runStep(step, echo) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, step.script)], { cwd: ROOT, env: process.env });
    const out = (d) => { logLine(d); if (echo) process.stdout.write(`   ${String(d).replace(/\n(?=.)/g, '\n   ')}`); };
    child.stdout.on('data', out);
    child.stderr.on('data', out);
    child.on('error', (e) => { logLine(e.message); resolve(1); });
    child.on('close', (code) => resolve(code ?? 1));
  });
}

/** Esegue i passi uno dopo l'altro; un passo fallito non ferma gli altri (come continue-on-error nella Action). */
export async function runUpdate({ rapido = false, echo = false } = {}) {
  if (job.running) return job;
  job.running = true; job.startedAt = new Date().toISOString(); job.finishedAt = null; job.log = [];
  job.steps = STEPS.map((s) => ({ id: s.id, name: s.name, status: rapido && s.slow ? 'skipped' : 'pending' }));
  try {
    for (const s of STEPS) {
      const st = job.steps.find((x) => x.id === s.id);
      if (st.status === 'skipped') { if (echo) console.log(`-  ${s.name}: saltato (--rapido)`); continue; }
      if (s.after && job.steps.find((x) => x.id === s.after).status !== 'ok') {
        st.status = 'skipped';
        if (echo) console.log(`-  ${s.name}: saltato (serve la breadth aggiornata)`);
        continue;
      }
      st.status = 'running';
      if (echo) console.log(`>  ${s.name}…`);
      const t0 = Date.now();
      const code = await runStep(s, echo);
      st.status = code === 0 ? 'ok' : 'error';
      st.seconds = Math.round((Date.now() - t0) / 1000);
      if (echo) console.log(`${code === 0 ? '✓' : '✗'}  ${s.name} (${st.seconds} s)`);
    }
  } finally {
    job.running = false; job.finishedAt = new Date().toISOString();
  }
  return job;
}

// ---------- server ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.gz': 'application/gzip', '.csv': 'text/csv; charset=utf-8',
};

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('richiesta troppo grande')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

// Le modifiche arrivano solo dall'app aperta su questo server: niente richieste da altri siti (Origin diverso)
function sameOrigin(req) {
  const o = req.headers.origin;
  return !o || o === `http://${req.headers.host}`;
}

function writeConfig(file, fn, blue) {
  const f = path.join(ROOT, file);
  const { text, changed } = fn(fs.readFileSync(f, 'utf-8'), blue);
  if (changed.length) {
    const tmp = f + '.tmp';
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, f);
  }
  return changed;
}

export function createServer({ rapido = false } = {}) {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const p = decodeURIComponent(url.pathname);
      if (p.startsWith('/api/')) {
        if (req.method === 'POST' && (!sameOrigin(req) || !/^application\/json/.test(req.headers['content-type'] || ''))) return send(res, 403, { error: 'richiesta non ammessa' });
        if (p === '/api/local' && req.method === 'GET') return send(res, 200, { local: true, ...dataFresh(), updating: job.running });
        if (p === '/api/update' && req.method === 'GET') return send(res, 200, { ...job, ...dataFresh() });
        if (p === '/api/update' && req.method === 'POST') {
          const body = JSON.parse((await readBody(req)) || '{}');
          if (!job.running) runUpdate({ rapido: body.rapido ?? rapido, echo: true }).catch((e) => logLine(e.message));
          return send(res, 202, { started: true });
        }
        const files = { '/api/config/thresholds': ['config/thresholds.json', setThresholdsBlue], '/api/config/indices': ['config/indices.json', setIndicesBlue] };
        if (files[p] && req.method === 'POST') {
          const body = JSON.parse(await readBody(req));
          try {
            const changed = writeConfig(files[p][0], files[p][1], body && body.blue);
            if (changed.length) console.log(`Livelli blu salvati in ${files[p][0]}: ${changed.map((k) => `${k} ${body.blue[k]}%`).join(', ')}`);
            return send(res, 200, { ok: true, file: files[p][0], changed });
          } catch (e) { return send(res, 400, { error: e.message }); }
        }
        return send(res, 404, { error: 'non trovato' });
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'metodo non ammesso' });
      // file statici, solo dentro la cartella del progetto e fuori da .git
      let f = path.normalize(path.join(ROOT, p));
      if (f !== ROOT && !f.startsWith(ROOT + path.sep)) return send(res, 403, 'vietato', 'text/plain');
      if (path.relative(ROOT, f).split(path.sep)[0] === '.git') return send(res, 404, 'non trovato', 'text/plain');
      if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
      if (!fs.existsSync(f)) return send(res, 404, 'non trovato', 'text/plain');
      res.writeHead(200, { 'Content-Type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(f).pipe(res);
    } catch (e) {
      send(res, 500, { error: e.message });
    }
  });
}

function openBrowser(url) {
  const cmd = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true }).unref(); } catch { /* il link resta nel terminale */ }
}

function listen(server, port, tries = 10) {
  return new Promise((resolve, reject) => {
    const attempt = (p, left) => {
      server.once('error', (e) => { if (e.code === 'EADDRINUSE' && left > 0) attempt(p + 1, left - 1); else reject(e); });
      server.listen(p, '127.0.0.1', () => resolve(p));
    };
    attempt(port, tries);
  });
}

const HELP = fs.readFileSync(fileURLToPath(import.meta.url), 'utf-8').split('*/')[0].replace(/^#!.*\n\/\*\n?/, '').replace(/^ \* ?/gm, '');

async function main() {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message); console.log(HELP); process.exit(2); }
  if (o.help) { console.log(HELP); return; }
  const [major] = process.versions.node.split('.').map(Number);
  if (major < 20) { console.error(`Serve Node 20 o più recente (hai ${process.versions.node}): https://nodejs.org`); process.exit(1); }

  const f = dataFresh();
  const doUpdate = o.update === 'always' || (o.update === 'auto' && !f.fresh);
  console.log(`Sector Monitor locale · seduta attesa ${f.expected} · prezzi al ${f.prices || '—'} · breadth al ${f.breadth || '—'}`);
  if (doUpdate) {
    console.log(`Aggiorno i dati${o.rapido ? ' (rapido: senza la breadth degli indici)' : ''}: qualche minuto…`);
    const j = await runUpdate({ rapido: o.rapido, echo: true });
    const bad = j.steps.filter((s) => s.status === 'error');
    console.log(bad.length ? `Aggiornamento incompleto: ${bad.map((s) => s.name).join(', ')} (restano i dati di prima per quei file).` : 'Dati aggiornati.');
    if (!o.serve) process.exit(bad.length ? 1 : 0);
  } else if (o.update === 'auto') console.log('Dati già all\'ultima seduta: niente da scaricare (usa --aggiorna per forzare).');
  if (!o.serve) return;

  const port = await listen(createServer({ rapido: o.rapido }), o.port);
  const url = `http://localhost:${port}/`;
  console.log(`\nApp aperta su ${url}  (Ctrl+C per chiudere)`);
  if (o.browser) openBrowser(url);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
