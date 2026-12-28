import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { damodaran, damodaranInputs, flowsValue, aqrReal, aqrGrowth, bondReturn, ols, prepare, asnessFit, yearlyTest, aqrHistory, today, TEST_METHODS } from '../js/valuation.js';

const rd = (f) => JSON.parse(fs.readFileSync(new URL(`../${f}`, import.meta.url)));
const C = rd('config/valuation.json'), S = rd('data/shiller.json'), D = C.damodaran, B = prepare(S);
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) <= e, `${a} ≠ ${b}`);

test('Damodaran: con i dati del suo foglio ridà i premi pubblicati e il valore dell\'indice', () => {
  near(100 * damodaran(D).erp, D.published.ttm, 0.01);
  near(100 * damodaran(D, D.index, { sustainable: true }).erp, D.published.sustainable, 0.01);
  near(damodaran(D).value(0.0425), 6858.54, 1);
});

test('Damodaran: anche la storia, con un anno intero (fine 2019: 150,5 di flussi, crescita 3,96%, decennale 1,92%, indice 3230,78)', () => {
  const r = damodaran({ earnings: 150.5, growth: 3.96, payout: 100, y10: 1.92, stub: 1, roe10: 20 }, 3230.78);
  near(100 * r.erp, 5.2, 0.02);
});

test('Damodaran: prezzo e valore sono inversi, più crescita o prezzo più basso danno un premio più alto', () => {
  const r = damodaran(D, 7000, { y10: 5 }); near(flowsValue(r.r, damodaranInputs(D, { y10: 5 })), 7000, 1e-4);
  assert.ok(damodaran(D, 6000).erp > damodaran(D, 7000).erp); assert.ok(damodaran(D, 7000, { growth: 7 }).erp < damodaran(D, 7000).erp);
});

test('AQR: le stime pubblicate a fine 2025 e la crescita storica', () => {
  const x = aqrReal({ cape: 39.6, dy: 0.012, g: 0.018, gPay: 0.035 });
  near(100 * x.earnings, C.aqr.published.earnings, 0.06); near(100 * x.payout, C.aqr.published.payout, 0.01); near(100 * x.real, C.aqr.published.real, 0.1);
  near(aqrGrowth(1950), 0.015); near(aqrGrowth(2026), 0.018);
});

test('rendimento obbligazionario: cedola se il tasso è fermo, perdita se sale', () => {
  near(bondReturn(0.05, 0.05), 0.05 / 12, 1e-12); assert.ok(bondReturn(0.05, 0.06) < -0.06);
});

test('minimi quadrati: ritrova una retta esatta', () => {
  const q = ols(2); for (const x of [1, 2, 3, 7]) q.add([1, x], 2 + 3 * x);
  const f = q.solve(); near(f.coef[0], 2, 1e-9); near(f.coef[1], 3, 1e-9); near(f.r2, 1, 1e-9);
});

test('Asness 2003: la regressione 1926-2001 ritrova segni e misure del testo; dopo la relazione si rompe', () => {
  const f = asnessFit(B, C.asness.from, C.asness.to), p = C.asness.paper;
  near(f.coef[1], p.b, 0.2); near(f.coef[2], p.c, 0.1); near(f.coef[3], p.d, 0.15); near(100 * f.r2, p.r2, 8);
  assert.equal(f.n, 912); assert.ok(asnessFit(B, '2002-01', '2026-12').r2 < 0.3);
});

test('prova storica: nessuna previsione usa dati futuri', () => {
  const cut = S.p.length - 72, up = (a, k) => a.map((x, i) => (i >= cut && x ? x * k : x));
  const X = prepare({ ...S, p: up(S.p, 2), e: up(S.e, 2), d: up(S.d, 3), cape: up(S.cape, 2), y10: up(S.y10, 2), cpi: up(S.cpi, 1.3) });
  const last = +S.m0.slice(0, 4) + Math.floor(cut / 12) - 1, old = (b) => yearlyTest(b, D, 1).points.filter((p) => p.year < last - 1);
  assert.ok(old(B).length > 50); assert.deepEqual(old(X), old(B));
});

test('prova storica: anni e metodi completi, errori plausibili', () => {
  for (const [h, n] of [[1, 60], [10, 50]]) {
    const r = yearlyTest(B, D, h); assert.ok(r.n >= n); assert.deepEqual(Object.keys(r.methods), Object.keys(TEST_METHODS));
    for (const v of Object.values(r.methods)) assert.ok(v.mae > 0.01 && v.mae < 0.2);
    near(r.methods.hist.r2, 0);
  }
  assert.equal(aqrHistory(B).at(-1).real, null);
});

test('oggi: valori finiti e coerenti con prezzo e tassi', () => {
  const t = today({ config: C, S, B, price: 7430.93, y10: 5.04, tips10: 2.87 });
  near(t.be, 0.0217, 1e-9); near(t.ttm.r - t.ttm.erp, 0.0504, 1e-9); assert.ok(t.sus.erp > t.ttm.erp);
  assert.ok(t.aqr.real > 0.03 && t.aqr.real < 0.05); assert.ok(t.asness.cape < t.cape);
});
