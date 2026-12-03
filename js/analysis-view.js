/*
 * analysis-view.js — scheda «A Analisi»: tre pannelli di approfondimento, solo contesto (non cambiano stati né alert).
 *
 *  1. Backtest onesto: i trigger degli 11 settori con tre regole per il livello blu (livelli fissi di oggi, scelti
 *     guardando tutta la storia; livelli calcolati solo sul passato; gli stessi con il minimo di un titolo), rendimenti
 *     dopo il segnale contro SPY negli stessi giorni, segnali raggruppati in episodi e intervallo di confidenza a blocchi.
 *  2. Rischio: volatilità realizzata e sua posizione nella storia, beta e correlazione con SPY, calo massimo a un anno,
 *     matrice delle correlazioni tra settori e correlazione media nel tempo.
 *  3. Flussi e derivati (data/flows.json, scripts/fetch_flows.js): volume relativo, volume dei rialzi contro i ribassi,
 *     volatilità implicita at-the-money degli ETF, put/call degli ETF (Yahoo) e del mercato (Cboe).
 */
import { breadthSeries, priceSeries, runMachine, median, SECTOR_KEYS } from './signals.js';
import {
  walkForwardLevel, stockFloorLevel, triggerOutcomes, summarize, baseline, clusterEpisodes,
  realizedVol, downsideVol, lastPercentile, corrBeta, corrMatrix, avgCorrSeries, maxDrawdown,
  relVolume, upDownVolume, zLast, smaTail,
  relativeRanking, ratioSeries, ratioRegime, breadthJumps, dispersionSeries, corrDrop, chaikinMoneyFlow, etfFlows, pcWindows,
} from './analytics.js';
import { esc, fmt, sgnP, pct, dIT } from './format.js';

const NAMES = { XLK: 'Tecnologia', XLC: 'Comunicazione', XLY: 'Discrezionali', XLP: 'Beni di consumo', XLE: 'Energia', XLF: 'Finanziari', XLV: 'Salute', XLI: 'Industriali', XLB: 'Materiali', XLRE: 'Immobiliare', XLU: 'Utility', SOXX: 'Semiconduttori', SPY: 'S&P 500' };
const H = { '1M': 21, '3M': 63, '6M': 126 };
export const VARIANTS = {
  fixed: { label: 'Livelli fissi di oggi', note: 'scelti guardando tutta la storia: risultato ottimistico per costruzione' },
  wf: { label: 'Livelli solo dal passato', note: '3° percentile della breadth fino a quel giorno, dopo 3 anni di storia' },
  wf1: { label: 'Dal passato + minimo 1 titolo', note: 'come sopra, ma il livello non scende mai sotto un titolo (100/n punti)' },
};

/**
 * Esiti dei trigger di tutti i settori per una regola del livello blu.
 * @returns {{items: {s: string, t: number, r: number|null, b: number|null, x: number|null}[], first: Record<string, number>}}
 */
export function backtest(PX, BR, config, variant, h) {
  const items = [], first = {};
  for (const s of SECTOR_KEYS) {
    const br = BR[s], b = br.pct200;
    const L = variant === 'fixed' ? config.blue[s] : variant === 'wf' ? walkForwardLevel(b) : stockFloorLevel(walkForwardLevel(b), br.n);
    const m = runMachine(PX[s], br, L, config.params);
    first[s] = m.days.findIndex((d) => d != null);
    for (const o of triggerOutcomes(m.events, PX[s].close, PX.SPY.close, h)) items.push({ s, ...o });
  }
  return { items, first };
}

