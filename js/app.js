/* app.js — stato, viste (Monitor, Rotazione, Bottom Map, Settore, Titoli, Indici, Emergenti, VIX, Alert), barra comandi e scorciatoie. */
import { build, stats, CENTER } from './engine.js';
import { createBottom, NAMES as SECTOR_NAMES } from './bottom.js';
import { createIndices } from './indices.js';
import { createCap } from './cap-view.js';
import { createTitles } from './titles.js';
import { createEmerging } from './emerging-view.js';
import { createVix } from './vix-view.js';
import { createAth } from './ath-view.js';
import { createAnalysis } from './analysis-view.js';
import { createForecast } from './forecast-view.js';
import { VERSION, RELEASE, NOTES } from './version.js';
import { isLocal, startUpdate, updateStatus } from './local.js';
import { priceMetrics, priceDrawdown, copiedAt } from './metrics.js';
import { drawRRG, nearestHead, SIZE } from './rrg-chart.js';
import { drawPerf } from './perf-chart.js';
import { zoomGroup } from './zoom.js';
import { bindInfo, closeInfo } from './info.js';
import { expectedSession, sessionsBetween, MILAN } from './calendar.js';
import { portfolioIndex, cleanWeights, toHundred } from './portfolio.js';
import { esc, fmt, sgn, sgnP, pct, dIT, arrow, qPill, QKEY, placeTip, chartWidth, DD_TIP, DDP_TIP, ddpTip } from './format.js';

const $ = (id) => document.getElementById(id);
const VIEWS = ['mon', 'rrg', 'btm', 'sec', 'tit', 'idx', 'emg', 'vix', 'alr', 'ath', 'ana', 'fc']; // ordine delle schede e dei tasti 1-9 (1.5.0), poi 0 Massimi (1.12.0)
const QORDER = { Improving: 0, Leading: 1, Weakening: 2, Lagging: 3 };
// La GitHub Action parte alle 22:40 UTC, riprova ogni ora dalle 01:10 alle 06:10 UTC e di nuovo alle 11:40; GitHub fa partire
// le corse programmate anche con ore di ritardo. Prima di queste ore l'ultima chiusura non è ancora attesa e non conta come ritardo.
const PUBLISH_US = 20 * 60 + 30; // 20:30 a New York
const PUBLISH_EU = 26 * 60 + 30; // 02:30 a Roma del giorno dopo la seduta
const NEXT_UPDATE = 'aggiornamento automatico dopo la chiusura USA: di solito i dati della seduta arrivano tra la notte e la mattina in Italia (GitHub fa partire le corse anche con qualche ora di ritardo)';

