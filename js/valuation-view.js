/*
 * valuation-view.js — pagina «Damodaran e Asness» della scheda P Previsioni: tre metodi presi dai testi originali, accanto alla
 * prima parte e separati da essa. Riceve i risultati della prima parte e non li modifica. Calcoli in js/valuation.js,
 * parametri e fonti in config/valuation.json, storia in data/shiller.json.
 */
import { prepare, today, damodaran, asnessFit, yearlyTest, aqrHistory, TEST_METHODS } from './valuation.js';
import { monthAt } from './shiller.js';
import { esc, fmt, dIT } from './format.js';

const BIG = 0.02;   // da due punti l'anno la differenza si chiama sostanziale: soglia scelta qui, non presa dai testi

export function createValuation({ ui, chartW }) {
  const { P, lvl, link, panel, table, niceTicks } = ui;
  let B = null, src = null;
  const tests = new Map(), my = (m) => `${m.slice(5, 7)}/${m.slice(0, 4)}`, pc = (x, d = 1) => (x == null ? '—' : `${fmt(100 * x, d)}%`);

  /** Grafico a linee nel tempo: series = [{cls, f}], una sola scala */
  function lines(rows, series, { fmtY, tip, year, label, zero = false }) {
    const W = chartW(true), H = 230, m = { l: 40, r: 12, t: 12, b: 22 }, all = rows.flatMap((r) => series.map((s) => s.f(r))).filter((v) => v != null);
    let lo = Math.min(...all, ...(zero ? [0] : [])), hi = Math.max(...all); const pad = 0.05 * (hi - lo); hi += pad; if (lo < 0 || !zero) lo -= pad;
    const x = (i) => m.l + (i / (rows.length - 1)) * (W - m.l - m.r), y = (v) => m.t + (1 - (v - lo) / (hi - lo)) * (H - m.t - m.b);
    const y0 = year(rows[0]), y1 = year(rows.at(-1)), step = Math.max(5, Math.ceil((y1 - y0) / (W < 500 ? 4 : 8) / 10) * 10), seen = new Set(), k = Math.max(1, Math.round(rows.length / 160));
    const path = (f) => { let d = '', on = false; rows.forEach((r, i) => { const v = f(r); if (v == null) { on = false; return; } d += `${on ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`; on = true; }); return d; };
    const ticks = rows.map((r, i) => { const a = year(r); if (a % step || seen.has(a)) return ''; seen.add(a); return `<text class="ax" x="${x(i)}" y="${H - 6}" text-anchor="${x(i) < m.l + 16 ? 'start' : x(i) > W - m.r - 16 ? 'end' : 'middle'}">${a}</text>`; }).join('');
    return `<div class="chart-wrap"><svg class="fc" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">${niceTicks(lo, hi, 5).map((v) => `<line class="${Math.abs(v) < 1e-9 ? 'zero' : 'g'}" x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${m.l - 6}" y="${y(v) + 4}" text-anchor="end">${fmtY(v)}</text>`).join('')}${ticks}${series.map((s) => `<path class="${s.cls}" d="${path(s.f)}"/>`).join('')}${rows.map((r, i) => (i % k ? '' : `<rect class="hit" x="${x(i) - ((W - m.l - m.r) / rows.length) * (k / 2)}" width="${((W - m.l - m.r) / rows.length) * k}" y="${m.t}" height="${H - m.t - m.b}" data-tip="${esc(tip(r))}"/>`)).join('')}</svg></div>`;
  }
  const legend = (items) => `<div class="legend">${items.map(([c, t]) => `<span><span class="kl" style="background:var(${c})"></span>${t}</span>`).join('')}</div>`;

  function render({ M, cfg, val, hist, changed }) {
    if (!val || !hist) return panel('Damodaran e Asness', '<p class="note">Mancano config/valuation.json o data/shiller.json. Premi Aggiorna dati, o lancia <code>node scripts/fetch_shiller.js</code>.</p>');
    if (src !== hist) { src = hist; B = prepare(hist); tests.clear(); }
    const a = M.inp.assets.SPX, mk = M.mk, f = M.f.SPX['12M'], d = M.d.SPX['12M'];
    const T = today({ config: val, S: hist, B, price: a.price, y10: M.inp.market.y10, tips10: M.inp.market.tips10 });
    const real = (n) => (1 + n) / (1 + T.be) - 1, ctx = { M, cfg, val, hist, a, mk, f, d, T, real };
    return [intro(ctx, changed), compare(ctx), dam(ctx), aqr(ctx), asn(ctx), test(ctx), sources(ctx)].join('');
  }

  // ---------- il confronto ----------
  function rowsOf({ cfg, a, mk, f, T, real }) {
    const ext = cfg.assumptions.trendGrowth / 100 + a.dy / 100, g = (n) => a.price * (1 + n - T.dy);
    return [
      { t: 'Rendimento già scritto nel prezzo', s: 'annuo, per sempre: la stessa domanda alle due parti', same: 'Sì', base: mk.r, first: 'Prima parte, Gordon', o: [['Damodaran, quota distribuita ferma', T.ttm.r], ['Damodaran, quota sostenibile', T.sus.r]] },
      { t: 'Prossimi 10 anni', s: 'annuo, con dividendi e multiplo fermo', same: 'In parte', base: ext, first: 'Prima parte, prolungata con la crescita di tendenza', o: [['AQR (Asness)', T.aqr.nominal]] },
      { t: 'Prossimi 12 mesi', s: 'con dividendi; i loro metodi non nascono per un anno', same: 'No', base: f.total, first: 'Prima parte, valore centrale', price: f.price, o: [['Damodaran, un anno al suo rendimento', T.ttm.r, g(T.ttm.r)], ['AQR, un anno al suo rendimento', T.aqr.nominal, g(T.aqr.nominal)]] },
    ].map((r) => ({ ...r, real }));
  }

  function intro(x, changed) {
    const R = rowsOf(x), { T, a, d } = x, damo = R[0].o[0][1] - R[0].base, aq = R[1].o[0][1] - R[1].base, epsReal = a.price / T.cape;
    const inBand = (p) => d && p >= a.price * (1 + d.p25) && p <= a.price * (1 + d.p75), both = R[2].o.every((o) => inBand(o[2]));
    return `<p class="note an-read fc-read"><b>In breve.</b> Con Damodaran la differenza ${Math.abs(damo) < BIG ? 'non è sostanziale' : 'è sostanziale'}: il prezzo di oggi contiene un rendimento del ${pc(T.ttm.r)} l'anno, contro ${pc(R[0].base)} della prima parte. Con AQR, la società di Asness, ${Math.abs(aq) >= BIG ? 'lo è' : 'non lo è'}: ${pc(T.aqr.nominal)} l'anno a 10 anni, contro ${pc(R[1].base)}. Il Fed model corretto di Asness giustifica un CAPE di ${fmt(T.asness.cape, 0)}, non ${fmt(T.cape, 0)}. A 12 mesi ${both ? 'tutti i valori cadono nella banda 50% della prima parte: su un anno il disaccordo è più piccolo dell\'incertezza' : 'almeno un valore esce dalla banda 50% della prima parte'}.</p>
      <p class="note an-read fc-read"><b>Da dove viene il disaccordo.</b> Dagli utili, non dalla formula. AQR suppone che crescano del ${pc(x.val.aqr.gCombined / 100)} l'anno oltre l'inflazione, la prima parte del ${pc(x.real(x.cfg.assumptions.trendGrowth / 100))}. Il CAPE si basa sugli utili reali medi di 10 anni (${fmt(epsReal, 0)} dollari per l'indice), la prima parte su quelli attesi (${fmt(a.eps, 0)}): con i primi il mercato è molto caro, con i secondi è vicino alla media. Chi ha ragione dipende da quanto dureranno gli utili di oggi.${changed ? ' La prima parte è letta con le scelte che hai impostato, non con quelle predefinite.' : ''}</p>`;
  }

  function compare(x) {
    const R = rowsOf(x), { T } = x;
    const line = (name, n, diff, price, cls = '') => `<tr class="${cls}"><td class="fc-wrap">${esc(name)}${price ? ` <span class="muted">→ ${lvl('SPX', price)}</span>` : ''}</td><td class="num r">${pc(n)}</td><td class="num r">${pc(x.real(n))}</td><td class="num r">${P(n - x.mk.y10)}</td><td class="num r">${diff == null ? '—' : P(diff)}</td><td>${diff == null ? '' : Math.abs(diff) >= BIG ? '<b>sostanziale</b>' : 'piccola'}</td></tr>`;
    return panel('Matrice 5 · la prima parte contro Damodaran e Asness', `${table(`<thead><tr><th>Metodo</th><th class="r">Annuo</th><th class="r" title="Tolta l'inflazione attesa: decennale meno TIPS">Reale</th><th class="r">Sul decennale</th><th class="r">Differenza</th><th>Esito</th></tr></thead>${R.map((r) => `<tbody><tr><td class="fc-wrap" colspan="6"><b>${r.t}</b> <span class="muted">${r.s}. Confronto alla pari: <b>${r.same.toLowerCase()}</b></span></td></tr>${line(r.first, r.base, null, r.price, 'fc-cur')}${r.o.map(([n, v, p]) => line(n, v, v - r.base, p)).join('')}</tbody>`).join('')}`)}
      <p class="note an-read"><b>Come leggerla.</b> Solo il primo gruppo mette alla pari la stessa grandezza. Nel secondo la prima parte è prolungata da noi oltre i 12 mesi per cui è fatta. Nel terzo sono i loro metodi a essere accorciati a un anno, cosa che gli autori non fanno: AQR scrive che la stima vale per 5-10 anni e non serve a scegliere il momento. «Sostanziale» vuol dire almeno ${fmt(100 * BIG, 0)} punti l'anno, soglia scelta qui. AQR stessa indica una probabilità del 50% di sbagliare di oltre ${x.val.aqr.error10y} punti l'anno su 10 anni. Dividendi: qui ${pc(T.dy, 2)} del prezzo con i dati di Shiller, ${fmt(x.a.dy)}% nella prima parte (J.P. Morgan). Inflazione attesa ${pc(T.be, 2)}.</p>`,
    { tip: 'Le previsioni a 3, 6 e 12 mesi non usano nulla di questa pagina. Qui si vede soltanto se altri metodi, presi così come li scrivono gli autori, arrivano a conclusioni diverse.' });
  }

  // ---------- Damodaran ----------
  function dam({ val, a, mk, M, T, cfg }) {
    const D = val.damodaran, y10 = M.inp.market.y10, run = (o) => damodaran(D, a.price, { y10, ...o }), G = [['Analisti, scelta di Damodaran', D.growth], ['Ultimi 10 anni', D.growth10], ['Tendenza della prima parte', cfg.assumptions.trendGrowth]];
    const W = [['Ferma', {}], ['Sostenibile', { sustainable: true }], ['Media 10 anni', { pay: D.payout10 }]];
    const age = Math.round((Date.parse(a.priceDate) - Date.parse(D.date)) / 86400000);
    const Y = Object.entries(D.years).map(([y, [, e]]) => ({ y: +y, e })), mean = Y.reduce((s, r) => s + r.e, 0) / Y.length;
    const V = [['Media dal 1961', D.avgLong], ['Media degli ultimi 10 anni', D.avg10]];
    return panel('Damodaran · premio implicito', `<div class="fc-two"><div><p class="note"><b>Quanto rende il prezzo di oggi, oltre al decennale.</b> Premio secondo la crescita dei prossimi 5 anni e la quota di utili distribuita.</p>
        ${table(`<thead><tr><th>Crescita annua per 5 anni</th>${W.map(([n]) => `<th class="r">${n}</th>`).join('')}</tr></thead><tbody>${G.map(([n, g], i) => `<tr><td class="fc-wrap">${n} <span class="muted">${fmt(g)}%</span></td>${W.map(([, o], j) => `<td class="num r${!i && j < 2 ? ' fc-on' : ''}">${pc(run({ growth: g, ...o }).erp, 2)}</td>`).join('')}</tr>`).join('')}</tbody>`)}
        <p class="note"><b>Quanto varrebbe l'indice</b> se il premio tornasse a una sua media, con la crescita degli analisti.</p>
        ${table(`<thead><tr><th>Premio richiesto</th><th class="r">Quota ferma</th><th class="r">Sostenibile</th></tr></thead><tbody>${V.map(([n, e]) => `<tr><td>${n} <span class="muted">${fmt(e, 2)}%</span></td>${[T.ttm, T.sus].map((q) => `<td class="num r">${lvl('SPX', q.value(e / 100))} <span class="muted">${P(q.value(e / 100) / a.price - 1, 0)}</span></td>`).join('')}</tr>`).join('')}</tbody>`)}</div>
      <div><p class="note"><b>Il premio a fine anno</b>, come lo pubblica lui dal 1961. Media ${fmt(mean, 2)}%.</p>${lines(Y, [{ cls: 'mid', f: (r) => r.e }, { cls: 'ref', f: () => mean }], { fmtY: (v) => `${fmt(v, 0)}%`, tip: (r) => `<b>fine ${r.y}</b><br>premio ${fmt(r.e, 2)}%, decennale ${fmt(D.years[r.y][0], 2)}%`, year: (r) => r.y, label: 'Premio implicito di Damodaran a fine anno', zero: true })}${legend([['--amber', 'premio implicito'], ['--ink-2', 'media']])}</div></div>
      <p class="note an-read">Il premio della prima parte è ${pc(mk.erp, 2)}, quello di Damodaran ${pc(T.ttm.erp, 2)} con la quota ferma e ${pc(T.sus.erp, 2)} con la quota sostenibile, che è il numero in evidenza sul suo sito. La crescita conta più della formula: con quella di tendenza il premio scende a ${pc(run({ growth: cfg.assumptions.trendGrowth }).erp, 2)}, ma quella riga è severa: parte dagli utili 2025 e ignora il balzo atteso per il 2026. I suoi dati sono del ${dIT(D.date)}, qui aggiornati solo nel prezzo e nel decennale${age > 45 ? `, e hanno ${age} giorni: vanno rinnovati in config/valuation.json` : ''}. ${link([D.source, D.url])}.</p>`,
    { tip: 'È il rendimento r che rende il prezzo uguale ai flussi futuri per gli azionisti: 5 anni di crescita stimata, poi per sempre alla crescita del decennale. Il premio è r meno il decennale. «Sostenibile»: la quota distribuita si sposta in 5 anni verso 1 − crescita / rendimento del capitale.' });
  }

  // ---------- AQR ----------
  function aqr({ val, T }) {
    const Q = val.aqr, H = aqrHistory(B, '1926-01'), done = H.filter((r) => r.real != null), mae = done.reduce((s, r) => s + Math.abs(r.real - r.exp), 0) / done.length;
    const row = (n, y, g, t, o) => `<tr><td class="fc-wrap">${n}</td><td class="num r">${pc(y)}</td><td class="num r">${pc(g)}</td><td class="num r">${pc(t)}</td><td class="num r">${fmt(o)}%</td></tr>`;
    return panel('AQR (Asness) · rendimento reale atteso a 5-10 anni', `<div class="fc-two"><div><p class="note"><b>Resa più crescita</b>, al netto dell'inflazione. La stima finale è la media delle due righe.</p>
        ${table(`<thead><tr><th>Stima</th><th class="r">Resa</th><th class="r">Crescita</th><th class="r">Oggi</th><th class="r" title="Stima pubblicata da AQR per le grandi società USA">AQR ${Q.date.slice(8, 10)}/${Q.date.slice(5, 7)}/${Q.date.slice(2, 4)}</th></tr></thead><tbody>${row('Dividendi più crescita degli utili per azione', T.dy, Q.gPayout / 100, T.aqr.payout, Q.published.payout)}${row('Metà degli utili del CAPE più crescita di lungo periodo', T.aqr.earnings - Q.gEquil / 100, Q.gEquil / 100, T.aqr.earnings, Q.published.earnings)}<tr class="fc-cur"><td><b>Media</b></td><td></td><td></td><td class="num r"><b>${pc(T.aqr.real)}</b></td><td class="num r"><b>${fmt(Q.published.real)}%</b></td></tr></tbody>`)}
        <p class="note">Il TIPS a 10 anni rende ${pc(T.realBond, 2)} reale: le azioni offrono ${fmt(100 * (T.aqr.real - T.realBond), 1)} punti in più. Reale contro reale, come chiede Asness.</p></div>
      <div><p class="note"><b>Atteso e realizzato.</b> Ogni mese, la stima e il rendimento reale annuo dei 10 anni dopo.</p>${lines(H, [{ cls: 'hist', f: (r) => r.real }, { cls: 'mid', f: (r) => r.exp }], { fmtY: (v) => pc(v, 0), tip: (r) => `<b>${my(r.month)}</b><br>atteso ${pc(r.exp)}<br>${r.real == null ? '10 anni dopo: non ancora noto' : `realizzato nei 10 anni dopo ${pc(r.real)}`}`, year: (r) => +r.month.slice(0, 4), label: 'Rendimento reale atteso e realizzato a 10 anni', zero: true })}${legend([['--amber', 'atteso con il metodo di AQR'], ['--ink', 'realizzato nei 10 anni dopo']])}</div></div>
      <p class="note an-read">Dal 1926 la stima ha sbagliato in media di ${fmt(100 * mae)} punti l'anno: indica la direzione, non il numero. Non suppone che il CAPE torni alla media: se succedesse, il rendimento sarebbe più basso. La crescita di ${fmt(Q.gPayout)}% della prima riga è quella pubblicata da AQR, perché usa dati sui riacquisti che qui non ci sono. Nel grafico si usa la sua versione storica, con crescita tra 1,5% e 1,8%. ${link([Q.source, Q.url])}.</p>`,
    { tip: 'AQR parte da rendimento = dividendi + crescita, senza variazione del multiplo. Nella seconda riga suppone che metà degli utili medi arrivi agli azionisti e corregge la media di 10 anni per la crescita avvenuta nel frattempo.' });
  }

  // ---------- Asness ----------
  function asn({ val, hist, T, M }) {
    const A = val.asness, p = A.paper, q = T.asness, H = [], fit = asnessFit(B, A.from, A.to);
    for (let k = B.N - 1; k >= 0; k--) { const m = monthAt(hist.m0, k); if (m < A.from) break; H.unshift({ m, ep: B.ep[k], fit: fit.at(k) }); }
    const c = (n, z, k, s = 1) => `<tr><td class="fc-wrap">${n}</td><td class="num r">${fmt(p[k], 2)}</td><td class="num r">${fmt(q.fit.coef[z] * s, 2)}</td><td class="num r">${fmt(q.after.coef[z] * s, 2)}</td></tr>`;
    return panel('Asness 2003 · Fed model corretto per la volatilità', `<div class="fc-two"><div><p class="note"><b>La regola degli investitori</b>: utili/prezzo spiegato da decennale e volatilità dei 20 anni prima.</p>
        ${table(`<thead><tr><th>Peso</th><th class="r">Asness 1926-2001</th><th class="r">Rifatto qui</th><th class="r">Dal 2002</th></tr></thead><tbody>${c('Costante, in punti', 0, 'a', 100)}${c('Decennale', 1, 'b')}${c('Volatilità delle azioni', 2, 'c')}${c('Volatilità delle obbligazioni', 3, 'd')}<tr class="fc-cur"><td>Quanto spiega (R²)</td><td class="num r">${p.r2}%</td><td class="num r">${pc(q.fit.r2, 0)}</td><td class="num r">${pc(q.after.r2, 0)}</td></tr></tbody>`)}
        <p class="note">Oggi: decennale ${fmt(M.inp.market.y10, 2)}%, volatilità ${pc(q.vs)} per le azioni e ${pc(q.vb)} per le obbligazioni. CAPE spiegato <b>${fmt(q.cape)}</b> (${fmt(q.capePaper)} con i pesi originali), CAPE vero <b>${fmt(T.cape)}</b>.</p></div>
      <div><p class="note"><b>Utili/prezzo vero e spiegato</b> con i pesi 1926-2001. Utili medi di 10 anni, cioè 1/CAPE: più in basso vuol dire più caro.</p>${lines(H, [{ cls: 'hist', f: (r) => r.ep }, { cls: 'mid', f: (r) => r.fit }], { fmtY: (v) => pc(v, 0), tip: (r) => `<b>${my(r.m)}</b><br>utili/prezzo ${pc(r.ep)} (CAPE ${fmt(1 / r.ep)})<br>spiegato ${pc(r.fit)}`, year: (r) => +r.m.slice(0, 4), label: 'Utili su prezzo veri e spiegati dal modello di Asness', zero: true })}${legend([['--ink', 'vero'], ['--amber', 'spiegato']])}</div></div>
      <p class="note an-read">Fino al 2001 il calcolo rifatto qui dà pesi vicini a quelli di Asness. <b>Dal 2002 la relazione si è rotta</b>: spiega una parte minima (${pc(q.after.r2, 0)}) e i pesi cambiano segno. Quindi il ${pc(q.gap, 0)} di prezzo in più rispetto al modello non è una previsione di calo. Asness stesso dice che descrive come gli investitori fissano i multipli, non quanto dovrebbero valere. Le volatilità qui sono un po' più basse delle sue, perché i prezzi di Shiller sono medie del mese. ${link([A.source, A.url])}.</p>`,
    { tip: 'Il Fed model semplice confronta utili/prezzo e decennale uno a uno. Asness mostra che dal 1926 non funziona, a meno di aggiungere la volatilità che gli investitori hanno vissuto: più azioni agitate, più rendimento richiesto.' });
  }

  // ---------- prova sulla storia ----------
  function test({ val, M }) {
    const key = `${M.o.halfLife}|${M.o.window}`;
    if (!tests.has(key)) tests.set(key, [1, 10].map((h) => yearlyTest(B, val.damodaran, h, { halfLife: M.o.halfLife, window: M.o.window })));
    const [Y, X] = tests.get(key), ms = Object.entries(TEST_METHODS), low = (R) => ms.map(([k, m]) => [m.label, R.methods[k].mae]).sort((p, q) => p[1] - q[1])[0];
    const tab = (R, one) => table(`<thead><tr><th>Metodo</th><th class="r">Errore medio</th><th class="r" title="Errore quadratico ridotto rispetto a chi prevede la media storica: sotto zero è peggio">Contro media</th><th class="r">Scarto</th>${one ? '<th class="r" title="Vantaggio sulla media dei metodi della prima parte diviso il suo errore statistico: sotto 2 può essere caso">Prova t</th>' : '<th class="r" title="Da −1 a 1: quanto previsione e realtà si muovono insieme">Correlazione</th>'}</tr></thead><tbody>${ms.map(([k, m]) => { const v = R.methods[k]; return `<tr class="${m.first ? 'fc-cur' : ''}"><td class="fc-wrap" title="${esc(m.note)}">${m.label}</td><td class="num r">${fmt(100 * v.mae)}</td><td class="num r">${k === 'hist' ? '—' : P(v.r2, 0)}</td><td class="num r">${P(v.bias)}</td><td class="num r">${one ? (k === 'mix' || v.t == null ? '—' : fmt(v.t)) : fmt(v.corr, 2)}</td></tr>`; }).join('')}</tbody>`);
    const tMax = Math.max(...ms.filter(([, m]) => !m.first).map(([k]) => Y.methods[k].t ?? 0)), b1 = low(Y), b10 = low(X);
    return panel('Matrice 6 · chi ha sbagliato meno', `<div class="fc-two"><div><p class="note"><b>A 12 mesi</b>, una previsione a fine anno dal ${Y.from} al ${Y.to} (${Y.n} casi). Errore in punti, con dividendi.</p>${tab(Y, true)}</div>
      <div><p class="note"><b>A 10 anni</b>, previsioni dal ${X.from} al ${X.to} (${X.n} casi che si sovrappongono). Errore in punti l'anno, al netto dell'inflazione.</p>${tab(X, false)}</div></div>
      <p class="note an-read"><b>Come leggerla.</b> A 12 mesi l'errore più basso è di «${b1[0]}», ${fmt(100 * b1[1])} punti contro ${fmt(100 * Y.methods.mix.mae)} della prima parte. ${tMax < 2 ? 'Nessun vantaggio supera la prova statistica (t sotto 2): può essere caso, quindi non c\'è motivo di cambiare le previsioni.' : 'Almeno un vantaggio supera la prova statistica (t sopra 2): vale la pena approfondire.'} A 10 anni l'errore più basso è di «${b10[0]}» (${fmt(100 * b10[1])} contro ${fmt(100 * X.methods.mix.mae)}), ma i periodi davvero separati sono solo ${Math.max(1, Math.floor(X.n / 10) + 1)}. <b>Limiti:</b> parte dei premi di Damodaran è stata calcolata a posteriori e le costanti di AQR sono state scelte conoscendo già la storia, quindi il loro risultato è un po' favorito. Il Fed model corretto è adattato da noi per fare una previsione.</p>`,
    { tip: 'Tutti i metodi prevedono negli stessi anni con i dati disponibili a dicembre; il rendimento vero parte da gennaio. A 12 mesi gli anni non si sovrappongono, perciò la prova t ha senso.' });
  }

  function sources({ val }) {
    return `<div class="panel fc-p"><div class="ph"><h2>Controllo sui testi originali</h2></div><div class="pb fc-src">
      <p class="note"><b>Damodaran.</b> Con i dati del suo foglio del ${dIT(val.damodaran.date)} il calcolo ridà i premi pubblicati: ${fmt(val.damodaran.published.ttm, 2)}% con la quota ferma e ${fmt(val.damodaran.published.sustainable, 2)}% con quella sostenibile.</p>
      <p class="note"><b>AQR.</b> La formula attuale non è «dividendi e riacquisti più crescita, accanto a 1/CAPE». I riacquisti entrano nella crescita degli utili per azione, e 1/CAPE è dimezzato e corretto prima di aggiungere la crescita.</p>
      <p class="note"><b>Asness 2003.</b> Boccia il Fed model per prevedere i rendimenti a lungo termine e usa gli utili medi di 10 anni. In una nota ricorda però qualche successo a breve della versione corretta per la volatilità: per questo è nella prova qui sopra.</p>
      <p class="note"><b>Settori.</b> Fuori da questa pagina: mancano CAPE, dividendi e riacquisti storici per settore. Altre fonti: ${link([val.damodaran.historySource, val.damodaran.historyUrl])}; ${link(['Robert J. Shiller', 'https://shillerdata.com/'])}.</p></div></div>`;
  }

  return { render };
}
