/*
 * forecast.js — motore della scheda P Previsioni: S&P 500 e 11 settori a 3, 6 e 12 mesi. Funzioni pure, senza DOM:
 * le usano la vista (js/forecast-view.js), la pipeline (scripts/fetch_forecast.js, registro delle previsioni) e i test.
 *
 * Identità di partenza: prezzo(t+h) = utili attesi a 12 mesi visti in t+h × multiplo in t+h.
 *
 * Utili (EPS_METHODS). E0 = utili attesi oggi. Contano gli utili che il mercato si aspetterà alla fine dell'orizzonte,
 * quindi serve la crescita dell'anno successivo: `trendGrowth` (crescita realizzata di lungo periodo, recessioni comprese)
 * più una quota piccola (`growthPersistence`) della distanza del consenso, perché la crescita alta persiste poco (Chan,
 * Karceski, Lakonishok 2003). È già al netto dell'ottimismo degli analisti: il metodo «consenso» lo rimette, aggiungendo
 * l'errore storico medio. L'errore tocca la crescita e non il livello di oggi: il multiplo è già calcolato su stime
 * ottimistiche, e tagliare anche il livello conterebbe due volte lo stesso difetto.
 *
 * Multiplo (PE_METHODS). Gordon: P/E = k / (r − g), con k quota di utili distribuita (dividendi e riacquisti).
 *  - flat: multiplo fermo, il termine di paragone difficile da battere a un anno (Goyal, Welch, Zafirov 2024);
 *  - mean: ritorno parziale alla media storica, con tempo di dimezzamento `halfLife` (8 anni: sui dati di Shiller dal 1950
 *    i ritorni più veloci hanno sbagliato di più, vedi js/shiller.js);
 *  - gordonMkt: Gordon calibrato sul prezzo di oggi: si ricava r − g implicito e lo si sposta con tassi e premio al rischio;
 *  - gordonFund: Gordon assoluto con r dal CAPM e crescita in due stadi (modello H, Fuller e Hsia 1984), avvicinato in parte;
 *  - rel: solo settori, P/E relativo all'S&P 500 che torna in parte alla sua media.
 * Il premio per il rischio implicito è ricavato dal prezzo: da solo riproduce il prezzo e non dice se è caro. L'informazione
 * viene solo dalla distanza dal suo valore di riferimento.
 *
 * Unità: percentuali per i dati in ingresso (5,04 = 5,04%), frazioni nei calcoli interni; h in anni.
 */

export const HORIZONS = { '3M': 0.25, '6M': 0.5, '12M': 1 };
export const SECTORS = ['XLK', 'XLC', 'XLY', 'XLP', 'XLE', 'XLF', 'XLV', 'XLI', 'XLB', 'XLRE', 'XLU'];
export const ASSETS = ['SPX', ...SECTORS];
export const EPS_METHODS = {
  cons: { label: 'Consenso', note: 'la crescita che gli analisti scrivono di solito: tendenza più il loro errore medio' },
  corr: { label: 'Consenso corretto', note: 'tolto l\'errore medio storico: la crescita di tendenza' },
  marg: { label: 'Margini verso la media', note: 'i margini tornano in parte alla media a 5 anni' },
};
export const PE_METHODS = {
  flat: { label: 'Multiplo fermo', short: 'Fermo', note: 'il P/E resta quello di oggi' },
  mean: { label: 'Ritorno alla media', short: 'Media', note: 'il P/E torna in parte alla media storica' },
  gordonMkt: { label: 'Gordon calibrato', short: 'Gordon cal.', note: 'r − g implicito nel prezzo, spostato da tassi e premio al rischio' },
  gordonFund: { label: 'Gordon assoluto', short: 'Gordon ass.', note: 'P/E teorico con CAPM e crescita in due stadi' },
  rel: { label: 'P/E relativo', short: 'Relativo', note: 'rapporto con il P/E dell\'S&P 500 verso la sua media' },
};

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const ok = (x) => typeof x === 'number' && Number.isFinite(x);
export const quantile = (sorted, q) => { const i = q * (sorted.length - 1), l = Math.floor(i); return sorted[l] + (sorted[Math.min(l + 1, sorted.length - 1)] - sorted[l]) * (i - l); };

