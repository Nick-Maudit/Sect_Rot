// STOXX Europe 600 dalla selection list pubblica di STOXX (1.14.1): lettura dei membri, conversione RIC → Yahoo, eccezioni,
// membri non convertiti, simboli nuovi senza prezzi, limiti. Il CSV è finto e scritto a mano: stesse colonne del file
// pubblico, codici e nomi inventati o di esempio (non è una copia del file di STOXX).
import test from 'node:test';
import assert from 'node:assert/strict';
import { slUrl, slCandidates, parseSelectionList, splitSemi, ricToYahoo, slSymbols, loadSelectionList, nextList, SL_MAX_UNMAPPED, SL_MAX_TRIES, SOURCES } from '../scripts/lib/members.js';

const HEAD = 'Creation_Date;Index_Symbol;Index_Name;Index ISIN;Internal_Key;ISIN;RIC;Instrument_Name;Country;Currency;Exchange;Index Membership;Rank (FINAL);Rank (PREVIOUS);Comment;Rank 2 (FINAL);Rank 2 (PREVIOUS)';
const row = (ric, mem, rank, isin = '') => `20990301;XXXX;PROVA;XX0000000000;K${rank};${isin};${ric};NOME ${rank};XX;EUR;Borsa;${mem};${rank};${rank};;;`;
const CSV = '﻿' + [HEAD,
  row('AAA.AS', 'Large', 1),
  row('BBBb.ST', 'Mid', 2), // classe B → BBB-B.ST
  row('CCCG.DE', 'Small', 3), // eccezione in tabella → CCC.DE
  row('DDD.S', 'Large', 4), // .S → .SW
  row('EEE.I', 'Mid', 5), // .I → .IR
  row('FFF.L', '', 6), // non membro
  row('GGG.PA', '', 7), // non membro
].join('\r\n') + '\r\n';
const EXC = { 'CCCG.DE': 'CCC.DE' };

test('selection list: indirizzi pubblici del mese corrente e di quello prima (giorni feriali fino al 12), dal più recente', () => {
  assert.equal(slUrl('sxxp', '2026-11-02'), 'https://www.stoxx.com/documents/stoxxnet/Documents/Reports/STOXXSelectionList/2026/November/slpublic_sxxp_20261102.csv');
  // novembre 2026: il 1° è domenica, il 7 e l'8 sabato e domenica
  assert.deepEqual(slCandidates('sxxp', '2026-12-01').map((c) => c.date),
    ['2026-12-01', '2026-11-12', '2026-11-11', '2026-11-10', '2026-11-09', '2026-11-06', '2026-11-05', '2026-11-04', '2026-11-03', '2026-11-02']);
  // a gennaio il mese prima è dicembre dell'anno prima; non oltre oggi
  const jan = slCandidates('sxxp', '2027-01-05').map((c) => c.date);
  assert.deepEqual(jan, ['2027-01-05', '2027-01-04', '2027-01-01', '2026-12-11', '2026-12-10', '2026-12-09', '2026-12-08', '2026-12-07', '2026-12-04', '2026-12-03', '2026-12-02', '2026-12-01']);
  assert.match(slCandidates('sxxp', '2027-01-05').at(-1).url, /\/2026\/December\/slpublic_sxxp_20261201\.csv$/);
  // un file uscito tardi (giorno 12) si trova; al massimo SL_MAX_TRIES richieste, per ogni data di due anni
  assert.equal(slCandidates('sxxp', '2026-03-12')[0].date, '2026-03-12');
  let most = 0;
  for (let t = Date.UTC(2026, 0, 1); t < Date.UTC(2028, 0, 1); t += 864e5) most = Math.max(most, slCandidates('sxxp', new Date(t).toISOString().slice(0, 10)).length);
  assert.equal(most, SL_MAX_TRIES);
  assert.equal(SOURCES.SXXP.kind, 'stoxx-sl');
  assert.equal(SOURCES.SXXP.url, undefined); // niente più file iShares EXSA
  assert.deepEqual([SOURCES.SXXP.min, SOURCES.SXXP.max], [580, 620]);
});

test('selection list: membri = righe con Index Membership piena, data dal file', () => {
  const sl = parseSelectionList(CSV);
  assert.equal(sl.date, '2099-03-01');
  assert.equal(sl.rows, 7);
  assert.deepEqual(sl.members.map((m) => m.ric), ['AAA.AS', 'BBBb.ST', 'CCCG.DE', 'DDD.S', 'EEE.I']);
  assert.equal(parseSelectionList('<html>Not found</html>'), null);
  assert.equal(parseSelectionList(''), null);
  assert.equal(parseSelectionList(HEAD.replace('Index Membership', 'Altro') + '\n' + row('AAA.AS', 'Large', 1)), null);
});

