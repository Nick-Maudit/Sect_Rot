import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  ASSETS, SECTORS, HORIZONS, DEFAULTS, reversion, gordonPE, impliedReturn, impliedGrowth, decompose, simulate, quantile, normCdf, shrunkBeta,
  buildInputs, marketState, epsRatios, peTargets, forecast, distribution, scenarioReturn, probBeat, bandCoverage, logEntry, scoreLog, refPE,
} from '../js/forecast.js';
import { ntmEPS, memberRow, aggregate } from '../scripts/fetch_forecast.js';

const config = JSON.parse(fs.readFileSync(new URL('../config/forecast.json', import.meta.url)));
const near = (a, b, e = 1e-9, m) => assert.ok(Math.abs(a - b) <= e, m || `${a} ≠ ${b}`);

// prezzi inventati (passeggiata casuale con seme fisso) che coprono la data della fotografia
function fake(n = 1600, end = '2026-12-24') {
  const dates = [], d = new Date(end + 'T12:00:00Z');
  while (dates.length < n) { if (d.getUTCDay() % 6) dates.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() - 1); }
  dates.reverse();
  let s = 5; const R = () => { s = (s * 16807) % 2147483647; return s / 2147483647 - 0.5; };
  const mk = [100]; for (let i = 1; i < n; i++) mk.push(mk[i - 1] * Math.exp(0.0003 + 0.035 * R()));
  const adjclose = { SPY: mk };
  for (const k of SECTORS) { const v = [50]; for (let i = 1; i < n; i++) v.push(v[i - 1] * Math.exp(Math.log(mk[i] / mk[i - 1]) + 0.02 * R())); adjclose[k] = v; }
  return { asOf: dates.at(-1), dates, adjclose };
}
const sectors = fake(), inp = buildInputs({ config, sectors });

test('Gordon: l\'esempio della ricerca, l\'inverso e la crescita implicita', () => {
  near(gordonPE({ k: 0.5, r: 0.085, gL: 0.055 }), 16.6667, 1e-3);
  near(gordonPE({ k: 0.5, r: 0.09, gL: 0.055 }), 14.2857, 1e-3);
  assert.equal(gordonPE({ k: 0.5, r: 0.05, gL: 0.05 }), null);
  const x = { k: 0.75, gL: 0.0417, gS: 0.084, H: 2.5 };
  near(gordonPE({ ...x, r: impliedReturn({ ...x, pe: 17.4 }) }), 17.4, 1e-9);
  near(gordonPE({ k: 0.7, r: 0.09, gL: impliedGrowth({ k: 0.7, pe: 15, r: 0.09 }) }), 15, 1e-9);
});

test('scomposizione di 426 × 17,4 → 458 × 19: le quote sommano a 1 e la logaritmica non dipende dall\'ordine', () => {
  const d = decompose(426, 17.4, 458, 19), rev = decompose(17.4, 426, 19, 458);
  for (const k of ['epsFirst', 'peFirst', 'log']) near(d[k].eps + d[k].pe, 1, 1e-12);
  near(d.log.pe, 0.548, 1e-3); near(d.epsFirst.pe, 0.568, 1e-3); near(d.peFirst.pe, 0.529, 1e-3);
  near(rev.log.eps, d.log.pe, 1e-12);
});

test('ritorno alla media: metà della distanza dopo il tempo di dimezzamento, niente se è infinito', () => {
  near(reversion(4, 4), 0.5); near(reversion(1, Infinity), 0); assert.ok(reversion(0.25, 4) < reversion(1, 4));
});

test('punto di partenza: il P/E segue il prezzo e gli utili attesi restano quelli della fotografia', () => {
  const a = inp.assets.SPX;
  near(a.price, 7430.93); near(a.eps, 7046.57 / 16.6, 1e-6); assert.ok(a.pe > 17.4 && a.pe < 17.6);
  const i = sectors.dates.indexOf('2026-12-10');
  near(inp.assets.XLK.pe, 15.1 * sectors.adjclose.XLK.at(-1) / sectors.adjclose.XLK[i], 1e-9);
  assert.equal(inp.warn.length, 0);
  const old = buildInputs({ config, sectors: fake(1600, '2026-12-02') });
  near(old.assets.XLK.pe, 15.1); assert.equal(old.warn.length, 1);
});

