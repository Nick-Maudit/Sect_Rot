import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  relativeRanking, ratioSeries, ratioRegime, breadthJumps, dispersionSeries, corrDrop, chaikinMoneyFlow, adLine, etfFlows,
} from '../js/analytics.js';
import { readXlsxRows, parseNavHist, cellDate } from '../scripts/lib/xlsx.js';
import { computeHiLo, mergeHiLo } from '../scripts/fetch_breadth.js';

const geo = (n, g, start = 100) => Array.from({ length: n }, (_, i) => start * (1 + g) ** i);

test('classifica relativa: rendimento meno benchmark, posizioni e accelerazione', () => {
  const n = 140, bench = geo(n, 0);
  // A: forte da sempre; B: debole a 6 mesi ma forte nell'ultimo mese (accelera); C: forte a 6 mesi, crolla nell'ultimo mese (frena)
  const A = geo(n, 0.002);
  const B = geo(n, -0.003).map((v, i, arr) => (i > n - 22 ? arr[n - 22] * 1.012 ** (i - (n - 22)) : v));
  const C = geo(n, 0.006).map((v, i, arr) => (i > n - 22 ? arr[n - 22] * 0.99 ** (i - (n - 22)) : v));
  const r = relativeRanking({ A, B, C }, ['A', 'B', 'C'], bench, [21, 63, 126]);
  const by = Object.fromEntries(r.map((x) => [x.k, x]));
  assert.ok(Math.abs(by.A.ex[21] - (1.002 ** 21 - 1) * 100) < 1e-9);
  assert.equal(by.B.rank[21], 1);
  assert.equal(by.B.rank[126], 3);
  assert.equal(by.B.signal, 'acc');
  assert.equal(by.C.signal, 'dec');
  assert.equal(by.A.signal, null);
});

test('rapporto e regime del rapporto', () => {
  const up = ratioSeries(geo(300, 0.002), geo(300, 0));
  const g = ratioRegime(up);
  assert.equal(g.trend, 'up');
  assert.ok(g.vs200 > 0 && g.ch63 > 0 && g.rising);
  assert.equal(ratioRegime(ratioSeries(geo(300, -0.002), geo(300, 0))).trend, 'down');
  assert.equal(ratioRegime(up.slice(0, 100)), null);
  assert.deepEqual(ratioSeries([1, null, 3], [2, 2, 0]), [0.5, null, null]);
});

test('salti di breadth: risalita di 30 punti da sotto 40, contata una volta', () => {
  const b = [...Array(20).fill(25), 30, 40, 50, 60, 62, 64, 66, 68, 70, 70, 70];
  const { delta, jumps } = breadthJumps(b, { h: 10, min: 30, from: 40 });
  assert.deepEqual(jumps, [23]); // a t=22 50 − 25 = 25 non basta; a t=23 60 − 25 = 35
  assert.equal(delta[9], null);
  assert.equal(delta[25], 64 - 25);
});

test('dispersione e crollo della correlazione', () => {
  const n = 60;
  const closes = { a: geo(n, 0.01), b: geo(n, 0), c: geo(n, -0.01), d: geo(n, 0.005), e: geo(n, -0.005) };
  const d = dispersionSeries(closes, Object.keys(closes), 21);
  assert.equal(d.sd[20], null);
  assert.ok(Math.abs(d.spread[30] - ((1.01 ** 21 - 1) - (0.99 ** 21 - 1)) * 100) < 1e-9);
  // b segue a per 200 sedute, poi va per conto suo: la correlazione crolla
  let s = 1; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647 - 0.5;
  const ra = Array.from({ length: 260 }, () => rnd() * 0.02), rb = ra.map((x, i) => (i < 200 ? x : rnd() * 0.02));
  const px = (r) => r.reduce((acc, x) => (acc.push(acc[acc.length - 1] * (1 + x)), acc), [100]);
  const cd = corrDrop(px(ra), px(rb), { w: 40, span: 200, look: 63 });
  assert.ok(cd.peak > 0.95, `picco ${cd.peak}`);
  assert.ok(cd.drop < -0.5, `crollo ${cd.drop}`);
});

test('Chaikin Money Flow e linea A/D', () => {
  const n = 25, h = Array(n).fill(11), l = Array(n).fill(9), v = Array(n).fill(100);
  assert.equal(chaikinMoneyFlow(h, l, Array(n).fill(11), v, 20)[24], 1); // chiusure sui massimi
  assert.equal(chaikinMoneyFlow(h, l, Array(n).fill(9), v, 20)[24], -1);
  assert.equal(chaikinMoneyFlow(h, l, Array(n).fill(10), v, 20)[24], 0);
  assert.equal(chaikinMoneyFlow(h, l, Array(n).fill(11), v, 20)[18], null);
  assert.deepEqual(adLine([11, 11], [9, 9], [11, 9], [100, 50]), [100, 50]);
});