// preferenze del singolo browser (se lo storage non è disponibile si usano i default)
const store = {
  get(k, d) { try { const v = localStorage.getItem('sm.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('sm.' + k, JSON.stringify(v)); } catch { /* ignorato */ } },
  // valore salvato solo se è tra quelli ammessi (lo storage è condiviso da tutti i siti github.io dell'account)
  pick(k, allowed, d) { const v = this.get(k, d); return allowed.includes(v) ? v : d; },
};

const state = {
  data: null, global: null, groups: {}, view: 'mon',
  group: null, benchmark: null, timeframe: store.pick('timeframe', ['weekly', 'daily'], 'weekly'), formula: store.pick('formula', ['nuova', 'semplice'], 'nuova'), // la classica resta in js/engine.js, fuori dall'app
  tail: store.pick('tail', [4, 10, 16, 26], 10), scale: store.pick('scale', ['fit', 'max'], 'fit'), perfDays: store.pick('perfDays', [63, 126, 252, 504], 126),
  shortcuts: store.get('shortcuts', true) !== false, // scorciatoie da un tasto (si spengono dalla guida)
  frame: 0, focus: null, pinned: null, hidden: new Set(), timer: null,
  sort: { key: 'rot', dir: 1 }, tableMode: 'rot',
  model: null, modelKey: '', bottom: null, sectorModels: {},
};

// ---------- avvio ----------
// versione del codice in uso; version.json (letto sempre fresco) dice l'ultima pubblicata: se sono diverse il
// browser sta usando file vecchi dalla cache e lo si dice in alto
$('verTag').textContent = 'v' + VERSION;
$('verTag').title = `Versione ${VERSION} del ${dIT(RELEASE)}\nNovità:\n· ${NOTES.join('\n· ')}`;
function checkVersion() {
  fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((v) => {
    if (!v || !v.version || v.version === VERSION) return;
    const b = $('newVer');
    b.hidden = false;
    b.textContent = `Nuova versione ${v.version}: ricarica`;
    b.title = `Stai usando la ${VERSION}. Se dopo il clic resta questo avviso, ricarica con Ctrl+F5 (su Mac Cmd+Maiusc+R).`;
    b.onclick = refreshApp;
  }).catch(() => { /* senza rete: si resta sulla versione in uso */ });
}
// GitHub Pages fa tenere i file al browser per 10 minuti: prima di ricaricare si riscaricano pagina, script, stili e
// dati già usati (cache: 'reload' aggiorna la copia in memoria), così la ricarica prende la versione nuova
async function refreshApp() {
  const b = $('newVer');
  b.disabled = true; b.textContent = 'Aggiorno…';
  const urls = new Set([location.href.split('#')[0], new URL('version.json', location.href).href]);
  for (const e of performance.getEntriesByType('resource')) if (/\.(js|css|json)(\?|$)/.test(e.name) && e.name.startsWith(location.origin) && !/version\.json/.test(e.name)) urls.add(e.name);
  await Promise.allSettled([...urls].map((u) => fetch(u, { cache: 'reload' })));
  location.reload();
}
checkVersion();
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkVersion(); });

// fresh: chiede sempre al server se il file è cambiato (risposta breve se non lo è). Serve per i file scaricati dopo
// l'avvio: GitHub Pages li fa tenere al browser 10 minuti e dopo un aggiornamento si vedrebbero quelli vecchi. I file
// dell'avvio no, perché sono già in arrivo con i preload della pagina (stessa richiesta, stessa copia)
// keys: campi che il file deve avere; un file opzionale che non arriva, illeggibile o incompleto vale null, uno
// obbligatorio ferma l'avvio con un messaggio comprensibile (non l'errore di JavaScript)
const SHAPE = {
  'data/prices.json': ['dates', 'tickers', 'groups'], 'data/sectors.json': ['dates', 'adjclose'], 'data/breadth.json': ['dates', 'series'],
  'config/thresholds.json': ['blue', 'params'], 'data/breadth_latest.json': ['members'], 'data/alerts.json': ['log'],
  'config/indices.json': ['indices'], 'data/indices.json': ['series'], 'data/indices_more.json': ['series'], 'data/capitulation.json': ['series'],
  'data/sector_members.json': ['sectors', 'dates'], 'data/emerging.json': ['series', 'asOf'], 'data/vix.json': ['series', 'asOf'], 'data/ath.json': ['markets'], 'data/ath_history.json': ['series'], 'config/emerging.json': ['indices', 'order'], 'data/prices_global.json': ['dates', 'tickers', 'groups'], 'data/prices_macro.json': ['dates', 'tickers', 'groups'],
  'data/industries.json': ['dates', 'series'], 'config/industries.json': ['industries'], 'data/flows.json': ['generated'], 'data/hilo.json': ['dates', 'series'], 'config/forecast.json': ['snapshot', 'assumptions'], 'data/forecast.json': ['generated'], 'data/forecast_log.json': ['entries'], 'data/shiller.json': ['m0', 'p', 'e', 'cape'], 'config/valuation.json': ['damodaran', 'aqr', 'asness'],
};
const getJSON = (url, optional, fresh) => fetch(url, fresh ? { cache: 'no-cache' } : undefined).catch(() => { throw new Error(`${url}: non raggiungibile`); }).then((r) => {
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json().catch(() => { throw new Error(`${url}: file illeggibile`); });
}).then((j) => {
  const miss = (SHAPE[url] || []).filter((k) => !j || typeof j !== 'object' || j[k] == null);
  if (miss.length) throw new Error(`${url}: file incompleto (manca ${miss.join(', ')})`);
  return j;
}).catch((e) => { if (optional) { console.warn(e.message); return null; } throw e; });

// Avvio in due tempi: prima i dati del Monitor (e dei settori USA), poi in sottofondo i prezzi degli universi globali
// e degli asset reali, che servono solo alla rotazione. Aprendo direttamente la rotazione si aspettano anche quelli,
// perché l'universo salvato può essere lì.
let extras = null;
const loadExtras = () => extras || (extras = Promise.all([getJSON('data/prices_global.json', true, true), getJSON('data/prices_macro.json', true, true)]));
Promise.all([
  getJSON('data/prices.json'), getJSON('data/sectors.json'), getJSON('data/breadth.json'), getJSON('config/thresholds.json'),
  getJSON('data/breadth_latest.json', true), getJSON('data/alerts.json', true), getJSON('config/indices.json', true), getJSON('config/emerging.json', true),
  getJSON('data/industries.json', true), getJSON('config/industries.json', true),
]).then(([prices, sectors, breadth, config, latest, alertLog, indices, emerging, industries, indConfig]) => {
  state.data = prices;
  state.extra = { sectors, breadth, config, latest, alertLog, indices, emerging, industries, indConfig };
  const direct = /^#rrg/i.test(location.hash);
  return (direct ? loadExtras() : Promise.resolve(null)).then((ex) => {
    if (ex) setExtras(ex);
    init();
    if (ex) extrasWarn();
    // dopo il primo disegno
    if (!ex) setTimeout(() => loadExtras().then((x) => { setExtras(x); afterExtras(); }), 0);
  });
}).catch((e) => {
  $('v-mon').innerHTML = `<div class="panel"><div class="pb"><p class="note">Impossibile caricare i dati (${esc(e.message)}). In locale esegui gli script in <span class="mono">scripts/</span> e servi la cartella con un server statico.</p></div></div>`;
});

function setExtras([global, macro]) {
  state.global = global ? addPortfolios(global) : null;
  state.macro = macro;
}
// avviso dei prezzi globali o degli asset reali non arrivati (anche aprendo direttamente la rotazione)
function extrasWarn(saved = store.get('group')) {
  const lost = [[state.global, 'ETF in euro'], [state.macro, 'asset reali in dollari']].filter(([set]) => !set).map(([, l]) => l);
  const w = $('grpWarn');
  w.hidden = !lost.length;
  w.textContent = lost.length ? `prezzi non arrivati: ${lost.join(' e ')}${saved && !state.groups[saved] ? ` · l'universo salvato «${saved}» non è disponibile` : ''}` : '';
}
// prezzi arrivati dopo l'avvio: metriche, elenco degli universi e, se era quello salvato, l'universo globale
function afterExtras() {
  for (const set of [state.global, state.macro]) if (set) addMetrics(set);
  state.groups = buildGroups();
  fillSelects();
  const saved = store.get('group');
  // universo salvato i cui prezzi non sono arrivati: si resta sui settori, ma lo si dice
  extrasWarn(saved);
  if (saved && saved !== state.group && state.groups[saved]) {
    state.group = saved;
    state.benchmark = pickBenchmark(saved);
    state.hidden.clear(); state.pinned = null; state.focus = null;
    syncControls();
    recompute(true, state.view === 'rrg');
  } else syncControls();
}

// ---------- universi ----------
// Portafoglio sintetico dei gruppi con "portfolio": diventa un ticker del file globale.
// I pesi si possono cambiare con i cursori del pannello; quelli scelti restano in questo browser.
function addPortfolios(g) {
  let k = 0;
  for (const [name, grp] of Object.entries(g.groups)) {
    if (!grp.portfolio) continue;
    const p = grp.portfolio;
    p.key = k++ ? `PTF${k}` : 'PTF';
    p.defaults = { ...p.weights };
    p.saveKey = 'ptf.' + name;
    p.weights = cleanWeights(store.get(p.saveKey, null), p.defaults) || { ...p.defaults };
    g.tickers[p.key] = { label: p.label, isBenchmark: true, synthetic: true, groups: [], close: [] };
    computePortfolio(g, p);
    const swap = (s) => (s === 'PTF' ? p.key : s);
    grp.benchmarks = grp.benchmarks.map(swap);
    grp.defaultBenchmark = swap(grp.defaultBenchmark);
  }
  return g;
}
const ptfTotal = (p) => Object.values(p.weights).reduce((t, v) => t + v, 0);
const ptfCustom = (p) => Object.keys(p.defaults).some((s) => p.weights[s] !== p.defaults[s]);
// (ri)calcola la serie del portafoglio con i pesi attuali, i pesi di oggi e le metriche del ticker sintetico
function computePortfolio(g, p) {
  const closes = Object.fromEntries(Object.keys(p.weights).filter((s) => g.tickers[s]).map((s) => [s, g.tickers[s].close]));
  const { index, missing, now, rebalanced } = portfolioIndex(g.dates, closes, p.weights);
  Object.assign(p, { now, rebalanced, missing });
  const lab = (s) => (g.tickers[s] ? g.tickers[s].label : s);
  const mix = Object.entries(p.weights).filter(([, v]) => v > 0).map(([s, v]) => `${lab(s)} ${v}%`).join(', ');
  const tot = ptfTotal(p), t = g.tickers[p.key];
  t.close = index;
  t.name = (ptfCustom(p) ? `Il tuo portafoglio: ${mix}` : `Portafoglio di esempio: ${mix}`) + '; ribilanciato a fine mese' +
    (tot !== 100 ? ` (totale ${tot}%: pesi usati in proporzione)` : '') + (ptfCustom(p) ? '' : '. Pesi indicativi, non una raccomandazione') +
    (missing.length ? ` (senza ${missing.join(', ')}: dati mancanti)` : '');
  if (g.metrics) g.metrics[p.key] = priceMetrics(g.dates, index);
}

// Registro degli universi: USA (prices.json, benchmark comuni), globali in euro (prices_global.json)
// e asset reali in dollari contro grandezze macro (prices_macro.json)
// (un universo senza nessun benchmark nei dati, per esempio dopo un download fallito, non compare)
function buildGroups() {
  const out = {};
  const add = (name, ds, market, v, benchmarks) => {
    const ok = benchmarks.filter((b) => ds.tickers[b]);
    if (ok.length) out[name] = { ds, market, tickers: v.tickers, defaultBenchmark: ok.includes(v.defaultBenchmark) ? v.defaultBenchmark : ok[0], benchmarks: ok, portfolio: v.portfolio || null };
  };
  const us = state.data;
  for (const [name, v] of Object.entries(us.groups)) add(name, us, 'US', v, Object.keys(us.benchmarks));
  const gl = state.global;
  if (gl) for (const [name, v] of Object.entries(gl.groups)) add(name, gl, 'global', v, v.benchmarks);
  const mc = state.macro;
  if (mc) for (const [name, v] of Object.entries(mc.groups)) add(name, mc, 'macro', v, v.benchmarks);
  return out;
}
const grp = () => state.groups[state.group];
const ds = () => grp().ds;
const isGlobal = () => grp().market === 'global';
const isMacro = () => grp().market === 'macro';
// universi con etichette brevi (ETF globali e asset reali) invece dei ticker USA
const byLabel = () => grp().market !== 'US';
// simbolo senza suffisso di borsa (SWDA.MI → SWDA)
const baseSym = (s) => s.replace(/\.[A-Z]{1,3}$/, '');
// nome breve sul grafico: l'etichetta degli ETF globali, il ticker per i titoli USA
const labelOf = (set, s) => (set.tickers[s] && set.tickers[s].label) || s;
const label = (s) => labelOf(ds(), s);
const labelMap = () => Object.fromEntries(Object.keys(ds().tickers).map((s) => [s, label(s)]));
const benchText = (s) => (byLabel() ? `${label(s)}${ds().tickers[s].synthetic ? '' : ` (${baseSym(s)})`}` : `${s} · ${state.data.benchmarks[s]}`);
function pickBenchmark(name) {
  const g = state.groups[name], saved = store.get('bench.' + name);
  return saved && g.benchmarks.includes(saved) ? saved : g.defaultBenchmark;
}
function fillSelects() {
  const names = Object.keys(state.groups);
  const opts = (market) => names.filter((n) => state.groups[n].market === market).map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
  $('groupSel').innerHTML = `<optgroup label="USA · titoli in dollari">${opts('US')}</optgroup>` +
    (state.global ? `<optgroup label="Globali · ETF in euro">${opts('global')}</optgroup>` : '') +
    (state.macro ? `<optgroup label="Asset reali · in dollari">${opts('macro')}</optgroup>` : '');
}
function fillBenchmarks() {
  $('benchSel').innerHTML = grp().benchmarks.filter((s) => ds().tickers[s]).map((s) => `<option value="${esc(s)}">${esc(benchText(s))}</option>`).join('');
}

// max52: chiusura più alta a 52 settimane senza la rettifica per i dividendi, per il drawdown sul solo prezzo.
// Le criptovalute quotano tutti i giorni: il loro drawdown viene dalla pipeline, fine settimana compresi
// (nel file ci sono solo le sedute di borsa); senza dividendi i due valori coincidono.
function addMetrics(set) {
  set.metrics = {};
  for (const [s, t] of Object.entries(set.tickers)) {
    const m = t.max52 || null, ddp = priceDrawdown(m);
    set.metrics[s] = { ...priceMetrics(set.dates, t.close), ...(m && m.all && ddp != null ? { dd52: ddp } : {}), max52: m, ddp, copied: copiedAt(set.dates, t.copied) };
  }
}

function init() {
  state.groups = buildGroups();
  const names = Object.keys(state.groups);
  state.group = names.includes(store.get('group')) ? store.get('group') : names[0];
  state.benchmark = pickBenchmark(state.group);
  fillSelects();
  for (const set of [state.data, state.global, state.macro]) if (set) addMetrics(set);
  const cvdOn = store.get('cvd', false) === true;
  document.documentElement.classList.toggle('cvd', cvdOn);
  $('cvdBtn').setAttribute('aria-pressed', String(cvdOn));
  $('themeBtn').setAttribute('aria-checked', String(isLight()));
  const x = state.extra;
  // pannelli richiudibili delle viste 4 e 6 (episodi, cali forti): chiusi di default, aperti o chiusi come li ha lasciati questo browser
  const opened = store.get('opened', {});
  document.querySelectorAll('details[data-keep]').forEach((d) => {
    d.open = !!(opened && opened[d.dataset.keep] === true);
    d.addEventListener('toggle', () => { const o = store.get('opened', {}) || {}; o[d.dataset.keep] = d.open; store.set('opened', o); });
  });
  // cali forti (schede delle viste 4 e 6): un solo file per le due viste, scaricato alla prima apertura
  const cap = createCap({ store, load: () => getJSON('data/capitulation.json', false, true) });
  state.bottom = createBottom({
    $, sectors: x.sectors, breadth: x.breadth, latest: x.latest, config: x.config, alertLog: x.alertLog, store, cap, industries: x.industries, indConfig: x.indConfig,
    rotation: sectorRotation, rotationNote: () => `vs SPY, settimanale, ${formulaText()} (la formula si sceglie nella pagina Rotazione)`,
    setView: (v, silent) => setView(v, silent), openRRG: focusSymbol,
  });
  // pagina Indici: la configurazione c'è già, i dati si scaricano alla prima apertura
  state.indices = x.indices ? createIndices({ $, store, cap, params: x.config.params, config: x.indices, emgKeys: x.emerging ? x.emerging.order : [], load: () => getJSON('data/indices.json', false, true), loadMore: () => getJSON('data/indices_more.json', true, true) }) : null;
  if (!state.indices) $('tab-idx').hidden = true;
  // vista 7 Emergenti: stati dalla vista 6, cambi e dollaro alla prima apertura (solo contesto)
  state.emerging = state.indices && x.emerging ? createEmerging({
    $, store, indices: state.indices, config: x.emerging, load: () => getJSON('data/emerging.json', false, true),
    openIndex: (k) => { state.indices.open(k); setView('idx'); },
    onSelect: () => syncHash('emg', false, 'emg'),
  }) : null;
  if (!state.emerging) $('tab-emg').hidden = true;
  // vista 8 VIX: dati alla prima apertura (solo contesto)
  state.vix = createVix({ $, store, load: () => getJSON('data/vix.json', false, true) });
  // vista 0 Massimi (1.12.0): distanza dal massimo e linea del tempo, dati alla prima apertura, indipendenti dal VIX
  state.ath = createAth({ $, store, loadAth: () => getJSON('data/ath.json', true, true), loadAthHist: () => getJSON('data/ath_history.json', true, true) });
  // scheda A Analisi: backtest, rischio, flussi e derivati (data/flows.json facoltativo, scaricato alla prima apertura)
  state.analysis = createAnalysis({ $, sectors: x.sectors, breadth: x.breadth, config: x.config, store, loadFlows: () => getJSON('data/flows.json', true, true), loadHiLo: () => getJSON('data/hilo.json', true, true) });
  // scheda P Previsioni: utili × multiplo per S&P 500 e settori (data/forecast.json e il registro sono facoltativi)
  state.forecast = createForecast({ $, sectors: x.sectors, store, loadConfig: () => getJSON('config/forecast.json', false, true), loadLive: () => getJSON('data/forecast.json', true, true), loadLog: () => getJSON('data/forecast_log.json', true, true), loadVix: () => getJSON('data/vix.json', true, true), loadShiller: () => getJSON('data/shiller.json', true, true), loadValuation: () => getJSON('config/valuation.json', true, true) });
  // vista 5 Titoli: grandi contro piccoli e titoli del settore, dati alla prima apertura
  state.titles = createTitles({
    $, store, names: Object.fromEntries([...Object.keys(SECTOR_NAMES), ...state.bottom.industries()].map((k) => [k, state.bottom.name(k)])), industries: state.bottom.industries(),
    parent: (s) => (x.indConfig && x.indConfig.industries[s] ? x.indConfig.industries[s].parent : null),
    load: () => getJSON('data/sector_members.json', false, true), loadInd: () => getJSON('data/industry_members.json', true, true),
    getSector: () => state.bottom.sector(), stateCode: (s) => state.bottom.stateCode(s),
    // scelta di un settore nella vista 5: nuova voce nella cronologia (#tit-XLK), come i settori della vista 4
    setSector: (s) => { state.bottom.selectSector(s); syncHash('tit', false, 'tit'); },
  });
  renderHeader();
  $('loadingNote').hidden = true;
  $('intro').hidden = !!store.get('introSeen', false);
  bind();
  state.bottom.bind();
  if (state.indices) state.indices.bind();
  if (state.emerging) state.emerging.bind();
  state.vix.bind();
  state.ath.bind();
  state.titles.bind();
  $('toTit').onclick = () => setView('tit');
  syncControls();
  setPlaceholder();
  recompute(true, false);
  routeHash(true);
  window.addEventListener('hashchange', () => routeHash(true));
  // rotazione del telefono o finestra ridimensionata: i grafici si ridisegnano alla nuova larghezza
  let lastW = window.innerWidth, rt = null;
  window.addEventListener('resize', () => {
    clearTimeout(rt);
    rt = setTimeout(() => { if (Math.abs(window.innerWidth - lastW) > 40) { lastW = window.innerWidth; setPlaceholder(); renderAll(); } }, 250);
  });
}

// #mon #rrg #btm #sec #alr #idx #tit, #XLU per il dettaglio di un settore, #tit-XLU per i suoi titoli
function routeHash(silent) {
  const h = location.hash.replace('#', '').toUpperCase();
  if (state.bottom.isSector(h)) { state.bottom.openSector(h, silent); return; }
  const t = /^TIT-(\w+)$/.exec(h);
  if (t && state.bottom.isSector(t[1])) { state.bottom.selectSector(t[1]); setView('tit', silent); return; }
  const em = /^EMG-(\w+)$/.exec(h);
  if (em && state.emerging) { state.emerging.open(em[1]); setView('emg', silent); return; }
  const v = h.toLowerCase();
  setView(VIEWS.includes(v) && (v !== 'emg' || state.emerging) ? v : 'mon', silent);
}

const formulaText = () => (state.formula === 'semplice' ? 'medie semplici' : 'formula nuova');

// quadrante e direzione di un ETF settoriale vs SPY (settimanale), per la tabella dei settori
function sectorRotation(s) {
  const key = state.formula;
  if (!state.sectorModels[key]) {
    const group = Object.keys(state.data.groups).find((g) => state.data.groups[g].tickers.includes('XLK'));
    state.sectorModels[key] = group && state.data.tickers.SPY ? build(state.data, { symbols: state.data.groups[group].tickers, benchmark: 'SPY', timeframe: 'weekly', formula: key }) : null;
  }
  const m = state.sectorModels[key];
  return m && m.series[s] ? stats(m.series[s], m.dates.length - 1, 10) : null;
}

// ticker esclusi dall'ultimo aggiornamento (Yahoo non ha risposto o è rimasto indietro): non compaiono nelle tabelle
const missTxt = (set) => (set && set.missing && set.missing.length ? ` <span class="fresh stale" title="${esc(`Esclusi dall'ultimo aggiornamento, dati non arrivati o fermi: ${set.missing.join(', ')}`)}">senza ${esc(set.missing.join(', '))}</span>` : '');
function renderHeader() {
  const d = state.data;
  const asOf = d.asOf || d.dates[d.dates.length - 1];
  const exp = expectedSession(new Date(), PUBLISH_US);
  // il ritardo peggiore tra prezzi USA e breadth dei settori
  const bAsOf = state.bottom ? state.bottom.asOf : asOf;
  const lag = Math.max(sessionsBetween(asOf, exp), sessionsBetween(bAsOf, exp));
  const badge = lag === 0 ? '<span class="fresh ok">Aggiornato</span>' : `<span class="fresh ${lag === 1 ? 'late' : 'stale'}">${lag} ${lag === 1 ? 'seduta' : 'sedute'} indietro</span>`;
  const breadthNote = bAsOf < asOf ? ` <span class="muted">· breadth al ${dIT(bAsOf)}</span>` : '';
  $('clock').innerHTML = `EOD <b>${dIT(asOf)}</b>${breadthNote} ${badge}${missTxt(d)}`;
  $('clock').title = `Chiusure USA · ${NEXT_UPDATE}`;
  $('genLine').textContent = `versione ${VERSION} del ${dIT(RELEASE)} · dati generati ${new Date(d.generated).toLocaleString('it-IT')}`;
}

// ---------- modello ----------
function symbols() {
  return grp().tickers.filter((s) => ds().tickers[s] && s !== state.benchmark);
}
function recompute(resetFrame, render = true) {
  const key = [state.group, state.benchmark, state.timeframe, state.formula].join('|');
  if (key !== state.modelKey) {
    // cambiando solo la formula si resta sulla stessa data
    const keepDate = !resetFrame && state.model ? state.model.dates[state.frame] : null;
    state.model = build(ds(), {
      symbols: symbols(), benchmark: state.benchmark, timeframe: state.timeframe, formula: state.formula,
      weekHasMoreSessions: isGlobal() ? MILAN.weekHasMoreSessions : undefined,
    });
    state.modelKey = key;
    state.maxRange = null;
    const k = keepDate ? state.model.dates.indexOf(keepDate) : -1;
    if (k >= 0) state.frame = k; else resetFrame = true;
  }
  const last = state.model.dates.length - 1;
  if (resetFrame || state.frame > last) state.frame = last;
  state.frame = Math.max(minFrame(), state.frame);
  if (render) renderAll();
}
const minFrame = () => Math.min(state.model.dates.length - 1, state.model.start + 1);
const lastFrame = () => state.model.dates.length - 1;
const isProvisional = () => state.model.provisional && state.frame === lastFrame();
const unit = () => (state.timeframe === 'weekly' ? 'sett.' : 'sedute');

function renderAll() {
  const b = state.bottom;
  if (state.view === 'rrg') renderRRGView();
  else if (state.view === 'mon') b.renderMonitor();
  else if (state.view === 'btm') b.renderMap();
  else if (state.view === 'sec') b.renderSector();
  else if (state.view === 'alr') b.renderAlerts();
  else if (state.view === 'idx' && state.indices) state.indices.render();
  else if (state.view === 'tit') state.titles.render();
  else if (state.view === 'emg' && state.emerging) state.emerging.render();
  else if (state.view === 'vix') state.vix.render();
  else if (state.view === 'ath') state.ath.render();
  else if (state.view === 'ana') state.analysis.render();
  else if (state.view === 'fc') state.forecast.render();
}

// ---------- tabella prezzi dell'universo (vista RRG, modalità "Prezzi") ----------
function monitorRows() {
  const m = state.model, f = lastFrame(), d = ds();
  return symbols().map((s) => ({ s, name: d.tickers[s].name, mt: d.metrics[s], r: m.series[s] ? stats(m.series[s], f, state.tail) : null }));
}
// cella del titolo: ticker e nome per i titoli USA; per gli ETF globali etichetta e ticker, con il nome completo al passaggio del mouse
const symCell = (s, name, extra = '') => (byLabel()
  ? `<span class="sym" title="${esc(name)}">${esc(label(s))}</span><span class="nm">${ds().tickers[s].synthetic ? '' : esc(baseSym(s))}${extra}</span>`
  : `<span class="sym">${esc(s)}</span><span class="nm">${esc(name)}${extra}</span>`);
// un valore mancante (ETF quotato da poco, senza YTD) conta come il più basso, non come uno zero a metà classifica:
// nell'ordine decrescente (quello di partenza) va in fondo
const num = (f) => (a, b) => { const x = f(a), y = f(b); return x == null ? (y == null ? 0 : -1) : y == null ? 1 : x - y; };
const SORTERS = {
  sym: (a, b) => label(a.s).localeCompare(label(b.s)),
  last: num((r) => r.mt.last),
  d1: num((r) => r.mt.d1), w1: num((r) => r.mt.w1), m1: num((r) => r.mt.m1),
  m3: num((r) => r.mt.m3), ytd: num((r) => r.mt.ytd),
  dd: num((r) => r.mt.dd52), ddp: num((r) => r.mt.ddp ?? r.mt.dd52), vs200: num((r) => r.mt.vs200),
  rot: (a, b) => (a.r && b.r ? QORDER[a.r.q] - QORDER[b.r.q] || b.r.dist - a.r.dist : 0),
  weeks: (a, b) => (a.r && b.r ? a.r.weeks - b.r.weeks : 0),
};
function renderPriceTable() {
  const d = ds(), bench = state.benchmark, bm = d.metrics[bench];
  const restore = keepFocus($('monTable')), foc = focused();
  // prezzi e rotazione all'ultima chiusura: la tabella non segue il cursore del periodo
  $('rotMeta').textContent = `ultima chiusura ${dIT(d.dates[d.dates.length - 1])}`;
  const rows = monitorRows();
  const { key, dir } = state.sort;
  rows.sort((a, b) => dir * SORTERS[key](a, b));
  const DDMAX = 35;
  const cols = [['sym', 'Titolo', ''], ['last', 'Ultimo', 'r'], ['d1', '1G', 'r'], ['w1', '1S', 'r'], ['m1', '1M', 'r'], ['m3', '3M', 'r'], ['ytd', 'YTD', 'r'],
    ['dd', 'Drawdown da max 52s', '', DD_TIP], ['ddp', 'Solo prezzo', 'r wrap', DDP_TIP], ['vs200', 'vs media 200g', 'r'], ['rot', 'Rotazione', ''], ['weeks', 'Nel quadrante', 'r']];
  const head = '<thead><tr>' + cols.map(([k, label, cls, tip]) => {
    const aria = state.sort.key === k ? ` aria-sort="${state.sort.dir > 0 ? 'ascending' : 'descending'}"` : '';
    return `<th class="${cls}"${tip ? ` title="${esc(tip)}"` : ''}${aria}><button type="button" data-sort="${k}">${label}${state.sort.key === k ? (state.sort.dir > 0 ? ' ▲' : ' ▼') : ''}</button></th>`;
  }).join('') + '</tr></thead>';
  const ddCell = (mt) => {
    const w = Math.min(100, (Math.abs(mt.dd52) / DDMAX) * 100), worst = Math.min(100, (Math.abs(mt.ddWorst) / DDMAX) * 100);
    return `<span class="cellv num">${sgnP(mt.dd52)}</span><span class="bar" title="peggiore negli ultimi 5 anni ${sgnP(mt.ddWorst)}"><i class="${mt.ddDepth != null && mt.ddDepth >= 80 ? 'deep' : ''}" style="width:${w}%"></i><span class="mark" style="left:calc(${worst}% - 1px)"></span></span>`;
  };
  // drawdown sul solo prezzo, alla stessa data (l'ultima del file)
  const ddpTd = (s, mt) => `<td class="num r" title="${esc(ddpTip(mt.max52, d.dates[d.dates.length - 1], mt.dd52, d.tickers[s].synthetic))}">${mt.ddp == null ? '<span class="muted">—</span>' : sgn(mt.ddp) + '%'}</td>`;
  // prezzo e rendimenti: asterisco se usano un prezzo ricopiato dalla seduta prima (Yahoo senza la barra)
  const pxTds = (mt) => ['last', 'd1', 'w1', 'm1', 'm3', 'ytd'].map((k) => {
    const c = mt.copied && mt.copied[k], v = k === 'last' ? fmt(mt.last, 2) : pct(mt[k]);
    return c ? `<td class="num r" title="${esc(`Prezzo del ${c.map(dIT).join(' e del ')} ricopiato dalla seduta prima: Yahoo non ha la barra di quel giorno (nessuno scambio o dato mancante).`)}">${v}<sup class="cp">*</sup></td>` : `<td class="num r">${v}</td>`;
  }).join('');
  const body = rows.map(({ s, name, mt, r }) => `<tr data-sym="${esc(s)}" class="${foc === s ? 'sel' : ''}${state.hidden.has(s) ? ' off' : ''}" tabindex="0">
      <td>${symCell(s, name)}</td>
      ${pxTds(mt)}
      <td>${ddCell(mt)}</td>${ddpTd(s, mt)}<td class="num r">${pct(mt.vs200)}</td>
      <td>${r ? qPill(r.q, r.heading) : '<span class="muted">—</span>'}</td><td class="num r">${r ? `${r.weeks} ${unit()}` : '—'}</td></tr>`).join('');
  const benchRow = `<tr class="bench"><td>${symCell(bench, d.tickers[bench].name, ' · benchmark')}</td>
      ${pxTds(bm)}
      <td>${ddCell(bm)}</td>${ddpTd(bench, bm)}<td class="num r">${pct(bm.vs200)}</td><td></td><td></td></tr>`;
  $('monTable').innerHTML = head + '<tbody>' + body + benchRow + '</tbody>';
  const COLS = { last: 'ultimo', d1: '1G', w1: '1S', m1: '1M', m3: '3M', ytd: 'YTD' };
  const cps = rows.map(({ s, mt }) => [s, mt]).concat([[bench, bm]]).filter(([, mt]) => mt.copied)
    .map(([s, mt]) => `${s} (${Object.keys(mt.copied).map((k) => COLS[k]).join(', ')}: ${[...new Set(Object.values(mt.copied).flat())].sort().map(dIT).join(', ')})`);
  // nella pagina l'asterisco in una riga; il testo completo nel riquadro «i» del titolo (#pxCopied, 1.13.0)
  const star = isGlobal() ? 'Sedute di Borsa Italiana · * ultimo prezzo noto: borsa chiusa per festa o barra del giorno mancante (bitcoin: chiusura a mezzanotte UTC).'
    : cps.length ? '* ultimo prezzo noto: Yahoo non ha la barra di quel giorno, vale il prezzo della seduta prima.' : '';
  $('pxNote').textContent = star; $('pxNote').hidden = !star;
  $('pxCopied').textContent = (isGlobal() ? ' Sedute di Borsa Italiana: un ETF quotato altrove e chiuso per festa conta con il suo ultimo prezzo; il bitcoin con la sua chiusura giornaliera su Yahoo, a mezzanotte UTC (per l\'ultima seduta, il prezzo al momento dell\'aggiornamento; se Yahoo non ha la barra del giorno, quello del giorno prima, con l\'asterisco).' : '') +
    (cps.length ? ` * Con un prezzo ricopiato dalla seduta prima, perché Yahoo non ha la barra di quel giorno (nessuno scambio o dato mancante): ${cps.join('; ')}.` : '');
  $('monTable').querySelectorAll('th button').forEach((b) => b.onclick = () => {
    const k = b.dataset.sort;
    state.sort = { key: k, dir: state.sort.key === k ? -state.sort.dir : (k === 'sym' || k === 'rot' ? 1 : -1) };
    renderPriceTable();
  });
  $('monTable').querySelectorAll('tbody tr[data-sym]').forEach((tr) => {
    const s = tr.dataset.sym, go = () => togglePin(s);
    tr.onmouseenter = () => { if (!state.pinned && !state.hidden.has(s)) { state.focus = s; refreshFocus(); } };
    tr.onmouseleave = () => { if (!state.pinned && state.focus) { state.focus = null; refreshFocus(); } };
    tr.onclick = go;
    tr.onkeydown = (e) => { if (e.key === 'Enter') go(); };
  });
  restore();
}

// ---------- 2 RRG ----------
let lastDraw = null;
function maxRange() {
  if (state.maxRange) return state.maxRange;
  let mx = 1.5;
  for (const s of Object.keys(state.model.series)) {
    const { x, y } = state.model.series[s];
    for (let i = state.model.start; i < x.length; i++) if (x[i] != null) mx = Math.max(mx, Math.abs(x[i] - CENTER), Math.abs(y[i] - CENTER));
  }
  return (state.maxRange = Math.ceil(mx * 1.05 * 2) / 2);
}
function fitRange() {
  let mx = 1.5;
  const f0 = Math.max(0, state.frame - state.tail + 1);
  for (const [s, { x, y }] of Object.entries(state.model.series)) {
    if (state.hidden.has(s)) continue;
    for (let i = f0; i <= state.frame; i++) if (x[i] != null) mx = Math.max(mx, Math.abs(x[i] - CENTER), Math.abs(y[i] - CENTER));
  }
  return Math.ceil(mx * 1.12 * 4) / 4;
}
// titolo in evidenza (mai il benchmark, che non è sul grafico)
const focused = () => { const f = state.pinned || state.focus; return f && f !== state.benchmark ? f : null; };
function drawChart() {
  lastDraw = drawRRG($('rrg'), {
    syms: symbols().filter((s) => !state.hidden.has(s)), series: state.model.series, frame: state.frame, tail: state.tail, labels: labelMap(), size: chartWidth($('rrg'), SIZE),
    focus: focused(), range: state.scale === 'max' || state.timer ? maxRange() : fitRange(), provisional: isProvisional(),
  });
}
// frameOnly: cambia solo il periodo mostrato (la performance non dipende dal periodo e non si ridisegna)
function renderRRGView(frameOnly = false) {
  drawChart();
  const m = state.model;
  $('rrgTitle').textContent = `Rotazione relativa · ${state.group} vs ${byLabel() ? label(state.benchmark) : state.benchmark}`;
  $('rrgMeta').innerHTML = `${state.timeframe === 'weekly' ? 'settimanale' : 'giornaliero'} · ${formulaText()}` + (isGlobal() ? ` · ${globalFreshness()}` : isMacro() ? ` · ${macroFreshness()}` : '');
  const fr = $('frame');
  fr.min = minFrame(); fr.max = lastFrame(); fr.value = state.frame;
  $('frameDate').textContent = dIT(m.dates[state.frame]) + (isProvisional() ? ' *' : '');
  fr.setAttribute('aria-valuetext', dIT(m.dates[state.frame]) + (isProvisional() ? ', provvisorio' : ''));
  $('provNote').hidden = !isProvisional();
  const px = state.tableMode === 'px';
  $('rotWrap').hidden = px; $('pxWrap').hidden = !px; $('pxNote').hidden = !px;
  $('tableInfo').dataset.src = px ? 'pxHelp' : 'rotHelp'; // il riquadro «i» spiega la tabella mostrata (1.13.0)
  $('tableTitle').textContent = px ? `Prezzi · ${state.group}` : 'Tabella di rotazione';
  if (px) renderPriceTable(); else renderRotTable();
  if (!frameOnly) { renderPerf(); renderPortfolio(); renderMacroNotes(); }
}
// Dopo il ridisegno di una tabella il focus da tastiera torna sulla stessa riga, spunta o intestazione
function keepFocus(table) {
  const a = document.activeElement;
  if (!a || !table.contains(a)) return () => {};
  const sort = a.dataset && a.dataset.sort, tr = a.closest('tr[data-sym]');
  const sym = tr && tr.dataset.sym, onBox = a.classList.contains('vis');
  return () => {
    let el = null;
    if (sort) el = table.querySelector(`th button[data-sort="${sort}"]`);
    else if (sym) {
      const row = [...table.querySelectorAll('tbody tr[data-sym]')].find((r) => r.dataset.sym === sym);
      el = row && (onBox ? row.querySelector('input.vis') : row);
    }
    if (el) el.focus({ preventScroll: true });
  };
}
function renderRotTable() {
  const f = state.frame, foc = focused();
  const restore = keepFocus($('rotTable'));
  const rows = symbols().filter((s) => state.model.series[s]).map((s) => ({ s, r: stats(state.model.series[s], f, state.tail) })).filter((x) => x.r)
    .sort((a, b) => QORDER[a.r.q] - QORDER[b.r.q] || b.r.dist - a.r.dist);
  $('rotMeta').textContent = `${dIT(state.model.dates[f])}${isProvisional() ? ' (in corso)' : ''}`;
  const dl = (v) => `<span class="dlt ${v > 0 ? 'up' : v < 0 ? 'down' : ''}">${v > 0 ? '▲' : v < 0 ? '▼' : ''}${fmt(Math.abs(v), 2)}</span>`;
  $('rotTable').innerHTML = `<thead><tr><th>Titolo</th><th>Quadrante</th><th class="r">RS-Ratio</th><th class="r">RS-Mom</th><th class="r">Direz.</th><th class="r">Vel.</th><th class="r">Dist.</th><th class="r">${unit()}</th><th>Prima</th></tr></thead><tbody>` +
    rows.map(({ s, r }) => `<tr data-sym="${esc(s)}" class="${foc === s ? 'sel' : ''}${state.hidden.has(s) ? ' off' : ''}" tabindex="0">
      <td title="${esc((byLabel() ? baseSym(s) + ' · ' : '') + ds().tickers[s].name)}"><input type="checkbox" class="vis" data-sym="${esc(s)}" aria-label="Mostra ${esc(label(s))} sul grafico" ${state.hidden.has(s) ? '' : 'checked'}> <span class="sym">${esc(label(s))}</span></td>
      <td><span class="pill q-${QKEY[r.q]}-c"><span class="d"></span>${r.q}</span></td>
      <td class="num r">${fmt(r.x, 2)} ${dl(r.dx)}</td><td class="num r">${fmt(r.y, 2)} ${dl(r.dy)}</td>
      <td class="num r${r.heading != null && r.heading <= 90 ? ' hpos' : ''}"><span class="q-${QKEY[r.q]}-c">${arrow(r.heading)}</span> ${fmt(r.heading, 0)}°</td>
      <td class="num r">${fmt(r.speed, 2)}</td><td class="num r">${fmt(r.dist, 2)}</td><td class="num r">${r.weeks}</td>
      <td>${r.prev ? `<span class="q-${QKEY[r.prev]}-c mini" title="quadrante precedente: ${esc(r.prev)}">${r.prev.slice(0, 3).toUpperCase()}</span>` : ''}</td></tr>`).join('') + '</tbody>';
  $('rotTable').querySelectorAll('tbody tr').forEach((tr) => {
    const s = tr.dataset.sym;
    tr.onmouseenter = () => { if (!state.pinned && !state.hidden.has(s)) { state.focus = s; refreshFocus(); } };
    tr.onmouseleave = () => { if (!state.pinned && state.focus) { state.focus = null; refreshFocus(); } };
    tr.onclick = (e) => { if (e.target.classList.contains('vis')) return; togglePin(s); };
    tr.onkeydown = (e) => { if (e.key === 'Enter') togglePin(s); };
  });
  $('rotTable').querySelectorAll('input.vis').forEach((cb) => cb.onchange = () => {
    const s = cb.dataset.sym;
    if (cb.checked) state.hidden.delete(s); else { state.hidden.add(s); if (state.pinned === s) state.pinned = null; if (state.focus === s) state.focus = null; }
    renderRRGView();
  });
  restore();
}
// ---------- portafoglio di riferimento (universi con un portafoglio, come 1 · Asset class) ----------
// Spiega contro cosa si confronta: componenti, classi, pesi obiettivo (con i cursori) e pesi di oggi
const pw = (v) => fmt(v, Number.isInteger(v) ? 0 : 1) + '%';
function renderPortfolio() {
  const p = grp().portfolio;
  $('ptfPanel').hidden = !p;
  $('ptfLine').hidden = true;
  if (!p) return;
  const d = ds(), w = p.weights;
  const syms = Object.keys(w), classes = p.classes && p.classes.length ? p.classes : null;
  const row = (s) => {
    const t = d.tickers[s], name = `${label(s)}${t ? ' (' + baseSym(s) + ')' : ''}`;
    return `<tr data-sym="${esc(s)}" tabindex="0" class="${focused() === s ? 'sel' : ''}${t ? '' : ' off'}${classes ? ' sub' : ''}">
      <td title="${esc(t ? t.name : s + ': dati mancanti')}"><span class="sym">${esc(label(s))}</span><span class="tk-in">${t ? esc(baseSym(s)) : 'dati mancanti'}</span></td><td class="tk tkcol">${t ? esc(baseSym(s)) : 'dati mancanti'}</td>
      <td class="wcell"><input type="range" class="wsl" min="0" max="100" step="1" value="${w[s]}" data-sym="${esc(s)}" aria-label="Peso obiettivo di ${esc(name)}"${t ? '' : ' disabled'}><input type="number" class="wnum" min="0" max="100" step="1" inputmode="numeric" value="${w[s]}" data-sym="${esc(s)}" aria-label="Peso obiettivo di ${esc(name)}, in percentuale"${t ? '' : ' disabled'}><span class="pct">%</span></td>
      <td class="num r" data-now="${esc(s)}"></td></tr>`;
  };
  const body = classes
    ? classes.map((c, i) => `<tr class="cls"><td class="cn">${esc(c.name)}</td><td class="tkcol"></td><td class="wcell"><span class="wsp"></span><span class="wsum" data-cls="${i}"></span><span class="pct">%</span></td><td class="num r" data-clsnow="${i}"></td></tr>` + c.tickers.map(row).join('')).join('')
    : syms.map(row).join('');
  // somme allineate sotto le caselle dei numeri: uno spazio largo quanto il cursore, poi il valore
  const total = '<tr class="tot"><td>Totale</td><td class="tkcol"></td><td class="wcell"><span class="wsp"></span><span class="wsum" id="ptfTot"></span><span class="pct">%</span></td><td class="num r">100%</td></tr>';
  $('ptfTable').innerHTML = `<thead><tr><th>${classes ? 'Classe e componente' : 'Componente'}</th><th class="tkcol">ETF</th><th title="Il peso ripristinato alla chiusura dell'ultima seduta di ogni mese">Obiettivo</th><th class="r" title="Il peso dopo i movimenti dei prezzi dall'ultimo ribilanciamento">Oggi</th></tr></thead><tbody>${body}${total}</tbody>`;
  // riga: passandoci sopra evidenzia la componente nel grafico, clic o Invio la fissa (come la tabella di rotazione)
  $('ptfTable').querySelectorAll('tbody tr[data-sym]').forEach((tr) => {
    const s = tr.dataset.sym;
    tr.onmouseenter = () => { if (!state.pinned && !state.hidden.has(s) && d.tickers[s]) { state.focus = s; refreshFocus(); } };
    tr.onmouseleave = () => { if (!state.pinned && state.focus) { state.focus = null; refreshFocus(); } };
    tr.onclick = () => { if (d.tickers[s] && s !== state.benchmark) togglePin(s); };
    tr.onkeydown = (e) => { if (e.key === 'Enter') tr.onclick(); };
  });
  // cursore e casella del peso: si muovono insieme; il portafoglio si ricalcola subito, il salvataggio a fine gesto
  $('ptfTable').querySelectorAll('input.wsl, input.wnum').forEach((el) => {
    const s = el.dataset.sym;
    const pair = el.closest('td').querySelector(el.classList.contains('wsl') ? 'input.wnum' : 'input.wsl');
    el.oninput = () => {
      if (el.value === '') return; // casella vuota mentre si scrive
      const v = Math.min(100, Math.max(0, Math.round(+el.value)));
      if (!Number.isFinite(v)) return;
      pair.value = v;
      if (w[s] === v) return;
      w[s] = v;
      updatePortfolioText(); schedulePortfolio();
    };
    el.onchange = () => { el.value = w[s]; pair.value = w[s]; savePortfolio(p); };
    // il gesto sul cursore non fissa la riga, Invio nella casella neppure
    el.onclick = (e) => e.stopPropagation();
    el.onkeydown = (e) => e.stopPropagation();
  });
  $('ptfNorm').onclick = () => setPortfolioWeights(p, toHundred(w));
  $('ptfReset').onclick = () => setPortfolioWeights(p, { ...p.defaults });
  updatePortfolioText();
}
// testi e numeri del pannello, aggiornati sul posto (senza ricostruire la tabella mentre si trascina un cursore)
function updatePortfolioText() {
  const p = grp().portfolio;
  if (!p) return;
  const w = p.weights, syms = Object.keys(w), classes = p.classes && p.classes.length ? p.classes : null;
  const isPtf = state.benchmark === p.key, custom = ptfCustom(p), tot = ptfTotal(p);
  const sum = (list, src) => list.reduce((t, s) => t + (src[s] || 0), 0);
  const eff = (v) => (tot ? (100 * v) / tot : 0); // peso effettivo: in proporzione al totale
  // riga sopra il grafico: solo le classi (o componenti) con un peso
  const mix = classes ? classes.filter((c) => sum(c.tickers, w) > 0).map((c) => `${c.name} ${pw(eff(sum(c.tickers, w)))}`) : syms.filter((s) => w[s] > 0).map((s) => `${label(s)} ${pw(eff(w[s]))}`);
  const who = custom ? 'il <b>tuo portafoglio</b>' : 'un <b>portafoglio di esempio</b>';
  $('ptfLine').innerHTML = mix.length ? `Contro ${who}: ${esc(mix.join(' · '))}.` : `Contro ${who}: tutti i pesi sono a 0, quindi il portafoglio è vuoto. Sposta un cursore sotto il grafico.`;
  $('ptfLine').hidden = !isPtf;
  $('ptfMeta').textContent = `${syms.length} componenti · ribilanciato a fine mese${custom ? ' · pesi tuoi' : ''}`;
  $('ptfWhat').innerHTML = isPtf
    ? `Benchmark: ${who} con le ${syms.length} componenti qui sotto. Sposta i cursori per adattarlo al tuo.`
    : `Questo universo è formato dalle componenti ${custom ? 'del <b>tuo portafoglio</b>' : 'di un <b>portafoglio di esempio</b>'}, ma ora le confronti con <b>${esc(label(state.benchmark))}</b>: i cursori cambiano il portafoglio, non questo grafico. <button type="button" class="mini" id="ptfUse">Confronta con il portafoglio</button>`;
  if ($('ptfUse')) $('ptfUse').onclick = () => { $('benchSel').value = p.key; $('benchSel').dispatchEvent(new Event('change')); };
  const now = (s) => (w[s] > 0 ? (p.now[s] == null ? '—' : fmt(p.now[s], 1) + '%') : '0%');
  $('ptfTable').querySelectorAll('[data-now]').forEach((td) => { td.textContent = now(td.dataset.now); });
  if (classes) classes.forEach((c, i) => {
    const a = $('ptfTable').querySelector(`[data-cls="${i}"]`), b = $('ptfTable').querySelector(`[data-clsnow="${i}"]`);
    if (a) a.textContent = fmt(sum(c.tickers, w), 0);
    if (b) b.textContent = sum(c.tickers, w) > 0 ? fmt(sum(c.tickers, p.now), 1) + '%' : '0%';
  });
  const off = tot !== 100;
  $('ptfTot').textContent = fmt(tot, 0);
  $('ptfTot').classList.toggle('warn', off);
  $('ptfTotNote').innerHTML = !tot ? 'Serve almeno un peso sopra zero: il grafico resta sull\'ultimo portafoglio valido.'
    : off ? `Il totale è ${pw(tot)}: i pesi valgono in proporzione (per esempio ${pw(w[syms[0]])} vale ${pw(eff(w[syms[0]]))}).` : '';
  $('ptfTotNote').hidden = !off;
  $('ptfNorm').hidden = !off || !tot;
  $('ptfReset').disabled = !custom;
  // definizioni di «Obiettivo» e «Oggi» nei title delle intestazioni e nella guida (1.13.0)
  $('ptfFoot').innerHTML = (custom ? '' : 'Pesi indicativi, non una raccomandazione. ') +
    `Ultimo ribilanciamento: ${dIT(p.rebalanced)}.` +
    (p.missing && p.missing.length ? ` Senza ${esc(p.missing.map(label).join(', '))} per dati mancanti: i pesi delle altre componenti sono riproporzionati.` : '');
}
// ricalcolo al massimo una volta per fotogramma mentre si trascina un cursore
let ptfFrame = 0;
function schedulePortfolio() {
  if (!ptfFrame) ptfFrame = requestAnimationFrame(() => { ptfFrame = 0; applyPortfolio(); });
}
function applyPortfolio() {
  const p = grp().portfolio;
  if (!p || !ptfTotal(p)) return; // con tutti i pesi a zero resta l'ultimo portafoglio valido
  computePortfolio(ds(), p);
  if (state.benchmark === p.key) {
    state.modelKey = ''; // è cambiato il benchmark: si ricalcola la rotazione, restando sulla stessa data
    recompute(false, false);
    renderRRGView(true); renderPerf();
  }
  updatePortfolioText();
}
function setPortfolioWeights(p, weights) {
  Object.assign(p.weights, weights);
  $('ptfTable').querySelectorAll('input.wsl, input.wnum').forEach((el) => { el.value = p.weights[el.dataset.sym]; });
  applyPortfolio(); updatePortfolioText(); savePortfolio(p);
}
// nel browser si salvano solo pesi diversi dall'esempio (e utilizzabili)
function savePortfolio(p) {
  store.set(p.saveKey, ptfCustom(p) && ptfTotal(p) ? { ...p.weights } : null);
}
let perfZoom = null;
function renderPerf() {
  const d = ds();
  drawPerf($('perf'), {
    zoom: perfZoom,
    dates: d.dates, closes: Object.fromEntries(Object.entries(d.tickers).map(([s, t]) => [s, t.close])), labels: labelMap(), width: chartWidth($('perf'), 640),
    syms: symbols().filter((s) => !state.hidden.has(s)), bench: state.benchmark, focus: focused(), days: state.perfDays,
    tipEl: $('perfTip'), wrapEl: $('perfWrap'), legendEl: $('perfLegend'),
  });
}
// aggiorna solo ciò che dipende dall'evidenza (più leggero durante l'hover)
function refreshFocus() {
  drawChart();
  const foc = focused();
  for (const id of ['rotTable', 'monTable', 'ptfTable']) $(id).querySelectorAll('tbody tr').forEach((tr) => tr.classList.toggle('sel', tr.dataset.sym === foc));
  renderPerf();
}
function togglePin(s) {
  state.pinned = state.pinned === s ? null : s;
  if (state.pinned) state.hidden.delete(s); // fissare un titolo nascosto lo rimostra
  state.focus = null;
  renderRRGView();
}
function focusSymbol(s) {
  state.hidden.delete(s);
  state.pinned = s; state.focus = null;
  setView('rrg');
}

// Cerca un titolo per ticker (con o senza suffisso di borsa) o etichetta, prima nell'universo aperto;
// poi negli altri universi, uno alla volta (prima quelli USA): titoli, poi benchmark (SPY, QQQ, ACWI, Liquidità:
// { bench: true }); infine per una parola del nome (TESLA). tickerOnly: solo il ticker, senza etichette né nomi
function findSymbol(v, tickerOnly = false) {
  const MK = { US: 0, global: 1, macro: 2 };
  const names = Object.keys(state.groups);
  names.sort((a, b) => (a === state.group ? -1 : b === state.group ? 1 : MK[state.groups[a].market] - MK[state.groups[b].market]));
  // tickerOnly: solo il ticker intero (CAC apre l'indice CAC 40, CAC.PA l'ETF)
  const exact = (g, s) => (tickerOnly ? [s] : [s, baseSym(s), labelOf(g.ds, s)]).some((x) => x.toUpperCase() === v);
  const byName = (g, s) => v.length >= 3 && (g.ds.tickers[s].name || '').toUpperCase().split(/[^A-Z0-9&+-]+/).some((w) => w.startsWith(v));
  const scan = (match, list, among = names) => {
    for (const name of among) {
      const g = state.groups[name];
      const sym = list(g).find((s) => g.ds.tickers[s] && match(g, s));
      if (sym) return { group: name, sym };
    }
    return null;
  };
  // prima l'universo attuale (titoli, poi benchmark: SPY con i settori resta il benchmark dei settori), poi gli altri
  const cur = names.slice(0, 1), rest = names.slice(1);
  const bench = (among) => { const b = scan(exact, (g) => g.benchmarks, among); return b && { ...b, bench: true }; };
  const each = () => { for (const n of rest) { const h = scan(exact, (g) => g.tickers, [n]) || bench([n]); if (h) return h; } return null; };
  return scan(exact, (g) => g.tickers, cur) || bench(cur) || each() || (tickerOnly ? null : scan(byName, (g) => g.tickers));
}

// Data dei dati globali e ritardo rispetto all'ultima seduta chiusa di Borsa Italiana
function globalFreshness() {
  const g = state.global;
  const lag = MILAN.sessionsBetween(g.asOf, MILAN.expectedSession(new Date(), PUBLISH_EU));
  const badge = lag === 0 ? '' : ` <span class="fresh ${lag === 1 ? 'late' : 'stale'}">${lag} ${lag === 1 ? 'seduta' : 'sedute'} indietro</span>`;
  const n = g.repaired ? g.repaired.length : 0;
  const fixed = n ? ` · <span title="${esc(g.repaired.map((r) => `${r.sym} ${dIT(r.date)}: ${r.from} → ${r.to}`).join('\n'))}">${n} ${n === 1 ? 'prezzo anomalo corretto' : 'prezzi anomali corretti'}</span>` : '';
  return `ETF in euro, dati al ${dIT(g.asOf)}${badge}${fixed}${missTxt(g)}`;
}

const MESI = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
const monthIT = (ym) => `${MESI[+ym.slice(5, 7) - 1]} ${ym.slice(0, 4)}`;
// Data degli asset reali (calendario NYSE) e ultimo CPI disponibile, con la data di uscita
function macroFreshness() {
  const m = state.macro;
  const lag = sessionsBetween(m.asOf, expectedSession(new Date(), PUBLISH_US));
  const badge = lag === 0 ? '' : ` <span class="fresh ${lag === 1 ? 'late' : 'stale'}">${lag} ${lag === 1 ? 'seduta' : 'sedute'} indietro</span>`;
  const last = m.cpi && m.cpi.months ? Object.keys(m.cpi.months).sort().at(-1) : null;
  const cpi = last && m.cpi.releases[last] ? ` · CPI di ${monthIT(last)}, uscito il ${dIT(m.cpi.releases[last])}` : '';
  const n = m.repaired ? m.repaired.length : 0;
  const fixed = n ? ` · <span title="${esc(m.repaired.map((r) => `${r.sym} ${dIT(r.date)}: ${r.from} → ${r.to}`).join('\n'))}">${n} ${n === 1 ? 'prezzo anomalo corretto' : 'prezzi anomali corretti'}</span>` : '';
  return `ETF e bitcoin in dollari, dati al ${dIT(m.asOf)}${badge}${cpi}${fixed}${missTxt(m)}`;
}

// ---------- asset reali: come leggere il benchmark scelto (la tabella con tutti i benchmark è in index.html) ----------
function renderMacroNotes() {
  const on = isMacro();
  $('mxPanel').hidden = !on;
  if (!on) return;
  const rows = [...$('mxTable').querySelectorAll('tbody tr[data-b]')];
  let now = null;
  for (const tr of rows) {
    const b = tr.dataset.b, ok = grp().benchmarks.includes(b);
    tr.hidden = !ok; // un benchmark assente dai dati (per esempio il CPI se FRED non ha risposto) non compare
    tr.classList.toggle('sel', b === state.benchmark);
    if (b === state.benchmark) now = tr;
    tr.onclick = () => { if (ok && b !== state.benchmark) { $('benchSel').value = b; $('benchSel').dispatchEvent(new Event('change')); } };
    tr.onkeydown = (e) => { if (e.key === 'Enter') tr.onclick(); };
  }
  // la spiegazione del benchmark scelto è nella sua riga, evidenziata (1.13.0)
  $('mxNow').innerHTML = `Ora il benchmark è <b>${esc(label(state.benchmark))}</b>${now ? ` (${esc(now.dataset.b === 'DXY_INV' ? '1/DXY' : now.dataset.b)})` : ''}: clic su una riga per cambiarlo.`;
  $('mxMeta').textContent = `${grp().benchmarks.length} benchmark · clic su una riga per cambiarlo`;
}

// animazione
function stop() {
  if (!state.timer) return;
  clearInterval(state.timer); state.timer = null;
  $('playBtn').textContent = '▶ PLAY';
  if (state.view === 'rrg') renderRRGView();
}
function play() {
  if (state.timer) { stop(); return; }
  if (state.frame >= lastFrame()) state.frame = Math.max(minFrame(), lastFrame() - (state.timeframe === 'weekly' ? 52 : 126));
  $('playBtn').textContent = '❚❚ STOP';
  state.timer = setInterval(() => {
    if (state.frame >= lastFrame()) { stop(); return; }
    state.frame++;
    renderRRGView(true);
  }, state.timeframe === 'weekly' ? 450 : 120);
}
function step(k) {
  stop();
  $('rrgTip').hidden = true;
  state.frame = Math.max(minFrame(), Math.min(lastFrame(), state.frame + k));
  renderRRGView(true);
}

// ---------- navigazione e controlli ----------
function setView(v, silent) {
  if (v === 'idx' && !state.indices) v = 'mon'; // senza config/indices.json la pagina Indici non c'è (la scheda è nascosta)
  if (v === 'emg' && !state.emerging) v = 'mon'; // lo stesso per gli Emergenti senza config/emerging.json
  const from = state.view;
  closeInfo(); // un riquadro «i» aperto non resta sopra la vista nuova
  state.view = v;
  if (v !== 'rrg') stop();
  document.querySelectorAll('.fnkeys button[data-view]').forEach((b) => {
    const on = b.dataset.view === v;
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
  });
  for (const id of VIEWS) $('v-' + id).hidden = id !== v;
  $('filters').hidden = v !== 'rrg';
  syncHash(v, silent, from);
  renderAll();
}
// indirizzo della vista: #mon, #XLU (vista 4), #tit-XLU (vista 5 con il settore). Un cambio di vista o di settore
// aggiunge una voce alla cronologia, così il tasto Indietro torna alla vista di prima; all'avvio e quando l'indirizzo
// arriva già dal tasto Indietro si sostituisce solo la voce attuale
function syncHash(v, silent, from) {
  const hash = v === 'sec' ? '#' + state.bottom.sector() : v === 'tit' ? '#tit-' + state.bottom.sector() : v === 'emg' && state.emerging ? '#emg-' + state.emerging.selected() : '#' + v;
  if (location.hash === hash) return;
  try { if (!silent && from && (from !== v || v === 'sec' || v === 'tit' || v === 'emg')) history.pushState(null, '', hash); else history.replaceState(null, '', hash); } catch { /* cornice che non lo consente */ }
}
function segPress(id, attr, value) {
  document.querySelectorAll(`#${id} button`).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset[attr] === String(value))));
}
function syncControls() {
  $('groupSel').value = state.group;
  fillBenchmarks();
  $('benchSel').value = state.benchmark;
  segPress('tfSeg', 'tf', state.timeframe);
  segPress('formulaSeg', 'formula', state.formula);
  segPress('tailSeg', 'tail', state.tail);
  segPress('scaleSeg', 'scale', state.scale);
  segPress('perfSeg', 'days', state.perfDays);
  segPress('tableSeg', 'mode', state.tableMode);
}
// guida: <dialog> modale (il resto della pagina è inerte); alla chiusura il focus torna a chi l'ha aperta
let helpOpener = null;
const narrow = () => window.innerWidth < 600;
let cmdErrTimer = null;
function setPlaceholder() {
  $('cmd').placeholder = window.innerWidth < 900 ? 'Ticker o nome: XLU, ORO, HELP' : 'Ticker, nome o vista: XLU, ORO, NDX, XLK TIT, HELP';
}
// ---------- tema chiaro o scuro (sistema «Terminale ambra», come Bond Ladder) ----------
// Attributo su <html>: i colori li cambia solo il CSS, quindi grafici e tabelle non si ridisegnano.
const THEME_KEY = 'antigravity-theme'; // condivisa fra le app del sito: 'dark' | 'light'
const isLight = () => document.documentElement.getAttribute('data-theme') === 'light';
function setTheme(light) {
  document.documentElement.setAttribute('data-theme', light ? 'light' : 'dark');
  $('themeBtn').setAttribute('aria-checked', String(light));
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', light ? '#ffffff' : '#000000');
  try { localStorage.setItem(THEME_KEY, light ? 'light' : 'dark'); } catch { /* navigazione privata */ }
}
function openHelp(open) {
  const d = $('helpModal');
  // la guida completa si apre alla sezione della vista in uso
  $('guideLink').href = 'guida.html#' + (VIEWS.includes(state.view) ? state.view : 'inizio');
  if (open && !d.open) { helpOpener = document.activeElement; d.showModal(); $('helpClose').focus(); }
  else if (!open && d.open) d.close();
}