test('fonte: FactSet finché è recente, poi i titoli di Yahoo sulla stessa scala', () => {
  const live = { rates: { date: '2027-03-01', y10: 4.5, tips10: 2.4 }, assets: Object.fromEntries(ASSETS.map((s) => [s, { pe: 20, weight: 9, rev90: 1 }])), calib: Object.fromEntries(ASSETS.map((s) => [s, 0.9])) };
  assert.equal(buildInputs({ config, live, sectors }).use, 'factset');
  const y = buildInputs({ config, live, sectors: fake(1600, '2027-03-02') });
  assert.equal(y.use, 'yahoo'); near(y.assets.XLK.pe, 18); near(y.market.y10, 4.5);
});

test('multipli: a tassi e premio fermi il Gordon calibrato quasi non si muove, con tassi più alti scende', () => {
  const o = { ...DEFAULTS }, mk = marketState(inp, config, o), a = inp.assets.SPX;
  const p0 = peTargets(a, a, 1, mk, config, o).pe;
  near(p0.gordonMkt / a.pe, 1, 0.02); assert.equal(p0.rel, null); assert.equal(p0.flat, a.pe);
  const up = { ...o, dy: 100 }, p1 = peTargets(a, a, 1, marketState(inp, config, up), config, up).pe;
  assert.ok(p1.gordonMkt < p0.gordonMkt && p1.gordonFund < p0.gordonFund && p1.flat === p0.flat);
  near(refPE(a, 'mix'), Math.sqrt(19.1 * 16.5), 1e-9);
  const w10 = peTargets(a, a, 1, mk, config, { ...o, window: '10' }).pe.mean, w20 = peTargets(a, a, 1, mk, config, { ...o, window: '20' }).pe.mean;
  assert.ok(w10 > a.pe && w20 < a.pe);
});

test('utili: il consenso sta sopra quello corretto della quota di errore storico; margini assenti = null', () => {
  const e = epsRatios(inp.assets.SPX, 1, config);
  near(e.corr / e.cons, 1 - 0.059, 1e-12); assert.ok(e.marg < e.corr);
  assert.equal(epsRatios(inp.assets.XLF, 1, config).marg, null);
});

test('previsione: valore centrale = prodotto di utili e multiplo, dentro la matrice; la scomposizione torna', () => {
  for (const s of ASSETS) for (const h of Object.values(HORIZONS)) {
    const f = forecast(inp, config, s, h);
    near(Math.log(1 + f.ret), f.lnE + f.lnM, 1e-9); near(f.lnE, f.lnGrowth + f.lnAdj, 1e-12);
    near(f.price, f.epsLevel * f.peC, 1e-6); assert.ok(f.ret >= f.lo && f.ret <= f.hi, s);
  }
});

test('simulazione: media sul valore centrale, volatilità richiesta, coda sinistra', () => {
  const x = simulate({ sigma: 0.18, h: 1, pRec: 0.16, recEps: -0.22, recPe: -0.08, epsVol: 0.06, corr: -0.2, n: 40000 });
  near(x.draws.reduce((a, b) => a + b, 0) / x.draws.length, 1, 1e-9);
  const l = Array.from(x.draws, Math.log), m = l.reduce((a, b) => a + b, 0) / l.length, sd = Math.sqrt(l.reduce((a, b) => a + (b - m) ** 2, 0) / l.length);
  near(sd, 0.18, 0.005);
  assert.ok(m - quantile(l, 0.05) > quantile(l, 0.95) - m, 'la coda sinistra è più lunga');
  near(normCdf(0), 0.5, 1e-6); near(normCdf(1.6449), 0.95, 1e-4);
});