test('RIC → Yahoo: regola della ricerca, eccezioni prima della regola, casi non convertibili', () => {
  assert.equal(ricToYahoo({ ric: 'AAA.AS' }), 'AAA.AS');
  assert.equal(ricToYahoo({ ric: 'BBBb.ST' }), 'BBB-B.ST');
  assert.equal(ricToYahoo({ ric: 'DDD.S' }), 'DDD.SW');
  assert.equal(ricToYahoo({ ric: 'EEE.I' }), 'EEE.IR');
  assert.equal(ricToYahoo({ ric: 'A2.MI' }), 'A2.MI'); // la regola da sola sbaglia (A2A.MI): per questo c'è la tabella
  assert.equal(ricToYahoo({ ric: 'A2.MI' }, { 'A2.MI': 'A2A.MI' }), 'A2A.MI');
  assert.equal(ricToYahoo({ ric: 'CCCG.DE' }, EXC), 'CCC.DE');
  assert.equal(ricToYahoo({ ric: '', isin: 'XX123' }, { XX123: 'ZZZ.PA' }), 'ZZZ.PA'); // ISIN, se un giorno c'è
  assert.equal(ricToYahoo({ ric: 'HHH.XX' }), null); // borsa sconosciuta
  assert.equal(ricToYahoo({ ric: 'VVVG_p.DE' }), null); // privilegiate: solo con la tabella
  assert.equal(ricToYahoo({ ric: 'OOOsdb.ST' }), null);
  assert.equal(ricToYahoo({ ric: '' }), null);
});

test('simboli della selection list e membri non convertiti', () => {
  const sl = parseSelectionList(CSV);
  assert.deepEqual(slSymbols(sl, EXC), { list: ['AAA.AS', 'BBB-B.ST', 'CCC.DE', 'DDD.SW', 'EEE.IR'], unmapped: [] });
  const bad = parseSelectionList(CSV.replace('AAA.AS;NOME 1', 'AAA.XX;NOME 1'));
  assert.deepEqual(slSymbols(bad, EXC), { list: ['BBB-B.ST', 'CCC.DE', 'DDD.SW', 'EEE.IR'], unmapped: ['AAA.XX'] });
});

// get finto: risponde solo agli indirizzi in `files`, gli altri sono 404
const fakeGet = (files, seen = []) => async (url) => { seen.push(url); if (files[url]) return files[url]; throw new Error('HTTP 404'); };
const yes = async () => true;

test('loadSelectionList: prende la selection list più recente e scrive source e slDate', async () => {
  const seen = [];
  const files = { [slUrl('sxxp', '2099-03-02')]: CSV, [slUrl('sxxp', '2099-02-02')]: CSV.replace(/^﻿/, '').replace(/20990301/g, '20990202') };
  const r = await loadSelectionList({ sym: 'sxxp', today: '2099-03-03', prev: null, exc: EXC, get: fakeGet(files, seen), hasPrices: yes });
  assert.deepEqual(r.list, ['AAA.AS', 'BBB-B.ST', 'CCC.DE', 'DDD.SW', 'EEE.IR']);
  assert.deepEqual(r.meta, { source: 'STOXX selection list del 01/03/2099 (membri), simboli Yahoo ricavati', slDate: '2099-03-01' });
  assert.deepEqual(r.warnings, []);
  assert.equal(r.url, slUrl('sxxp', '2099-03-02'));
  assert.deepEqual(seen, [slUrl('sxxp', '2099-03-03'), slUrl('sxxp', '2099-03-02')]); // il 03 è 404, il 02 c'è: stop
  // mese corrente senza file: quella del mese prima
  const r2 = await loadSelectionList({ sym: 'sxxp', today: '2099-03-01', prev: null, exc: EXC, get: fakeGet(files), hasPrices: yes });
  assert.equal(r2.meta.slDate, '2099-02-02');
  // nessun file: errore (fetch_indices.js tiene l'ultima lista buona con l'avviso)
  await assert.rejects(loadSelectionList({ sym: 'sxxp', today: '2099-05-20', prev: null, exc: EXC, get: fakeGet(files), hasPrices: yes }), /selection list di STOXX non trovata/);
  // una pagina HTML al posto del CSV non vale come selection list
  await assert.rejects(loadSelectionList({ sym: 'sxxp', today: '2099-03-02', prev: null, exc: EXC, get: async () => '<html></html>', hasPrices: yes }),
    /^Error: nessuna selection list di STOXX con i membri segnati: selection list del 02\/03\/2099 illeggibile/);
});

