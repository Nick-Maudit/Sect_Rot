import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onlyStamp } from '../scripts/keep_unchanged.js';
import { staleData, memberWarnings, crackWarning } from '../scripts/check_fresh.js';
import { retryFrom } from '../scripts/send_alerts.js';

test('commit dei dati: un file che cambia solo per l\'ora di generazione non si pubblica', () => {
  assert.equal(onlyStamp('{"generated":"a","asOf":"2026-10-16","x":[1,2]}', '{"generated":"b","asOf":"2026-10-16","x":[1,2]}'), true);
  assert.equal(onlyStamp('{"generated":"a","x":[1,2]}', '{"generated":"b","x":[1,3]}'), false);
  assert.equal(onlyStamp('{"x":1}', 'non json'), false);
});

test('dati fermi: ogni fonte con il suo limite, i ponti festivi passano', () => {
  const ok = {
    breadth: { asOf: '2026-11-27' }, sectors: { asOf: '2026-11-27' }, members: { asOf: '2026-11-30' },
    history: { changesAsOf: '2026-11-27' }, sectorMembers: { asOf: '2026-11-27', weightsAsOf: '2026-11-26' },
    indices: { asOf: '2026-11-27' }, indexMembers: { DAX: { asOf: '2026-11-30' } },
  };
  assert.deepEqual(staleData(ok, '2026-12-01'), []); // venerdì dopo Thanksgiving letto il martedì
  const stale = { ...ok, history: { changesAsOf: '2026-11-10' }, indexMembers: { DAX: { asOf: '2026-10-01' } } };
  const p = staleData(stale, '2026-12-01');
  assert.equal(p.length, 2);
  assert.match(p[0], /Wikipedia.*2026-11-10/);
  assert.match(p[1], /DAX/);
  assert.equal(staleData({ ...ok, history: {} }, '2026-12-01').length, 0); // campo non ancora scritto
  // lista dei membri ferma da 19 giorni (STOXX 600 dal 12/11/2026): avviso, non errore; oltre 45 giorni errore
  assert.deepEqual(staleData({ ...ok, indexMembers: { SXXP: { asOf: '2026-11-12' } } }, '2026-12-01'), []);
  assert.deepEqual(memberWarnings({ SXXP: { asOf: '2026-11-12' }, DAX: { asOf: '2026-11-30' } }, '2026-12-01'), ['index_members/SXXP.json: lista ferma al 2026-11-12 (19 giorni; errore oltre 45)']);
  assert.deepEqual(memberWarnings({ SXXP: { asOf: '2026-10-01' } }, '2026-12-01'), []); // oltre 45: è già un errore
  assert.deepEqual(staleData({ breadth: { asOf: '2026-11-20' } }, '2026-12-01'), ['breadth.json: fermo al 2026-11-20 (11 giorni)']);
});

test('alert: un invio fallito si riprova per 5 sedute', () => {
  const dates = ['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7'];
  assert.equal(retryFrom(dates, 'd7'), 'd3');
  assert.equal(retryFrom(dates, 'd2'), 'd1');
});

test('dati fermi: file dei prezzi e ogni indice o serie dei cali forti, con le feste lunghe delle borse asiatiche', () => {
  const base = { breadth: { asOf: '2026-10-16' }, prices: { asOf: '2026-10-16' }, pricesGlobal: { asOf: '2026-10-16' }, pricesMacro: { asOf: '2026-10-16' } };
  assert.deepEqual(staleData({ ...base, indexLast: { CSI300: '2026-10-06' }, capLast: { NDX: '2026-10-16' } }, '2026-10-19'), []); // Golden Week: 10 giorni
  const p = staleData({ ...base, prices: { asOf: '2026-10-09' }, pricesGlobal: { asOf: '2026-10-09' }, indexLast: { HSI: '2026-09-30' }, capLast: { KOSPI200: '2026-10-01' } }, '2026-10-19');
  assert.equal(p.length, 4, p.join(' | '));
  assert.ok(p.some((x) => /indici: HSI/.test(x)) && p.some((x) => /cali forti: KOSPI200/.test(x)));
});

