/*
 * valuation.js — pagina «Damodaran e Asness» della scheda P Previsioni: tre metodi di valutazione dell'S&P 500 presi dai testi
 * originali e la loro prova sulla storia. Funzioni pure. Sono un confronto: NON entrano nelle previsioni a 3, 6 e 12 mesi.
 *
 * 1. Damodaran, premio implicito. Il rendimento r che rende il prezzo uguale ai flussi attesi (dividendi e riacquisti): 5 anni
 *    alla crescita degli analisti, poi per sempre alla crescita del decennale. Premio = r − decennale. Due versioni sue: quota
 *    distribuita ferma, oppure «sostenibile», che in 5 anni arriva a 1 − crescita/ROE. Il primo anno conta solo per la parte che
 *    manca (`stub`), come nel suo foglio. Con i suoi dati il calcolo ridà i premi che pubblica (test/valuation.test.js).
 * 2. AQR, rendimento reale atteso a 5-10 anni. Media di due stime: dividendi/prezzo + crescita reale degli utili per azione, e
 *    0,5 × (1 + 5g)/CAPE + g. Nessun ritorno della valutazione alla media. Per la storia AQR usa in entrambe g = 1,5% fino al
 *    2010, poi 1,8% per gradi.
 * 3. Asness 2003, Fed model corretto per la volatilità: E/P = a + b·Y + c·σ azioni + d·σ obbligazioni, con E/P = 1/CAPE e
 *    volatilità dei 20 anni prima. Descrive il prezzo che gli investitori di solito accettano, non quello giusto.
 *
 * Unità: percentuali nei dati di config/valuation.json, frazioni nei calcoli.
 */
import { reversion } from './forecast.js';
import { forecastsAt, monthAt, rolling } from './shiller.js';

const avg = (a) => a.reduce((s, x) => s + x, 0) / a.length;

// ---------- Damodaran ----------
/** Valore attuale dei flussi; payEnd = quota distribuita dal quinto anno in poi (uguale a pay se resta ferma) */
export function flowsValue(r, { earnings, growth, pay, payEnd = pay, rf, stub = 1 }) {
  let v = 0;
  for (let i = 1; i <= 5; i++) v += (earnings * (1 + growth) ** i * (pay + ((payEnd - pay) * i) / 5) * (i === 1 ? stub : 1)) / (1 + r) ** (stub + i - 1);
  return v + (earnings * (1 + growth) ** 5 * (1 + rf) * payEnd) / (r - rf) / (1 + r) ** (stub + 4);
}

/** Rendimento implicito nel prezzo, per bisezione */
export function impliedIRR(price, x) {
  let a = x.rf + 1e-5, b = 1;
  if (!(price > 0) || flowsValue(b, x) > price) return null;
  for (let i = 0; i < 80; i++) { const m = (a + b) / 2; if (flowsValue(m, x) > price) a = m; else b = m; }
  return (a + b) / 2;
}

/** Ingressi del calcolo dai dati del foglio; `growth` e `pay` in percentuale per provare altre ipotesi */
export function damodaranInputs(D, { y10 = D.y10, growth = D.growth, pay = D.payout, sustainable = false } = {}) {
  const rf = y10 / 100;
  return { earnings: D.earnings, growth: growth / 100, pay: pay / 100, payEnd: sustainable ? 1 - rf / (D.roe10 / 100) : pay / 100, rf, stub: D.stub };
}

export function damodaran(D, price = D.index, o = {}) {
  const x = damodaranInputs(D, o), r = impliedIRR(price, x);
  return { r, erp: r == null ? null : r - x.rf, value: (erp) => flowsValue(x.rf + erp, x) };
}