/** Quota della distanza dal valore di riferimento che si chiude in h anni, dato il tempo di dimezzamento */
export const reversion = (h, halfLife) => (halfLife > 0 && Number.isFinite(halfLife) ? 1 - 2 ** (-h / halfLife) : 0);

/** P/E di Gordon in forma H: k·(1 + H·(gS − gL)) / (r − gL); null se r non supera gL di almeno mezzo punto */
export function gordonPE({ k, r, gL, gS = gL, H = 0 }) {
  if (!(r - gL >= 0.005)) return null;
  return (k * Math.max(0.1, 1 + H * (gS - gL))) / (r - gL);
}

/** Rendimento richiesto r che rende il P/E di Gordon uguale a quello osservato (inverso di gordonPE) */
export const impliedReturn = ({ k, pe, gL, gS = gL, H = 0 }) => gL + (k * Math.max(0.1, 1 + H * (gS - gL))) / pe;

/** Crescita perpetua implicita nel prezzo con r dato: g = r − k/PE (Gordon a uno stadio, al contrario) */
export const impliedGrowth = ({ k, pe, r }) => r - k / pe;

/** Scomposizione di un movimento da E0×M0 a E1×M1 con tre metodi: due sequenziali e quello logaritmico, che non dipende dall'ordine */
export function decompose(e0, m0, e1, m1) {
  const dP = e1 * m1 - e0 * m0;
  const lnE = Math.log(e1 / e0), lnM = Math.log(m1 / m0), tot = lnE + lnM;
  const sh = (x) => (Math.abs(dP) < 1e-9 ? null : x / dP);
  return {
    epsFirst: { eps: sh((e1 - e0) * m0), pe: sh((m1 - m0) * e1) },
    peFirst: { eps: sh((e1 - e0) * m1), pe: sh((m1 - m0) * e0) },
    log: Math.abs(tot) < 1e-9 ? { eps: null, pe: null } : { eps: lnE / tot, pe: lnM / tot },
    lnE, lnM, interaction: sh((e1 - e0) * (m1 - m0)),
  };
}

// ---------- rischio dalla storia dei prezzi ----------
const H_DAYS = (h) => Math.round(h * 252);

/** Deviazione standard dei rendimenti logaritmici a h anni (finestre sovrapposte) fino alla seduta `end` compresa */
export function horizonVol(close, h, end = close.length - 1) {
  const n = H_DAYS(h), v = [];
  for (let i = n; i <= end; i++) if (close[i] > 0 && close[i - n] > 0) v.push(Math.log(close[i] / close[i - n]));
  if (v.length < n + 60) return null;
  const m = mean(v);
  return Math.sqrt(mean(v.map((x) => (x - m) ** 2)));
}

/** Volatilità per l'orizzonte: media (in varianza) tra quella della storia a h anni e quella giornaliera dell'ultimo anno */
export function blendedVol(close, h, w = 0.5, end = close.length - 1) {
  const hist = horizonVol(close, h, end), d = [];
  for (let i = Math.max(1, end - 251); i <= end; i++) if (close[i] > 0 && close[i - 1] > 0) d.push(Math.log(close[i] / close[i - 1]));
  if (d.length < 200) return hist;
  const m = mean(d), now2 = mean(d.map((x) => (x - m) ** 2)) * 252 * h;
  return hist == null ? Math.sqrt(now2) : Math.sqrt(w * hist ** 2 + (1 - w) * now2);
}

/**
 * Beta sugli ultimi due anni di rendimenti settimanali, avvicinato a 1 della quota `shrink`: un terzo è la regola di Blume,
 * qui metà perché i settori a beta basso rendono più di quanto dica il CAPM (Frazzini e Pedersen 2014)
 */
export function shrunkBeta(close, mkt, shrink = 0.5, weeks = 104) {
  const x = [], y = [];
  for (let i = close.length - 1, k = 0; i - 5 >= 0 && k < weeks; i -= 5, k++) if (close[i] && close[i - 5] && mkt[i] && mkt[i - 5]) { y.push(Math.log(close[i] / close[i - 5])); x.push(Math.log(mkt[i] / mkt[i - 5])); }
  if (x.length < 52) return null;
  const mx = mean(x), my = mean(y);
  const b = x.reduce((s, v, i) => s + (v - mx) * (y[i] - my), 0) / x.reduce((s, v) => s + (v - mx) ** 2, 0);
  return (1 - shrink) * b + shrink;
}

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let z = s; z = Math.imul(z ^ (z >>> 15), z | 1); z ^= z + Math.imul(z ^ (z >>> 7), z | 61); return ((z ^ (z >>> 14)) >>> 0) / 4294967296; };
}

