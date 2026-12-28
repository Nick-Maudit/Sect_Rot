import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  walkForwardLevel, stockFloorLevel, triggerOutcomes, clusterEpisodes, bootstrapMedianCI, summarize,
  realizedVol, lastPercentile, corrBeta, maxDrawdown, relVolume, upDownVolume, zLast, avgCorrSeries,
} from '../js/analytics.js';
import { breadthSeries, priceSeries, runMachine, SECTOR_KEYS } from '../js/signals.js';
import { backtest } from '../js/analysis-view.js';
import { summarizeChain, pickExpiry, parseCboeDaily } from '../scripts/lib/options.js';
import { upsert, sessionsAfter } from '../scripts/fetch_flows.js';

const read = (f) => JSON.parse(fs.readFileSync(new URL('../' + f, import.meta.url), 'utf-8'));

test('livello walk-forward: usa solo il passato e parte dopo minHistory sedute', () => {
  const b = Array.from({ length: 50 }, (_, i) => 50 - i); // breadth in calo: ogni giorno un nuovo minimo
  const L = walkForwardLevel(b, { q: 0, minHistory: 10 });
  assert.equal(L[8], null);
  assert.equal(L[9], 41); // minimo delle prime 10 sedute (50…41)
  assert.equal(L[49], 1);
  // un valore futuro non cambia il livello di oggi
  const b2 = b.slice(); b2[49] = -100;
  assert.deepEqual(walkForwardLevel(b2, { q: 0, minHistory: 10 }).slice(0, 49), L.slice(0, 49));
});

test('livello con il minimo di un titolo', () => {
  assert.deepEqual(stockFloorLevel(1, [21, 50, null]), [4.8, 2, 1]);
  assert.deepEqual(stockFloorLevel([null, 6], [20, 20]), [null, 6]);
});

test('runMachine accetta un livello per seduta e con un livello costante dà gli stessi eventi del numero', () => {
  const S = read('data/sectors.json'), B = read('data/breadth.json'), C = read('config/thresholds.json');
  const px = priceSeries(S.adjclose.XLF), br = breadthSeries(B, 'XLF', S.dates);
  const a = runMachine(px, br, C.blue.XLF, C.params), b = runMachine(px, br, S.dates.map(() => C.blue.XLF), C.params);
  assert.deepEqual(b.events.map((e) => [e.t, e.code]), a.events.map((e) => [e.t, e.code]));
  const none = runMachine(px, br, S.dates.map(() => null), C.params);
  assert.equal(none.events.length, 0);
});

test('episodi: segnali vicini contano una volta', () => {
  const it = [{ t: 100 }, { t: 110 }, { t: 400 }, { t: 160 }, { t: 170 }];
  assert.deepEqual(clusterEpisodes(it, 63), [0, 0, 2, 0, 1]);
});

test('esiti dei trigger, riepilogo e intervallo a blocchi', () => {
  const close = Array.from({ length: 200 }, (_, i) => 100 + i), bench = Array.from({ length: 200 }, () => 100);
  const o = triggerOutcomes([{ t: 0, code: 'trig' }, { t: 10, code: 'setup' }, { t: 190, code: 'trig' }], close, bench, 63);
  assert.equal(o.length, 2);
  assert.equal(Math.round(o[0].r * 1e9) / 1e9, 63); assert.equal(Math.round(o[0].x * 1e9) / 1e9, 63); assert.equal(o[1].r, null);
  const items = [1, 2, 3, 4, 5, 6].map((v, i) => ({ t: i * 100, r: v, x: v - 3 }));
  const s = summarize(items);
  assert.equal(s.episodes, 6); assert.equal(s.medX, 0.5); assert.equal(s.hitX, 50);
  const ci = bootstrapMedianCI(items, clusterEpisodes(items), 'x');
  assert.ok(ci[0] <= 0.5 && ci[1] >= 0.5);
  assert.deepEqual(bootstrapMedianCI(items, clusterEpisodes(items), 'x'), ci); // seme fisso
  assert.equal(bootstrapMedianCI(items.slice(0, 2), [0, 1], 'x'), null);
});

test('backtest sui dati del repository: tre regole, episodi meno dei trigger', () => {
  const S = read('data/sectors.json'), B = read('data/breadth.json'), C = read('config/thresholds.json');
  const PX = {}, BR = {};
  for (const s of [...SECTOR_KEYS, 'SPY']) PX[s] = priceSeries(S.adjclose[s]);
  for (const s of SECTOR_KEYS) BR[s] = breadthSeries(B, s, S.dates);
  for (const v of ['fixed', 'wf', 'wf1']) {
    const { items } = backtest(PX, BR, C, v, 63);
    const o = summarize(items);
    assert.ok(o.n > 20, v);
    assert.ok(o.episodes < o.n, v);
  }
});