export function createAnalysis(ctx) {
  const { $, sectors: S, breadth: B, config, store, loadFlows, loadHiLo } = ctx;
  const DATES = S.dates;
  const PX = {}, BR = {};
  for (const s of [...SECTOR_KEYS, 'SPY', 'RSP']) if (S.adjclose[s]) PX[s] = priceSeries(S.adjclose[s]);
  for (const s of SECTOR_KEYS) BR[s] = breadthSeries(B, s, DATES);
  const st = {
    h: H[store.get('anH')] ? store.get('anH') : '3M',
    variant: VARIANTS[store.get('anVar')] ? store.get('anVar') : 'wf',
    win: [21, 63, 126].includes(store.get('anWin')) ? store.get('anWin') : 63,
    volSel: SECTOR_KEYS.includes(store.get('anVolSel')) ? store.get('anVolSel') : 'ALL',
    volRange: ['1A', '3A', '10A', 'MAX'].includes(store.get('anVolRange')) ? store.get('anVolRange') : '3A',
    pcM: store.get('anPcM') === 'oi' ? 'oi' : 'vol',
    pcSel: Array.isArray(store.get('anPcSel')) ? store.get('anPcSel').filter((k) => PC_KEYS.includes(k)) : [],
  };
  let hilo = null, hiloLoad = null, hiloDone = false;
  const btCache = new Map();
  const bt = (v) => { const k = v + ':' + st.h; if (!btCache.has(k)) btCache.set(k, backtest(PX, BR, config, v, H[st.h])); return btCache.get(k); };
  let flows = null, flowsLoad = null, flowsDone = false;
  const visible = () => !$('v-ana').hidden;

  function render() {
    renderBacktest();
    renderRisk();
    if (!flowsLoad) {
      flowsLoad = loadFlows().then((d) => { flows = d; }).catch(() => { flows = null; }).finally(() => { flowsDone = true; if (visible()) { renderFlows(); renderRegime(); } });
    }
    if (!hiloLoad) {
      hiloLoad = loadHiLo().then((d) => { hilo = d; }).catch(() => { hilo = null; }).finally(() => { hiloDone = true; if (visible()) renderHiLo(); });
    }
    renderRegime();
    renderHiLo();
    renderFlows();
  }

  // ---------- backtest ----------
  function renderBacktest() {
    const h = H[st.h];
    const rows = Object.keys(VARIANTS).map((v) => ({ v, ...summarize(bt(v).items) }));
    // confronto: tutte le sedute con uno stato, stessi settori, dalla prima seduta della regola fissa
    const fx = bt('fixed');
    const r = [], x = [];
    for (const s of SECTOR_KEYS) { const b = baseline(PX[s].close, PX.SPY.close, fx.first[s], h); r.push(...b.r); x.push(...b.x); }
    const ci = (c) => (c ? `${sgnP(c[0])} … ${sgnP(c[1])}` : '<span class="muted">pochi episodi</span>');
    const share = (v) => (v == null ? '—' : `${Math.round(v)}%`);
    $('anBtTable').innerHTML = `<thead><tr><th>Regola del livello blu</th><th class="r">Trigger</th><th class="r" title="Segnali raggruppati: un episodio comincia quando un trigger cade oltre 63 sedute dall'inizio del precedente, in qualunque settore">Episodi</th>
      <th class="r">Rend. ${st.h} mediano</th><th class="r">Positivi</th><th class="r" title="Rendimento del settore meno quello di SPY negli stessi giorni">Extra vs SPY</th><th class="r">Meglio di SPY</th><th class="r" title="Intervallo al 90% della mediana dell'extra-rendimento, ricampionando episodi interi (bootstrap a blocchi)">Intervallo 90%</th></tr></thead><tbody>`
      + rows.map((o) => `<tr class="${o.v === st.variant ? 'sel' : ''}" data-v="${o.v}" tabindex="0"><td><b>${esc(VARIANTS[o.v].label)}</b><br><span class="muted small">${esc(VARIANTS[o.v].note)}</span></td>
        <td class="num r">${o.n}</td><td class="num r">${o.episodes}</td><td class="num r">${pct(o.medR)}</td><td class="num r">${share(o.posR)}</td>
        <td class="num r">${pct(o.medX)}</td><td class="num r">${share(o.hitX)}</td><td class="num r">${ci(o.ciX)}</td></tr>`).join('')
      + `<tr class="bench"><td><b>Seduta qualsiasi</b><br><span class="muted small">tutte le sedute degli stessi settori: il termine di paragone</span></td><td class="num r">${r.length}</td><td class="num r">—</td>
        <td class="num r">${pct(median(r))}</td><td class="num r">${share(r.length ? (100 * r.filter((v) => v > 0).length) / r.length : null)}</td>
        <td class="num r">${pct(median(x))}</td><td class="num r">${share(x.length ? (100 * x.filter((v) => v > 0).length) / x.length : null)}</td><td class="num r">—</td></tr></tbody>`;
    $('anBtTable').querySelectorAll('tr[data-v]').forEach((tr) => {
      tr.onclick = () => { st.variant = tr.dataset.v; store.set('anVar', st.variant); renderBacktest(); };
      tr.onkeydown = (e) => { if (e.key === 'Enter') tr.onclick(); };
    });
    const sel = rows.find((o) => o.v === st.variant), fixedRow = rows.find((o) => o.v === 'fixed');
    $('anBtRead').innerHTML = readBacktest(sel, fixedRow, median(r), median(x));
    // per settore e per episodio, con la regola scelta
    const { items } = bt(st.variant);
    $('anBtSecTitle').textContent = `Per settore · ${VARIANTS[st.variant].label.toLowerCase()} · ${st.h}`;
    $('anBtSec').innerHTML = `<thead><tr><th>Settore</th><th class="r">Trigger</th><th class="r">Rend. mediano</th><th class="r">Extra vs SPY</th><th class="r">Meglio di SPY</th><th>Date dei trigger</th></tr></thead><tbody>`
      + SECTOR_KEYS.map((s) => {
        const it = items.filter((o) => o.s === s), xs = it.map((o) => o.x).filter((v) => v != null);
        return `<tr><td><span class="sym">${s}</span> <span class="muted">${esc(NAMES[s])}</span></td><td class="num r">${it.length}</td><td class="num r">${pct(median(it.map((o) => o.r)))}</td>
          <td class="num r">${pct(median(xs))}</td><td class="num r">${xs.length ? `${xs.filter((v) => v > 0).length} su ${xs.length}` : '—'}</td>
          <td class="small">${it.map((o) => dIT(DATES[o.t])).join(' · ') || '<span class="muted">nessuno</span>'}</td></tr>`;
      }).join('') + '</tbody>';
    const ep = clusterEpisodes(items), groups = new Map();
    items.forEach((o, i) => { if (!groups.has(ep[i])) groups.set(ep[i], []); groups.get(ep[i]).push(o); });
    $('anBtEp').innerHTML = [...groups.values()].sort((a, b) => b[0].t - a[0].t).map((g) => {
      const t0 = Math.min(...g.map((o) => o.t)), xs = g.map((o) => o.x).filter((v) => v != null);
      return `<li><span class="when">${dIT(DATES[t0])}</span> <span>${g.map((o) => `<span class="sym">${o.s}</span>`).join(' ')}</span> <span class="muted">extra mediano ${xs.length ? sgnP(median(xs)) : 'in attesa'}</span></li>`;
    }).join('');
  }

  function readBacktest(sel, fixed, anyR, anyX) {
    if (!sel || !sel.n) return 'Nessun trigger con questa regola.';
    const edgeAbs = sel.medR != null && anyR != null ? sel.medR - anyR : null;
    const ciTxt = sel.ciX ? (sel.ciX[0] > 0 ? 'e l\'intervallo resta sopra zero: un vantaggio sui settori che regge al ricampionamento' : sel.ciX[1] < 0 ? 'e l\'intervallo resta sotto zero: in media il settore ha fatto peggio di SPY' : 'ma l\'intervallo comprende lo zero: contro SPY il vantaggio non si distingue dal caso') : 'troppo pochi episodi per un intervallo';
    const drop = sel.v !== 'fixed' && fixed && fixed.medR != null && sel.medR != null ? ` Rispetto ai livelli fissi il rendimento mediano passa da ${sgnP(fixed.medR)} a ${sgnP(sel.medR)}: la differenza misura quanto dei risultati storici veniva dall'aver scelto i livelli conoscendo il futuro.` : '';
    return `<b>Come leggerlo.</b> ${sel.n} trigger in ${sel.episodes} episodi indipendenti. A ${st.h} il settore rende in mediana ${sgnP(sel.medR)}, ${edgeAbs == null ? '' : `${edgeAbs >= 0 ? 'cioè ' + fmt(edgeAbs) + ' punti in più' : fmt(-edgeAbs) + ' punti in meno'} di una seduta qualsiasi (${sgnP(anyR)}). `}`
      + `Contro SPY la mediana è ${sgnP(sel.medX)} e il settore fa meglio ${Math.round(sel.hitX ?? 0)} volte su 100, ${ciTxt}. In sintesi il segnale coglie i minimi del mercato più che scegliere il settore giusto.${drop}`;
  }

  // ---------- rischio ----------
  function renderRisk() {
    const keys = SECTOR_KEYS.filter((s) => PX[s]), N = DATES.length - 1, w = st.win;
    const shown = st.volSel === 'ALL' ? keys : [st.volSel];
    const rows = [...shown, 'SPY'].map((s) => {
      const c = PX[s].close, v21 = realizedVol(c, 21), v63 = realizedVol(c, 63);
      const cb = s === 'SPY' ? { corr: 1, beta: 1 } : corrBeta(c, PX.SPY.close, 252);
      const cw = s === 'SPY' ? { corr: 1 } : corrBeta(c, PX.SPY.close, w);
      return { s, v21: v21[N], v63: v63[N], p21: lastPercentile(v21), down: downsideVol(c, 63), beta: cb.beta, corr: cw.corr, mdd: maxDrawdown(c, 252) };
    });
    const heat = (p) => (p == null ? '' : p >= 90 ? 'hot' : p >= 75 ? 'warm' : p <= 10 ? 'cool' : '');
    $('anRisk').innerHTML = `<thead><tr><th>ETF</th><th class="r" title="Deviazione standard dei rendimenti giornalieri, annualizzata">Vol 1M</th><th class="r">Vol 3M</th><th class="r" title="Quota delle sedute dal 2004 con una volatilità a 1 mese più bassa di oggi">Vol 1M nella storia</th>
      <th class="r" title="Volatilità dei soli giorni di calo, 3 mesi">Vol ribassi 3M</th><th class="r" title="Beta su un anno di rendimenti giornalieri: 1,2 vuol dire che in media si muove del 20% più di SPY">Beta 1A</th><th class="r">Corr. SPY ${winLabel(w)}</th><th class="r">Calo max 1A</th></tr></thead><tbody>`
      + rows.map((o) => `<tr class="${o.s === 'SPY' ? 'bench' : ''}"><td><span class="sym">${o.s}</span> <span class="muted">${esc(NAMES[o.s])}</span></td><td class="num r">${fmt(o.v21)}%</td><td class="num r">${fmt(o.v63)}%</td>
        <td class="num r ${heat(o.p21)}">${o.p21 == null ? '—' : Math.round(o.p21) + '° perc.'}</td><td class="num r">${fmt(o.down)}%</td><td class="num r">${fmt(o.beta, 2)}</td><td class="num r">${fmt(o.corr, 2)}</td><td class="num r">${pct(o.mdd)}</td></tr>`).join('') + '</tbody>';
    renderVol();
    // matrice delle correlazioni
    const cm = corrMatrix(Object.fromEntries(keys.map((k) => [k, PX[k].close])), keys, w);
    const cell = (v) => (v == null ? '<td class="num r muted">—</td>' : `<td class="num r cm" style="--a:${Math.max(0, Math.min(1, (v - 0.2) / 0.8)).toFixed(2)}">${fmt(v, 2)}</td>`);
    $('anCorr').innerHTML = `<thead><tr><th></th>${keys.map((k) => `<th class="r">${k}</th>`).join('')}</tr></thead><tbody>`
      + keys.map((a, i) => `<tr><th>${a}</th>${cm.m[i].map((v, j) => (i === j ? '<td class="num r muted">1</td>' : cell(v))).join('')}</tr>`).join('') + '</tbody>';
    // correlazione media nel tempo (ultimi 10 anni, ogni settimana)
    const ser = avgCorrSeries(Object.fromEntries(keys.map((k) => [k, PX[k].close])), keys, w, 5);
    const from = Math.max(0, ser.t.findIndex((t) => DATES[t] >= String(+DATES[N].slice(0, 4) - 10)));
    const tt = ser.t.slice(from), vv = ser.v.slice(from);
    const last = vv[vv.length - 1], p = lastPercentile(ser.v);
    $('anCorrLine').innerHTML = lineSVG(tt.map((t) => DATES[t]), vv, { lo: 0, hi: 1, fmt: (v) => fmt(v, 2) });
    $('anCorrRead').innerHTML = `Correlazione media tra le coppie di settori (${winLabel(w)}): <b>${fmt(last, 2)}</b>, più alta del ${Math.round(p ?? 0)}% delle settimane dal ${DATES[ser.t[0]].slice(0, 4)}. `
      + (p >= 80 ? 'Alta: i settori si muovono insieme, la rotazione conta poco e la diversificazione tra settori protegge meno (tipico delle fasi di stress).'
        : p <= 20 ? 'Bassa: i settori vanno ognuno per conto suo, è la fase in cui la rotazione settoriale fa più differenza.'
          : 'Nella norma.');
  }

  // volatilità di un settore contro l'S&P 500 nel tempo (scelta dal selettore; con «Tutti» il settore più volatile oggi)
  function renderVol() {
    const keys = SECTOR_KEYS.filter((s) => PX[s]), N = DATES.length - 1;
    $('anVolSel').innerHTML = ['ALL', ...keys].map((k) => `<button type="button" data-k="${k}" aria-pressed="${st.volSel === k}">${k === 'ALL' ? 'Tutti' : k}</button>`).join('');
    $('anVolSel').querySelectorAll('button').forEach((b) => b.onclick = () => { st.volSel = b.dataset.k; store.set('anVolSel', st.volSel); renderRisk(); });
    const vols = Object.fromEntries([...keys, 'SPY'].map((k) => [k, realizedVol(PX[k].close, 21)]));
    const s = st.volSel === 'ALL' ? keys.slice().sort((a, b) => (vols[b][N] ?? 0) - (vols[a][N] ?? 0))[0] : st.volSel;
    const yrs = { '1A': 1, '3A': 3, '10A': 10, MAX: 99 }[st.volRange];
    const from = Math.max(0, DATES.findIndex((d) => d >= String(+DATES[N].slice(0, 4) - yrs) + DATES[N].slice(4)));
    const a = vols[s], b = vols.SPY, ratio = a.map((v, i) => (v != null && b[i] ? v / b[i] : null));
    $('anVolChart').innerHTML = lineSVG(DATES.slice(from), [
      { vals: a.slice(from), cls: 'ln', label: s },
      { vals: b.slice(from), cls: 'ln2', label: 'SPY' },
    ], { lo: 0, fmt: (v) => fmt(v, 0) + '%' });
    const pr = lastPercentile(ratio), rNow = ratio[N];
    const ratioMed = median(ratio.filter((v) => v != null));
    $('anVolRead').innerHTML = `${st.volSel === 'ALL' ? `Il settore più volatile oggi è <b>${s}</b>. ` : ''}Volatilità a 1 mese: <b>${s} ${fmt(a[N])}%</b> contro <b>SPY ${fmt(b[N])}%</b>, cioè ${fmt(rNow, 2)} volte quella dell'S&amp;P 500 (di solito ${fmt(ratioMed, 2)}; oggi più alto del ${Math.round(pr ?? 0)}% delle sedute dal 2004). `
      + (pr >= 90 ? 'Il settore è molto più nervoso del mercato rispetto al suo solito: rischio specifico in aumento.' : pr <= 10 ? 'Il settore è insolitamente calmo rispetto al mercato.' : '');
    document.querySelectorAll('#anVolRange button').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.r === st.volRange)));
  }

  // ---------- rotazione e regime ----------
  function renderRegime() {
    const keys = SECTOR_KEYS.filter((s) => PX[s]), N = DATES.length - 1;
    const closes = Object.fromEntries(keys.map((k) => [k, PX[k].close]));
    // classifica relativa a SPY
    const rk = relativeRanking(closes, keys, PX.SPY.close, [21, 63, 126]);
    rk.sort((a, b) => (a.rank[21] ?? 99) - (b.rank[21] ?? 99));
    const sig = (x) => (x === 'acc' ? '<span class="flag up">accelera</span>' : x === 'dec' ? '<span class="flag">frena</span>' : '<span class="muted">—</span>');
    $('anRank').innerHTML = `<thead><tr><th>Settore</th><th class="r">1M vs SPY</th><th class="r">Pos. 1M</th><th class="r">3M vs SPY</th><th class="r">Pos. 3M</th><th class="r">6M vs SPY</th><th class="r">Pos. 6M</th><th title="Accelera: nella parte bassa della classifica a 6 mesi e tra i primi a 1 mese. Frena: il contrario">Rotazione</th></tr></thead><tbody>`
      + rk.map((r) => `<tr><td><span class="sym">${r.k}</span> <span class="muted">${esc(NAMES[r.k])}</span></td>${[21, 63, 126].map((h) => `<td class="num r">${pct(r.ex[h])}</td><td class="num r">${r.rank[h] ?? '—'}</td>`).join('')}<td>${sig(r.signal)}</td></tr>`).join('') + '</tbody>';
    // rapporti di regime
    const V = flows && flows.volume;
    const sphb = V && V.series.SPHB && V.series.SPLV ? ratioSeries(V.series.SPHB.close, V.series.SPLV.close) : null;
    const ratios = [
      { id: 'xlyxlp', name: 'XLY / XLP', what: 'discrezionali contro beni di prima necessità', up: 'risk-on: il mercato prezza crescita', down: 'risk-off: si cercano i difensivi', r: ratioSeries(PX.XLY.close, PX.XLP.close), dates: DATES },
      { id: 'rspspy', name: 'RSP / SPY', what: 'S&P 500 equal-weight contro cap-weight', up: 'il rialzo si allarga oltre le mega-cap', down: 'guidano poche mega-cap', r: PX.RSP ? ratioSeries(PX.RSP.close, PX.SPY.close) : null, dates: DATES },
      { id: 'sphbsplv', name: 'SPHB / SPLV', what: 'alto beta contro bassa volatilità', up: 'si cerca rendimento aggressivo', down: 'si cerca protezione', r: sphb, dates: V ? V.dates : null },
    ];
    $('anRatios').innerHTML = ratios.map((x) => {
      if (!x.r) return `<div class="kpi"><span class="k">${x.name}</span><span class="v">—</span><span class="s">${esc(x.what)} · dati non ancora scaricati (Aggiorna dati)</span></div>`;
      const g = ratioRegime(x.r);
      if (!g) return `<div class="kpi"><span class="k">${x.name}</span><span class="v">—</span><span class="s">storia troppo corta</span></div>`;
      const lab = g.trend === 'up' ? `<span class="up">in salita</span> · ${x.up}` : g.trend === 'down' ? `<span class="down">in discesa</span> · ${x.down}` : 'senza direzione chiara';
      return `<div class="kpi"><span class="k">${x.name}</span><span class="v">${sgnP(g.ch63)} <small>3M</small></span><span class="s">${esc(x.what)} · ${sgnP(g.vs200)} dalla media 200 · ${lab}</span></div>`;
    }).join('');
    const xr = ratios[0].r, from2 = Math.max(0, N - 504);
    $('anRatioLine').innerHTML = lineSVG(DATES.slice(from2), [{ vals: xr.slice(from2), cls: 'ln', label: 'XLY/XLP' }], { fmt: (v) => fmt(v, 2) });
    // salti di breadth (media 50) e crollo della correlazione con SPY
    const rows = keys.map((s) => {
      const j = breadthJumps(BR[s].pct50, { h: 10, min: 30, from: 40 });
      const lastJ = j.jumps.length ? j.jumps[j.jumps.length - 1] : null;
      const cd = corrDrop(PX[s].close, PX.SPY.close, { w: 63, span: 260, look: 63 });
      return { s, d10: j.delta[N], b50: BR[s].pct50[N], lastJ, recent: lastJ != null && N - lastJ <= 20, cd };
    });
    $('anJumps').innerHTML = `<thead><tr><th>Settore</th><th class="r">Sopra media 50</th><th class="r" title="Variazione in punti in 10 sedute">Δ 10 sedute</th><th title="Ultima volta che la % sopra la media 50 è risalita di almeno 30 punti in 10 sedute partendo da sotto il 40%">Ultimo salto di breadth</th>
      <th class="r">Corr. SPY 3M</th><th class="r" title="Correlazione di oggi meno la più alta degli ultimi 3 mesi">Variazione dal picco</th><th>Segnale</th></tr></thead><tbody>`
      + rows.map((o) => {
        const flags = [];
        if (o.recent) flags.push('<span class="flag up">salto di breadth</span>');
        if (o.cd.drop != null && o.cd.drop <= -0.3) flags.push('<span class="flag">si sgancia dal mercato</span>');
        return `<tr><td><span class="sym">${o.s}</span> <span class="muted">${esc(NAMES[o.s])}</span></td><td class="num r">${fmt(o.b50)}%</td><td class="num r">${o.d10 == null ? '—' : (o.d10 > 0 ? '+' : '') + fmt(o.d10)}</td>
          <td class="num">${o.lastJ == null ? '<span class="muted">mai</span>' : dIT(DATES[o.lastJ])}</td><td class="num r">${fmt(o.cd.now, 2)}</td><td class="num r">${o.cd.drop == null ? '—' : fmt(Math.round(o.cd.drop * 100) / 100 || 0, 2)}</td><td>${flags.join(' ') || '<span class="muted">—</span>'}</td></tr>`;
      }).join('') + '</tbody>';
    // dispersione
    const dsp = dispersionSeries(closes, keys, 21);
    const pD = lastPercentile(dsp.sd), from10 = Math.max(0, DATES.findIndex((d) => d >= String(+DATES[N].slice(0, 4) - 10)));
    $('anDispLine').innerHTML = lineSVG(DATES.slice(from10), [{ vals: dsp.sd.slice(from10), cls: 'ln', label: 'dispersione' }], { lo: 0, fmt: (v) => fmt(v, 1) });
    $('anDispRead').innerHTML = `Dispersione dei rendimenti a 1 mese tra gli 11 settori: deviazione standard <b>${fmt(dsp.sd[N])} punti</b>, ${fmt(dsp.spread[N])} punti tra il migliore e il peggiore; più alta del ${Math.round(pD ?? 0)}% delle sedute dal 2005. `
      + (pD >= 80 ? 'Alta: il mercato è guidato da temi di rotazione interna, scegliere il settore conta molto.' : pD <= 20 ? 'Bassa: i settori si muovono all\'unisono, comandano i fattori macro (o il panico).' : 'Nella norma.');
  }

  // nuovi massimi − nuovi minimi a 52 settimane (data/hilo.json, da scripts/fetch_breadth.js)
  function renderHiLo() {
    if (!hiloDone) { $('anHiLo').innerHTML = ''; $('anHiLoMiss').hidden = false; $('anHiLoMiss').textContent = 'Caricamento dei nuovi massimi e minimi…'; return; }
    if (!hilo || !hilo.dates || !hilo.dates.length) {
      $('anHiLoMiss').hidden = false;
      $('anHiLoMiss').innerHTML = 'Nuovi massimi e minimi non ancora calcolati (<code>data/hilo.json</code>): si creano al prossimo <b>Aggiorna dati</b>, dalla breadth dei settori.';
      $('anHiLo').innerHTML = ''; $('anHiLoLine').innerHTML = '';
      return;
    }
    $('anHiLoMiss').hidden = true; $('anHiLoMiss').textContent = '';
    const L = hilo.dates.length - 1, keys = [...SECTOR_KEYS, 'SPX'];
    const net = (k, i) => { const x = hilo.series[k]; return x && x.n[i] ? (100 * (x.nh[i] - x.nl[i])) / x.n[i] : null; };
    const avg = (k, w) => { const v = []; for (let i = Math.max(0, L - w + 1); i <= L; i++) { const y = net(k, i); if (y != null) v.push(y); } return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
    $('anHiLoMeta').textContent = `al ${dIT(hilo.dates[L])} · ${hilo.dates.length} sedute dal ${dIT(hilo.dates[0])}`;
    $('anHiLo').innerHTML = `<thead><tr><th>Settore</th><th class="r">Nuovi massimi</th><th class="r">Nuovi minimi</th><th class="r" title="(massimi − minimi) / titoli del settore">Netto oggi</th><th class="r">Netto, media 10g</th><th class="r">Netto, media 10g un mese fa</th></tr></thead><tbody>`
      + keys.map((k) => { const x = hilo.series[k]; if (!x) return ''; const a10 = avg(k, 10), aPrev = (() => { const v = []; for (let i = Math.max(0, L - 30); i <= L - 21; i++) { const y = net(k, i); if (y != null) v.push(y); } return v.length ? v.reduce((p, q) => p + q, 0) / v.length : null; })();
        return `<tr class="${k === 'SPX' ? 'bench' : ''}"><td><span class="sym">${k}</span> <span class="muted">${esc(NAMES[k] || 'S&P 500')}</span></td><td class="num r">${x.nh[L] ?? '—'}</td><td class="num r">${x.nl[L] ?? '—'}</td><td class="num r">${pct(net(k, L))}</td><td class="num r">${pct(a10)}</td><td class="num r">${pct(aPrev)}</td></tr>`; }).join('') + '</tbody>';
    const sm = hilo.dates.map((_, i) => { const v = []; for (let j = Math.max(0, i - 9); j <= i; j++) { const y = net('SPX', j); if (y != null) v.push(y); } return v.length === 10 ? v.reduce((a, b) => a + b, 0) / 10 : null; });
    $('anHiLoLine').innerHTML = lineSVG(hilo.dates, [{ vals: sm, cls: 'ln', label: 'S&P 500' }], { fmt: (v) => fmt(v, 0) + '%' });
  }

  // ---------- flussi e derivati ----------
  function renderFlows() {
    if (!flowsDone) { $('anFlowsMiss').hidden = false; $('anFlowsMiss').textContent = 'Caricamento di flussi e derivati…'; return; }
    if (!flows) {
      $('anFlowsMiss').hidden = false;
      $('anFlowsMiss').innerHTML = 'Dati di flussi e derivati non ancora scaricati (<code>data/flows.json</code>). Nella versione locale premi <b>Aggiorna dati</b> o lancia <code>node scripts/fetch_flows.js</code>.';
      $('anFlows').innerHTML = ''; $('anPcr').innerHTML = ''; $('anPcrLine').innerHTML = '';
      return;
    }
    const miss = flows.missing || [];
    $('anFlowsMiss').hidden = !miss.length;
    $('anFlowsMiss').textContent = miss.length ? `All'ultimo aggiornamento non sono arrivati: ${miss.map((m) => ({ volume: 'volumi', pcr: 'put/call di Cboe', options: 'opzioni degli ETF', spdr: 'flussi SPDR (SSGA)' }[m] || m)).join(', ')}. Restano i dati precedenti.` : '';
    const V = flows.volume, O = flows.options;
    const keys = ['XLK', 'XLC', 'XLY', 'XLP', 'XLE', 'XLF', 'XLV', 'XLI', 'XLB', 'XLRE', 'XLU', 'SOXX', 'SPY'].filter((k) => (V && V.series[k]) || (O && O.series && O.series[k]));
    const rows = keys.map((s) => {
      const v = V && V.series[s], o = O && O.series && O.series[s];
      const rv = v ? relVolume(v.volume, 50) : null;
      const rvNow = rv ? rv.filter((x) => x != null).at(-1) : null, rv5 = rv ? smaTail(rv, 5) : null;
      const ud = v ? upDownVolume(v.close, v.volume, 20) : null;
      const cmf = v && v.high && v.low ? chaikinMoneyFlow(v.high, v.low, v.raw || v.close, v.volume, 20).filter((x) => x != null).at(-1) ?? null : null;
      const rvol = v ? realizedVol(v.close, 21).filter((x) => x != null).at(-1) : null;
      const iv = o ? o.iv.filter((x) => x != null).at(-1) : null;
      const ivP = o && o.iv.filter((x) => x != null).length >= 20 ? lastPercentile(o.iv) : null;
      const pcv = o ? o.pcVol.filter((x) => x != null).at(-1) : null, pco = o ? o.pcOI.filter((x) => x != null).at(-1) : null;
      const pcoZ = o ? zLast(o.pcOI, 252) : null;
      const flags = [];
      if (rv5 != null && rv5 >= 1.5) flags.push('volumi alti da giorni');
      if (rvNow != null && rvNow >= 2) flags.push('volume oggi doppio');
      if (ud != null && ud >= 1.8) flags.push('acquisti prevalenti');
      if (ud != null && ud <= 0.55) flags.push('vendite prevalenti');
      if (cmf != null && cmf >= 0.15) flags.push('accumulazione');
      if (cmf != null && cmf <= -0.15) flags.push('distribuzione');
      if (iv != null && rvol != null && iv - rvol >= 8) flags.push('implicita molto sopra la realizzata');
      if (ivP != null && ivP >= 90) flags.push('implicita ai massimi della sua storia');
      if (pcoZ != null && pcoZ >= 2) flags.push('put/call estremo: molta protezione');
      if (pcoZ != null && pcoZ <= -2) flags.push('put/call minimo: compiacenza');
      return { s, rvNow, rv5, ud, cmf, iv, rvol, prem: iv != null && rvol != null ? iv - rvol : null, pcv, pco, n: o ? o.iv.filter((x) => x != null).length : 0, flags };
    });
    const vDate = V ? V.dates.at(-1) : null, oDate = O && O.dates ? O.dates.at(-1) : null;
    $('anFlowsMeta').textContent = [vDate ? `volumi al ${dIT(vDate)}` : 'volumi assenti', oDate ? `opzioni al ${dIT(oDate)}` : 'opzioni assenti'].join(' · ');
    $('anFlows').innerHTML = `<thead><tr><th>ETF</th><th class="r" title="Volume della seduta diviso la media delle 50 precedenti">Vol. relativo</th><th class="r" title="Media degli ultimi 5 volumi relativi">Media 5g</th><th class="r" title="Volume dei giorni di rialzo diviso quello dei giorni di ribasso, 20 sedute">Rialzi/ribassi 20g</th><th class="r" title="Chaikin Money Flow a 20 sedute: chiusure vicine ai massimi della giornata con volume = accumulazione (sopra +0,1), vicine ai minimi = distribuzione (sotto −0,1)">Acc./distr. 20g</th>
      <th class="r" title="Volatilità implicita at-the-money della prima scadenza ad almeno 20 giorni (opzioni dell'ETF, Yahoo)">Vol. implicita</th><th class="r" title="Implicita meno realizzata a 1 mese: positiva = il mercato paga per proteggersi">Premio</th><th class="r" title="Put/call dei volumi delle opzioni dell'ETF (prima scadenza e quella a un mese)">P/C volumi</th><th class="r" title="Put/call dell'open interest">P/C open int.</th><th>Segnali</th></tr></thead><tbody>`
      + rows.map((o) => `<tr class="${o.s === 'SPY' ? 'bench' : ''}"><td><span class="sym">${o.s}</span> <span class="muted">${esc(NAMES[o.s] || '')}</span></td>
        <td class="num r">${o.rvNow == null ? '—' : fmt(o.rvNow, 2) + '×'}</td><td class="num r">${o.rv5 == null ? '—' : fmt(o.rv5, 2) + '×'}</td><td class="num r">${fmt(o.ud, 2)}</td><td class="num r">${o.cmf == null ? '—' : (o.cmf > 0 ? '+' : '') + fmt(o.cmf, 2)}</td>
        <td class="num r">${o.iv == null ? '—' : fmt(o.iv) + '%'}</td><td class="num r">${o.prem == null ? '—' : (o.prem > 0 ? '+' : '') + fmt(o.prem)}</td><td class="num r">${fmt(o.pcv, 2)}</td><td class="num r">${fmt(o.pco, 2)}</td>
        <td class="small">${o.flags.length ? o.flags.map((f) => `<span class="flag">${esc(f)}</span>`).join(' ') : '<span class="muted">—</span>'}</td></tr>`).join('') + '</tbody>';
    renderSpdr();
    renderPcSectors();
    const nHist = Math.max(0, ...rows.map((o) => o.n));
    $('anOptNote').textContent = O ? `Le opzioni sono una fotografia di ogni aggiornamento: ${nHist} ${nHist === 1 ? 'seduta' : 'sedute'} di storia finora. I confronti con la storia (percentile dell'implicita, put/call estremo) si accendono dopo 20 sedute e diventano affidabili dopo circa un anno.` : 'Opzioni degli ETF non disponibili: Yahoo non ha risposto alla richiesta delle catene di opzioni.';
    // put/call del mercato (Cboe)
    const P = flows.pcr;
    if (!P || !P.dates || !P.dates.length) { $('anPcr').innerHTML = '<p class="note">Put/call di Cboe non disponibile.</p>'; $('anPcrLine').innerHTML = ''; return; }
    const kp = [['equity', 'Azioni', 'il più usato come termometro del sentiment: pochi hedge istituzionali, molta speculazione'], ['total', 'Totale', 'azioni, indici ed ETF'], ['index', 'Indici', 'alto per natura: gli istituzionali coprono i portafogli con put sugli indici'], ['etp', 'ETF', 'ETF ed ETN']];
    $('anPcr').innerHTML = kp.map(([k, label, tip]) => {
      const a = P[k] || [], last = a.filter((x) => x != null).at(-1), m10 = smaTail(a, 10), z = zLast(a.map((_, i) => (i >= 9 ? smaTail(a.slice(0, i + 1), 10) : null)), 252);
      const read = z == null ? '' : z >= 2 ? 'paura estrema (spesso vicino ai minimi)' : z >= 1 ? 'più prudente del solito' : z <= -2 ? 'compiacenza estrema' : z <= -1 ? 'più euforico del solito' : 'nella norma';
      return `<div class="kpi" title="${esc(tip)}"><span class="k">P/C ${label}</span><span class="v">${fmt(last, 2)}</span><span class="s">media 10g ${fmt(m10, 2)} · z ${z == null ? '—' : fmt(z, 1)} su 1 anno${read ? ` · ${read}` : ''}</span></div>`;
    }).join('');
    const eq = P.equity || [], sm = eq.map((_, i) => (i >= 9 ? smaTail(eq.slice(0, i + 1), 10) : null));
    $('anPcrLine').innerHTML = lineSVG(P.dates, sm, { fmt: (v) => fmt(v, 2) });
    $('anPcrMeta').textContent = `Cboe · ${P.dates.length} sedute dal ${dIT(P.dates[0])} al ${dIT(P.dates.at(-1))} · linea: put/call delle azioni, media a 10 sedute`;
  }

  // put/call settore per settore: ultimo, media 1 mese, 3 mesi e tutta la storia, massimo; filtro sui settori
  function renderPcSectors() {
    const O = flows && flows.options && flows.options.series;
    const key = st.pcM === 'oi' ? 'pcOI' : 'pcVol';
    document.querySelectorAll('#anPcM button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.m === st.pcM)));
    const avail = PC_KEYS.filter((k) => O && O[k] && O[k][key]);
    $('anPcSel').innerHTML = ['ALL', ...PC_KEYS.filter((k) => k !== 'SPY')].map((k) => `<button type="button" data-k="${k}" aria-pressed="${k === 'ALL' ? !st.pcSel.length : st.pcSel.includes(k)}"${k !== 'ALL' && !avail.includes(k) ? ' disabled' : ''}>${k === 'ALL' ? 'Tutti' : k}</button>`).join('');
    $('anPcSel').querySelectorAll('button').forEach((b) => b.onclick = () => {
      const k = b.dataset.k;
      st.pcSel = k === 'ALL' ? [] : st.pcSel.includes(k) ? st.pcSel.filter((x) => x !== k) : [...st.pcSel, k];
      store.set('anPcSel', st.pcSel); renderPcSectors();
    });
    if (!avail.length) {
      $('anPcSec').innerHTML = ''; $('anPcSecLine').innerHTML = '';
      $('anPcSecNote').textContent = 'Put/call degli ETF non ancora disponibile: si crea dalle catene di opzioni di Yahoo al primo Aggiorna dati.';
      return;
    }
    const W = Object.fromEntries(avail.map((k) => [k, pcWindows(O[k].dates, O[k][key])]));
    const spy = W.SPY;
    const shown = (st.pcSel.length ? st.pcSel.filter((k) => avail.includes(k)) : avail.filter((k) => k !== 'SPY'));
    const rows = shown.filter((k) => W[k]).sort((a, b) => W[b].win[21].m - W[a].win[21].m);
    if (spy) rows.push('SPY');
    const cell = (x, w) => (x.win[w].full ? fmt(x.win[w].m, 2) : `${fmt(x.win[w].m, 2)}<sup class="muted" title="Solo ${x.win[w].n} sedute di storia su ${w}">${x.win[w].n}</sup>`);
    const rel = (x) => { if (!spy || x === spy) return ''; const d = Math.round((x.win[21].m - spy.win[21].m) * 100) / 100 || 0; return (d > 0 ? '+' : '') + fmt(d, 2); };
    $('anPcSec').innerHTML = `<thead><tr><th>ETF</th><th class="r">Ultimo</th><th class="r" title="Media delle ultime 21 sedute">Media 1M</th><th class="r" title="Media 1 mese meno quella di SPY: positivo = più protezione del mercato">1M vs SPY</th><th class="r" title="Media delle ultime 63 sedute">Media 3M</th><th class="r" title="Media di tutta la storia scaricata">Media totale</th><th class="r" title="Massimo di tutta la storia scaricata">Massimo</th><th class="r" title="Quota della storia con un put/call più basso dell'ultimo">Ultimo nella storia</th><th class="r">Sedute</th></tr></thead><tbody>`
      + rows.map((k) => {
        const x = W[k];
        const hot = x.pct != null && x.pct >= 90 ? ' hot' : x.pct != null && x.pct <= 10 ? ' cool' : '';
        return `<tr class="${k === 'SPY' ? 'bench' : ''}"><td><span class="sym">${k}</span> <span class="muted">${esc(NAMES[k] || '')}</span></td><td class="num r${hot}">${fmt(x.last, 2)}</td><td class="num r">${cell(x, 21)}</td><td class="num r">${rel(x)}</td><td class="num r">${cell(x, 63)}</td><td class="num r">${fmt(x.mAll, 2)}</td><td class="num r">${fmt(x.max, 2)} <span class="muted small">${dIT(x.maxDate)}</span></td><td class="num r">${x.pct == null ? '<span class="muted">da 20 sedute</span>' : Math.round(x.pct) + '° perc.'}</td><td class="num r">${x.nAll}</td></tr>`;
      }).join('') + '</tbody>';
    // grafico: media a 5 sedute dei settori scelti (con «Tutti»: il put/call a 1 mese più alto e il più basso) contro SPY
    const pick = st.pcSel.length ? rows.filter((k) => k !== 'SPY').slice(0, 5) : [rows[0], rows[rows.length - (spy ? 2 : 1)]].filter((k, i, a) => k && k !== 'SPY' && a.indexOf(k) === i);
    const cal = [...new Set([...pick, 'SPY'].filter((k) => O[k]).flatMap((k) => O[k].dates))].sort();
    const sm = (k) => { const pos = new Map(O[k].dates.map((d, i) => [d, i])); const a = cal.map((d) => (pos.has(d) ? O[k][key][pos.get(d)] : null)); return a.map((_, i) => { const v = a.slice(Math.max(0, i - 4), i + 1).filter((y) => y != null); return a[i] == null || !v.length ? null : v.reduce((s2, y) => s2 + y, 0) / v.length; }); };
    const series = [...pick.map((k, i) => ({ vals: sm(k), cls: ['ln', 'ln3', 'ln4', 'ln5', 'ln6'][i], label: k })), ...(O.SPY ? [{ vals: sm('SPY'), cls: 'ln2', label: 'SPY' }] : [])];
    $('anPcSecLine').innerHTML = cal.length >= 2 ? lineSVG(cal, series, { fmt: (v) => fmt(v, 2) }) : '<p class="note">Il grafico compare dalla seconda seduta di storia.</p>';
    const nMax = Math.max(...avail.map((k) => (W[k] ? W[k].nAll : 0)));
    const first = Math.min(...avail.map((k) => O[k].dates[0]).filter(Boolean).map((d) => Date.parse(d))), firstD = new Date(first).toISOString().slice(0, 10);
    $('anPcSecNote').innerHTML = `Put/call ${st.pcM === 'oi' ? "dell'open interest (posizioni aperte)" : 'dei volumi (contratti scambiati nella seduta)'} delle opzioni di ogni ETF, prima scadenza e quella a circa un mese. `
      + `Storia disponibile: <b>${nMax} ${nMax === 1 ? 'seduta' : 'sedute'}</b> dal ${dIT(firstD)}. Non esiste una storia gratuita del put/call per singolo ETF: si accumula una seduta a ogni <b>Aggiorna dati</b>, quindi la media a 1 mese è completa dopo 21 sedute, quella a 3 mesi dopo 63, e «totale» e «massimo» valgono sulla storia raccolta fin lì. Il numerino accanto a una media indica quante sedute contiene quando la finestra non è ancora piena. `
      + `Lettura: put/call alto = molte put, cioè protezione o scommesse al ribasso (a livelli estremi spesso contrarian, vicino ai minimi); basso = compiacenza.`;
  }

  // flussi netti degli ETF SPDR (quote in circolazione × NAV, SSGA)
  function renderSpdr() {
    const F = flows && flows.spdr && flows.spdr.series;
    if (!F || !Object.keys(F).length) { $('anSpdr').innerHTML = ''; $('anSpdrNote').textContent = 'Flussi degli ETF SPDR non ancora scaricati (file pubblici di SSGA): premi Aggiorna dati.'; return; }
    const bn = (v) => (v == null ? '—' : (v < 0 ? '−' : v > 0 ? '+' : '') + fmt(Math.abs(v) / 1e9, 2) + ' mld');
    const rows = SECTOR_KEYS.filter((k) => F[k]).map((k) => ({ k, f: etfFlows(F[k]) })).filter((x) => x.f);
    $('anSpdr').innerHTML = `<thead><tr><th>ETF</th><th class="r">Ultima settimana</th><th class="r" title="Media delle 20 settimane precedenti">Media 20 sett.</th><th class="r" title="Quante deviazioni standard dalla media delle 20 settimane">z</th><th class="r">Ultime 4 sett.</th><th class="r">4 sett. / patrimonio</th><th class="r">Patrimonio</th><th>Segnale</th></tr></thead><tbody>`
      + rows.map(({ k, f }) => `<tr><td><span class="sym">${k}</span> <span class="muted">${esc(NAMES[k])}</span></td><td class="num r">${bn(f.week)}</td><td class="num r">${bn(f.avg20)}</td><td class="num r">${f.z == null ? '—' : fmt(f.z, 1)}</td><td class="num r">${bn(f.f4)}</td><td class="num r">${sgnP(f.f4pct)}</td><td class="num r">${fmt(f.aum / 1e9, 1)} mld</td>
        <td>${f.z != null && f.z >= 2 ? '<span class="flag up">afflussi anomali</span>' : f.z != null && f.z <= -2 ? '<span class="flag">deflussi anomali</span>' : '<span class="muted">—</span>'}</td></tr>`).join('') + '</tbody>';
    const last = rows.map((r) => r.f.asOf).sort().at(-1);
    $('anSpdrNote').textContent = `Quote in circolazione e NAV da SSGA al ${dIT(last)} (pubblicate con circa un giorno di ritardo). Flusso = variazione delle quote × NAV, in miliardi di dollari; settimane da lunedì a venerdì, l'ultima può essere parziale.`;
  }

  function bind() {
    document.querySelectorAll('#anPcM button').forEach((b) => b.onclick = () => { st.pcM = b.dataset.m; store.set('anPcM', st.pcM); renderPcSectors(); });
    document.querySelectorAll('#anVolRange button').forEach((b) => b.onclick = () => { st.volRange = b.dataset.r; store.set('anVolRange', st.volRange); renderVol(); });
    document.querySelectorAll('#anH button').forEach((b) => b.onclick = () => { st.h = b.dataset.h; store.set('anH', st.h); press('#anH', 'h', st.h); renderBacktest(); });
    document.querySelectorAll('#anWin button').forEach((b) => b.onclick = () => { st.win = +b.dataset.w; store.set('anWin', st.win); press('#anWin', 'w', String(st.win)); renderRisk(); });
    press('#anH', 'h', st.h); press('#anWin', 'w', String(st.win));
  }
  const press = (sel, attr, v) => document.querySelectorAll(`${sel} button`).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset[attr] === v)));
  bind();
  return { render };
}