/**
 * Distribuzione simulata del prezzo intorno al valore centrale (che ne è la media). Due fattori correlati, utili e multiplo,
 * più una recessione con probabilità p·h che abbassa insieme utili attesi e multiplo (coda sinistra). La volatilità del
 * multiplo è quella che manca per arrivare alla volatilità totale `sigma`, misurata sui prezzi.
 * @returns {{draws: Float64Array, eps: Float64Array, pe: Float64Array}} rapporti sul prezzo centrale (draws, ordinati) e
 *   coppie utili e multiplo non ordinate, ognuna con media 1
 */
export function simulate({ sigma, h, pRec, recEps, recPe, epsVol, corr, beta = 1, n = 8000, seed = 11 }) {
  const R = rng(seed), p = clamp(pRec * h, 0, 0.95);
  const jE = Math.log(1 + clamp(recEps * beta, -0.8, 0)), jP = Math.log(1 + clamp(recPe * beta, -0.8, 0));
  // il salto non può spiegare più del 60% della varianza misurata: con volatilità basse si riduce in proporzione
  const vj = p * (1 - p) * (jE + jP) ** 2, cut = vj > 0.6 * sigma ** 2 ? Math.sqrt((0.6 * sigma ** 2) / vj) : 1;
  const rest = Math.max(1e-8, sigma ** 2 - vj * cut * cut);
  const sE = Math.min(epsVol * Math.sqrt(h), 0.7 * Math.sqrt(rest));
  const sP = -corr * sE + Math.sqrt(Math.max(0, (corr * sE) ** 2 - sE ** 2 + rest));
  const e = new Float64Array(n), m = new Float64Array(n), x = new Float64Array(n);
  let me = 0, mm = 0, mx = 0;
  for (let i = 0; i < n; i++) {
    const u = Math.sqrt(-2 * Math.log(1 - R())), a = 2 * Math.PI * R(), z1 = u * Math.cos(a), z2 = u * Math.sin(a);
    const rec = R() < p ? cut : 0;
    e[i] = Math.exp(sE * z1 + rec * jE); m[i] = Math.exp(sP * (corr * z1 + Math.sqrt(1 - corr * corr) * z2) + rec * jP);
    x[i] = e[i] * m[i]; me += e[i]; mm += m[i]; mx += x[i];
  }
  for (let i = 0; i < n; i++) { e[i] /= me / n; m[i] /= mm / n; x[i] /= mx / n; }
  return { draws: x.slice().sort(), eps: e, pe: m };
}

/** Distribuzione normale cumulata (Abramowitz e Stegun 26.2.17) */
export function normCdf(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x)), d = 0.3989422804 * Math.exp(-x * x / 2);
  const p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x > 0 ? 1 - p : p;
}

// ---------- dati di partenza ----------
const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
const lastAt = (dates, d) => { let r = -1; for (let i = 0; i < dates.length && dates[i] <= d; i++) r = i; return r; };

/**
 * Punto di partenza di ogni indice: prezzo, P/E atteso, medie, crescita, beta.
 * Il P/E della fotografia si porta a oggi con il prezzo (gli utili attesi cambiano piano); quando la fotografia è più vecchia
 * di `maxAgeDays` si usa il P/E calcolato dai titoli (data/forecast.json) riportato sulla scala della fotografia da `calib`.
 * @param {{config: object, live?: object|null, sectors: {dates: string[], adjclose: object}, spx?: {dates: string[], val: number[]}|null, source?: 'auto'|'factset'|'yahoo'}} x
 */