test('volatilità, percentile, correlazione e beta, calo massimo', () => {
  // rendimenti alterni ±1%: volatilità annua ≈ 1% · √252
  const c = [100]; for (let i = 1; i < 300; i++) c.push(c[i - 1] * (i % 2 ? 1.01 : 1 / 1.01));
  const v = realizedVol(c, 21);
  assert.equal(v[20], null);
  assert.ok(Math.abs(v[299] - 0.995 * Math.sqrt(252) * Math.sqrt(21 / 20)) < 0.2);
  assert.equal(lastPercentile([1, 2, 3, 4, 10]), 100);
  assert.equal(lastPercentile([5, 6, 7, 1]), 0);
  const d = c.map((x) => x * x / 100); // rendimenti logaritmici doppi
  const cb = corrBeta(d, c, 63);
  assert.ok(Math.abs(cb.corr - 1) < 1e-9); assert.ok(Math.abs(cb.beta - 2) < 1e-9);
  assert.equal(Math.round(maxDrawdown([100, 120, 90, 110], 252)), -25);
  const a = avgCorrSeries({ A: c, B: d, C: c.map((x) => x * 3), D: d }, ['A', 'B', 'C', 'D'], 21, 50);
  assert.ok(a.v.every((x) => Math.abs(x - 1) < 1e-6));
});

test('volume relativo, rialzi contro ribassi, z-score', () => {
  const vol = Array.from({ length: 60 }, () => 100); vol[59] = 300;
  const rv = relVolume(vol, 50);
  assert.equal(rv[49], null); assert.equal(rv[50], 1); assert.equal(rv[59], 3);
  const close = [10, 11, 10, 11, 10, 11]; // 3 rialzi e 2 ribassi
  assert.equal(upDownVolume(close, [0, 2, 1, 2, 1, 2], 5), 3);
  assert.equal(zLast([1, 2, 3]), null);
  const z = zLast([...Array.from({ length: 40 }, (_, i) => (i % 2 ? 1 : -1)), 3]);
  assert.ok(Math.abs(z - 3) < 1e-9);
});

test('catena di opzioni: iv at-the-money e put/call', () => {
  const now = 1_700_000_000, e1 = now + 5 * 86400, e2 = now + 30 * 86400;
  assert.equal(pickExpiry([e2, e1], 20, now), e2);
  assert.equal(pickExpiry([e1], 20, now), e1);
  const r1 = { quote: { regularMarketPrice: 101 }, options: [{ expirationDate: e1, calls: [{ strike: 100, impliedVolatility: 0.2, volume: 10, openInterest: 100 }], puts: [{ strike: 100, impliedVolatility: 0.3, volume: 30, openInterest: 50 }] }] };
  const r2 = { quote: { regularMarketPrice: 101 }, options: [{ expirationDate: e2, calls: [{ strike: 90, impliedVolatility: 0.5, volume: 0, openInterest: 0 }, { strike: 102, impliedVolatility: 0.18, volume: 10, openInterest: 100 }, { strike: 101, impliedVolatility: 0.00001, volume: 0, openInterest: 0 }], puts: [{ strike: 100, impliedVolatility: 0.22, volume: 20, openInterest: 150 }] }] };
  const s = summarizeChain([r1, r2], e2, now);
  assert.equal(s.iv, 20); // (0,18 + 0,22)/2; lo strike 101 con iv assurda si scarta
  assert.equal(s.pcVol, 2.5); assert.equal(s.pcOI, 1);
  assert.equal(s.days, 30); assert.equal(s.spot, 101);
});

test('put/call di Cboe', () => {
  const j = { ratios: [{ name: 'TOTAL PUT/CALL RATIO', value: '0.81' }, { name: 'EQUITY PUT/CALL RATIO', value: '0.55' }, { name: 'INDEX PUT/CALL RATIO', value: '1.00' }, { name: 'EXCHANGE TRADED PRODUCTS PUT/CALL RATIO', value: '0.88' }, { name: 'OEX PUT/CALL RATIO', value: '0.00' }] };
  assert.deepEqual(parseCboeDaily(j), { total: 0.81, equity: 0.55, index: 1, etp: 0.88 });
  assert.deepEqual(parseCboeDaily({}), { total: null, equity: null, index: null, etp: null });
});

test('serie che crescono giorno per giorno e sedute da scaricare', () => {
  let t = upsert(null, ['a'], '2026-12-02', { a: 1 });
  t = upsert(t, ['a'], '2026-11-30', { a: 0 });
  t = upsert(t, ['a'], '2026-12-02', { a: 2 });
  assert.deepEqual(t, { dates: ['2026-11-30', '2026-12-02'], a: [0, 2] });
  assert.deepEqual(sessionsAfter('2026-11-25', '2026-12-02'), ['2026-11-27', '2026-11-30', '2026-12-01', '2026-12-02']); // 26/11 Thanksgiving
  assert.equal(sessionsAfter(null, '2026-12-02', 10).length, 10);
});