// ---------- AQR ----------
/** Rendimento reale atteso; g = crescita reale di equilibrio, gPay = crescita usata con i dividendi (frazioni) */
export function aqrReal({ cape, dy, g, gPay = g, payout = 0.5 }) {
  const earnings = (payout * (1 + 5 * g)) / cape + g, pay = dy + gPay;
  return { earnings, payout: pay, real: (earnings + pay) / 2 };
}
/** Crescita reale della serie storica di AQR; tra 2010 e 2025 la salita è supposta lineare (AQR dice solo «per gradi») */
export const aqrGrowth = (year) => 0.015 + 0.003 * Math.max(0, Math.min(1, (year - 2010) / 15));

// ---------- Asness ----------
/** Minimi quadrati con equazioni normali accumulate: {add(x, y), solve() → {coef, r2}} */
export function ols(k) {
  const A = Array.from({ length: k }, () => new Array(k).fill(0)), b = new Array(k).fill(0); let n = 0, sy = 0, syy = 0;
  return {
    add(x, y) { n++; sy += y; syy += y * y; for (let i = 0; i < k; i++) { b[i] += x[i] * y; for (let j = 0; j < k; j++) A[i][j] += x[i] * x[j]; } },
    solve() {
      const M = A.map((r, i) => [...r, b[i]]);
      for (let c = 0; c < k; c++) {
        let p = c; for (let r = c + 1; r < k; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
        if (Math.abs(M[p][c]) < 1e-14) return null;
        [M[c], M[p]] = [M[p], M[c]];
        for (let r = 0; r < k; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let j = c; j <= k; j++) M[r][j] -= f * M[c][j]; }
      }
      const coef = M.map((r, i) => r[k] / r[i]), ssr = syy - coef.reduce((s, q, i) => s + q * b[i], 0);
      return { coef, n, r2: 1 - ssr / (syy - (sy * sy) / n) };
    },
  };
}

/** Rendimento di un mese del decennale alla pari, dal rendimento di inizio e di fine mese (frazioni) */
export function bondReturn(y0, y1, m = 119 / 12) { return y0 / 12 + (y0 / y1) * (1 - (1 + y1) ** -m) + (1 + y1) ** -m - 1; }

function rollingStd(a, n) {
  const m = rolling(a, n), q = rolling(a.map((x) => (x == null ? null : x * x)), n);
  return m.map((x, i) => (x == null ? null : Math.sqrt(Math.max(0, q[i] - x * x))));
}

/** Serie mensili comuni: rendimenti totali, volatilità a 20 anni, E/P sul CAPE, dividendi noti, inflazione dei 10 anni prima */
export function prepare(S) {
  const N = S.p.length; let last = null;
  const d = S.d.map((x) => (x == null ? last : (last = x)));   // gli ultimi mesi senza dividendo tengono l'ultimo noto
  const ret = S.p.map((p, i) => (i ? Math.log((p + d[i] / 12) / S.p[i - 1]) : null));
  const bond = S.y10.map((y, i) => (i ? bondReturn(S.y10[i - 1] / 100, y / 100) : null));
  const sig = (a) => rollingStd(a, 240).map((x) => (x == null ? null : x * Math.sqrt(12)));
  const tr = [0]; for (let i = 1; i < N; i++) tr.push(tr[i - 1] + ret[i]);
  return { N, S, tr, ret, ep: S.cape.map((c) => (c ? 1 / c : null)), vs: sig(ret), vb: sig(bond), dy: S.p.map((p, i) => (i >= 3 ? d[i - 3] / p : null)), infl: S.cpi.map((c, i) => (i >= 120 ? Math.log(c / S.cpi[i - 120]) / 10 : null)) };
}
const pos = (S, m) => (+m.slice(0, 4) - +S.m0.slice(0, 4)) * 12 + +m.slice(5, 7) - +S.m0.slice(5, 7);
const xAt = (B, i) => [1, B.S.y10[i] / 100, B.vs[i], B.vb[i]];

/** Regressione sul periodo dato e valori stimati mese per mese */
export function asnessFit(B, from, to) {
  const q = ols(4), a = pos(B.S, from), z = Math.min(B.N - 1, pos(B.S, to));
  for (let i = a; i <= z; i++) if (B.ep[i] && B.vs[i] != null && B.vb[i] != null) q.add(xAt(B, i), B.ep[i]);
  const f = q.solve();
  return { ...f, at: (i) => (B.vs[i] == null ? null : f.coef.reduce((s, c, j) => s + c * xAt(B, i)[j], 0)) };
}