export function buildInputs({ config, live = null, sectors, spx = null, source = 'auto' }) {
  const S = config.snapshot, A = config.assumptions, D = sectors.dates, N = D.length - 1, warn = [];
  const mk = { ...config.market, ratesDate: config.market.date };
  if (live && live.rates && live.rates.date > config.market.date) Object.assign(mk, { y10: live.rates.y10, tips10: live.rates.tips10, ratesDate: live.rates.date });
  let price = config.market.spx, priceDate = config.market.date;
  if (spx && spx.dates.length && spx.dates.at(-1) >= priceDate) { price = spx.val.at(-1); priceDate = spx.dates.at(-1); }
  const age = days(S.date, D[N]), hasYahoo = !!(live && live.assets && live.assets.SPX);
  const use = source === 'yahoo' && hasYahoo ? 'yahoo' : source === 'factset' || !hasYahoo || age <= S.maxAgeDays ? 'factset' : 'yahoo';
  if (use === 'factset' && age > S.maxAgeDays) warn.push(`Stime di FactSet di ${age} giorni fa: aggiorna config/forecast.json o premi Aggiorna dati per quelle calcolate dai titoli.`);
  const at = lastAt(D, S.date), covers = D[N] >= S.date;
  if (!covers) warn.push(`I prezzi dei settori nell'app sono fermi al ${D[N].split('-').reverse().join('/')}, prima delle stime usate: premi Aggiorna dati per allineare tutto alla stessa seduta.`);
  const assets = {};
  for (const s of ASSETS) {
    const a = S.assets[s], close = sectors.adjclose[s === 'SPX' ? 'SPY' : s];
    const y = hasYahoo ? live.assets[s] : null, cal = live && live.calib && live.calib[s];
    let pe;
    if (use === 'yahoo' && y && ok(y.pe)) pe = y.pe * (ok(cal) ? cal : 1);
    else pe = a.pe * (s === 'SPX' ? price / S.spxClose : covers && close[at] ? close[N] / close[at] : 1);
    const b = s === 'SPX' ? 1 : shrunkBeta(close, sectors.adjclose.SPY, A.betaShrink) ?? 1;
    const p = s === 'SPX' ? price : close[N];
    assets[s] = { ...a, s, price: p, priceDate: s === 'SPX' ? priceDate : D[N], pe, eps: p / pe, beta: b, k: A.payout[s], close, weight: (y && ok(y.weight) ? y.weight : a.weight), rev90: y && ok(y.rev90) ? y.rev90 : null, peYahoo: y && ok(y.pe) ? y.pe : null };
  }
  return { assets, market: mk, use, warn, asOf: priceDate, sectorsAsOf: D[N], age };
}

// ---------- modello ----------
export const DEFAULTS = { eps: 'corr', window: 'mix', halfLife: 8, dy: 0, derp: 0 };

/** Media storica del P/E nella finestra scelta; «mix» = media geometrica di 10 e 20 anni */
export const refPE = (a, window) => (window === '10' ? a.pe10 : window === '20' ? a.pe20 : Math.sqrt(a.pe10 * a.pe20));

/** Crescita degli utili attesi nell'anno dopo i prossimi 12 mesi (frazione) */
export function nextGrowth(a, A) {
  return clamp(A.trendGrowth + A.growthPersistence * (a.g27 - A.trendGrowth), -5, 15) / 100;
}

/** Tassi, premio per il rischio implicito nel prezzo dell'S&P 500 e premio di riferimento */
export function marketState(inp, config, o = DEFAULTS) {
  const A = config.assumptions, m = inp.market, spx = inp.assets.SPX, E = config.erpHistory;
  const y10 = m.y10 / 100, tips = m.tips10 / 100, be = y10 - tips;
  const gL = be + A.realGrowth / 100, H = A.fadeYears;
  const r = impliedReturn({ k: spx.k, pe: spx.pe, gL, gS: nextGrowth(spx, A), H });
  const erp = r - y10;
  const last20 = Object.entries(E.years).filter(([y]) => +y > 2005).map(([, v]) => v);
  const damoRef = (E.avg65 + mean(last20)) / 2;
  return { y10, tips, be, gL, H, r, erp, damoRef, erpRef: erp + (damoRef - E.now) / 100, dy: (o.dy ?? 0) / 1e4, derp: (o.derp ?? 0) / 1e4 };
}

/** Utili attesi in t+h diviso quelli di oggi, per ogni metodo; null dove manca il dato (margini di alcuni settori) */
export function epsRatios(a, h, config, o = DEFAULTS) {
  const g = nextGrowth(a, config.assumptions), base = 1 + g * h, hl = o.halfLife ?? config.assumptions.halfLife;
  return {
    cons: base / (1 - (config.analystError.avg / 100) * h),
    corr: base,
    marg: ok(a.margin) && ok(a.margin5) ? base * (a.margin5 / a.margin) ** reversion(h, hl) : null,
  };
}

