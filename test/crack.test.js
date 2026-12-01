// Crack spread 3-2-1 dei future (1.14.0, vista 0, solo riferimento): formula, allineamento delle date, chiusure mancanti,
// prezzo ≤ 0, percentile, massimo dei 12 mesi, 3 mesi, future mancante o fermo, controllo dei dati fermi. Valori calcolati
// a mano. Sulla 1.13.1 fallisce: scripts/lib/crack.js non esiste.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crack321, crackSeries, midPercentile, lag3m, buildCrack, emptyCrack } from '../scripts/lib/crack.js';
import { staleData, crackWarning } from '../scripts/check_fresh.js';
import { decodeDates, deltaDecode } from '../js/indexdata.js';

test('formula: 14 × (2 × RB + HO) − CL in $/barile', () => {
  assert.equal(crack321(2, 2.5, 70), 21); // 14 × 6,5 − 70
  assert.ok(Math.abs(crack321(2.0123, 2.4567, 60.5) - (14 * (4.0246 + 2.4567) - 60.5)) < 1e-9);
  assert.equal(crack321(1.5, 2, 80), -10); // 14 × 5 − 80: può essere negativo
});

test('allineamento: solo sedute con tutte e tre le chiusure, mancanti contate, prezzo ≤ 0 tolto', () => {
  const s = {
    RB: { dates: ['2020-04-16', '2020-04-17', '2020-04-20', '2020-04-21'], close: [1, 1, 1, 1.1] },
    HO: { dates: ['2020-04-16', '2020-04-20', '2020-04-21'], close: [1, 1, 1.2] },
    CL: { dates: ['2020-04-15', '2020-04-16', '2020-04-17', '2020-04-20', '2020-04-21'], close: [20, 20, 18, -37.63, 11] },
  };
  const c = crackSeries(s);
  assert.deepEqual(c.dates, ['2020-04-16', '2020-04-21']); // il 15/04 è prima della prima seduta comune
  assert.ok(Math.abs(c.values[0] - (14 * 3 - 20)) < 1e-9);
  assert.ok(Math.abs(c.values[1] - (14 * 3.4 - 11)) < 1e-9);
  assert.deepEqual(c.missing, { 'RB=F': 0, 'HO=F': 1, 'CL=F': 0 }); // il 17/04 manca solo HO=F
  assert.deepEqual(c.nonPositive, ['2020-04-20']);
  assert.deepEqual(c.legs.CL, [20, 11]);
  // chiusura null (non solo data assente) = mancante
  const c2 = crackSeries({ RB: { dates: ['2026-01-02', '2026-01-05'], close: [2, null] }, HO: { dates: ['2026-01-02', '2026-01-05'], close: [2, 2] }, CL: { dates: ['2026-01-02', '2026-01-05'], close: [70, 70] } });
  assert.deepEqual(c2.dates, ['2026-01-02']); assert.equal(c2.missing['RB=F'], 1);
});

test('percentile con il rango medio e partenza dei 3 mesi', () => {
  assert.equal(midPercentile([1, 2, 2, 3], 2), 50); // (1 + 2/2) / 4
  assert.equal(midPercentile([1, 2, 2, 3], 3), 87.5); // (3 + 1/2) / 4
  assert.equal(midPercentile([5], 5), 50);
  const d = ['2026-01-02', '2026-07-01', '2026-08-31', '2026-09-01', '2026-11-30'];
  assert.equal(lag3m(d, 4), 2); // 30/11 − 91 giorni = 31/08
  assert.equal(lag3m(['2026-08-01', '2026-11-30'], 1), 0); // 121 giorni: entro 91 + 31
  assert.equal(lag3m(['2026-07-01', '2026-11-30'], 1), -1); // 152 giorni: oltre 122, la variazione manca
});

// serie settimanale dal 02/06/2025 al 30/11/2026 (79 sedute) con HO = 1 e CL = 50: crack = 28 × RB + 14 − 50, quindi
// RB = (crack + 36) / 28 (positivo anche con un crack negativo)
function weekly(vals) {
  const dates = [];
  for (let i = 0; i < 79; i++) dates.push(new Date(Date.parse('2025-06-02') + i * 7 * 864e5).toISOString().slice(0, 10));
  return { RB: { dates, close: dates.map((d) => ((vals[d] ?? 20) + 36) / 28) }, HO: { dates, close: dates.map(() => 1) }, CL: { dates, close: dates.map(() => 50) } };
}

