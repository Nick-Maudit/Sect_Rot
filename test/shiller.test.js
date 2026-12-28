import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readShiller, findLink } from '../scripts/fetch_shiller.js';
import { readXlsSheets } from '../scripts/lib/xls.js';
import { parseShiller, monthAt, rolling, study, byCape, calibration, capeSeries, STUDY_METHODS } from '../js/shiller.js';

const fx = (f) => fs.readFileSync(new URL(`./fixtures/${f}`, import.meta.url));
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) <= e, `${a} ≠ ${b}`);
const D = JSON.parse(fs.readFileSync(new URL('../data/shiller.json', import.meta.url)));

test('Excel di Shiller: .xls e .xlsx danno gli stessi dati, ottobre compreso', () => {
  const a = readShiller(fx('shiller_mini.xls')), b = readShiller(fx('shiller_mini.xlsx'));
  assert.deepEqual(a, b);
  assert.equal(a.m0, '2024-11'); assert.equal(a.p.length, 26); assert.equal(monthAt(a.m0, 23), '2026-10');
  near(a.p[23], 7726.6927); assert.equal(a.e[23], null); near(a.e[22], 295.5184); near(a.cape[25], 38.3314);
});

test('Excel: legge testi e risultati delle formule, rifiuta gli altri file', () => {
  const s = readXlsSheets(fx('shiller_mini.xls'));
  assert.deepEqual(s.map((x) => x.name), ['Disclaimer', 'Data']);
  const r = s[1].rows.find((x) => x[0] === 2026.12); near(r[5], 2026.62, 1e-9);
  assert.throws(() => readShiller(Buffer.from('non è un Excel')), /xls/);
});

test('tabella: colonna mancante e mesi saltati sono errori, un altro foglio è ignorato', () => {
  const H = ['Date', 'P', 'D', 'E', 'CPI', 'Fraction', 'Rate GS10', 'CAPE'], r = (t) => [t, 100, 2, 5, 200, 0, 4, 20];
  assert.equal(parseShiller([['altro']]), null);
  assert.throws(() => parseShiller([H.slice(0, 7), r(2000.01)]), /cape/);
  assert.throws(() => parseShiller([H, r(2000.01), r(2000.03)]), /consecutivi/);
  assert.equal(parseShiller([H, r(2000.12), r(2001.01)]).p.length, 2);
});

test('collegamento del sito', () => {
  assert.equal(findLink('<a href="https://x.com/a/ie_data.xls?ver=1&amp;b=2">'), 'https://x.com/a/ie_data.xls?ver=1&b=2');
  assert.equal(findLink('niente'), null);
});

test('medie mobili: solo finestre complete', () => assert.deepEqual(rolling([1, 2, null, 3, 5, 7], 2), [null, 1.5, null, null, 4, 6]));

test('verifica storica: cambiare il futuro non cambia le previsioni già fatte', () => {
  const cut = D.p.length - 60, up = (a, k) => a.map((x, i) => (i >= cut && x ? x * k : x));
  const X = { ...D, p: up(D.p, 3), e: up(D.e, 2), cape: up(D.cape, 2), cpi: up(D.cpi, 1.5), y10: up(D.y10, 2) };
  assert.deepEqual(study(X, { end: cut }), study(D, { end: cut }));
  assert.notDeepEqual(study(X).h['12M'], study(D).h['12M']);
});

test('verifica storica: con ritorno infinito i metodi coincidono con il multiplo fermo', () => {
  const m = study(D, { halfLife: Infinity }).h['12M'].methods;
  for (const k of ['mean', 'cape', 'gordon', 'mix']) { near(m[k].mae, m.flat.mae, 1e-12); near(m[k].r2, 0, 1e-9); }
});

test('verifica storica: valori sui dati veri', () => {
  const r = study(D), y = r.h['12M'];
  assert.equal(r.from, '1950-01'); assert.ok(y.n > 900);
  assert.deepEqual(Object.keys(y.methods), Object.keys(STUDY_METHODS));
  assert.ok(y.methods.flat.mae > 0.11 && y.methods.flat.mae < 0.13); assert.ok(y.methods.still.mae > y.methods.flat.mae);
  assert.ok(study(D, { halfLife: 2 }).h['12M'].methods.mix.mae > y.methods.mix.mae);
  assert.ok(y.flatErr.p10 < 0 && y.flatErr.p90 > 0);
  const c = calibration(D); assert.ok(c.growth > 0.05 && c.growth < 0.08); assert.ok(c.halfLife > 4);
  const b = byCape(D); assert.equal(b.length, 5); assert.ok(b[0].med10 > b[4].med10);
  assert.ok(capeSeries(D)[0].avg > 0);
});