test('loadSelectionList: fino a 5 membri non convertiti si lasciano fuori con un avviso, oltre si scarta la lista', async () => {
  const many = (k) => [HEAD, ...Array.from({ length: 10 }, (_, i) => row(i < k ? `X${i}.XX` : `M${i}.AS`, 'Large', i + 1))].join('\n');
  const url = slUrl('sxxp', '2099-03-02');
  const five = await loadSelectionList({ sym: 'sxxp', today: '2099-03-02', prev: null, exc: {}, get: fakeGet({ [url]: many(SL_MAX_UNMAPPED) }), hasPrices: yes });
  assert.equal(five.list.length, 5);
  assert.equal(five.warnings.length, 1);
  assert.match(five.warnings[0], /X0\.XX, X1\.XX, X2\.XX, X3\.XX, X4\.XX/);
  await assert.rejects(loadSelectionList({ sym: 'sxxp', today: '2099-03-02', prev: null, exc: {}, get: fakeGet({ [url]: many(SL_MAX_UNMAPPED + 1) }), hasPrices: yes }),
    /6 membri della selection list non convertiti in simboli Yahoo: X0\.XX/);
});

test('loadSelectionList: un simbolo nuovo senza prezzi su Yahoo conta come non convertito', async () => {
  const url = slUrl('sxxp', '2099-03-02');
  const asked = [];
  const hasPrices = async (s) => { asked.push(s); return s !== 'BBB-B.ST'; };
  const prev = { tickers: ['AAA.AS', 'DDD.SW'] };
  const r = await loadSelectionList({ sym: 'sxxp', today: '2099-03-02', prev, exc: EXC, get: fakeGet({ [url]: CSV }), hasPrices });
  // si chiedono a Yahoo solo i simboli nuovi che non sono né nella lista di prima né nella tabella
  assert.deepEqual(asked, ['BBB-B.ST', 'EEE.IR']);
  assert.deepEqual(r.list, ['AAA.AS', 'CCC.DE', 'DDD.SW', 'EEE.IR']);
  assert.match(r.warnings[0], /BBBb\.ST \(BBB-B\.ST senza prezzi su Yahoo\)/);
});

test('nextList con la selection list: limiti e campi della lista pubblicata', async () => {
  const url = slUrl('sxxp', '2099-03-02');
  const r = await loadSelectionList({ sym: 'sxxp', today: '2099-03-02', prev: null, exc: EXC, get: fakeGet({ [url]: CSV }), hasPrices: yes });
  const prev = { index: 'SXXP', asOf: '2099-02-10', source: 'vecchia fonte', count: 5, tickers: ['AAA.AS', 'BBB-B.ST', 'CCC.DE', 'DDD.SW', 'OLD.MI'], changes: [] };
  const ok = nextList(r.list, prev, { min: 4, max: 6 }, '2099-03-02', { index: 'SXXP' }, r.meta);
  assert.deepEqual(ok.problems, []);
  assert.deepEqual([ok.added, ok.removed], [['EEE.IR'], ['OLD.MI']]);
  assert.equal(ok.out.source, 'STOXX selection list del 01/03/2099 (membri), simboli Yahoo ricavati');
  assert.equal(ok.out.slDate, '2099-03-01');
  assert.deepEqual(Object.keys(ok.out).sort(), ['asOf', 'changes', 'count', 'index', 'slDate', 'source', 'tickers']);
  // fuori dai limiti: resta la lista di prima, con la sua fonte
  const no = nextList(r.list, prev, { min: 580, max: 620 }, '2099-03-02', { index: 'SXXP' }, r.meta);
  assert.equal(no.out, null);
  assert.match(no.problems[0], /5 titoli \(attesi 580-620\)/);
  assert.deepEqual(no.tickers, prev.tickers);
});