// Sul telefono i title non si aprono: al tocco su un'intestazione, una voce della Situazione o una legenda con una
// spiegazione, il testo compare in un riquadro sotto (si chiude toccando altrove). Righe, bottoni e link restano ai loro clic.
function bindTapTips() {
  const tip = document.createElement('div');
  tip.className = 'taptip'; tip.hidden = true; tip.setAttribute('role', 'status');
  document.body.append(tip);
  let on = null;
  const hide = () => { tip.hidden = true; on = null; };
  // in fase di cattura: un valore con spiegazione dentro una riga che apre il settore o l'indice mostra la spiegazione
  // e non apre la riga (si apre toccando il nome)
  document.addEventListener('click', (e) => {
    const touch = e.pointerType === 'touch' || (window.matchMedia && matchMedia('(hover: none)').matches);
    if (!touch) { if (on) hide(); return; }
    const el = e.target.closest('[title]');
    if (!el || el === on || el.closest('a, button, select, input, label, .acard, svg') || el.matches('tr')) { hide(); return; }
    const row = el.closest('tr[data-sym], tr[data-s], tr[data-ix]');
    if (row) e.stopPropagation();
    on = el;
    tip.textContent = el.getAttribute('title') + (row ? ' (Tocca il nome per aprire.)' : '');
    tip.hidden = false;
    const r = el.getBoundingClientRect(), w = Math.min(320, innerWidth - 24);
    tip.style.width = w + 'px';
    tip.style.left = Math.max(12, Math.min(innerWidth - w - 12, r.left)) + 'px';
    const below = r.bottom + 6, h = tip.offsetHeight;
    tip.style.top = (below + h > innerHeight - 8 ? Math.max(8, r.top - h - 6) : below) + 'px';
  }, true);
  addEventListener('scroll', hide, { passive: true });
}