/** Multiplo in t+h per ogni metodo; null dove il metodo non si applica */
export function peTargets(a, spx, h, mk, config, o = DEFAULTS) {
  const A = config.assumptions, hl = o.halfLife ?? A.halfLife, w = reversion(h, hl), win = o.window ?? 'mix';
  const dRate = A.ratePass * mk.dy * h;                      // la mossa dei tassi arriva a regime in 12 mesi
  const dErp = w * (mk.erpRef - mk.erp) + mk.derp * h;
  const dr = dRate + a.beta * dErp;
  const out = { flat: a.pe, mean: a.pe * (refPE(a, win) / a.pe) ** w };
  out.gordonMkt = a.k / Math.max(0.01, a.k / a.pe + dr);
  const fair = gordonPE({ k: a.k, r: mk.y10 + dRate + a.beta * (mk.erpRef + mk.derp * h), gL: mk.gL, gS: nextGrowth(a, A), H: mk.H });
  out.gordonFund = fair == null ? null : a.pe * (fair / a.pe) ** w;
  out.rel = a.s === 'SPX' ? null : a.pe * (refPE(a, win) / refPE(spx, win) / (a.pe / spx.pe)) ** w;
  return { pe: out, fair };
}

/** Previsione completa di un indice a un orizzonte: matrice utili × multipli, valore centrale, scomposizione */
export function forecast(inp, config, s, h, o = DEFAULTS, mk = marketState(inp, config, o)) {
  const a = inp.assets[s], spx = inp.assets.SPX;
  const e = epsRatios(a, h, config, o), { pe, fair } = peTargets(a, spx, h, mk, config, o);
  const matrix = {};
  for (const i of Object.keys(EPS_METHODS)) for (const j of Object.keys(PE_METHODS)) (matrix[i] ||= {})[j] = e[i] == null || pe[j] == null ? null : e[i] * (pe[j] / a.pe) - 1;
  const eC = e[o.eps] ?? e.corr;
  const used = Object.values(pe).filter((x) => x != null);
  const peC = Math.exp(mean(used.map(Math.log)));             // media geometrica con pesi uguali (combinazione di previsioni)
  const ret = eC * (peC / a.pe) - 1;
  const all = Object.values(matrix).flatMap((r) => Object.values(r)).filter((x) => x != null);
  const r = mk.y10 + mk.dy * h + a.beta * (mk.erp + mk.derp * h);
  return {
    s, h, eps: e, pe, fair, matrix, epsC: eC, peC, ret, price: a.price * (1 + ret), epsLevel: a.eps * eC,
    total: ret + (a.dy / 100) * h, required: r * h, lo: Math.min(...all), hi: Math.max(...all),
    lnE: Math.log(eC), lnGrowth: Math.log(e.corr), lnAdj: Math.log(eC / e.corr), lnM: Math.log(peC / a.pe),
  };
}

/** Banda e probabilità dalla simulazione, con la volatilità misurata sui prezzi */
export function distribution(inp, config, f, n = 8000) {
  const a = inp.assets[f.s], A = config.assumptions, err = config.analystError;
  const sigma = blendedVol(a.close, f.h, A.volBlend);
  if (sigma == null) return null;
  const sim = simulate({ sigma, h: f.h, pRec: Object.keys(err.crises).length / err.years, recEps: A.recession.epsForward / 100, recPe: A.recession.pe / 100, epsVol: A.epsVol / 100, corr: A.epsPeCorr, beta: a.beta, n });
  const q = (p) => (1 + f.ret) * quantile(sim.draws, p) - 1;
  const below = (r) => { const t = (1 + r) / (1 + f.ret); let lo = 0, hi = sim.draws.length; while (lo < hi) { const m = (lo + hi) >> 1; if (sim.draws[m] < t) lo = m + 1; else hi = m; } return lo / sim.draws.length; };
  return { sigma, sim, p05: q(0.05), p10: q(0.1), p25: q(0.25), p50: q(0.5), p75: q(0.75), p90: q(0.9), p95: q(0.95), pUp: 1 - below(0), below };
}

/** Probabilità che il settore faccia meglio dell'S&P 500: differenza dei rendimenti attesi contro la volatilità relativa storica */
export function probBeat(inp, config, fs, fm) {
  const a = inp.assets[fs.s].close, b = inp.assets.SPX.close, rel = a.map((x, i) => (x && b[i] ? x / b[i] : null));
  const te = blendedVol(rel, fs.h, config.assumptions.volBlend);
  return te ? normCdf((Math.log(1 + fs.total) - Math.log(1 + fm.total)) / te) : null;
}

