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
  const { $, sectors: S, breadth: B, config, store, loadFlows } = ctx;
  const DATES = S.dates;
  const PX = {}, BR = {};
  for (const s of [...SECTOR_KEYS, 'SPY']) if (S.adjclose[s]) PX[s] = priceSeries(S.adjclose[s]);
  for (const s of SECTOR_KEYS) BR[s] = breadthSeries(B, s, DATES);
  const st = {
    h: H[store.get('anH')] ? store.get('anH') : '3M',
    variant: VARIANTS[store.get('anVar')] ? store.get('anVar') : 'wf',
    win: [21, 63, 126].includes(store.get('anWin')) ? store.get('anWin') : 63,
  };
  const btCache = new Map();
  const bt = (v) => { const k = v + ':' + st.h; if (!btCache.has(k)) btCache.set(k, backtest(PX, BR, config, v, H[st.h])); return btCache.get(k); };
  let flows = null, flowsLoad = null, flowsDone = false;
  const visible = () => !$('v-ana').hidden;

  function render() {
    renderBacktest();
    renderRisk();
    if (!flowsLoad) {
      flowsLoad = loadFlows().then((d) => { flows = d; }).catch(() => { flows = null; }).finally(() => { flowsDone = true; if (visible()) renderFlows(); });
    }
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
    const rows = [...keys, 'SPY'].map((s) => {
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
    $('anFlowsMiss').textContent = miss.length ? `All'ultimo aggiornamento non sono arrivati: ${miss.map((m) => ({ volume: 'volumi', pcr: 'put/call di Cboe', options: 'opzioni degli ETF' }[m] || m)).join(', ')}. Restano i dati precedenti.` : '';
    const V = flows.volume, O = flows.options;
    const keys = ['XLK', 'XLC', 'XLY', 'XLP', 'XLE', 'XLF', 'XLV', 'XLI', 'XLB', 'XLRE', 'XLU', 'SOXX', 'SPY'].filter((k) => (V && V.series[k]) || (O && O.series && O.series[k]));
    const rows = keys.map((s) => {
      const v = V && V.series[s], o = O && O.series && O.series[s];
      const rv = v ? relVolume(v.volume, 50) : null;
      const rvNow = rv ? rv.filter((x) => x != null).at(-1) : null, rv5 = rv ? smaTail(rv, 5) : null;
      const ud = v ? upDownVolume(v.close, v.volume, 20) : null;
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
      if (iv != null && rvol != null && iv - rvol >= 8) flags.push('implicita molto sopra la realizzata');
      if (ivP != null && ivP >= 90) flags.push('implicita ai massimi della sua storia');
      if (pcoZ != null && pcoZ >= 2) flags.push('put/call estremo: molta protezione');
      if (pcoZ != null && pcoZ <= -2) flags.push('put/call minimo: compiacenza');
      return { s, rvNow, rv5, ud, iv, rvol, prem: iv != null && rvol != null ? iv - rvol : null, pcv, pco, n: o ? o.iv.filter((x) => x != null).length : 0, flags };
    });
    const vDate = V ? V.dates.at(-1) : null, oDate = O && O.dates ? O.dates.at(-1) : null;
    $('anFlowsMeta').textContent = [vDate ? `volumi al ${dIT(vDate)}` : 'volumi assenti', oDate ? `opzioni al ${dIT(oDate)}` : 'opzioni assenti'].join(' · ');
    $('anFlows').innerHTML = `<thead><tr><th>ETF</th><th class="r" title="Volume della seduta diviso la media delle 50 precedenti">Vol. relativo</th><th class="r" title="Media degli ultimi 5 volumi relativi">Media 5g</th><th class="r" title="Volume dei giorni di rialzo diviso quello dei giorni di ribasso, 20 sedute">Rialzi/ribassi 20g</th>
      <th class="r" title="Volatilità implicita at-the-money della prima scadenza ad almeno 20 giorni (opzioni dell'ETF, Yahoo)">Vol. implicita</th><th class="r" title="Implicita meno realizzata a 1 mese: positiva = il mercato paga per proteggersi">Premio</th><th class="r" title="Put/call dei volumi delle opzioni dell'ETF (prima scadenza e quella a un mese)">P/C volumi</th><th class="r" title="Put/call dell'open interest">P/C open int.</th><th>Segnali</th></tr></thead><tbody>`
      + rows.map((o) => `<tr class="${o.s === 'SPY' ? 'bench' : ''}"><td><span class="sym">${o.s}</span> <span class="muted">${esc(NAMES[o.s] || '')}</span></td>
        <td class="num r">${o.rvNow == null ? '—' : fmt(o.rvNow, 2) + '×'}</td><td class="num r">${o.rv5 == null ? '—' : fmt(o.rv5, 2) + '×'}</td><td class="num r">${fmt(o.ud, 2)}</td>
        <td class="num r">${o.iv == null ? '—' : fmt(o.iv) + '%'}</td><td class="num r">${o.prem == null ? '—' : (o.prem > 0 ? '+' : '') + fmt(o.prem)}</td><td class="num r">${fmt(o.pcv, 2)}</td><td class="num r">${fmt(o.pco, 2)}</td>
        <td class="small">${o.flags.length ? o.flags.map((f) => `<span class="flag">${esc(f)}</span>`).join(' ') : '<span class="muted">—</span>'}</td></tr>`).join('') + '</tbody>';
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

  function bind() {
    document.querySelectorAll('#anH button').forEach((b) => b.onclick = () => { st.h = b.dataset.h; store.set('anH', st.h); press('#anH', 'h', st.h); renderBacktest(); });
    document.querySelectorAll('#anWin button').forEach((b) => b.onclick = () => { st.win = +b.dataset.w; store.set('anWin', st.win); press('#anWin', 'w', String(st.win)); renderRisk(); });
    press('#anH', 'h', st.h); press('#anWin', 'w', String(st.win));
  }
  const press = (sel, attr, v) => document.querySelectorAll(`${sel} button`).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset[attr] === v)));
  bind();
  return { render };
}

