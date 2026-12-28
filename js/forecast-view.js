/*
 * forecast-view.js — scheda «P Previsioni»: S&P 500 e 11 settori a 3, 6 e 12 mesi, da prezzo = utili attesi × multiplo.
 * Solo contesto: non cambia stati, livelli né alert. Calcoli in js/forecast.js, dati e ipotesi in config/forecast.json,
 * aggiornamento in scripts/fetch_forecast.js (data/forecast.json, data/forecast_log.json, entrambi facoltativi).
 */
import {
  HORIZONS, SECTORS, ASSETS, EPS_METHODS, PE_METHODS, DEFAULTS, buildInputs, marketState, forecast, distribution, probBeat,
  scenarioReturn, bandCoverage, scoreLog, decompose, impliedGrowth, nextGrowth, refPE,
} from './forecast.js';
import { STUDY_H, STUDY_METHODS, study, byCape, calibration, capeSeries } from './shiller.js';
import { createValuation } from './valuation-view.js';
import { decodeDates, deltaDecode } from './indexdata.js';
import { esc, fmt, sgn, sgnP, pct, dIT } from './format.js';

const NAMES = { SPX: 'S&P 500', XLK: 'Tecnologia', XLC: 'Comunicazione', XLY: 'Discrezionali', XLP: 'Beni di consumo', XLE: 'Energia', XLF: 'Finanziari', XLV: 'Salute', XLI: 'Industriali', XLB: 'Materiali', XLRE: 'Immobiliare', XLU: 'Utility' };
const H_LABEL = { '3M': '3 mesi', '6M': '6 mesi', '12M': '12 mesi' };
const HL = { 2: 'Veloce', 4: 'Media', 8: 'Lenta', 0: 'Nessuna' };
const WIN = { mix: '10 e 20 anni', 10: '10 anni', 20: '20 anni' };
const SRC = {
  aqr: ['Asness 2003', 'https://www.aqr.com/library/journal-articles/fight-the-fed-model'],
  gwz: ['Goyal, Welch, Zafirov 2024', 'https://academic.oup.com/rfs/article/37/11/3490/7749383'],
  rsz: ['Rapach, Strauss, Zhou 2010', 'https://ideas.repec.org/a/oup/rfinst/v23y2010i2p821-862.html'],
  ckl: ['Chan, Karceski, Lakonishok 2003', 'https://www.nber.org/papers/w8282'],
  bbh: ['Bradshaw, Brown, Huang 2013', 'https://ideas.repec.org/a/spr/reaccs/v18y2013i4d10.1007_s11142-012-9216-5.html'],
};
const link = ([t, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(t)} ↗</a>`;
const P = (x, d = 1) => (x == null ? '—' : sgnP(100 * x, d));
const Pc = (x, d = 1) => pct(x == null ? null : 100 * x, d);
const prob = (x) => (x == null ? '—' : `${Math.round(100 * x)}%`);
const lvl = (s, v) => (v == null ? '—' : s === 'SPX' ? Math.round(v).toString().replace(/\B(?=(\d{3})+$)/g, '.') : fmt(v, 2));
const info = (t) => `<button type="button" class="info" aria-label="Spiegazione" aria-expanded="false" data-info="${esc(t)}">i</button>`;
const seg = (id, items, cur, label) => `<span class="ctl">${label} <span class="seg" data-ctl="${id}" role="group" aria-label="${esc(label)}">${items.map(([v, t, tip]) => `<button type="button" data-v="${v}" aria-pressed="${String(v) === String(cur)}"${tip ? ` title="${esc(tip)}"` : ''}>${esc(t)}</button>`).join('')}</span></span>`;
const panel = (title, body, { tip = '', meta = '', id = '' } = {}) => `<div class="panel fc-p"${id ? ` id="${id}"` : ''}><div class="ph"><h2>${title}</h2>${tip ? info(tip) : ''}<span class="meta">${meta}</span></div><div class="pb">${body}</div></div>`;
const table = (html, cls = '') => `<div class="tscroll" tabindex="0"><table class="t an ${cls}">${html}</table></div>`;
// sfondo delle matrici: verde o rosso, più intenso quanto più il valore è lontano da zero (pieno a `full`)
const heat = (x, full) => (x == null ? '' : ` style="--h:${Math.round(55 * Math.min(1, Math.abs(x) / full))}%" data-sg="${x >= 0 ? 'u' : 'd'}"`);

export function createForecast(ctx) {
  const { $, sectors, store, loadConfig, loadLive, loadLog, loadVix, loadShiller, loadValuation } = ctx;
  const S0 = { h: '12M', s: 'SPX', eps: DEFAULTS.eps, win: DEFAULTS.window, hl: DEFAULTS.halfLife, dy: 0, derp: 0, src: 'auto', probs: null, from: '1950', pg: 'fc' };
  const st = { ...S0, ...(store.get('fc', {}) || {}) };
  if (!HORIZONS[st.h]) st.h = S0.h; if (!ASSETS.includes(st.s)) st.s = S0.s; if (!EPS_METHODS[st.eps]) st.eps = S0.eps; if (!WIN[st.win]) st.win = S0.win; if (!(st.hl in HL)) st.hl = S0.hl; if (!['1950', '1990'].includes(st.from)) st.from = S0.from; if (!['fc', 'cmp'].includes(st.pg)) st.pg = S0.pg;
  st.dy = Math.max(-200, Math.min(200, +st.dy || 0)); st.derp = Math.max(-150, Math.min(150, +st.derp || 0));
  const save = () => store.set('fc', st);
  let cfg = null, live = null, log = null, spx = null, hist = null, val = null, loading = null, error = null, M = null;
  const cover = new Map(), studies = new Map();
  // larghezza dei grafici in px reali: sul telefono i testi restano leggibili; due colonne sopra i 1000 px come nel CSS
  const chartW = (half) => { const w = $('fcBody').clientWidth - 24; return Math.max(300, Math.round(half && window.innerWidth > 1000 ? w / 2 - 12 : w)); };
  const valuation = createValuation({ ui: { P, lvl, link, panel, table, niceTicks }, chartW });
  const visible = () => !$('v-fc').hidden;

  function render() {
    if (!loading) {
      loading = Promise.all([loadConfig(), loadLive().catch(() => null), loadLog().catch(() => null), loadVix().catch(() => null), loadShiller().catch(() => null), loadValuation().catch(() => null)]).then(([c, l, g, v, z, q]) => {
        cfg = c; live = l; log = g; hist = z && z.p && z.p.length ? z : null; val = q;
        const x = v && v.series && v.series.SPX;
        if (x) spx = { dates: decodeDates(x.d0, x.gaps), val: deltaDecode(x.cd, x.ps || 1) };
      }).catch((e) => { error = e; loading = null; }).finally(() => { if (visible()) draw(); });
    }
    draw();
  }

  function compute() {
    const o = { eps: st.eps, window: st.win, halfLife: +st.hl || Infinity, dy: +st.dy, derp: +st.derp };
    const inp = buildInputs({ config: cfg, live, sectors, spx, source: st.src }), mk = marketState(inp, cfg, o), f = {}, d = {};
    for (const s of ASSETS) { f[s] = {}; d[s] = {}; for (const k of Object.keys(HORIZONS)) { f[s][k] = forecast(inp, cfg, s, HORIZONS[k], o, mk); d[s][k] = distribution(inp, cfg, f[s][k], 6000); } }
    const beat = Object.fromEntries(SECTORS.map((s) => [s, probBeat(inp, cfg, f[s][st.h], f.SPX[st.h])]));
    const probs = Array.isArray(st.probs) && st.probs.length === cfg.assumptions.scenarios.length ? st.probs : cfg.assumptions.scenarios.map((x) => x.p);
    return { o, inp, mk, f, d, beat, probs };
  }

  function draw() {
    const box = $('fcBody');
    if (!cfg) { box.innerHTML = `<p class="note loading">${error ? `Dati non disponibili: ${esc(error.message)}` : 'Caricamento delle previsioni…'}</p>`; return; }
    M = compute();
    if (st.pg === 'cmp') { box.innerHTML = pages() + warnings() + valuation.render({ M, cfg, val, hist, changed: changedOpts() }); bind(box); return; }
    box.innerHTML = [pages(), warnings(), controls(), summary(), '<div class="fc-two">', fanPanel(), sectorChart(), '</div>', sectorTable(), matrixMethods(), matrixCross(), matrixGrid(),
      attribution(), scenarios(), gordon(), banks(), history(), checks(), objections(), sources()].join('');
    bind(box);
  }

  const warnings = () => (M.inp.warn.length ? `<p class="note fc-warn">${M.inp.warn.map(esc).join(' ')}</p>` : '');

  const changedOpts = () => ['eps', 'win', 'hl', 'dy', 'derp', 'src'].some((k) => String(st[k]) !== String(S0[k]));
  const pages = () => `<div class="controls fc-pages">${seg('pg', [['fc', 'Previsioni 3, 6 e 12 mesi'], ['cmp', 'Confronto: Damodaran e Asness', 'Tre metodi separati, che non entrano nelle previsioni']], st.pg, 'Pagina')}</div>`;

  function controls() {
    const A = cfg.assumptions, changed = changedOpts() || st.probs;
    const sl = (id, label, min, max, step, tip) => `<label class="ctl" title="${esc(tip)}">${label} <input type="range" data-sl="${id}" min="${min}" max="${max}" step="${step}" value="${st[id]}"> <output class="num">${sgn(+st[id], 0)} pb</output></label>`;
    return `<div class="panel fc-ctl"><div class="controls">
      ${seg('h', Object.keys(HORIZONS).map((k) => [k, k]), st.h, 'Orizzonte')}
      <label class="ctl">Indice <select data-sel="s">${ASSETS.map((s) => `<option value="${s}"${s === st.s ? ' selected' : ''}>${s === 'SPX' ? 'S&amp;P 500' : `${s} ${esc(NAMES[s])}`}</option>`).join('')}</select></label>
      ${seg('eps', Object.entries(EPS_METHODS).map(([k, v]) => [k, v.label, v.note]), st.eps, 'Utili')}
    </div><div class="controls">
      ${seg('win', [['mix', '10 e 20 anni'], ['10', '10 anni'], ['20', '20 anni']], st.win, 'Media del P/E')}
      ${seg('hl', [['2', HL[2], 'Metà della distanza dalla media in 2 anni'], ['4', HL[4], 'Metà della distanza in 4 anni'], ['8', HL[8], 'Metà della distanza in 8 anni'], ['0', HL[0], 'I valori di oggi restano fermi']], st.hl, 'Ritorno alla media')}
      ${sl('dy', 'Decennale a 12M', -200, 200, 25, `Variazione del rendimento del decennale nei prossimi 12 mesi, in punti base. Oggi ${fmt(M.inp.market.y10, 2)}%. Sul multiplo ne pesa ${Math.round(100 * A.ratePass)}%: il resto si compensa con una crescita nominale diversa`)}
      ${sl('derp', 'Premio al rischio a 12M', -150, 150, 25, 'Variazione del premio per il rischio azionario nei prossimi 12 mesi, in punti base, oltre al ritorno verso il riferimento')}
      ${changed ? '<button type="button" class="mini" data-reset="1">Ripristina</button>' : ''}
    </div></div>`;
  }

  function summary() {
    const s = st.s, a = M.inp.assets[s], f = M.f[s][st.h], d = M.d[s][st.h], k = (t, v, x) => `<div class="kpi"><span class="k">${t}</span><span class="v">${v}</span><span class="s">${x}</span></div>`;
    const gap = f.total - f.required;
    const verdict = Math.abs(gap) < 0.01 * f.h + 0.002 ? 'in linea con quanto chiede il suo rischio' : gap > 0 ? `${fmt(100 * gap)} punti più di quanto chiede il suo rischio` : `${fmt(-100 * gap)} punti meno di quanto chiede il suo rischio`;
    return `<div class="kpis">
      ${k(`${s === 'SPX' ? 'S&amp;P 500' : s} oggi`, lvl(s, a.price), `al ${dIT(a.priceDate)} · ${fmt(a.pe)} volte gli utili attesi`)}
      ${k(`Valore centrale a ${st.h}`, `${lvl(s, f.price)} <small>${P(f.ret)}</small>`, 'media dei metodi, senza dividendi')}
      ${k('Banda 80%', d ? `${lvl(s, a.price * (1 + d.p10))} – ${lvl(s, a.price * (1 + d.p90))}` : '—', d ? `da ${P(d.p10, 0)} a ${P(d.p90, 0)}` : 'storia troppo corta')}
      ${k('Probabilità di rialzo', d ? prob(d.pUp) : '—', 'dalla simulazione, non una certezza')}
      ${k('Con i dividendi', P(f.total), `richiesto dal rischio ${P(f.required)}`)}
    </div>
    <p class="note an-read fc-read"><b>In breve.</b> A ${H_LABEL[st.h]} il valore centrale ${s === 'SPX' ? 'dell\'S&amp;P 500' : `di ${esc(NAMES[s])} (${s})`} è ${lvl(s, f.price)}: ${P(f.lnE)} dagli utili e ${P(f.lnM)} dal multiplo, che passa da ${fmt(a.pe)} a ${fmt(f.peC)}. Con i dividendi fa ${P(f.total)}, ${verdict}. ${d ? `L'incertezza è molto più grande della previsione: ${prob(d.below(-0.1))} di probabilità di un calo oltre il 10%.` : ''}</p>`;
  }

  // ---------- grafico a ventaglio ----------
  function fanPanel() {
    const s = st.s, a = M.inp.assets[s], W = chartW(true), H = 330, m = { l: 48, r: s === 'SPX' ? 64 : 16, t: 14, b: 24 };
    let hist;
    if (s === 'SPX' && spx) hist = spx.dates.map((x, i) => [x, spx.val[i]]);
    else { const c = a.close, z = a.price / c.at(-1); hist = sectors.dates.map((x, i) => [x, c[i] == null ? null : c[i] * z]); }
    const t0 = Date.parse(a.priceDate), DAY = 86400000;
    hist = hist.filter(([x, v]) => v != null && Date.parse(x) > t0 - 365 * DAY && Date.parse(x) < t0);
    const pts = [[0, 0, 0, 0, 0, 0], ...Object.entries(HORIZONS).map(([k, h]) => { const d = M.d[s][k], f = M.f[s][k]; return d ? [h, f.ret, d.p10, d.p25, d.p75, d.p90] : null; }).filter(Boolean)];
    const T = s === 'SPX' ? cfg.targets.list : [];
    const all = [...hist.map((x) => x[1]), ...pts.flatMap((p) => p.slice(1).map((r) => a.price * (1 + r))), ...T.map((t) => t.v)];
    let lo = Math.min(...all), hi = Math.max(...all); const pad = (hi - lo) * 0.05; lo -= pad; hi += pad;
    const x = (yr) => m.l + ((yr + 1) / 2) * (W - m.l - m.r), y = (v) => m.t + (1 - (v - lo) / (hi - lo)) * (H - m.t - m.b);
    // il ventaglio cresce con la radice del tempo tra un orizzonte e l'altro
    const steps = []; for (let i = 0; i <= 24; i++) { const u = i / 24; let k = 1; while (k < pts.length - 1 && u > pts[k][0]) k++; const A = pts[k - 1], B = pts[k]; if (!B) break; const w = (Math.sqrt(u) - Math.sqrt(A[0])) / (Math.sqrt(B[0]) - Math.sqrt(A[0])), wl = (u - A[0]) / (B[0] - A[0]); steps.push([u, A[1] + wl * (B[1] - A[1]), ...[2, 3, 4, 5].map((j) => A[j] + w * (B[j] - A[j]))]); }
    const band = (i, j) => `M${steps.map((q) => `${x(q[0]).toFixed(1)},${y(a.price * (1 + q[i])).toFixed(1)}`).join('L')}L${steps.slice().reverse().map((q) => `${x(q[0]).toFixed(1)},${y(a.price * (1 + q[j])).toFixed(1)}`).join('L')}Z`;
    const tick = niceTicks(lo, hi, 5);
    const hx = hist.map(([dd, v]) => `${x((Date.parse(dd) - t0) / (365 * DAY)).toFixed(1)},${y(v).toFixed(1)}`);
    const svg = `<svg class="fc" viewBox="0 0 ${W} ${H}" role="img" aria-label="Ultimo anno e ventaglio delle previsioni a 12 mesi">
      ${tick.map((v) => `<line class="g" x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${m.l - 6}" y="${y(v) + 4}" text-anchor="end">${s === 'SPX' ? lvl(s, v) : fmt(v, 0)}</text>`).join('')}
      <path class="b80" d="${band(2, 5)}"/><path class="b50" d="${band(3, 4)}"/>
      <path class="hist" d="M${hx.join('L')}L${x(0)},${y(a.price)}"/>
      <path class="mid" d="M${steps.map((q) => `${x(q[0]).toFixed(1)},${y(a.price * (1 + q[1])).toFixed(1)}`).join('L')}"/>
      <line class="now" x1="${x(0)}" x2="${x(0)}" y1="${m.t}" y2="${H - m.b}"/>
      ${pts.slice(1).map((p, i) => { const k = Object.keys(HORIZONS)[i]; return `<circle class="pt${k === st.h ? ' on' : ''}" cx="${x(p[0])}" cy="${y(a.price * (1 + p[1]))}" r="${k === st.h ? 6 : 4.5}" data-tip="${esc(`<b>${k}: ${lvl(s, a.price * (1 + p[1]))}</b> (${P(p[1])})<br>Banda 80%: ${lvl(s, a.price * (1 + p[2]))} – ${lvl(s, a.price * (1 + p[5]))}<br>Banda 50%: ${lvl(s, a.price * (1 + p[3]))} – ${lvl(s, a.price * (1 + p[4]))}`)}"/>`; }).join('')}
      ${T.map((t) => `<circle class="bk" cx="${W - 26}" cy="${y(t.v)}" r="4" data-tip="${esc(`<b>${esc(t.n)}</b><br>obiettivo fine 2027: ${lvl('SPX', t.v)} (${P(t.v / a.price - 1)})`)}"/>`).join('')}
      ${T.length ? `<text class="ax" x="${W - 2}" y="${H - 7}" text-anchor="end">banche</text>` : ''}
      <text class="ax" x="${m.l}" y="${H - 7}">−12M</text><text class="ax" x="${x(0)}" y="${H - 7}" text-anchor="middle">${dIT(a.priceDate).slice(0, 5)}</text>${Object.entries(HORIZONS).filter(([k]) => W > 450 || k !== '3M').map(([k, h]) => `<text class="ax" x="${x(h)}" y="${H - 7}" text-anchor="${h === 1 ? 'end' : 'middle'}">${k}</text>`).join('')}
    </svg>`;
    return panel(`${s === 'SPX' ? 'S&amp;P 500' : `${s} · ${esc(NAMES[s])}`} · da oggi a 12 mesi`, `<div class="chart-wrap">${svg}</div><div class="legend"><span><span class="kl" style="background:var(--ink)"></span>prezzo</span><span><span class="kl" style="background:var(--amber)"></span>valore centrale</span><span><span class="kb fc-k50"></span>banda 50%</span><span><span class="kb fc-k80"></span>banda 80%</span>${T.length ? '<span><span class="kd" style="background:var(--blue-light)"></span>obiettivi delle banche a fine 2027</span>' : ''}</div>`,
      { tip: 'Il valore centrale è la media dei metodi. La banda viene dalla volatilità misurata sui prezzi (metà storia dal 2004, metà ultimo anno), con una recessione possibile che allunga la coda in basso. Su 10 casi, circa 8 dovrebbero cadere nella banda 80%: il riquadro Verifiche dice quanto è successo davvero.' });
  }

  // ---------- settori ----------
  const order = () => SECTORS.slice().sort((a, b) => M.f[b][st.h].total - M.f[a][st.h].total);
  function sectorChart() {
    const rows = ['SPX', ...order()], W = chartW(true), rh = 24, m = { l: 112, r: 56, t: 8, b: 22 }, H = m.t + m.b + rh * rows.length;
    const lo = Math.min(...rows.map((s) => (M.d[s][st.h] || { p10: M.f[s][st.h].lo }).p10)), hi = Math.max(...rows.map((s) => (M.d[s][st.h] || { p90: M.f[s][st.h].hi }).p90));
    const x = (v) => m.l + ((v - lo) / (hi - lo)) * (W - m.l - m.r), ref = M.f.SPX[st.h].ret;
    const svg = `<svg class="fc" viewBox="0 0 ${W} ${H}" role="img" aria-label="Previsioni dei settori con intervallo dei metodi e banda 80%">
      ${niceTicks(lo, hi, W < 500 ? 4 : 6).map((v) => `<line class="g" x1="${x(v)}" x2="${x(v)}" y1="${m.t}" y2="${H - m.b}"/><text class="ax" x="${x(v)}" y="${H - 7}" text-anchor="middle">${P(v, 0)}</text>`).join('')}
      <line class="ref" x1="${x(ref)}" x2="${x(ref)}" y1="${m.t}" y2="${H - m.b}"/>
      ${rows.map((s, i) => { const f = M.f[s][st.h], d = M.d[s][st.h], y = m.t + rh * (i + 0.5), tip = `<b>${s === 'SPX' ? 'S&amp;P 500' : `${s} ${esc(NAMES[s])}`}</b><br>centrale ${P(f.ret)} · con dividendi ${P(f.total)}<br>metodi da ${P(f.lo)} a ${P(f.hi)}${d ? `<br>banda 80% da ${P(d.p10, 0)} a ${P(d.p90, 0)}` : ''}`;
        return `<g class="row" data-asset="${s}" data-tip="${esc(tip)}"><rect class="hit" x="0" y="${y - rh / 2}" width="${W}" height="${rh}"/><text class="lb${s === st.s ? ' on' : ''}" x="${m.l - 8}" y="${y + 4}" text-anchor="end">${esc(NAMES[s])}</text>${d ? `<line class="w80" x1="${x(d.p10)}" x2="${x(d.p90)}" y1="${y}" y2="${y}"/>` : ''}<rect class="rng" x="${x(f.lo)}" y="${y - 5}" width="${Math.max(2, x(f.hi) - x(f.lo))}" height="10" rx="3"/><circle class="pt on" cx="${x(f.ret)}" cy="${y}" r="4.5"/><text class="vl" x="${W - m.r + 8}" y="${y + 4}">${P(f.ret)}</text></g>`; }).join('')}
    </svg>`;
    return panel(`Settori a confronto · ${H_LABEL[st.h]}`, `<div class="chart-wrap">${svg}</div><div class="legend"><span><span class="kd" style="background:var(--amber)"></span>valore centrale</span><span><span class="kb fc-krng"></span>dal metodo più basso al più alto</span><span><span class="kl" style="background:var(--chart-trail)"></span>banda 80%</span><span><span class="kl dash" style="border-color:var(--ink-2)"></span>centrale dell'S&amp;P 500</span></div>`, { meta: 'dal rendimento totale più alto · clic per aprirlo' });
  }

  function sectorTable() {
    const row = (s) => { const f = M.f[s][st.h], d = M.d[s][st.h], a = M.inp.assets[s], b = M.beat[s];
      return `<tr class="${s === 'SPX' ? 'bench' : ''}${s === st.s ? ' sel' : ''}" data-asset="${s}" tabindex="0"><td><span class="sym">${s === 'SPX' ? 'SPX' : s}</span> <span class="muted">${esc(NAMES[s])}</span></td><td class="num r">${fmt(a.pe)}</td><td class="num r">${fmt(refPE(a, st.win))}</td>
        ${Object.keys(HORIZONS).map((k) => `<td class="num r${k === st.h ? ' fc-on' : ''}">${Pc(M.f[s][k].ret)}</td>`).join('')}<td class="num r">${Pc(f.total)}</td><td class="num r">${P(f.required)}</td><td class="num r">${Pc(f.total - f.required)}</td><td class="num r">${d ? `${P(d.p10, 0)} … ${P(d.p90, 0)}` : '—'}</td><td class="num r">${b == null ? '—' : prob(b)}</td><td class="num r">${a.rev90 == null ? '—' : sgnP(a.rev90)}</td></tr>`; };
    const wsum = SECTORS.reduce((t, s) => t + M.inp.assets[s].weight, 0), agg = SECTORS.reduce((t, s) => t + M.inp.assets[s].weight * M.f[s][st.h].ret, 0) / wsum;
    const best = order().slice(0, 3), strong = SECTORS.filter((s) => M.beat[s] != null && (M.beat[s] >= 0.6 || M.beat[s] <= 0.4));
    return panel(`Classifica dei settori · ${H_LABEL[st.h]}`, table(`<thead><tr><th>Indice</th><th class="r" title="Prezzo diviso utili attesi nei prossimi 12 mesi">P/E oggi</th><th class="r">Media P/E</th><th class="r">3M</th><th class="r">6M</th><th class="r">12M</th><th class="r" title="Con il dividendo, all'orizzonte scelto">Totale</th><th class="r" title="Rendimento che il CAPM chiede per quel rischio: decennale più beta per premio al rischio">Richiesto</th><th class="r">Differenza</th><th class="r">Banda 80%</th><th class="r" title="Probabilità di fare meglio dell'S&P 500, dividendi compresi, data la volatilità relativa storica">Batte l'S&amp;P</th><th class="r" title="Come sono cambiati gli utili attesi in 90 giorni (Yahoo, dal prossimo Aggiorna dati)">Revisioni 90g</th></tr></thead><tbody>${row('SPX')}${order().map(row).join('')}</tbody>`)
      + `<p class="note an-read"><b>Come leggerla.</b> In testa ${best.map((s) => `${esc(NAMES[s])} (${P(M.f[s][st.h].total)})`).join(', ')}. ${strong.length ? `Solo ${strong.length === 1 ? 'un settore si stacca' : `${strong.length} settori si staccano`} davvero dal 50% di probabilità di battere l'indice: ${strong.map((s) => `${s} ${prob(M.beat[s])}`).join(', ')}. Per gli altri la differenza è rumore.` : 'Nessun settore si stacca davvero dal 50% di probabilità di battere l\'indice: la classifica è poco più che un ordine di preferenza.'} Controllo di coerenza: la somma pesata dei settori dà ${P(agg)}, contro ${P(M.f.SPX[st.h].ret)} dell'indice stimato da solo.</p>`, { meta: 'clic su una riga per il dettaglio' });
  }

  // ---------- matrici ----------
  const full = () => 0.2 * Math.sqrt(HORIZONS[st.h]);
  function matrixMethods() {
    const cols = Object.keys(PE_METHODS);
    const row = (s) => { const f = M.f[s][st.h], r = f.matrix[st.eps][cols[0]] == null ? f.matrix.corr : f.matrix[st.eps], v = cols.map((c) => r[c]).filter((x) => x != null);
      return `<tr class="${s === 'SPX' ? 'bench' : ''}${s === st.s ? ' sel' : ''}" data-asset="${s}" tabindex="0"><td><span class="sym">${s}</span> <span class="muted">${esc(NAMES[s])}</span></td>${cols.map((c) => `<td class="num r hm"${heat(r[c], full())}>${P(r[c])}</td>`).join('')}<td class="num r"><b>${P(f.ret)}</b></td><td class="num r">${fmt(100 * (Math.max(...v) - Math.min(...v)))}</td></tr>`; };
    const spread = SECTORS.map((s) => { const r = M.f[s][st.h].matrix.corr, v = Object.values(r).filter((x) => x != null); return [s, Math.max(...v) - Math.min(...v)]; }).sort((a, b) => b[1] - a[1]);
    return panel(`Matrice 1 · settori e metodi per il multiplo · ${H_LABEL[st.h]}`, table(`<thead><tr><th>Indice</th>${cols.map((c) => `<th class="r" title="${esc(PE_METHODS[c].note)}">${esc(PE_METHODS[c].label)}</th>`).join('')}<th class="r">Centrale</th><th class="r" title="Punti tra il metodo più alto e il più basso">Disaccordo</th></tr></thead><tbody>${ASSETS.map(row).join('')}</tbody>`, 'fc-mx')
      + `<p class="note an-read">Variazione del prezzo con gli stessi utili (${esc(EPS_METHODS[st.eps].label.toLowerCase())}) e cinque modi di stimare il multiplo. Dove i metodi sono in disaccordo la previsione vale meno: oggi soprattutto ${spread.slice(0, 2).map(([s, v]) => `${esc(NAMES[s])} (${fmt(100 * v)} punti)`).join(' e ')}. Il valore centrale è la loro media a pesi uguali.</p>`);
  }

  function matrixCross() {
    const s = st.s, f = M.f[s][st.h], a = M.inp.assets[s], cols = Object.keys(PE_METHODS).filter((c) => f.pe[c] != null);
    const rows = Object.keys(EPS_METHODS);
    return panel(`Matrice 2 · ${s === 'SPX' ? 'S&amp;P 500' : `${s} ${esc(NAMES[s])}`} · metodi per gli utili e per il multiplo · ${H_LABEL[st.h]}`, table(`<thead><tr><th>Utili</th><th class="r">Utili attesi</th>${cols.map((c) => `<th class="r">${esc(PE_METHODS[c].label)}<br><span class="muted">${fmt(f.pe[c])}×</span></th>`).join('')}</tr></thead><tbody>${rows.map((e) => `<tr class="${e === st.eps ? 'sel' : ''}"><td><b>${esc(EPS_METHODS[e].label)}</b><br><span class="muted small">${esc(EPS_METHODS[e].note)}</span></td><td class="num r">${f.eps[e] == null ? '<span class="muted" title="FactSet non pubblica nel testo il margine medio di questo settore">n.d.</span>' : `${fmt(a.eps * f.eps[e], s === 'SPX' ? 0 : 2)}<br><span class="muted small">${P(f.eps[e] - 1)}</span>`}</td>${cols.map((c) => { const v = f.matrix[e][c]; return `<td class="num r hm"${heat(v, full())}>${v == null ? '—' : `${lvl(s, a.price * (1 + v))}<br><span class="small">${P(v)}</span>`}</td>`; }).join('')}</tr>`).join('')}</tbody>`, 'fc-mx')
      + `<p class="note an-read">Ogni cella è un prezzo: utili attesi della riga per multiplo della colonna. ${s === 'SPX' ? 'Gli utili sono dollari per quota dell\'indice.' : `Gli utili sono dollari per quota dell'ETF ${s}.`} Il consenso per l'anno successivo non è pubblico gratis: qui è la crescita di tendenza più l'errore medio degli analisti.</p>`);
  }

  function matrixGrid() {
    const s = st.s, a = M.inp.assets[s], f = M.f[s][st.h], d = M.d[s][st.h];
    if (!d) return '';
    const dE = [-0.2, -0.1, -0.05, 0, 0.05, 0.1], stepM = a.pe >= 20 ? 2 : a.pe >= 13 ? 1.5 : 1, c0 = Math.round(f.peC / stepM) * stepM, pes = [-3, -2, -1, 0, 1, 2, 3].map((i) => c0 + i * stepM);
    // probabilità di ogni cella: quota delle simulazioni più vicine a quella coppia
    const n = d.sim.eps.length, cnt = dE.map(() => pes.map(() => 0)), near = (arr, v) => { let b = 0; for (let i = 1; i < arr.length; i++) if (Math.abs(arr[i] - v) < Math.abs(arr[b] - v)) b = i; return b; };
    for (let i = 0; i < n; i++) cnt[near(dE, d.sim.eps[i] - 1)][near(pes, f.peC * d.sim.pe[i])]++;
    const top = Math.max(...cnt.flat()) / n;
    return panel(`Matrice 3 · sensibilità di ${s === 'SPX' ? 'S&amp;P 500' : `${s} ${esc(NAMES[s])}`} · ${H_LABEL[st.h]}`, table(`<thead><tr><th>Utili contro il centrale</th>${pes.map((p) => `<th class="r">${fmt(p)}×</th>`).join('')}</tr></thead><tbody>${dE.map((e, i) => `<tr><td class="num"><b>${e === 0 ? 'centrale' : P(e, 0)}</b> <span class="muted">${fmt(f.epsLevel * (1 + e), s === 'SPX' ? 0 : 2)}</span></td>${pes.map((p, j) => { const v = f.epsLevel * (1 + e) * p, q = cnt[i][j] / n; return `<td class="num r pr" style="--h:${Math.round((55 * q) / top)}%" title="Probabilità della cella ${fmt(100 * q)}%">${lvl(s, v)}<br><span class="small">${P(v / a.price - 1, 0)} · ${q >= 0.005 ? prob(q) : '&lt;1%'}</span></td>`; }).join('')}</tr>`).join('')}</tbody>`, 'fc-mx')
      + '<p class="note an-read">Prezzo, variazione da oggi e probabilità di ogni coppia utili e multiplo. Più la cella è colorata, più è probabile. Nella simulazione utili e multiplo sono legati: di norma si muovono un po\' in senso opposto, ma in recessione scendono insieme.</p>');
  }

  // ---------- da dove viene il rendimento ----------
  function attribution() {
    const rows = ['SPX', ...order()], W = chartW(false), rh = 24, m = { l: 112, r: 60, t: 6, b: 22 }, H = m.t + m.b + rh * rows.length;
    const parts = (s) => { const f = M.f[s][st.h]; return [['Utili', f.lnE, 'c1'], ['Multiplo', f.lnM, 'c2'], ['Dividendi', f.total - f.ret, 'c3']]; };
    const pos = (s) => parts(s).reduce((t, p) => t + Math.max(0, p[1]), 0), neg = (s) => parts(s).reduce((t, p) => t + Math.min(0, p[1]), 0);
    const lo = Math.min(0, ...rows.map(neg)), hi = Math.max(0.001, ...rows.map(pos)), x = (v) => m.l + ((v - lo) / (hi - lo)) * (W - m.l - m.r);
    const svg = `<svg class="fc" viewBox="0 0 ${W} ${H}" role="img" aria-label="Contributo di utili, multiplo e dividendi">${niceTicks(lo, hi, W < 500 ? 4 : 6).map((v) => `<line class="g" x1="${x(v)}" x2="${x(v)}" y1="${m.t}" y2="${H - m.b}"/><text class="ax" x="${x(v)}" y="${H - 7}" text-anchor="middle">${P(v, 0)}</text>`).join('')}
      ${rows.map((s, i) => { const y = m.t + rh * i + 5; let a = 0, b = 0; const p = parts(s); return `<g data-tip="${esc(`<b>${esc(NAMES[s])}</b><br>${p.map(([n, v]) => `${n} ${P(v)}`).join('<br>')}`)}"><rect class="hit" x="0" y="${y - 5}" width="${W}" height="${rh}"/><text class="lb" x="${m.l - 8}" y="${y + 10}" text-anchor="end">${esc(NAMES[s])}</text>${p.map(([, v, c]) => { const from = v >= 0 ? a : b + v, w = Math.abs(v); if (v >= 0) a += v; else b += v; const px = x(from + w) - x(from); return px < 0.8 ? '' : `<rect class="${c}" x="${x(from) + 1}" y="${y}" width="${Math.max(1, px - 2)}" height="12"/>`; }).join('')}<text class="vl" x="${x(pos(s)) + 6}" y="${y + 10}">${P(M.f[s][st.h].total)}</text></g>`; }).join('')}<line class="zero" x1="${x(0)}" x2="${x(0)}" y1="${m.t}" y2="${H - m.b}"/></svg>`;
    const f = M.f[st.s][st.h], ad = f.lnAdj;
    return panel(`Da dove viene il rendimento · ${H_LABEL[st.h]}`, `<div class="chart-wrap">${svg}</div><div class="legend"><span><span class="kb" style="background:var(--amber)"></span>utili</span><span><span class="kb" style="background:var(--blue-light)"></span>multiplo</span><span><span class="kb" style="background:var(--q-lead)"></span>dividendi</span></div>
      <p class="note an-read">Scomposizione logaritmica: utili e multiplo si sommano e la quota di ciascuno non dipende da quale si calcola prima (la somma delle barre è quindi un po' più bassa del rendimento totale scritto a destra). ${Math.abs(ad) > 1e-9 ? `Per ${esc(NAMES[st.s])} il metodo scelto per gli utili pesa ${P(ad)} rispetto alla crescita di tendenza.` : ''} I riacquisti di azioni sono già dentro la crescita degli utili per azione.</p>`);
  }

  // ---------- scenari ----------
  function scenarios() {
    const S = cfg.assumptions.scenarios, tot = M.probs.reduce((a, b) => a + b, 0), R = Object.fromEntries(ASSETS.map((s) => [s, S.map((c) => scenarioReturn(M.inp, cfg, s, c, 1))]));
    const ev = (s) => (tot > 0 ? R[s].reduce((t, r, i) => t + r.ret * M.probs[i], 0) / tot : null);
    return panel('Scenari a 12 mesi, con le probabilità', table(`<thead><tr><th>Scenario</th>${S.map((c) => `<th class="r">${esc(c.name)}</th>`).join('')}<th class="r">Media pesata</th></tr></thead><tbody>
      <tr><td>Probabilità ${Math.round(tot) === 100 ? '' : `<span class="muted">(somma ${fmt(tot, 0)}, riportata a 100)</span>`}</td>${S.map((c, i) => `<td class="r"><input class="fc-pr num" type="number" min="0" max="100" step="5" value="${M.probs[i]}" data-pr="${i}" aria-label="Probabilità dello scenario ${esc(c.name)}">%</td>`).join('')}<td></td></tr>
      <tr><td>Utili contro la tendenza</td>${S.map((c) => `<td class="num r">${sgnP(c.eps, 0)}</td>`).join('')}<td></td></tr>
      <tr><td>Decennale</td>${S.map((c) => `<td class="num r">${sgn(c.dy, 0)} pb</td>`).join('')}<td></td></tr>
      <tr><td>Premio al rischio</td>${S.map((c) => `<td class="num r">${sgn(c.derp, 0)} pb</td>`).join('')}<td></td></tr>
      ${ASSETS.map((s) => `<tr class="${s === 'SPX' ? 'bench' : ''}${s === st.s ? ' sel' : ''}" data-asset="${s}" tabindex="0"><td><span class="sym">${s}</span> <span class="muted">${esc(NAMES[s])}</span></td>${R[s].map((r) => `<td class="num r hm"${heat(r.ret, 0.3)}>${s === 'SPX' ? `${lvl(s, M.inp.assets[s].price * (1 + r.ret))} · ` : ''}${P(r.ret, 0)}</td>`).join('')}<td class="num r"><b>${P(ev(s))}</b></td></tr>`).join('')}</tbody>`, 'fc-mx')
      + `<p class="note an-read">${S.map((c) => `<b>${esc(c.name)}</b>: ${esc(c.note)}.`).join(' ')} Le probabilità sono un punto di partenza, cambiale secondo la tua idea. Quella di recessione parte dalla storia: ${Object.keys(cfg.analystError.crises).length} anni di crisi degli utili su ${cfg.analystError.years}. Le altre e le mosse di tassi e premio sono ipotesi. Questo riquadro non usa i comandi in alto su tassi e premio al rischio.</p>`);
  }

  // ---------- Gordon e premi per il rischio ----------
  function gordon() {
    const k = M.mk, a = M.inp.assets.SPX, E = cfg.erpHistory, ey = 1 / a.pe, m = M.inp.market;
    const rows = [
      ['Utili/prezzo meno decennale', ey - k.y10, 'il confronto del video (Fed model): mette insieme un rendimento che cresce con l\'inflazione e una cedola fissa. Mostrato solo come paragone, non entra nella media'],
      ['Utili/prezzo meno TIPS', ey - k.tips, 'entrambi al netto dell\'inflazione: confronto omogeneo'],
      ['Premio implicito nel Gordon', k.erp, `il premio che giustifica il prezzo di oggi, con crescita perpetua ${fmt(100 * k.gL)}% (inflazione attesa ${fmt(100 * k.be, 2)}% più ${fmt(cfg.assumptions.realGrowth)}% reale)`],
      ['Premio implicito di Damodaran', E.now / 100, `al ${dIT(E.nowDate)}, con i flussi di cassa agli azionisti; media dal 1961 ${fmt(E.avg65, 2)}%, riferimento usato qui ${fmt(k.damoRef, 2)}%`],
    ];
    const sec = ASSETS.map((s) => { const x = M.inp.assets[s], r = k.y10 + x.beta * k.erpRef, g = impliedGrowth({ k: x.k, pe: x.pe, r }), fair = M.f[s][st.h].fair; return { s, x, r, g, fair, gn: nextGrowth(x, cfg.assumptions) }; });
    const hot = sec.filter((q) => q.s !== 'SPX').sort((p, q) => q.g - p.g)[0];
    return panel('Gordon al contrario · cosa c\'è già nel prezzo', `<div class="fc-two">${table(`<thead><tr><th>Premio per il rischio dell'S&amp;P 500</th><th class="r">Oggi</th></tr></thead><tbody>${rows.map(([t, v, n]) => `<tr><td class="fc-wrap"><b>${t}</b><br><span class="muted small">${n}</span></td><td class="num r">${fmt(100 * v, 2)}%</td></tr>`).join('')}</tbody>`)}
      ${table(`<thead><tr><th>Indice</th><th class="r">P/E</th><th class="r" title="P/E teorico con CAPM e crescita in due stadi">P/E Gordon</th><th class="r">Beta</th><th class="r" title="Rendimento annuo richiesto dal CAPM">Richiesto</th><th class="r" title="Crescita perpetua degli utili che giustifica il prezzo di oggi">Crescita implicita</th></tr></thead><tbody>${sec.map(({ s, x, r, g, fair }) => `<tr class="${s === 'SPX' ? 'bench' : ''}"><td><span class="sym">${s}</span> <span class="muted">${esc(NAMES[s])}</span></td><td class="num r">${fmt(x.pe)}</td><td class="num r">${fmt(fair)}</td><td class="num r">${fmt(x.beta, 2)}</td><td class="num r">${fmt(100 * r)}%</td><td class="num r">${fmt(100 * g)}%</td></tr>`).join('')}</tbody>`)}</div>
      <p class="note an-read">P/E = quota distribuita / (rendimento richiesto − crescita). Letto al contrario dice quale crescita per sempre serve a giustificare il prezzo. L'economia nominale cresce di circa ${fmt(100 * k.gL)}%: chi chiede molto di più, come oggi ${esc(NAMES[hot.s])} (${fmt(100 * hot.g)}%), ha poco margine d'errore. Decennale ${fmt(m.y10, 2)}% e TIPS ${fmt(m.tips10, 2)}% al ${dIT(m.ratesDate)}. Il premio implicito nasce dal prezzo, quindi da solo non dice se l'indice è caro: conta la distanza dal riferimento.</p>`);
  }

  // ---------- banche ----------
  function banks() {
    const T = cfg.targets, a = M.inp.assets.SPX, L = T.list, v = L.map((t) => t.v).sort((p, q) => p - q), med = v[Math.floor(v.length / 2)], d = M.d.SPX['12M'], f = M.f.SPX['12M'], g = nextGrowth(a, cfg.assumptions);
    const E = L.filter((t) => t.eps).map((t) => { const e = t.epsYear >= 2028 ? t.eps : t.eps * (1 + g), pe = t.v / e, x = decompose(a.eps, a.pe, e, pe); return { ...t, e, pe, x, need: 1e4 * (a.k / pe - a.k / a.pe) }; });
    const down = L.filter((t) => t.v < a.price).length;
    const R = cfg.record.years, err = R.map(([y, t, r]) => [y, t / r - 1]), W = chartW(true), H = 190, m = { l: 44, r: 10, t: 14, b: 22 }, hi = Math.max(...err.map((q) => q[1])) * 1.2, lo = Math.min(...err.map((q) => q[1])) * 1.25;
    const y = (q) => m.t + (1 - (q - lo) / (hi - lo)) * (H - m.t - m.b), bw = (W - m.l - m.r) / err.length;
    const svg = `<svg class="fc" viewBox="0 0 ${W} ${H}" role="img" aria-label="Errore degli obiettivi di inizio anno">${niceTicks(lo, hi, 4).map((q) => `<line class="g" x1="${m.l}" x2="${W - m.r}" y1="${y(q)}" y2="${y(q)}"/><text class="ax" x="${m.l - 6}" y="${y(q) + 4}" text-anchor="end">${P(q, 0)}</text>`).join('')}${err.map(([yr, q], i) => `<g data-tip="${esc(`<b>${yr}</b><br>obiettivo ${lvl('SPX', R[i][1])}, chiusura ${lvl('SPX', R[i][2])}`)}"><rect class="${q >= 0 ? 'neg' : 'pos'}" x="${m.l + i * bw + bw * 0.25}" width="${bw * 0.5}" y="${Math.min(y(q), y(0))}" height="${Math.max(1, Math.abs(y(q) - y(0)))}"/><text class="vl" x="${m.l + (i + 0.5) * bw}" y="${q >= 0 ? y(q) - 5 : y(q) + 13}" text-anchor="middle">${P(q, 0)}</text><text class="ax" x="${m.l + (i + 0.5) * bw}" y="${H - 6}" text-anchor="middle">${yr}</text></g>`).join('')}<line class="zero" x1="${m.l}" x2="${W - m.r}" y1="${y(0)}" y2="${y(0)}"/></svg>`;
    const mae = err.reduce((t, q) => t + Math.abs(q[1]), 0) / err.length;
    return panel('Obiettivi delle banche a fine 2027 · cosa deve succedere', `<p class="note an-read">${L.length} obiettivi da ${lvl('SPX', v[0])} a ${lvl('SPX', v.at(-1))}, mediana ${lvl('SPX', med)} (${P(med / a.price - 1)} da oggi); ${down} sotto il prezzo di oggi. Il valore centrale dell'app a 12 mesi è ${lvl('SPX', f.price)}${d ? `, con banda 80% da ${lvl('SPX', a.price * (1 + d.p10))} a ${lvl('SPX', a.price * (1 + d.p90))}: ${L.every((t) => t.v >= a.price * (1 + d.p10) && t.v <= a.price * (1 + d.p90)) ? 'tutti gli obiettivi ci stanno dentro, quindi le differenze tra le banche contano meno dell\'incertezza comune' : 'alcuni obiettivi ne restano fuori'}` : ''}.</p>
      <div class="fc-two">${table(`<thead><tr><th>Banca</th><th class="r">Obiettivo</th><th class="r" title="Utili stimati dalla banca; quelli sul 2027 sono portati al 2028 con la crescita di tendenza, perché a fine 2027 il mercato guarderà al 2028">Utili 2028</th><th class="r">Multiplo implicito</th><th class="r" title="Quota della salita che viene dal multiplo, in logaritmi">Dal multiplo</th><th class="r" title="Quanto deve cambiare la differenza tra rendimento richiesto e crescita (r − g) per arrivare a quel multiplo">r − g</th></tr></thead><tbody>${E.map((t) => `<tr><td>${esc(t.n)}</td><td class="num r">${lvl('SPX', t.v)}</td><td class="num r">${fmt(t.e, 0)}${t.epsYear < 2028 ? '<sup class="muted">*</sup>' : ''}</td><td class="num r">${fmt(t.pe)}×</td><td class="num r">${t.v > a.price && t.x.log.pe > 0 ? prob(t.x.log.pe) : '—'}</td><td class="num r">${sgn(t.need, 0)} pb</td></tr>`).join('')}</tbody>`)}
      <div><p class="note"><b>Quanto sbagliano</b>: obiettivo di inizio anno degli analisti contro la chiusura. Sopra lo zero = troppo ottimisti.</p><div class="chart-wrap">${svg}</div></div></div>
      <p class="note an-read">* Utili 2027 della banca portati al 2028 con la crescita di tendenza (${P(g)}). La lineetta vuol dire che il multiplo dovrebbe scendere, non salire. Errore medio in valore assoluto 2017-2025: ${fmt(100 * mae, 0)}%. ${esc(cfg.record.note)} (FactSet).</p>`, { meta: `situazione al 22/12/2026` });
  }

  // ---------- verifiche ----------
  // ---------- verifica storica (Shiller) ----------
  function history() {
    if (!hist) return panel('Verifica storica dal 1950', '<p class="note">Arriva con il prossimo Aggiorna dati, o con <code>node scripts/fetch_shiller.js</code> dopo aver messo ie_data.xls nella cartella Shiller_data.</p>');
    const start = `${st.from}-01`, K = Object.keys(STUDY_H), key = `${start}|${st.hl}|${st.win}`;
    if (!studies.has(key)) studies.set(key, study(hist, { start, halfLife: +st.hl || Infinity, window: st.win }));
    const R = studies.get(key), T = Object.entries(STUDY_METHODS), H = R.h, Y = H['12M'], my = (d) => `${d.slice(5, 7)}/${d.slice(0, 4)}`;
    const flat = Y.methods.flat, mix = Y.methods.mix, best = T.map(([k, x]) => [x.label, Y.methods[k].mae]).sort((a, b) => a[1] - b[1])[0][0];
    const err = table(`<thead><tr><th>Metodo</th>${K.map((k) => `<th class="r">${k}</th>`).join('')}<th class="r" title="Quanto si riduce l'errore quadratico a 12 mesi rispetto al multiplo fermo: sotto zero è peggio">Contro fermo</th><th class="r" title="Errore medio con il segno: sopra zero il mercato ha fatto meglio della previsione">Scarto 12M</th></tr></thead><tbody>${T.map(([k, x]) => `<tr class="${k === 'mix' ? 'fc-cur' : ''}"><td title="${esc(x.note)}"><b>${x.label}</b></td>${K.map((h) => `<td class="num r">${fmt(100 * H[h].methods[k].mae)}%</td>`).join('')}<td class="num r">${k === 'flat' ? '—' : P(Y.methods[k].r2, 0)}</td><td class="num r">${P(Y.methods[k].bias)}</td></tr>`).join('')}</tbody>`);
    // CAPE e media a 20 anni
    const C = capeSeries(hist, start), W = chartW(true), HH = 230, m = { l: 34, r: 12, t: 12, b: 22 }, hi = Math.max(...C.map((c) => c.cape)) * 1.05, x = (i) => m.l + (i / (C.length - 1)) * (W - m.l - m.r), y = (q) => m.t + (1 - q / hi) * (HH - m.t - m.b);
    const path = (f) => C.map((c, i) => (f(c) == null ? null : `${x(i).toFixed(1)},${y(f(c)).toFixed(1)}`)).filter(Boolean).join('L'), step = W < 500 ? 20 : 10, bw = (W - m.l - m.r) / C.length;
    const svg = `<svg class="fc" viewBox="0 0 ${W} ${HH}" role="img" aria-label="CAPE dell'S&amp;P 500 e sua media a 20 anni">${niceTicks(0, hi, 5).map((q) => `<line class="g" x1="${m.l}" x2="${W - m.r}" y1="${y(q)}" y2="${y(q)}"/><text class="ax" x="${m.l - 6}" y="${y(q) + 4}" text-anchor="end">${fmt(q, 0)}</text>`).join('')}${C.map((c, i) => (c.month.endsWith('-01') && +c.month.slice(0, 4) % step === 0 ? `<text class="ax" x="${x(i)}" y="${HH - 6}" text-anchor="${i < 6 ? 'start' : 'middle'}">${c.month.slice(0, 4)}</text>` : '')).join('')}<path class="hist" d="M${path((c) => c.cape)}"/><path class="mid" d="M${path((c) => c.avg)}"/>${C.map((c, i) => (i % 6 ? '' : `<rect class="hit" x="${x(i) - 3 * bw}" width="${6 * bw}" y="${m.t}" height="${HH - m.t - m.b}" data-tip="${esc(`<b>${my(c.month)}</b><br>CAPE ${fmt(c.cape)}, media a 20 anni ${fmt(c.avg)}`)}"/>`)).join('')}</svg>`;
    const now = C.at(-1), bands = byCape(hist, { start }), cur = bands.find((b) => now.cape < b.hi), cal = calibration(hist, start), above = C.filter((c) => c.avg && c.cape > c.avg).length / C.filter((c) => c.avg).length;
    const name = (b) => (b.lo === 0 ? `sotto ${b.hi}` : b.hi === Infinity ? `sopra ${b.lo}` : `${b.lo}–${b.hi}`);
    const d = M.d.SPX['12M'], f = M.f.SPX['12M'], rel = (q) => (1 + q) / (1 + f.ret) - 1;
    const after = table(`<thead><tr><th>CAPE di partenza</th><th class="r">Mesi</th><th class="r">Dopo 12M</th><th class="r" title="Un caso su dieci è andato peggio di così">Caso su 10</th><th class="r">In rialzo</th><th class="r" title="Rendimento annuo del prezzo nei 10 anni dopo, mediana">Dopo 10 anni</th></tr></thead><tbody>${bands.map((b) => `<tr class="${b === cur ? 'fc-cur' : ''}"><td>${name(b)}${b === cur ? ' <span class="muted">oggi</span>' : ''}</td><td class="num r">${b.n}</td><td class="num r">${P(b.med)}</td><td class="num r">${P(b.p10)}</td><td class="num r">${prob(b.up)}</td><td class="num r">${b.med10 == null ? '—' : `${P(b.med10)}/a`}</td></tr>`).join('')}</tbody>`);
    const A = cfg.assumptions, calib = table(`<thead><tr><th>Ipotesi del modello</th><th class="r">Usata</th><th class="r">Dal ${st.from}</th></tr></thead><tbody>
      <tr><td class="fc-wrap">Crescita annua degli utili</td><td class="num r">${fmt(A.trendGrowth)}%</td><td class="num r">${fmt(100 * cal.growth)}%</td></tr>
      <tr><td class="fc-wrap">Volatilità del prezzo a 12 mesi</td><td class="num r">${d ? `${fmt(100 * d.sigma)}%` : '—'}</td><td class="num r">${fmt(100 * cal.vol)}%</td></tr>
      <tr><td class="fc-wrap">Banda 80% a 12 mesi intorno al centrale</td><td class="num r">${d ? `${P(rel(d.p10), 0)} / ${P(rel(d.p90), 0)}` : '—'}</td><td class="num r">${P(Y.flatErr.p10, 0)} / ${P(Y.flatErr.p90, 0)}</td></tr>
      <tr><td class="fc-wrap">Anni per chiudere metà della distanza dalla media <span class="muted">(sul CAPE)</span></td><td class="num r">${+st.hl ? st.hl : 'mai'}</td><td class="num r">${cal.halfLife ? fmt(cal.halfLife) : '—'}</td></tr></tbody>`);
    return panel('Verifica storica · quanto ha sbagliato ogni metodo', `<div class="controls">${seg('from', [['1950', 'Dal 1950'], ['1990', 'Dal 1990']], st.from, 'Periodo')}</div>
      <div class="fc-two"><div><p class="note"><b>Matrice 4.</b> Errore medio della previsione sull'S&amp;P 500, mese per mese, con i soli dati di allora (${Y.n} mesi a 12M).</p>${err}</div>
      <div><p class="note"><b>CAPE</b> (prezzo su utili reali medi di 10 anni): oggi ${fmt(now.cape)}, media a 20 anni ${fmt(now.avg)}.</p><div class="chart-wrap">${svg}</div><div class="legend"><span><span class="kl" style="background:var(--ink)"></span>CAPE</span><span><span class="kl" style="background:var(--amber)"></span>media dei 20 anni prima</span></div></div></div>
      <p class="note an-read"><b>Come leggerla.</b> A 12 mesi ${best === 'Multiplo fermo' ? 'nessun metodo ha battuto gli utili di tendenza con il multiplo fermo' : `il metodo con l'errore più basso è stato «${best}»`}: errore medio ${fmt(100 * flat.mae)}%, contro ${fmt(100 * mix.mae)}% della media dei metodi e ${fmt(100 * Y.methods.still.mae)}% di chi dice «prezzo fermo». Il motivo è nel grafico: il CAPE è rimasto sopra la sua media nel ${prob(above)} dei mesi, quindi scommettere su un ritorno rapido è costato. Per questo il ritorno alla media predefinito è lento. Cambia «Ritorno alla media» in alto e la matrice si ricalcola.</p>
      <div class="fc-two"><div><p class="note"><b>Che cosa è successo dopo</b>, per livello di partenza del CAPE. Solo prezzo.</p>${after}</div><div><p class="note"><b>Le ipotesi contro la storia.</b></p>${calib}</div></div>
      <p class="note an-read">La valutazione dice poco sui 12 mesi e molto sui 10 anni. ${cur && cur.n10 ? `Dalla fascia di oggi i 10 anni dopo hanno reso ${P(cur.med10)} l'anno (mediana, senza dividendi), ma i mesi si sovrappongono e vengono da pochissimi periodi, soprattutto la bolla del 2000.` : ''} <b>Limiti:</b> questi dati riguardano solo l'indice e gli utili già realizzati. Non contengono settori né utili attesi, quindi non provano i valori centrali dei settori. Gli utili passati crollano nelle recessioni e gonfiano il P/E (2009): è una prova più severa di quella sugli utili attesi. Dati fino a ${my(hist.last)}, utili fino a ${my(cal.lastE)}. Fonte: ${link(['Robert J. Shiller', 'https://shillerdata.com/'])} (${esc(hist.source)}).</p>`,
      { tip: 'Errore medio = distanza media, senza segno, tra rendimento vero e previsto. «Contro fermo» è il confronto fuori campione usato in letteratura: sopra zero il metodo batte il multiplo fermo, sotto zero fa peggio. Gli utili entrano con 3 mesi di ritardo, come si conoscevano davvero.' });
  }

  function checks() {
    const key = ['SPY', ...SECTORS];
    if (!cover.size) for (const s of key) cover.set(s, Object.values(HORIZONS).map((h) => bandCoverage(sectors.adjclose[s], h, cfg, { beta: s === 'SPY' ? 1 : M.inp.assets[s].beta })));
    const narrow = key.filter((s) => cover.get(s).some((x) => x && x.n > 60 && x.inside < 0.77));
    const sc = scoreLog(log, sectors, cfg), n = ((log && log.entries) || []).length;
    const sum = Object.keys(HORIZONS).map((k) => { const x = sc.filter((q) => q.k === k); return { k, n: x.length, mae: x.length ? x.reduce((t, q) => t + Math.abs(q.err), 0) / x.length : null, nv: x.length ? x.reduce((t, q) => t + Math.abs(q.naive), 0) / x.length : null, ins: x.length ? x.filter((q) => q.inside).length / x.length : null }; });
    return panel('Verifiche · quanto fidarsi', `<div class="fc-two"><div><p class="note"><b>La banda 80% sul passato.</b> Mese per mese, con i soli dati di allora: quante volte il prezzo è finito dentro.</p>${table(`<thead><tr><th>ETF</th>${Object.keys(HORIZONS).map((k) => `<th class="r">${k}</th>`).join('')}<th class="r">Mesi</th></tr></thead><tbody>${key.map((s) => { const c = cover.get(s); return `<tr class="${s === 'SPY' ? 'bench' : ''}"><td><span class="sym">${s}</span></td>${c.map((x) => `<td class="num r">${x ? prob(x.inside) : '—'}</td>`).join('')}<td class="num r">${c[0] ? c[0].n : '—'}</td></tr>`; }).join('')}</tbody>`)}</div>
      <div><p class="note"><b>Registro delle previsioni.</b> ${n ? `${n} ${n === 1 ? 'riga' : 'righe'}, dal ${dIT(log.entries[0].date)}.` : 'Comincia al prossimo Aggiorna dati, poi una riga alla settimana.'} Ogni previsione si confronta con quello che è successo e con chi avrebbe detto «prezzo fermo».</p>${table(`<thead><tr><th>Orizzonte</th><th class="r">Scadute</th><th class="r">Errore medio</th><th class="r">Prezzo fermo</th><th class="r">Dentro la banda</th></tr></thead><tbody>${sum.map((x) => `<tr><td>${H_LABEL[x.k]}</td><td class="num r">${x.n}</td><td class="num r">${x.mae == null ? '—' : `${fmt(x.mae)}%`}</td><td class="num r">${x.nv == null ? '—' : `${fmt(x.nv)}%`}</td><td class="num r">${prob(x.ins)}</td></tr>`).join('')}</tbody>`)}</div></div>
      <p class="note an-read">Vicino all'80% la banda è larga giusto, sopra è prudente, sotto è troppo stretta. ${narrow.length ? `Troppo stretta per ${narrow.join(', ')}: lì l'incertezza vera è un po' maggiore di quella mostrata.` : ''} I mesi si sovrappongono, quindi i casi davvero indipendenti sono pochi (a 12 mesi circa 17). <b>Cosa non è verificato</b>: il valore centrale dei settori. La storia degli utili attesi per settore si trova solo a pagamento: il registro serve a costruirla.</p>`);
  }

  function objections() {
    const s = cfg.snapshot, O = [
      ['Il P/E dipende già dalla crescita e dai tassi: separarli è artificiale', 'Il multiplo si stima anche con Gordon, dove tassi, premio e crescita stanno nella stessa formula, e nella simulazione utili e multiplo sono correlati.', ''],
      ['«Tre quarti della salita vengono dal multiplo»', () => { const x = decompose(426, 17.4, 458, 19); return `Dipende dai numeri scelti. Con 426 × 17,4 → 458 × 19 la quota del multiplo è ${prob(x.log.pe)} in logaritmi e tra ${prob(x.peFirst.pe)} e ${prob(x.epsFirst.pe)} calcolandola in sequenza. I tre quarti escono solo partendo da un multiplo di 17 invece di 17,4.`; }, ''],
      ['Confrontare utili/prezzo e Treasury è sbagliato', 'Il Fed model resta fuori dalla media. Si usano i TIPS per il confronto e l\'inflazione attesa entra sia nel rendimento richiesto sia nella crescita.', link(SRC.aqr)],
      ['Gli analisti sono troppo ottimisti', `Errore medio storico ${fmt(cfg.analystError.avg)}% dal 2001, ${fmt(cfg.analystError.avgNoCrisis)}% senza gli anni di crisi. Corregge la crescita, non il livello, per non contarlo due volte.`, `${link(['FactSet', cfg.analystError.url])} · ${link(SRC.bbh)}`],
      ['La crescita alta non dura', `Solo ${Math.round(100 * cfg.assumptions.growthPersistence)}% della distanza dalla tendenza passa all'anno dopo.`, link(SRC.ckl)],
      ['Le valutazioni non prevedono un anno', 'Vero, e la verifica storica lo conferma: dal 1950 nessun metodo batte il multiplo fermo a 12 mesi. Per questo il ritorno alla media è lento, il multiplo fermo è uno dei metodi e la banda è larga.', `${link(SRC.gwz)} · ${link(SRC.rsz)}`],
      ['La media storica del multiplo è arbitraria', `L'S&P 500 è sotto la media a 10 anni (${fmt(s.assets.SPX.pe10)}) e sopra quella a 20 (${fmt(s.assets.SPX.pe20)}). La finestra si sceglie in alto e si vede subito quanto cambia.`, link(['J.P. Morgan', s.url20])],
      ['I margini sono ai massimi', `Margine dell'S&P 500 al ${fmt(s.assets.SPX.margin)}% contro ${fmt(s.assets.SPX.margin5)}% di media a 5 anni; Tecnologia ${fmt(s.assets.XLK.margin)}% contro ${fmt(s.assets.XLK.margin5)}%. Il metodo «Margini verso la media» misura quanto costerebbe un ritorno.`, link(['FactSet', s.url])],
      ['Il P/E basso della Tecnologia può essere una trappola', `A ${fmt(s.assets.XLK.pe)} volte contro ${fmt(s.assets.XLK.pe10)} di media sembra a sconto, ma gli utili attesi crescono del ${fmt(s.assets.XLK.g27, 0)}% nel 2027: se la stima cade, il P/E vero è più alto. Guarda insieme matrice 2 e riga dei margini.`, ''],
      ['I settori sono cambiati', 'Comunicazione esiste così dal 2018 e l\'Immobiliare dal 2016: le loro medie a 20 anni descrivono aziende diverse. Per gli immobiliari il P/E è comunque una misura debole. Inoltre gli ETF limitano il peso dei titoli più grandi, quindi possono scostarsi dal settore dell\'indice a cui si riferiscono i P/E.', ''],
      ['Scenari senza probabilità', 'Qui le hanno, si cambiano, e la matrice 3 le ricava dalla simulazione.', ''],
      ['Cicli elettorali e indici di liquidità', 'Esclusi: pochi casi, molti tentativi e nessuna prova fuori campione.', ''],
    ];
    return `<details class="panel fold" data-fold="obj"${st.obj ? ' open' : ''}><summary class="ph"><span class="h2">Obiezioni e come sono trattate</span><span class="meta">${O.length} punti</span></summary><div class="pb">${table(`<thead><tr><th>Obiezione</th><th>Come è trattata</th><th>Fonte</th></tr></thead><tbody>${O.map(([a, b, c]) => `<tr><td class="fc-wrap"><b>${esc(a)}</b></td><td class="fc-wrap">${esc(typeof b === 'function' ? b() : b)}</td><td class="fc-wrap">${c || '<span class="muted">calcolo dell\'app</span>'}</td></tr>`).join('')}</tbody>`)}</div></details>`;
  }

  function sources() {
    const A = cfg.assumptions, s = cfg.snapshot;
    return `<details class="panel fold" data-fold="src"${st.src2 ? ' open' : ''}><summary class="ph"><span class="h2">Metodo, ipotesi e fonti</span><span class="meta">config/forecast.json</span></summary><div class="pb fc-src">
      <p class="note"><b>Formula.</b> Prezzo futuro = utili che il mercato si aspetterà a quella data × multiplo di quella data. Il centrale usa gli utili scelti in alto e la media geometrica dei metodi per il multiplo. Il dividendo si aggiunge a parte.</p>
      <p class="note"><b>Ipotesi del modello, non dati:</b> crescita di tendenza degli utili ${fmt(A.trendGrowth)}% l'anno; crescita reale perpetua ${fmt(A.realGrowth)}%; metà della distanza dalle medie in ${A.halfLife} anni; metà della mossa dei tassi passa al multiplo; quota di utili distribuita tra dividendi e riacquisti ${Object.entries(A.payout).map(([k, v]) => `${k} ${Math.round(100 * v)}%`).join(', ')}; in recessione utili attesi ${sgnP(A.recession.epsForward, 0)} e multiplo ${sgnP(A.recession.pe, 0)}; volatilità degli utili attesi ${A.epsVol}% e correlazione con il multiplo ${fmt(A.epsPeCorr)}. Si cambiano nel file di configurazione.</p>
      <p class="note"><b>Stime in uso:</b> ${M.inp.use === 'factset' ? `${link([s.source, s.url])}, P/E portati a oggi con il prezzo` : `calcolate dai titoli dell'S&amp;P 500 con le stime di Yahoo del ${dIT(live.assetsDate)}, sulla scala di FactSet`}. ${live && live.assets ? seg('src', [['auto', 'Automatica'], ['factset', 'FactSet'], ['yahoo', 'Yahoo']], st.src, 'Fonte') : 'Quelle calcolate dai titoli arrivano con il prossimo Aggiorna dati e subentrano da sole quando la fotografia supera 45 giorni.'}</p>
      <p class="note"><b>Altre fonti:</b> ${link([s.source20, s.url20])}; ${link([cfg.erpHistory.source, cfg.erpHistory.url])}; ${link([cfg.targets.source, cfg.targets.url])}; ${esc(cfg.market.source)} (${cfg.market.urls.map((u, i) => link([String(i + 1), u])).join(', ')}); tassi FRED dopo il primo aggiornamento. Modello H: Fuller e Hsia 1984. Beta: Frazzini e Pedersen 2014.</p></div></details>`;
  }

  // ---------- comandi ----------
  function redraw() { save(); const y = window.scrollY; draw(); window.scrollTo(0, y); }
  function bind(box) {
    box.querySelectorAll('[data-ctl]').forEach((g) => g.querySelectorAll('button').forEach((b) => { b.onclick = () => { st[g.dataset.ctl] = b.dataset.v; redraw(); const n = $('fcBody').querySelector(`[data-ctl="${g.dataset.ctl}"] [data-v="${b.dataset.v}"]`); if (n) n.focus({ preventScroll: true }); }; }));
    box.querySelectorAll('[data-sel]').forEach((e) => { e.onchange = () => { st[e.dataset.sel] = e.value; redraw(); $('fcBody').querySelector('[data-sel]').focus({ preventScroll: true }); }; });
    box.querySelectorAll('[data-sl]').forEach((e) => { e.oninput = () => { e.nextElementSibling.textContent = `${sgn(+e.value, 0)} pb`; }; e.onchange = () => { st[e.dataset.sl] = +e.value; redraw(); $('fcBody').querySelector(`[data-sl="${e.dataset.sl}"]`).focus({ preventScroll: true }); }; });
    box.querySelectorAll('[data-pr]').forEach((e) => { e.onchange = () => { const p = M.probs.slice(); p[+e.dataset.pr] = Math.max(0, Math.min(100, +e.value || 0)); st.probs = p; redraw(); $('fcBody').querySelector(`[data-pr="${e.dataset.pr}"]`).focus({ preventScroll: true }); }; });
    box.querySelectorAll('[data-reset]').forEach((e) => { e.onclick = () => { const { h, s } = st; Object.assign(st, S0, { h, s }); redraw(); }; });
    box.querySelectorAll('[data-asset]').forEach((e) => { e.onclick = () => { st.s = e.dataset.asset; redraw(); }; e.onkeydown = (ev) => { if (ev.key === 'Enter') e.onclick(); }; });
    box.querySelectorAll('[data-fold]').forEach((e) => { e.ontoggle = () => { st[e.dataset.fold === 'obj' ? 'obj' : 'src2'] = e.open; save(); }; });
    // riquadro dei valori: uno solo, segue il puntatore dentro il grafico
    box.querySelectorAll('.chart-wrap').forEach((w) => {
      const tip = document.createElement('div'); tip.className = 'tip'; tip.hidden = true; w.append(tip);
      const show = (ev) => { const t = ev.target.closest && ev.target.closest('[data-tip]'); if (!t) { tip.hidden = true; return; } tip.innerHTML = t.dataset.tip; tip.hidden = false; const r = w.getBoundingClientRect(), x = ev.clientX - r.left, y = ev.clientY - r.top; tip.style.left = `${Math.max(0, Math.min(r.width - tip.offsetWidth, x + 14))}px`; tip.style.top = `${Math.max(0, y - tip.offsetHeight - 10)}px`; };
      w.addEventListener('pointermove', show); w.addEventListener('pointerdown', show); w.addEventListener('pointerleave', () => { tip.hidden = true; });
    });
  }
  return { render };
}

function niceTicks(lo, hi, n) {
  const raw = (hi - lo) / n, p = 10 ** Math.floor(Math.log10(raw)), s = [1, 2, 2.5, 5, 10].map((k) => k * p).find((k) => k >= raw) || raw, out = [];
  for (let v = Math.ceil(lo / s) * s; v <= hi + 1e-12; v += s) out.push(Math.abs(v) < s / 1e6 ? 0 : v);
  return out;
}