/** Rendimento di un indice in uno scenario (utili, tassi e premio al rischio a 12 mesi), con il Gordon calibrato */
export function scenarioReturn(inp, config, s, sc, h = 1) {
  const a = inp.assets[s], A = config.assumptions;
  const eps = (1 + nextGrowth(a, A) * h) * (1 + clamp((sc.eps / 100) * (sc.eps < 0 ? a.beta : 1), -0.8, 1) * h);
  const dr = ((A.ratePass * sc.dy + a.beta * sc.derp) / 1e4) * h;
  const pe = a.k / Math.max(0.01, a.k / a.pe + dr);
  return { ret: eps * (pe / a.pe) - 1, pe, eps: a.eps * eps };
}

/**
 * Quante volte la banda 10-90% avrebbe contenuto il rendimento vero, un mese alla volta con i soli dati di allora.
 * Verifica solo l'ampiezza della banda (deriva fissa `drift` l'anno), non gli utili né i multipli: la loro storia non è pubblica.
 */
export function bandCoverage(close, h, config, { drift = 0.06, beta = 1, warm = 1260 } = {}) {
  const A = config.assumptions, err = config.analystError, n = H_DAYS(h), cache = new Map();
  let inside = 0, below = 0, above = 0, tot = 0;
  for (let t = warm; t + n < close.length; t += 21) {
    if (!(close[t - warm] > 0)) continue;
    const sg = blendedVol(close, h, A.volBlend, t);
    if (sg == null) continue;
    const key = Math.max(1, Math.round(sg * 100));
    if (!cache.has(key)) { const d = simulate({ sigma: key / 100, h, pRec: Object.keys(err.crises).length / err.years, recEps: A.recession.epsForward / 100, recPe: A.recession.pe / 100, epsVol: A.epsVol / 100, corr: A.epsPeCorr, beta, n: 3000 }).draws; cache.set(key, [quantile(d, 0.1), quantile(d, 0.9)]); }
    const [lo, hi] = cache.get(key), x = close[t + n] / close[t] / (1 + drift * h);
    tot++; if (x < lo) below++; else if (x > hi) above++; else inside++;
  }
  return tot ? { n: tot, inside: inside / tot, below: below / tot, above: above / tot } : null;
}

/** Riga del registro: le previsioni di oggi con i parametri predefiniti */
export function logEntry(inp, config) {
  const mk = marketState(inp, config), f = {};
  for (const s of ASSETS) for (const [k, h] of Object.entries(HORIZONS)) {
    const x = forecast(inp, config, s, h, DEFAULTS, mk), d = distribution(inp, config, x, 4000);
    (f[s] ||= { p: round(inp.assets[s].price, 2) })[k] = [round(100 * x.ret, 1), d ? round(100 * d.p10, 1) : null, d ? round(100 * d.p90, 1) : null];
  }
  return { date: inp.sectorsAsOf, f };
}
const round = (x, d) => Math.round(x * 10 ** d) / 10 ** d;

/**
 * Esiti delle previsioni del registro arrivate a scadenza, sui prezzi con dividendi degli ETF (SPY per l'S&P 500), corretti
 * del dividendo atteso: errore del modello e, come paragone, quello di chi prevede «prezzo fermo».
 */
export function scoreLog(log, sectors, config) {
  const out = [], D = sectors.dates;
  for (const e of (log && log.entries) || []) {
    const i = lastAt(D, e.date); if (i < 0 || D[i] !== e.date) continue;
    for (const [s, x] of Object.entries(e.f)) for (const [k, h] of Object.entries(HORIZONS)) {
      const j = i + H_DAYS(h), c = sectors.adjclose[s === 'SPX' ? 'SPY' : s];
      if (!x[k] || j >= D.length || !c[i] || !c[j]) continue;
      const real = 100 * (c[j] / c[i] - 1) - config.snapshot.assets[s].dy * h;
      out.push({ date: e.date, s, k, pred: x[k][0], real, err: real - x[k][0], naive: real, inside: x[k][1] == null ? null : real >= x[k][1] && real <= x[k][2] });
    }
  }
  return out;
}