test('corse di recupero: si fermano solo se la seduta USA attesa c\'è già ovunque', async () => {
  const { needUpdate, RECOVERY } = await import('../scripts/need_update.js');
  const all = { SPX: '2026-10-19', NDX: '2026-10-19', DJI: '2026-10-19', RUT: '2026-10-19' };
  const done = { schedule: RECOVERY, expected: '2026-10-19', prices: '2026-10-19', breadth: '2026-10-19', indexLast: all };
  assert.equal(needUpdate(done).run, false);
  assert.equal(needUpdate({ ...done, prices: '2026-10-16' }).run, true);
  assert.equal(needUpdate({ ...done, indexLast: { ...all, RUT: '2026-10-16' } }).run, true);
  assert.equal(needUpdate({ ...done, indexLast: { SPX: '2026-10-19' } }).run, true); // indice mancante nel file
  assert.equal(needUpdate({ ...done, breadth: undefined }).run, true);
  assert.equal(needUpdate({ ...done, schedule: '40 22 * * 1-5' }).run, true); // corsa principale: sempre
  assert.equal(needUpdate({ ...done, schedule: '' }).run, true); // lanciata a mano: sempre
});

test('corse di recupero: lo stesso cron nel workflow e nello script', async () => {
  const fs = await import('node:fs');
  const { RECOVERY } = await import('../scripts/need_update.js');
  assert.ok(fs.readFileSync(new URL('../.github/workflows/update-data.yml', import.meta.url), 'utf8').includes(`cron: "${RECOVERY}"`));
});

test('dati fermi: vista Emergenti, cambi ed ETF come gli altri prezzi, FRED settimanale fino a 14 giorni', () => {
  const base = { breadth: { asOf: '2026-11-04' } };
  const em = (fx, etf, fred) => ({ ...base, emerging: { asOf: { fx, etf, fred } } });
  assert.deepEqual(staleData(em('2026-11-03', '2026-11-04', '2026-10-30'), '2026-11-05'), []);
  assert.deepEqual(staleData(em('2026-11-03', '2026-11-04', '2026-10-23'), '2026-11-05'), []); // 13 giorni: ancora nella settimana dopo
  const p = staleData(em('2026-10-30', '2026-11-04', '2026-10-20'), '2026-11-05');
  assert.equal(p.length, 2, p.join(' | '));
  assert.ok(p.some((x) => /cambi.*2026-10-30/.test(x)) && p.some((x) => /FRED/.test(x)));
  assert.equal(staleData({ ...base, emergingLast: { 'KRW=X': '2026-10-28', 'CNY=X': '2026-11-03' } }, '2026-11-05').length, 1);
  assert.deepEqual(staleData(base, '2026-11-05'), []); // file non ancora creato: nessun controllo
});

test('dati fermi: vista VIX, VIX e indici come gli altri prezzi, FRED fino a 6 giorni', () => {
  const base = { breadth: { asOf: '2026-11-04' } };
  const vx = (vix, spx, ndx, fred) => ({ ...base, vix: { asOf: { vix, spx, ndx, fred } } });
  assert.deepEqual(staleData(vx('2026-11-04', '2026-11-04', '2026-11-04', '2026-11-03'), '2026-11-05'), []);
  const p = staleData(vx('2026-10-29', '2026-11-04', '2026-11-04', '2026-10-28'), '2026-11-05');
  assert.equal(p.length, 2, p.join(' | '));
  assert.ok(p.some((x) => /VIX\)/.test(x)) && p.some((x) => /FRED/.test(x)));
  assert.equal(staleData({ ...base, vix: null }, '2026-11-05').length, 7); // file illeggibile: segnalato
  assert.deepEqual(staleData(base, '2026-11-05'), []); // file non ancora creato: nessun controllo
});