/** E/P stimato con i soli dati fino a quel mese, dal 1926 */
function asnessLive(B) {
  const q = ols(4), a = pos(B.S, '1926-01'), out = new Array(B.N).fill(null);
  for (let i = a; i < B.N; i++) { if (B.ep[i] && B.vs[i] != null) q.add(xAt(B, i), B.ep[i]); if (i >= a + 240) { const f = q.solve(); if (f) out[i] = f.coef.reduce((s, c, j) => s + c * xAt(B, i)[j], 0); } }
  return out;
}

// ---------- prova sulla storia ----------
export const TEST_METHODS = {
  hist: { label: 'Media storica', note: 'il rendimento medio fino a quel momento: il paragone più semplice' },
  flat: { label: 'Prima parte: multiplo fermo', note: 'utili di tendenza più dividendi', first: true },
  mix: { label: 'Prima parte: media dei metodi', note: 'la combinazione usata nelle previsioni, più dividendi', first: true },
  damo: { label: 'Damodaran', note: 'rendimento implicito che pubblica a fine anno: premio più decennale' },
  aqr: { label: 'AQR', note: 'media delle due stime della sua serie storica, più inflazione' },
  ep: { label: 'E/P puro (Asness)', note: 'il rendimento reale atteso è 1/CAPE, più inflazione' },
  fed: { label: 'Asness, Fed model corretto', note: 'multiplo che si avvicina a quello spiegato da tassi e volatilità, più dividendi. Adattamento nostro: Asness non lo propone per prevedere' },
};

const tStat = (d) => { const m = avg(d), v = avg(d.map((x) => (x - m) ** 2)) * (d.length / (d.length - 1)); return v > 0 ? m / Math.sqrt(v / d.length) : null; };

/**
 * Una previsione a fine di ogni anno per tutti i metodi, sugli stessi anni. Il rendimento vero parte dalla media di gennaio,
 * dopo la previsione. A 12 mesi si confrontano rendimenti nominali con dividendi, a 10 anni rendimenti reali annui.
 * @returns {{h: number, n: number, from: number, to: number, methods: object, points: object[]}}
 *   t = vantaggio sulla media dei metodi della prima parte diviso il suo errore statistico (Diebold e Mariano 1995): sotto 2 può
 *   essere caso; ha senso solo a 12 mesi, dove gli anni non si sovrappongono;
 *   mae in punti l'anno; r2 = errore quadratico ridotto rispetto alla media storica; corr = correlazione previsto-vero
 */