function bind() {
  bindTapTips();
  bindInfo(); // bottoni «i» delle spiegazioni (1.13.0)
  document.querySelectorAll('.fnkeys button[data-view]').forEach((b) => b.onclick = () => setView(b.dataset.view));
  $('groupSel').onchange = (e) => {
    state.group = e.target.value; store.set('group', state.group);
    state.benchmark = pickBenchmark(state.group);
    state.hidden.clear(); state.pinned = null; state.focus = null;
    syncControls(); recompute(true);
  };
  $('benchSel').onchange = (e) => {
    state.benchmark = e.target.value; store.set('bench.' + state.group, state.benchmark);
    if (state.pinned === state.benchmark) state.pinned = null;
    if (state.focus === state.benchmark) state.focus = null;
    recompute(true);
  };
  const seg = (id, attr, apply) => document.querySelectorAll(`#${id} button`).forEach((b) => b.onclick = () => { apply(b.dataset[attr]); syncControls(); });
  seg('tfSeg', 'tf', (v) => { state.timeframe = v; store.set('timeframe', v); recompute(true); });
  seg('formulaSeg', 'formula', (v) => { state.formula = v; store.set('formula', v); recompute(false); });
  seg('tableSeg', 'mode', (v) => { state.tableMode = v; renderRRGView(); });
  seg('tailSeg', 'tail', (v) => { state.tail = +v; store.set('tail', state.tail); renderAll(); });
  seg('scaleSeg', 'scale', (v) => { state.scale = v; store.set('scale', v); renderAll(); });
  // un pulsante del periodo, anche quello già scelto, toglie lo zoom
  seg('perfSeg', 'days', (v) => { state.perfDays = +v; store.set('perfDays', state.perfDays); perfZoom.reset(); renderPerf(); });
  perfZoom = zoomGroup('perf', { lens: $('perfLens'), chips: [$('perfZoom')], back: () => document.querySelector('#perfSeg [aria-pressed="true"]'), onChange: renderPerf });
  perfZoom.attach($('perf'));
  $('frame').oninput = (e) => { stop(); state.frame = +e.target.value; renderRRGView(true); };
  $('playBtn').onclick = play;

  const svg = $('rrg'), tip = $('rrgTip');
  const showTip = (sym, e) => {
    const r = stats(state.model.series[sym], state.frame, state.tail);
    if (!r) { tip.hidden = true; return; }
    tip.innerHTML = `<div class="row"><b>${esc(label(sym))}</b><span>${esc((byLabel() ? baseSym(sym) + ' · ' : '') + ds().tickers[sym].name)}</span></div>
      <div class="row"><span>Quadrante</span><b class="q-${QKEY[r.q]}-c">${r.q}</b></div>
      <div class="row"><span>RS-Ratio</span><b>${fmt(r.x, 2)}</b></div><div class="row"><span>RS-Momentum</span><b>${fmt(r.y, 2)}</b></div>
      <div class="row"><span>Direzione</span><b>${fmt(r.heading, 0)}°</b></div><div class="row"><span>Nel quadrante da</span><b>${r.weeks} ${unit()}</b></div>`;
    placeTip(tip, $('rrgWrap'), e);
  };
  svg.addEventListener('pointermove', (e) => {
    if (!lastDraw || e.pointerType === 'touch') return;
    const h = nearestHead(svg, lastDraw.heads, e);
    const sym = h ? h.sym : null;
    if (!state.pinned && sym !== state.focus) { state.focus = sym; refreshFocus(); }
    if (!h) { tip.hidden = true; return; }
    showTip(sym, e);
  });
  svg.addEventListener('pointerleave', (e) => {
    if (e.pointerType === 'touch') return;
    tip.hidden = true;
    if (!state.pinned && state.focus) { state.focus = null; refreshFocus(); }
  });
  // clic o tocco: fissa il punto più vicino (o lo sgancia); sul vuoto sgancia quello fissato
  svg.addEventListener('click', (e) => {
    const h = lastDraw ? nearestHead(svg, lastDraw.heads, e) : null;
    if (h) { togglePin(h.sym); if (state.pinned) showTip(h.sym, e); else tip.hidden = true; }
    else { tip.hidden = true; if (state.pinned) togglePin(state.pinned); }
  });

  $('helpBtn').onclick = () => openHelp(true);
  $('introClose').onclick = () => { $('intro').hidden = true; store.set('introSeen', true); const t = document.querySelector('.fnkeys button[aria-selected="true"]'); if (t) t.focus(); };
  $('introHelp').onclick = () => openHelp(true);
  $('helpClose').onclick = () => openHelp(false);
  // clic sullo sfondo scuro: il bersaglio è il <dialog> ma il punto è fuori dal riquadro
  $('helpModal').addEventListener('click', (e) => {
    if (e.target !== $('helpModal')) return;
    const r = $('helpModal').getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) openHelp(false);
  });
  $('helpModal').addEventListener('close', () => {
    const back = helpOpener && document.contains(helpOpener) && helpOpener !== document.body ? helpOpener : $('helpBtn');
    helpOpener = null;
    back.focus();
  });
  // scorciatoie da un tasto: si possono spegnere (WCAG 2.1.4)
  $('kbToggle').checked = state.shortcuts;
  $('kbToggle').onchange = (e) => { state.shortcuts = e.target.checked; store.set('shortcuts', state.shortcuts); };
  // schede: frecce, Home e Fine spostano il focus e aprono la vista
  document.querySelector('.fnkeys').addEventListener('keydown', (e) => {
    const tabs = [...document.querySelectorAll('.fnkeys [role=tab]')];
    const i = tabs.indexOf(e.target);
    if (i < 0) return;
    const k = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (k == null) return;
    e.preventDefault(); e.stopPropagation();
    const t = tabs[(k + tabs.length) % tabs.length];
    setView(t.dataset.view);
    t.focus();
  });
  $('themeBtn').onclick = () => setTheme(!isLight());
  $('cvdBtn').onclick = () => {
    const on = document.documentElement.classList.toggle('cvd');
    $('cvdBtn').setAttribute('aria-pressed', String(on));
    store.set('cvd', on);
  };

  document.addEventListener('keydown', (e) => {
    if ($('helpModal').open) return; // la guida gestisce da sola Esc e il focus
    if (e.key === 'Escape') {
      if (state.pinned || state.focus) { state.pinned = null; state.focus = null; if (state.view === 'rrg') renderRRGView(); }
      return;
    }
    if (!state.shortcuts || e.target.closest('input, select, textarea') || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === '?') { openHelp(true); return; }
    if (e.key === '/') { e.preventDefault(); $('cmd').focus(); return; }
    const idx = e.key === '0' ? 9 : e.key === 'a' || e.key === 'A' ? 10 : e.key === 'p' || e.key === 'P' ? 11 : +e.key - 1; // tasti 1-9, poi 0 per la decima vista, A per l'Analisi e P per le Previsioni
    if (VIEWS[idx]) { setView(VIEWS[idx]); return; }
    if (state.view === 'rrg') {
      if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
      if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
      // Spazio avvia l'animazione solo se il focus non è su un elemento attivabile (bottone, riga, link)
      if (e.key === ' ' && !e.target.closest('button, a, summary, [tabindex]')) { e.preventDefault(); play(); }
    }
  });

  $('cmdForm').onsubmit = (e) => {
    e.preventDefault();
    const v = $('cmd').value.trim().toUpperCase().replace(/\s*<GO>$|\s+GO$/, '');
    $('cmd').value = '';
    // un nuovo comando toglie l'avviso di quello non trovato
    clearTimeout(cmdErrTimer); $('cmdForm').classList.remove('err'); setPlaceholder();
    const words = { MON: 'mon', MONITOR: 'mon', RRG: 'rrg', ROT: 'rrg', ROTAZIONE: 'rrg', BTM: 'btm', BOTTOM: 'btm', MAP: 'btm', SEC: 'sec', SETTORE: 'sec', ALRT: 'alr', ALERT: 'alr', IDX: 'idx', INDICI: 'idx', TIT: 'tit', TITOLI: 'tit', EMG: 'emg', EMERGENTI: 'emg', VIX: 'vix', VOLATILITA: 'vix', VOLATILITÀ: 'vix', ATH: 'ath', MAX: 'ath', MASSIMI: 'ath', MASSIMO: 'ath', BOLLE: 'ath', ANA: 'ana', ANALISI: 'ana', BACKTEST: 'ana', RISCHIO: 'ana', FLUSSI: 'ana', FC: 'fc', PREV: 'fc', PREVISIONI: 'fc', TARGET: 'fc' };
    if (!v) return;
    if (v === 'HELP' || v === 'GUIDA') { openHelp(true); return; }
    if (['CHIARO', 'SCURO', 'TEMA'].includes(v)) { setTheme(v === 'TEMA' ? !isLight() : v === 'CHIARO'); return; }
    if (words[v]) { setView(words[v]); return; }
    if (state.bottom.isSector(v)) { state.bottom.openSector(v); return; }
    // nomi comuni delle industrie: SEMI e SEMICONDUTTORI aprono il SOXX
    const IND_ALIAS = { SEMI: 'SOXX', SEMICONDUTTORI: 'SOXX', SEMICONDUCTORS: 'SOXX' };
    if (IND_ALIAS[v] && state.bottom.isSector(IND_ALIAS[v])) { state.bottom.openSector(IND_ALIAS[v]); return; }
    // settore + vista: XLK TIT apre i titoli di XLK, XLU SEC il suo dettaglio
    const [w1, w2, ...rest] = v.split(/\s+/);
    // indice emergente + EMG: KOSPI200 EMG (o KOSPI EMG, EMG KOSPI200) apre la vista 7 su quell'indice
    const EMG_ALIAS = { KOSPI: 'KOSPI200', IBOVESPA: 'IBOV', NIFTY: 'NIFTY50', HANGSENG: 'HSI', TAIWAN: 'TWN', CSI: 'CSI300' };
    const emK = w2 && !rest.length && state.emerging && (words[w2] === 'emg' ? w1 : words[w1] === 'emg' ? w2 : null);
    if (emK && state.emerging.keys.includes(EMG_ALIAS[emK] || emK)) { state.emerging.open(EMG_ALIAS[emK] || emK); setView('emg'); return; }
    if (w2 && !rest.length && words[w2] && state.bottom.isSector(w1)) {
      state.bottom.selectSector(w1);
      if (words[w2] === 'sec') state.bottom.openSector(w1); else setView(words[w2]);
      return;
    }
    // un indice della pagina Indici (DAX, SMI, NDX, CAC…) prima delle etichette, dei ticker senza la borsa e dei nomi degli
    // ETF della rotazione, ma non di un ticker scritto per intero
    // nomi comuni degli indici: KOSPI apre il KOSPI 200, NIKKEI il Nikkei 225…
    const IX_ALIAS = { KOSPI: 'KOSPI200', NIKKEI: 'N225', NASDAQ: 'NDX', DOW: 'DJI', RUSSELL: 'RUT', IBOVESPA: 'IBOV', NIFTY: 'NIFTY50', HANGSENG: 'HSI' };
    if (state.indices && IX_ALIAS[v] && state.indices.isIndex(IX_ALIAS[v])) { state.indices.open(IX_ALIAS[v]); setView('idx'); return; }
    if (state.indices && state.indices.isIndex(v) && !findSymbol(v, true)) { state.indices.open(v); setView('idx'); return; }
    const hit = findSymbol(v);
    // cambia universo e benchmark (e li ricorda) solo se serve
    const switchTo = (group, bench) => {
      if (group === state.group && bench === state.benchmark) return;
      state.group = group; store.set('group', group);
      state.benchmark = bench; store.set('bench.' + group, bench);
      state.hidden.clear(); state.pinned = null; state.focus = null;
      syncControls(); recompute(true);
    };
    if (hit && hit.bench) { switchTo(hit.group, hit.sym); setView('rrg'); return; } // un benchmark: la rotazione contro di lui
    if (hit) {
      const g = state.groups[hit.group];
      let b = hit.group === state.group ? state.benchmark : pickBenchmark(hit.group);
      // il titolo cercato è il benchmark: si passa a un altro benchmark per poterlo vedere sul grafico
      if (b === hit.sym) b = [g.defaultBenchmark, ...g.benchmarks].find((x) => x !== hit.sym) || b;
      switchTo(hit.group, b);
      focusSymbol(hit.sym);
      return;
    }
    // un indice della pagina Indici (NDX, N225, SMI…), se non è già un ticker della rotazione
    if (state.indices && state.indices.isIndex(v)) { state.indices.open(v); setView('idx'); return; }
    const gone = !state.global || !state.macro ? ` (prezzi ${!state.global ? 'degli ETF in euro' : 'degli asset reali'} non arrivati)` : '';
    $('cmd').placeholder = narrow() ? `"${v}" non trovato${gone} · prova HELP` : `"${v}" non trovato${gone}. Prova un ticker (XLU${state.global ? ', SWDA' : ''}), un nome (${state.macro || state.global ? 'ORO, ' : ''}TESLA), MON, ROT o HELP`;
    $('cmdForm').classList.add('err');
    clearTimeout(cmdErrTimer);
    cmdErrTimer = setTimeout(() => { $('cmdForm').classList.remove('err'); setPlaceholder(); }, 4000);
  };
}