test('oggetto crack: ultimo, percentile, massimo dei 12 mesi, 3 mesi, serie dell\'ultimo anno', () => {
  const s = weekly({ '2025-06-02': 100, '2026-03-02': 60, '2026-08-31': 40, '2026-11-30': 30 });
  const c = buildCrack(s, { ref: '2026-12-01', maxAge: 4 });
  assert.equal(c.why, null);
  assert.equal(c.asOf, '2026-11-30'); assert.equal(c.last, 30); assert.equal(c.from, '2025-06-02'); assert.equal(c.sessions, 79);
  assert.equal(c.pct, 95.6); // 75 valori a 20 sotto, 1 uguale: 75,5 / 79
  assert.equal(c.max12, 60); assert.equal(c.max12Date, '2026-03-02'); // il 100 del 02/06/2025 è fuori dai 12 mesi
  assert.equal(c.distPct, -50);
  assert.deepEqual(c.chg3m, { from: '2026-08-31', value: 40, chg: -10, pct: -25 });
  assert.deepEqual(c.legs, { 'RB=F': 2.3571, 'HO=F': 1, 'CL=F': 50 }); // 66 / 28 a 4 decimali
  // serie: sedute dopo il 30/11/2025, valori in centesimi
  const d = decodeDates(c.series.d0, c.series.gaps), v = deltaDecode(c.series.cd, c.series.ps);
  assert.equal(d[0], '2025-12-01'); assert.equal(d.at(-1), '2026-11-30'); assert.equal(d.length, 53); assert.equal(v.length, 53);
  assert.equal(v[d.indexOf('2026-03-02')], 60); assert.equal(v.at(-1), 30);
  // il massimo dei 12 mesi è anche l'ultimo valore: distanza 0
  const t = buildCrack(weekly({ '2026-11-30': 70 }), { ref: '2026-11-30' });
  assert.equal(t.max12Date, '2026-11-30'); assert.equal(t.distPct, 0);
  // partenza dei 3 mesi negativa: variazione in $ sì, in % no
  const n = buildCrack(weekly({ '2026-08-31': -2, '2026-11-30': 6 }), { ref: '2026-11-30' });
  assert.deepEqual(n.chg3m, { from: '2026-08-31', value: -2, chg: 8, pct: null });
});

test('future mancante o fermo: campi a null e motivo, nessun valore riempito', () => {
  const s = weekly({});
  const nul = (c) => ['asOf', 'last', 'legs', 'from', 'sessions', 'pct', 'max12', 'max12Date', 'distPct', 'chg3m', 'series'].every((k) => c[k] === null);
  const a = buildCrack({ ...s, RB: null }, { ref: '2026-11-30' });
  assert.ok(nul(a)); assert.match(a.why, /RB=F non arrivato/);
  const b = buildCrack({ ...s, HO: { dates: [], close: [] }, CL: null }, { ref: '2026-11-30' });
  assert.ok(nul(b)); assert.match(b.why, /HO=F, CL=F non arrivati/);
  const old = buildCrack(s, { ref: '2026-12-05', maxAge: 4 }); // 5 giorni dopo il 30/11
  assert.ok(nul(old)); assert.match(old.why, /oltre 4 giorni/);
  assert.equal(buildCrack(s, { ref: '2026-12-04', maxAge: 4 }).asOf, '2026-11-30'); // 4 giorni: ancora valido
  const none = buildCrack({ RB: { dates: ['2026-01-02'], close: [2] }, HO: { dates: ['2026-01-05'], close: [2] }, CL: { dates: ['2026-01-02'], close: [70] } });
  assert.ok(nul(none)); assert.match(none.why, /nessuna seduta/);
  assert.deepEqual(Object.keys(emptyCrack('x')).sort(), Object.keys(buildCrack(s)).sort()); // stessi campi nei due casi
});

test('check_fresh: crack fermo o senza data è un avviso (crackWarning), mai un errore; assente non controllato', () => {
  const base = { breadth: { asOf: '2026-11-30' } };
  const m = [{ id: 'WTI', stats: { lastDate: '2026-11-30' } }];
  const ath = (crack) => ({ markets: m, ...(crack === undefined ? {} : { crack }) });
  const p = (crack) => staleData({ ...base, ath: ath(crack), athMaxAge: { WTI: 4 } }, '2026-12-01').filter((x) => /crack/.test(x));
  for (const c of [undefined, { asOf: '2026-11-27' }, { asOf: '2026-11-25' }, emptyCrack('RB=F non arrivato')]) assert.deepEqual(p(c), []);
  assert.equal(crackWarning(ath(undefined), '2026-11-30'), null);
  assert.equal(crackWarning(ath({ asOf: '2026-11-27' }), '2026-11-30'), null);
  assert.match(crackWarning(ath({ asOf: '2026-11-25' }), '2026-11-30'), /fermo al 2026-11-25 \(5 giorni\)/);
  assert.match(crackWarning(ath(emptyCrack('RB=F non arrivato')), '2026-11-30'), /crack spread.*senza dati \(RB=F non arrivato\)/);
});

test('controllo della 1.14.0: prezzo uguale a 0 tolto come i negativi; buco di oltre 35 giorni = crack vuoto, nessun errore', () => {
  const z = crackSeries({ RB: { dates: ['2026-01-02', '2026-01-05'], close: [2, 2] }, HO: { dates: ['2026-01-02', '2026-01-05'], close: [2, 2] }, CL: { dates: ['2026-01-02', '2026-01-05'], close: [0, 70] } });
  assert.deepEqual(z.nonPositive, ['2026-01-02']); assert.deepEqual(z.dates, ['2026-01-05']);
  // due sedute comuni a 60 giorni di distanza nell'ultimo anno: encodeDates non le può scrivere
  const leg = (v) => ({ dates: ['2026-09-01', '2026-10-31'], close: [v, v] });
  const c = buildCrack({ RB: leg(2.5), HO: leg(2.5), CL: leg(70) }, { ref: '2026-10-31' });
  assert.equal(c.asOf, null); assert.equal(c.series, null); assert.match(c.why, /non codificabile/);
});