test('dati fermi: VIX3M e credito della 1.6.0 (file vecchio senza i campi: nessun controllo)', () => {
  const base = { breadth: { asOf: '2026-11-04' } };
  const vx = (x) => ({ ...base, vix: { asOf: { vix: '2026-11-04', spx: '2026-11-04', ndx: '2026-11-04', fred: '2026-11-03', ...x } } });
  assert.deepEqual(staleData(vx({}), '2026-11-05'), []); // file della 1.5.0
  assert.deepEqual(staleData(vx({ vix3m: '2026-11-04', fred3m: '2026-11-03', credit: '2026-11-04' }), '2026-11-05'), []);
  const p = staleData(vx({ vix3m: '2026-10-29', fred3m: '2026-10-28', credit: null }), '2026-11-05');
  assert.equal(p.length, 3, p.join(' | '));
  assert.ok(p.some((x) => /VIX3M\): fermo/.test(x)) && p.some((x) => /FRED VIX3M/.test(x)) && p.some((x) => /HYG\/IEF\): senza data/.test(x)));
});

test('dati fermi: industrie (SOXX), breadth e vista 5 come i settori, lista 14 giorni, holdings 10', () => {
  const base = { breadth: { asOf: '2026-11-27' } };
  const ind = (asOf, list) => ({ ...base, industries: { asOf, lists: { SOXX: { asOf: list } } } });
  assert.deepEqual(staleData(ind('2026-11-27', '2026-11-30'), '2026-12-01'), []); // ponte di Thanksgiving
  const p = staleData({ ...ind('2026-11-20', '2026-11-10'), industryMembers: { asOf: '2026-11-20', weightsAsOf: '2026-11-13' } }, '2026-12-01');
  assert.equal(p.length, 4, p.join(' | '));
  assert.ok(p.some((x) => /industries\.json \(industrie\): fermo al 2026-11-20/.test(x)) && p.some((x) => /lista SOXX: fermo al 2026-11-10/.test(x)));
  assert.ok(p.some((x) => /^industry_members\.json: fermo/.test(x)) && p.some((x) => /holdings iShares\): fermo al 2026-11-13/.test(x)));
  assert.deepEqual(staleData({ ...base, industryMembers: { asOf: '2026-11-27', weightsAsOf: '2026-11-26' } }, '2026-12-01'), []);
  assert.deepEqual(staleData(base, '2026-12-01'), []); // file non ancora creati: nessun controllo
  assert.deepEqual(staleData({ ...base, industries: null }, '2026-12-01'), ['industries.json (industrie): senza data']); // file illeggibile
});

test('corse di recupero: riprovano finché le industrie non hanno la seduta attesa', async () => {
  const { needUpdate, RECOVERY } = await import('../scripts/need_update.js');
  const all = { SPX: '2026-11-10', NDX: '2026-11-10', DJI: '2026-11-10', RUT: '2026-11-10' };
  const done = { schedule: RECOVERY, expected: '2026-11-10', prices: '2026-11-10', breadth: '2026-11-10', indexLast: all };
  assert.equal(needUpdate(done).run, false); // file delle industrie non ancora creato: non conta
  assert.equal(needUpdate({ ...done, industries: '2026-11-10' }).run, false);
  const r = needUpdate({ ...done, industries: '2026-11-09' });
  assert.equal(r.run, true);
  assert.match(r.why, /industrie/);
  assert.equal(needUpdate({ ...done, industries: null }).run, true); // file senza data
});

test('crack spread (1.14.0): solo avviso, mai errore della corsa', () => {
  const ath = (crack) => ({ markets: [{ id: 'WTI', stats: { lastDate: '2026-11-30' } }], crack });
  const base = { breadth: { asOf: '2026-11-30' } };
  assert.deepEqual(staleData({ ...base, ath: ath({ asOf: null, why: 'RB=F non arrivato da Yahoo' }) }, '2026-12-01'), []);
  assert.equal(crackWarning(ath({ asOf: '2026-11-30' }), '2026-11-30'), null);
  assert.match(crackWarning(ath({ asOf: null, why: 'RB=F non arrivato da Yahoo' }), '2026-11-30'), /senza dati \(RB=F non arrivato da Yahoo\)/);
  assert.match(crackWarning(ath({ asOf: '2026-11-20' }), '2026-11-30'), /fermo al 2026-11-20 \(10 giorni\)/);
  assert.equal(crackWarning({ markets: [] }, '2026-11-30'), null); // file di prima della 1.14.0
});