export function yearlyTest(B, D, h, { halfLife = 8, window = 'mix' } = {}) {
  const { S } = B, F = forecastsAt(S, h * 12, { halfLife, window }), fed = asnessLive(B), w = reversion(h, halfLife), pts = [];
  const first = pos(S, '1881-01');
  for (const [y, [tb, erp]] of Object.entries(D.years)) {
    const i = pos(S, `${y}-12`), j = i + 1, k = j + h * 12, f = F(i);
    if (k >= B.N || !f || fed[i] == null) continue;
    const inf = B.infl[i], infl = Math.log(S.cpi[k] / S.cpi[j]) / h, year = +y;
    const nominal = {
      hist: (B.tr[i] - B.tr[first]) / ((i - first) / 12), flat: f.flat / h + B.dy[i], mix: f.mix / h + B.dy[i],
      damo: Math.log(1 + (tb + erp) / 100),
      aqr: Math.log(1 + aqrReal({ cape: S.cape[i], dy: B.dy[i], g: aqrGrowth(year) }).real) + inf, ep: Math.log(1 + B.ep[i]) + inf,
      fed: (f.flat + w * Math.log(B.ep[i] / Math.max(0.01, fed[i]))) / h + B.dy[i],
    };
    // a 10 anni il confronto è al netto dell'inflazione: a chi prevede in nominale si toglie quella dei 10 anni prima
    if (h > 1) nominal.hist = (B.tr[i] - B.tr[first] - Math.log(S.cpi[i] / S.cpi[first])) / ((i - first) / 12) + inf;
    const real = (B.tr[k] - B.tr[j]) / h - (h > 1 ? infl : 0), off = h > 1 ? inf : 0;
    pts.push({ year, real: Math.exp(real) - 1, f: Object.fromEntries(Object.entries(nominal).map(([m, x]) => [m, Math.exp(x - off) - 1])) });
  }
  if (!pts.length) return null;
  const sq = (m) => avg(pts.map((p) => (p.real - p.f[m]) ** 2)), base = sq('hist'), my = avg(pts.map((p) => p.real));
  const methods = Object.fromEntries(Object.keys(TEST_METHODS).map((m) => {
    const mx = avg(pts.map((p) => p.f[m])), cov = avg(pts.map((p) => (p.f[m] - mx) * (p.real - my))), sx = Math.sqrt(avg(pts.map((p) => (p.f[m] - mx) ** 2))), sy = Math.sqrt(avg(pts.map((p) => (p.real - my) ** 2)));
    return [m, { mae: avg(pts.map((p) => Math.abs(p.real - p.f[m]))), bias: avg(pts.map((p) => p.real - p.f[m])), r2: 1 - sq(m) / base, corr: cov / sx / sy, t: tStat(pts.map((p) => (p.real - p.f.mix) ** 2 - (p.real - p.f[m]) ** 2)) }];
  }));
  return { h, n: pts.length, from: pts[0].year, to: pts.at(-1).year, methods, points: pts };
}

/** Rendimento reale atteso di AQR e quello vero dei 10 anni dopo, mese per mese, per il grafico */
export function aqrHistory(B, start = '1900-01') {
  const { S } = B, out = [];
  for (let i = Math.max(120, pos(S, start)); i < B.N; i++) if (S.cape[i]) out.push({ month: monthAt(S.m0, i), exp: aqrReal({ cape: S.cape[i], dy: B.dy[i], g: aqrGrowth(+monthAt(S.m0, i).slice(0, 4)) }).real, real: i + 120 < B.N ? Math.exp((B.tr[i + 120] - B.tr[i] - Math.log(S.cpi[i + 120] / S.cpi[i])) / 10) - 1 : null });
  return out;
}

// ---------- oggi ----------
/**
 * I tre metodi al prezzo e ai tassi usati nella prima parte.
 * @param {{config: object, S: object, B: object, price: number, y10: number, tips10: number}} x tassi in percentuale
 */
export function today({ config, S, B, price, y10, tips10 }) {
  const D = config.damodaran, Q = config.aqr, A = config.asness, n = S.p.length - 1, be = (y10 - tips10) / 100;
  const ttm = damodaran(D, price, { y10 }), sus = damodaran(D, price, { y10, sustainable: true });
  const cape = (S.cape[n] * price) / S.p[n], d = S.d.findLast((x) => x != null), dy = d / price;
  const aqr = aqrReal({ cape, dy, g: Q.gEquil / 100, gPay: Q.gPayout / 100, payout: Q.payout });
  const fit = asnessFit(B, A.from, A.to), after = asnessFit(B, monthAt(A.to, 1), monthAt(S.m0, n)), x = [1, y10 / 100, B.vs[n], B.vb[n]];
  const ep = fit.coef.reduce((s, c, i) => s + c * x[i], 0), P = A.paper, epPaper = (P.a + P.b * y10) / 100 + P.c * B.vs[n] + P.d * B.vb[n];
  return { be, realBond: tips10 / 100, dy, cape, ttm, sus, aqr: { ...aqr, nominal: (1 + aqr.real) * (1 + be) - 1 }, asness: { fit, after, ep, cape: 1 / ep, capePaper: 1 / epPaper, vs: B.vs[n], vb: B.vb[n], gap: cape * ep - 1 } };
}