test('banda: contiene il centro, si allarga con l\'orizzonte; probabilità tra 0 e 1', () => {
  let w = 0; const fm = forecast(inp, config, 'SPX', 1);
  for (const h of [0.25, 0.5, 1]) { const f = forecast(inp, config, 'SPX', h), d = distribution(inp, config, f, 4000); assert.ok(d.p10 < f.ret && f.ret < d.p90); assert.ok(d.p90 - d.p10 > w); w = d.p90 - d.p10; }
  for (const s of SECTORS) { const p = probBeat(inp, config, forecast(inp, config, s, 1), fm); assert.ok(p > 0 && p < 1); }
});

test('scenari: probabilità a 100 e media vicina al valore centrale dell\'S&P 500', () => {
  const S = config.assumptions.scenarios;
  assert.equal(S.reduce((a, s) => a + s.p, 0), 100);
  const ev = S.reduce((a, s) => a + (s.p / 100) * scenarioReturn(inp, config, 'SPX', s).ret, 0);
  near(ev, forecast(inp, config, 'SPX', 1).ret, 0.02);
});

test('beta avvicinato a 1 e copertura della banda misurabile', () => {
  near(shrunkBeta(sectors.adjclose.SPY, sectors.adjclose.SPY, 0.5), 1, 1e-9);
  const c = bandCoverage(sectors.adjclose.SPY, 0.25, config);
  near(c.inside + c.below + c.above, 1, 1e-9);
});

test('registro: una riga si valuta solo quando l\'orizzonte è passato', () => {
  const e = logEntry(inp, config);
  assert.equal(Object.keys(e.f).length, 12); assert.equal(e.f.SPX['12M'].length, 3);
  assert.equal(scoreLog({ entries: [e] }, sectors, config).length, 0);
  const past = { ...e, date: sectors.dates.at(-70) }, sc = scoreLog({ entries: [past] }, sectors, config);
  assert.equal(sc.length, 12); assert.ok(sc.every((x) => x.k === '3M' && Number.isFinite(x.err)));
});

test('fotografia: medie e pesi plausibili, 23 obiettivi, errore medio degli analisti coerente con le quattro crisi', () => {
  near(SECTORS.reduce((s, k) => s + config.snapshot.assets[k].weight, 0), 100, 0.3);
  assert.equal(config.targets.list.length, 23);
  const E = config.analystError, c = Object.values(E.crises);
  near((c.reduce((a, b) => a + b, 0) + (E.years - c.length) * E.avgNoCrisis) / E.years, E.avg, 0.05);
});

const T = (e0, e1, a0, a1, cur = 'USD') => [
  { period: '0y', endDate: '2026-12-31', earningsEstimate: { avg: { raw: e0 }, earningsCurrency: cur }, epsTrend: { '90daysAgo': { raw: a0 } } },
  { period: '+1y', endDate: '2027-12-31', earningsEstimate: { avg: { raw: e1 }, earningsCurrency: cur }, epsTrend: { '90daysAgo': { raw: a1 } } }];

test('utili a 12 mesi dai due anni fiscali, in proporzione ai mesi', () => {
  near(ntmEPS(T(10, 20, 8, 16), Date.parse('2026-12-31')).now, 20);
  near(ntmEPS(T(10, 20, 8, 16), Date.parse('2026-07-01')).now, 20 - 10 * (183 / 365), 1e-9);
  assert.equal(ntmEPS([]), null);
});

test('aggregato: P/E come capitalizzazioni su utili, stime in altra valuta escluse, copertura minima', () => {
  const at = Date.parse('2026-12-31'), q = (p, c, t) => ({ price: { regularMarketPrice: { raw: p }, marketCap: { raw: c } }, earningsTrend: { trend: t } });
  const a = memberRow('A', 'XLK', q(100, 1000, T(5, 10, 4, 8)), at), b = memberRow('B', 'XLK', q(50, 500, T(1, -2, 1, -2)), at);
  near(a.earn, 100); near(b.earn, -20);
  assert.equal(memberRow('C', 'XLK', q(1, 1, T(1, 1, 1, 1, 'EUR')), at), null);
  const g = aggregate([a, b], { XLK: 2 });
  near(g.XLK.pe, 1500 / 80, 0.01); near(g.XLK.rev90, 33.3, 0.05);
  assert.deepEqual(aggregate([a], { XLK: 5 }), {});
});
