import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { setThresholdsBlue, setIndicesBlue } from '../scripts/lib/localconfig.js';
import { parseArgs, createServer, STEPS } from '../scripts/local.js';

const TH = fs.readFileSync(new URL('../config/thresholds.json', import.meta.url), 'utf-8');
const IX = fs.readFileSync(new URL('../config/indices.json', import.meta.url), 'utf-8');

test('livelli blu dei settori: cambia solo i numeri chiesti, il resto del file resta uguale', () => {
  const { text, changed } = setThresholdsBlue(TH, { XLK: 7, XLE: 1, SOXX: 4 });
  assert.deepEqual(changed, ['XLK', 'SOXX']); // XLE era già 1
  const a = JSON.parse(TH), b = JSON.parse(text);
  assert.equal(b.blue.XLK, 7); assert.equal(b.blue.SOXX, 4);
  assert.deepEqual({ ...b, blue: null }, { ...a, blue: null });
  assert.deepEqual({ ...b.blue, XLK: 6, SOXX: 3 }, a.blue);
  // stessa impaginazione: una sola riga diversa per ogni riga toccata
  const la = TH.split('\n'), lb = text.split('\n');
  assert.equal(la.length, lb.length);
  assert.equal(la.filter((l, i) => l !== lb[i]).length, 2);
});

test('livelli blu dei settori: chiavi sconosciute e valori fuori scala si rifiutano', () => {
  assert.throws(() => setThresholdsBlue(TH, { XYZ: 5 }), /sconosciuta/);
  assert.throws(() => setThresholdsBlue(TH, { XLK: 61 }), /non valido/);
  assert.throws(() => setThresholdsBlue(TH, { XLK: 5.5 }), /non valido/);
  assert.throws(() => setThresholdsBlue(TH, { XLK: '5' }), /non valido/);
  assert.equal(setThresholdsBlue(TH, {}).text, TH);
});

test('livelli blu degli indici: tocca solo il campo blue della riga dell\'indice', () => {
  const { text, changed } = setIndicesBlue(IX, { NDX: 20, CAC: 4, FTSEMIB: 5 });
  assert.deepEqual(changed, ['NDX', 'FTSEMIB']);
  const a = JSON.parse(IX), b = JSON.parse(text);
  assert.equal(b.indices.NDX.blue, 20); assert.equal(b.indices.FTSEMIB.blue, 5);
  for (const k of Object.keys(a.indices)) {
    const { blue: x, ...ra } = a.indices[k], { blue: y, ...rb } = b.indices[k];
    assert.deepEqual(rb, ra);
    if (!['NDX', 'FTSEMIB'].includes(k)) assert.equal(y, x);
  }
  assert.equal(text.split('\n').filter((l, i) => l !== IX.split('\n')[i]).length, 2);
  assert.throws(() => setIndicesBlue(IX, { NOPE: 5 }), /sconosciuto/);
  assert.throws(() => setIndicesBlue(IX, { NDX: -1 }), /non valido/);
});

test('opzioni del lanciatore', () => {
  assert.deepEqual(parseArgs([]), { update: 'auto', rapido: false, browser: true, serve: true, port: 8080 });
  assert.equal(parseArgs(['--aggiorna']).update, 'always');
  assert.equal(parseArgs(['--no-dati']).update, 'never');
  assert.deepEqual(parseArgs(['--solo-dati']), { update: 'always', rapido: false, browser: false, serve: false, port: 8080 });
  assert.equal(parseArgs(['--porta', '9000']).port, 9000);
  assert.throws(() => parseArgs(['--boh']), /sconosciuta/);
  assert.throws(() => parseArgs(['--porta', 'x']), /porta/);
  // ogni passo punta a uno script che esiste
  for (const s of STEPS) assert.ok(fs.existsSync(new URL('../' + s.script, import.meta.url)), s.script);
});

test('server locale: file dell\'app, api/local, niente .git né file fuori dal progetto, niente POST da altri siti', async () => {
  const srv = createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    let r = await fetch(base + '/');
    assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /text\/html/);
    r = await fetch(base + '/js/local.js');
    assert.match(r.headers.get('content-type'), /javascript/);
    r = await fetch(base + '/api/local');
    assert.equal((await r.json()).local, true);
    assert.equal((await fetch(base + '/.git/config')).status, 404);
    assert.notEqual((await fetch(base + '/%2e%2e/%2e%2e/etc/passwd')).status, 200);
    r = await fetch(base + '/api/config/thresholds', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: '{"blue":{"XLK":6}}' });
    assert.equal(r.status, 403);
    r = await fetch(base + '/api/config/thresholds', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{"blue":{"XLK":6}}' });
    assert.equal(r.status, 403);
    // stesso livello di oggi: risposta ok e file invariato
    r = await fetch(base + '/api/config/thresholds', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ blue: { XLK: JSON.parse(TH).blue.XLK } }) });
    assert.deepEqual(await r.json(), { ok: true, file: 'config/thresholds.json', changed: [] });
    r = await fetch(base + '/api/config/indices', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"blue":{"NDX":99}}' });
    assert.equal(r.status, 400);
    assert.equal(fs.readFileSync(new URL('../config/thresholds.json', import.meta.url), 'utf-8'), TH);
  } finally { srv.close(); }
});