// ---------- versione locale (scripts/local.js) ----------
// Pulsante «Aggiorna dati»: il server locale lancia gli script di scaricamento; a fine corsa la pagina si ricarica
// con i dati nuovi. Su GitHub Pages /api/local non esiste e il pulsante resta nascosto.
isLocal().then((local) => {
  if (!local) return;
  const btn = $('updBtn');
  btn.hidden = false;
  let timer = null;
  const show = (j) => {
    const steps = j.steps || [], done = steps.filter((x) => x.status !== 'pending' && x.status !== 'running').length;
    const cur = steps.find((x) => x.status === 'running');
    if (j.running) {
      btn.textContent = `Aggiorno ${done + 1}/${steps.length}…`;
      btn.title = cur ? `In corso: ${cur.name}` : 'Aggiornamento in corso';
      btn.disabled = true;
      return true;
    }
    if (j.finishedAt) {
      const bad = steps.filter((x) => x.status === 'error');
      btn.textContent = bad.length ? `Ricarica (${bad.length} errori)` : 'Ricarica';
      btn.title = bad.length ? `Non aggiornati: ${bad.map((x) => x.name).join(', ')}. Restano i dati di prima per quei file.` : 'Dati aggiornati: ricarica la pagina per vederli';
      btn.disabled = false;
      btn.onclick = () => location.reload();
    }
    return false;
  };
  const poll = () => updateStatus().then((j) => { if (!show(j)) { clearInterval(timer); timer = null; } }).catch(() => {});
  btn.onclick = () => {
    btn.disabled = true;
    startUpdate().then(() => { if (!timer) timer = setInterval(poll, 3000); poll(); }).catch((e) => { btn.disabled = false; btn.title = `Non partito: ${e.message}`; });
  };
  // un aggiornamento già in corso (lanciato da un'altra scheda o all'avvio)
  updateStatus().then((j) => { if (j.running) { show(j); timer = setInterval(poll, 3000); } }).catch(() => {});
});