test('flussi degli ETF dalle quote in circolazione', () => {
  // 30 sedute lun-ven da lunedì 5 ottobre 2026: +1000 quote al giorno a NAV 10, l'ultima settimana +5000 al giorno
  const dates = [], so = [], nav = [];
  const d = new Date('2026-10-05T00:00:00Z'); let q = 1e6;
  while (dates.length < 60) {
    const wd = d.getUTCDay();
    if (wd > 0 && wd < 6) { dates.push(d.toISOString().slice(0, 10)); so.push(q); nav.push(10); q += dates.length > 55 ? 5000 : 1000; }
    d.setUTCDate(d.getUTCDate() + 1);
  }
  const f = etfFlows({ dates, so, nav });
  assert.equal(f.asOf, dates.at(-1));
  assert.equal(f.week, 5 * 5000 * 10 - (5000 - 1000) * 10); // il primo giorno della settimana viene dall'incremento del venerdì
  assert.equal(f.avg20, (4 * 10000 + 10 * 50000) / 11); // la prima settimana ha 4 flussi
  assert.ok(f.z > 3);
  assert.ok(f.f4pct > 0 && f.aum > 1e7);
});

test('file navhist di SSGA: date, NAV e quote in circolazione', () => {
  const rows = readXlsxRows(fs.readFileSync(new URL('./fixtures/ssga_navhist_xlk.xlsx', import.meta.url)));
  const h = parseNavHist(rows);
  assert.equal(h.dates.length, 30);
  assert.equal(h.dates[0], '2026-10-21');
  assert.equal(h.dates.at(-1), '2026-12-02');
  assert.equal(h.so.at(-1), 682061794);
  assert.ok(Math.abs(h.nav.at(-1) - 164.003612) < 1e-6);
  assert.equal(cellDate('02-Dec-2026'), '2026-12-02');
  assert.equal(cellDate('12/02/2026'), '2026-12-02');
  assert.equal(cellDate(46358), '2026-12-02');
  assert.throws(() => parseNavHist([['a', 'b']]), /intestazione/);
});

test('nuovi massimi e minimi a 52 settimane e unione con il file precedente', () => {
  const dates = Array.from({ length: 260 }, (_, i) => `d${String(i).padStart(3, '0')}`);
  const mk = (c) => ({ close: c, index: new Map(dates.map((d, i) => [d, i])), dates });
  const prices = { UP: mk(dates.map((_, i) => 100 + i)), DN: mk(dates.map((_, i) => 400 - i)), FL: mk(dates.map((_, i) => 100 + (i % 3))) };
  const members = [{ s: 'UP', sector: 'XLK' }, { s: 'DN', sector: 'XLE' }, { s: 'FL', sector: 'XLK' }];
  const c = computeHiLo(members, prices, [dates[250], dates[259]]);
  assert.equal(c[dates[250]].SPX.n, 0); // meno di 252 sedute di storia
  assert.deepEqual(c[dates[259]].XLK, { nh: 1, nl: 0, n: 2 });
  assert.deepEqual(c[dates[259]].XLE, { nh: 0, nl: 1, n: 1 });
  assert.deepEqual(c[dates[259]].SPX, { nh: 1, nl: 1, n: 3 });
  const m1 = mergeHiLo(null, { [dates[259]]: c[dates[259]] });
  const m2 = mergeHiLo(m1, { [dates[258]]: c[dates[259]] });
  assert.deepEqual(m2.dates, [dates[258], dates[259]]);
  assert.equal(m2.asOf, dates[259]);
  assert.deepEqual(m2.series.XLK.nh, [1, 1]);
});

test('put/call per finestre: storia incompleta, media totale e massimo', async () => {
  const { pcWindows } = await import('../js/analytics.js');
  const dates = Array.from({ length: 30 }, (_, i) => `2026-01-${String(i + 1).padStart(2, '0')}`);
  const vals = dates.map((_, i) => (i === 10 ? 3 : i === 5 ? null : 1 + (i % 2) * 0.5));
  const w = pcWindows(dates, vals);
  assert.equal(w.nAll, 29);
  assert.equal(w.win[21].n, 21);
  assert.equal(w.win[21].full, true);
  assert.equal(w.win[63].n, 29);
  assert.equal(w.win[63].full, false);
  assert.equal(w.max, 3);
  assert.equal(w.maxDate, '2026-01-11');
  assert.equal(w.last, 1.5);
  assert.ok(Math.abs(w.mAll - vals.filter((v) => v != null).reduce((a, b) => a + b, 0) / 29) < 1e-12);
  assert.equal(pcWindows(dates.slice(0, 3), [1, 2, 3]).pct, null); // percentile solo da 20 sedute
  assert.equal(pcWindows(['2026-01-01'], [null]), null);
});