const PC_KEYS = ['XLK', 'XLC', 'XLY', 'XLP', 'XLE', 'XLF', 'XLV', 'XLI', 'XLB', 'XLRE', 'XLU', 'SOXX', 'SPY'];
const winLabel = (w) => ({ 21: '1M', 63: '3M', 126: '6M' }[w] || `${w}g`);

// Linee in SVG (larghezza fluida): series = [{vals, cls, label}] oppure un solo array; asse delle date agli estremi
function lineSVG(dates, series, o = {}) {
  const S = Array.isArray(series) && series.length && typeof series[0] === 'object' && series[0] !== null && 'vals' in series[0] ? series : [{ vals: series, cls: 'ln' }];
  const all = S.flatMap((x) => x.vals.filter((v) => v != null));
  const n = S[0].vals.length;
  if (all.length < 2 || n < 2) return '<p class="note">Storia troppo corta per il grafico.</p>';
  const W = 900, Hh = 160, M = { l: 44, r: 10, t: 10, b: 20 };
  const lo = o.lo ?? Math.min(...all), hi = o.hi ?? Math.max(...all);
  const x = (i) => M.l + ((W - M.l - M.r) * i) / (n - 1), y = (v) => M.t + (Hh - M.t - M.b) * (1 - (v - lo) / (hi - lo || 1));
  const f = o.fmt || ((v) => fmt(v));
  let paths = '', firstI = n, lastI = 0;
  for (const s of S) {
    const pts = s.vals.map((v, i) => [i, v]).filter(([, v]) => v != null);
    if (pts.length < 2) continue;
    firstI = Math.min(firstI, pts[0][0]); lastI = Math.max(lastI, pts[pts.length - 1][0]);
    const d = pts.map(([i, v], k) => `${k ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
    const l = pts[pts.length - 1];
    paths += `<path d="${d}" class="${s.cls || 'ln'}"/><circle cx="${x(l[0])}" cy="${y(l[1])}" r="3" class="dot ${s.cls || 'ln'}"/>`;
  }
  const legend = S.length > 1 ? S.map((s, k) => `<text x="${M.l + 8 + k * 90}" y="${M.t + 12}" class="lg ${s.cls}">■ ${esc(s.label || '')}</text>`).join('') : '';
  return `<svg class="anline" viewBox="0 0 ${W} ${Hh}" role="img" aria-label="Andamento nel tempo">
    <line x1="${M.l}" x2="${W - M.r}" y1="${y(lo)}" y2="${y(lo)}" class="ax"/><line x1="${M.l}" x2="${W - M.r}" y1="${y(hi)}" y2="${y(hi)}" class="ax"/>
    <text x="${M.l - 4}" y="${y(hi) + 4}" text-anchor="end" class="axlabel">${f(hi)}</text><text x="${M.l - 4}" y="${y(lo)}" text-anchor="end" class="axlabel">${f(lo)}</text>
    ${paths}${legend}
    <text x="${M.l}" y="${Hh - 4}" class="axlabel">${dIT(dates[firstI])}</text><text x="${W - M.r}" y="${Hh - 4}" text-anchor="end" class="axlabel">${dIT(dates[lastI])}</text></svg>`;
}