const winLabel = (w) => ({ 21: '1M', 63: '3M', 126: '6M' }[w] || `${w}g`);

// Linea semplice in SVG (larghezza fluida), con il primo e l'ultimo valore e l'asse delle date agli estremi
function lineSVG(dates, vals, o = {}) {
  const pts = vals.map((v, i) => [i, v]).filter(([, v]) => v != null);
  if (pts.length < 2) return '<p class="note">Storia troppo corta per il grafico.</p>';
  const W = 900, Hh = 150, M = { l: 40, r: 10, t: 10, b: 20 };
  const lo = o.lo ?? Math.min(...pts.map((p) => p[1])), hi = o.hi ?? Math.max(...pts.map((p) => p[1]));
  const x = (i) => M.l + ((W - M.l - M.r) * i) / (vals.length - 1), y = (v) => M.t + (Hh - M.t - M.b) * (1 - (v - lo) / (hi - lo || 1));
  const d = pts.map(([i, v], k) => `${k ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
  const f = o.fmt || ((v) => fmt(v));
  const last = pts[pts.length - 1];
  return `<svg class="anline" viewBox="0 0 ${W} ${Hh}" role="img" aria-label="Andamento nel tempo">
    <line x1="${M.l}" x2="${W - M.r}" y1="${y(lo)}" y2="${y(lo)}" class="ax"/><line x1="${M.l}" x2="${W - M.r}" y1="${y(hi)}" y2="${y(hi)}" class="ax"/>
    <text x="${M.l - 4}" y="${y(hi) + 4}" text-anchor="end" class="axlabel">${f(hi)}</text><text x="${M.l - 4}" y="${y(lo)}" text-anchor="end" class="axlabel">${f(lo)}</text>
    <path d="${d}" class="ln"/><circle cx="${x(last[0])}" cy="${y(last[1])}" r="3" class="dot"/>
    <text x="${M.l}" y="${Hh - 4}" class="axlabel">${dIT(dates[pts[0][0]])}</text><text x="${W - M.r}" y="${Hh - 4}" text-anchor="end" class="axlabel">${dIT(dates[last[0]])}</text></svg>`;
}