test('config/sxxp_ric_yahoo.json: solo RIC → simbolo Yahoo, senza doppioni né righe inutili', async () => {
  const fs = await import('node:fs');
  const t = JSON.parse(fs.readFileSync(new URL('../config/sxxp_ric_yahoo.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(t).sort(), ['nota', 'ric']);
  const e = Object.entries(t.ric);
  assert.ok(e.length > 0);
  for (const [ric, y] of e) {
    assert.match(ric, /^[A-Za-z0-9_]+\.[A-Z]+$/, ric);
    assert.match(y, /^[A-Z0-9]+(-[A-Z0-9]+)?\.[A-Z]+$/, y);
    assert.notEqual(ricToYahoo({ ric }), y, `${ric}: la regola dà già ${y}`);
  }
  assert.equal(new Set(e.map(([, y]) => y)).size, e.length);
});

test('mese di revisione: il file senza membri segnati si salta con un avviso e si usa quello del mese prima', async () => {
  const empty = CSV.replace(/;(Large|Mid|Small);/g, ';;').replace(/20990301/g, '20991201');
  const nov = CSV.replace(/20990301/g, '20991102');
  const files = { [slUrl('sxxp', '2099-12-01')]: empty, [slUrl('sxxp', '2099-11-02')]: nov };
  const r = await loadSelectionList({ sym: 'sxxp', today: '2099-12-15', prev: null, exc: EXC, get: fakeGet(files), hasPrices: yes });
  assert.equal(r.meta.slDate, '2099-11-02');
  assert.equal(r.list.length, 5);
  assert.deepEqual(r.warnings, ['selection list del 01/12/2099 senza membri segnati (mese di revisione): uso quella del 02/11/2099']);
  // fuori dai mesi di revisione lo stesso caso non dice «mese di revisione»; un file illeggibile lo dice
  const f2 = { [slUrl('sxxp', '2099-11-02')]: empty, [slUrl('sxxp', '2099-10-01')]: CSV, [slUrl('sxxp', '2099-11-03')]: 'a;b;c\n1;2;3' };
  const r2 = await loadSelectionList({ sym: 'sxxp', today: '2099-11-05', prev: null, exc: EXC, get: fakeGet(f2), hasPrices: yes });
  assert.deepEqual(r2.warnings, [
    'selection list del 03/11/2099 illeggibile (mancano le colonne RIC o Index Membership): uso quella del 01/10/2099',
    'selection list del 02/11/2099 senza membri segnati: uso quella del 01/10/2099',
  ]);
  // nessun file con i membri: errore che dice perché (non «non trovata»)
  await assert.rejects(loadSelectionList({ sym: 'sxxp', today: '2099-12-15', prev: null, exc: EXC, get: fakeGet({ [slUrl('sxxp', '2099-12-01')]: empty }), hasPrices: yes }),
    /^Error: nessuna selection list di STOXX con i membri segnati: selection list del 01\/12\/2099 senza membri segnati \(mese di revisione\) \(\d+ indirizzi provati\)$/);
});

test('avviso se i membri segnati non sono quelli attesi', async () => {
  const url = slUrl('sxxp', '2099-03-02');
  const r = await loadSelectionList({ sym: 'sxxp', today: '2099-03-02', prev: null, exc: EXC, get: fakeGet({ [url]: CSV }), hasPrices: yes, expect: 600 });
  assert.deepEqual(r.warnings, ['la selection list del 01/03/2099 segna 5 membri invece di 600']);
  const r5 = await loadSelectionList({ sym: 'sxxp', today: '2099-03-02', prev: null, exc: EXC, get: fakeGet({ [url]: CSV }), hasPrices: yes, expect: 5 });
  assert.deepEqual(r5.warnings, []);
  assert.equal(SOURCES.SXXP.members, 600);
});

test('campi tra virgolette con il punto e virgola dentro; righe con i campi sbagliati saltate con un avviso', async () => {
  assert.deepEqual(splitSemi('a;"b;c";"d ""e""";;f'), ['a', 'b;c', 'd "e"', '', 'f']);
  assert.deepEqual(splitSemi('a; "x;y" ;b'), ['a', 'x;y', 'b']);
  // un NON membro con il nome tra virgolette e un `;` dentro: le colonne restano al loro posto, nessun membro in più
  const q = CSV.replace('FFF.L;NOME 6;', 'FFF.L;"NOME; SEI";');
  const sl = parseSelectionList(q);
  assert.deepEqual(sl.members.map((m) => m.ric), ['AAA.AS', 'BBBb.ST', 'CCCG.DE', 'DDD.S', 'EEE.I']);
  assert.equal(sl.badRows, 0);
  // lo stesso nome senza virgolette sposta le colonne: la riga si salta (non diventa un membro)
  const shifted = CSV.replace('FFF.L;NOME 6;', 'FFF.L;NOME; SEI;');
  const bad = parseSelectionList(shifted);
  assert.equal(bad.members.length, 5);
  assert.equal(bad.badRows, 1);
  const url = slUrl('sxxp', '2099-03-02');
  const r = await loadSelectionList({ sym: 'sxxp', today: '2099-03-02', prev: null, exc: EXC, get: fakeGet({ [url]: shifted }), hasPrices: yes, expect: 5 });
  assert.deepEqual(r.warnings, ["selection list del 01/03/2099: 1 righe con un numero di campi diverso dall'intestazione, saltate"]);
  // una riga di un membro troncata: saltata, e l'avviso dei membri lo dice
  const cut = CSV.replace(row('DDD.S', 'Large', 4), '20990301;XXXX;PROVA;XX0000000000;K4;;DDD.S;NOME 4;XX;EUR;Borsa;Large');
  const r2 = await loadSelectionList({ sym: 'sxxp', today: '2099-03-02', prev: null, exc: EXC, get: fakeGet({ [url]: cut }), hasPrices: yes, expect: 5 });
  assert.deepEqual(r2.warnings, ["selection list del 01/03/2099: 1 righe con un numero di campi diverso dall'intestazione, saltate", 'la selection list del 01/03/2099 segna 4 membri invece di 5']);
});
