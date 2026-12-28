import { Engine, FEATURES, HOLD_BARS, METHODS, MIN, decide, levels, nyTime, summarise } from './engine.js';
import { Feed } from './feed.js';
import { DEFAULTS, check, ratio, rings, size } from './risk.js';
import { priceShift } from './shift.js';

const $ = id => document.getElementById(id);
const INSTRUMENTS = [['XAUUSDT', 'Gold', 2], ['XAGUSDT', 'Silver', 3], ['BTCUSDT', 'Bitcoin', 1], ['ETHUSDT', 'Ethereum', 2], ['SOLUSDT', 'Solana', 2], ['XRPUSDT', 'XRP', 4]];
const COSTS = [[1.5, 'Gold broker: 0.015% ($0.30 spread + commission)'], [4.5, 'Exchange maker orders: 0.045%'], [10.5, 'Exchange taker orders: 0.105%']];
const CLOSED = { stop: 'Stop-loss', target: 'Take profit', time: '3 min limit', 'data gap': 'Data gap' };
const NAMES = { all: 'All together', ind: 'Indicators', crt: 'CRT', smc: 'SMC', ict: 'ICT' };
const store = { get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } } };
const pct = bp => `${bp >= 0 ? '+' : ''}${(bp / 100).toFixed(3)}%`;
const clock = t => new Date(t).toLocaleTimeString([], { hour12: false });
const cls = x => (x > 0 ? 'buy' : x < 0 ? 'sell' : 'dim');

let S = null, sound = false, audio = null, cost = 0, method = store.get('method');
if (!NAMES[method]) method = 'all';
const isGold = () => S?.symbol === 'XAUUSDT';
const shift = priceShift({ gold: isGold, now: () => S?.feed?.now() ?? Date.now(), live: () => S?.status.state === 'live', book: () => S?.book, changed: repaint });
const P = p => fmt(p + shift.off); // every exchange price on screen goes through this

// ---------- chart ----------
const LC = window.LightweightCharts;
const chart = LC.createChart($('chart'), { autoSize: true, layout: { background: { color: 'transparent' }, textColor: '#95a1af' }, grid: { vertLines: { color: '#1d252e' }, horzLines: { color: '#1d252e' } }, timeScale: { timeVisible: true, borderColor: '#28313c', rightOffset: 18 }, rightPriceScale: { borderColor: '#28313c' } });
const candles = chart.addCandlestickSeries({ upColor: '#2ebd85', downColor: '#f6535d', borderVisible: false, wickUpColor: '#2ebd85', wickDownColor: '#f6535d' });
const line = color => chart.addLineSeries({ color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
const lines = { ema9: line('#e8b84a'), ema21: line('#5aa9f8'), bbUp: line('#56616e'), bbLow: line('#56616e') };
let priceLines = [], lineKey = '';
// shades order blocks and fair value gaps from where they formed to the right-hand edge
const zonesView = { zones: [], attached(p) { this.p = p; }, updateAllViews() {}, paneViews() { return [{ zOrder: () => 'bottom', renderer: () => ({ draw: target => target.useBitmapCoordinateSpace(({ context: c, bitmapSize: z, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
  for (const q of this.zones) {
    const x = chart.timeScale().timeToCoordinate(ct(q.t)) ?? 0, y1 = candles.priceToCoordinate(q.hi + shift.off), y2 = candles.priceToCoordinate(q.lo + shift.off);
    if (y1 === null || y2 === null) continue;
    c.fillStyle = q.side > 0 ? '#2ebd8530' : '#f6535d30';
    c.fillRect(x * hr, y1 * vr, z.width - x * hr, Math.max(1, (y2 - y1) * vr));
  }
}) }) }]; } };
candles.attachPrimitive(zonesView);
function drawZones() {
  const px = S.engine?.last?.ind.close;
  zonesView.zones = px ? [...S.engine.st.zones].sort((a, b) => Math.abs((a.hi + a.lo) / 2 - px) - Math.abs((b.hi + b.lo) / 2 - px)).slice(0, 6) : [];
  zonesView.p?.requestUpdate();
}
const ct = t => (t - new Date(t).getTimezoneOffset() * MIN) / 1000; // the chart draws UTC, so shift to local time
const cbar = b => ({ time: ct(b.t), open: b.o + shift.off, high: b.h + shift.off, low: b.l + shift.off, close: b.c + shift.off });
const raised = l => l.map(x => ({ time: x.time, value: x.value + shift.off }));
/** Draw candles, averages, levels and tables again, after a new price shift or new history. */
function paintChart() {
  candles.setData([...S.bars, ...(S.forming ? [S.forming] : [])].map(cbar));
  for (const k in lines) lines[k].setData(raised(S.series[k]));
  lineKey = ''; markers(); drawZones();
}
function repaint() { if (!S) return; if (S.engine && S.series && S.bars) { paintChart(); if (S.byTime) renderPerformance(); } redraw(); }

function drawLevels(v) {
  const key = v ? [shift.off, v.entry, v.stop, v.target, S.forming?.t >= v.entryT].join() : '';
  if (key === lineKey) return;
  lineKey = key;
  priceLines.forEach(l => candles.removePriceLine(l));
  priceLines = v ? [[v.entry, '#e8edf3', v.side > 0 ? 'BUY here' : 'SELL here'], [v.target, '#2ebd85', 'Take profit'], [v.stop, '#f6535d', 'Stop-loss']].map(([price, color, title]) => candles.createPriceLine({ price: price + shift.off, color, title, lineWidth: 1, lineStyle: 2 })) : [];
  if (S.engine) markers();
}
function markers() {
  const a = active(), now = a && { t: a.entryT, side: a.side, text: `${a.side > 0 ? 'BUY' : 'SELL'} ${P(a.entry)}` };
  // the newest candle may not be drawn yet, so the live marker waits for it
  const live = now && S.forming && S.forming.t >= now.t ? [now] : [];
  candles.setMarkers([...S.history.filter(h => h.t >= S.firstT && h.t !== now?.t), ...live].sort((a, b) => a.t - b.t).map(h => ({ time: ct(h.t), position: h.side > 0 ? 'belowBar' : 'aboveBar', color: h.side > 0 ? '#2ebd85' : '#f6535d', shape: h.side > 0 ? 'arrowUp' : 'arrowDown', text: h.text })));
}

// ---------- the current trade, derived from the same engine the backtest used ----------
function active() {
  const { engine: e, forming: f } = S, p = e.pos || e.pending;
  if (!p) return null;
  const entryT = p.entryT ?? p.t + MIN;
  const lv = e.pos ? p : levels(p, f && f.t === entryT ? f.o : e.last.ind.close);
  const v = { side: p.side, score: Math.abs(p.score), why: p.why, entryT, endT: entryT + HOLD_BARS * MIN, entry: lv.entry, stop: lv.stop, target: lv.target, done: null };
  if (f && f.t >= entryT) {
    if (v.side > 0 ? f.l <= v.stop : f.h >= v.stop) v.done = 'Stop-loss hit';
    else if (v.side > 0 ? f.h >= v.target : f.l <= v.target) v.done = 'Take profit hit';
  }
  return v;
}

/** Measured, never invented: how similar signals did in the test period. Indicator signals are
 *  matched on strength; the rule-based methods have no strength, so on direction. */
function similar(strength, side) {
  if (method !== 'ind') { const set = S.test.filter(t => t.side === side); return { ...summarise(set, cost), mins: set.reduce((a, t) => a + t.bars, 0) / set.length }; }
  const T = S.test, n = Math.min(300, T.length);
  let lo = 0, hi = T.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (T[m].score < strength) lo = m + 1; else hi = m; }
  const from = Math.max(0, Math.min(T.length - n, lo - (n >> 1))), set = T.slice(from, from + n);
  return { ...summarise(set, cost), mins: set.reduce((a, t) => a + t.bars, 0) / n };
}

// ---------- rendering ----------
const fmt = x => x.toLocaleString('en-US', { minimumFractionDigits: S.dp, maximumFractionDigits: S.dp });
const rows = list => list.map(([k, v, sub]) => `<div><dt>${k}</dt><dd>${v}${sub ? `<small>${sub}</small>` : ''}</dd></div>`).join('');
let dirty = false;
const redraw = () => { if (!dirty) { dirty = true; requestAnimationFrame(() => { dirty = false; render(); }); } };
// background tabs pause animation frames; the title still has to stay truthful
setInterval(() => { if (document.hidden) render(); else redraw(); }, 500);

function set(id, text) { const e = $(id); if (e.textContent !== text) e.textContent = text; }
function html(id, h) { const e = $(id); if (e._h !== h) { e._h = h; e.innerHTML = h; } }

function render() {
  if (!S) return;
  const st = S.status, live = st.state === 'live' && S.model && S.engine;
  $('conn').dataset.state = st.state;
  html('conn', `<i></i><span>${st.text}${st.state === 'live' ? ` <small>${Math.max(0, Math.round(st.lag))} ms</small>` : ''}</span>`);
  $('hero').classList.toggle('stale', !!S.book && st.state !== 'live');
  const gold = isGold(), own = !gold || shift.own(), mid = S.book && (S.book.bid + S.book.ask) / 2;
  set('pname', own ? `${S.name} (${S.symbol})` : shift.view === 'mt5' ? 'Gold, matched to your MT5' : 'Spot gold (XAUUSD)');
  set('price', S.book ? P(mid) : '–');
  set('spot', !gold ? '' : shift.view === 'mt5' ? (shift.known ? `Matched ${new Date(shift.map.at).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}` : 'Enter your MT5 price below to match') : shift.known ? '' : 'Waiting for the spot price');
  set('spread', !S.book ? '' : st.state === 'live' && !own ? `Binance ${fmt(mid)}, shifted ${shift.off >= 0 ? '+' : '−'}${Math.abs(shift.off).toFixed(2)}` : st.state === 'live' ? `Bid ${fmt(S.book.bid)}  Ask ${fmt(S.book.ask)}` : `Not live. Last seen ${clock(S.book.t)}`);

  let side = 'wait', word = 'NO SIGNAL', icon = '…', reason = S.error || (st.state === 'connecting' ? 'Connecting to the exchange' : 'Signals are paused until live data returns'), v = null, last = null;
  let timer = '–', label = '';
  if (live) {
    const now = S.feed.now(); v = active();
    if (v && !v.done && now < v.endT) {
      side = v.side > 0 ? 'buy' : 'sell'; word = side.toUpperCase(); icon = v.side > 0 ? '▲' : '▼';
      const age = Math.max(0, Math.round((now - v.entryT) / 1000));
      reason = `${v.why}. ${age > 45 ? `Given ${Math.floor(age / 60)}m ${age % 60}s ago, so don't chase it.` : `New signal, ${age}s old.`}`;
      const left = Math.max(0, Math.ceil((v.endT - now) / 1000));
      timer = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`; label = 'until time exit';
    } else {
      side = 'hold'; word = 'HOLD'; icon = '■';
      reason = v?.done ? `${v.done}. Waiting for the next setup.` : S.engine.last.blocked || 'No clear opportunity right now';
      last = v; v = null; // finished inside the current candle: the history only gets it when that candle closes
      const left = Math.max(0, Math.ceil((MIN - (now % MIN)) / 1000));
      timer = `0:${String(left).padStart(2, '0')}`; label = 'to next check';
    }
  }
  $('hero').dataset.side = side; set('word', word); set('icon', icon); set('reason', reason); set('timer', timer); set('timerLabel', label);
  document.title = `${side === 'buy' ? '🟢 BUY' : side === 'sell' ? '🔴 SELL' : side === 'hold' ? '🟡 HOLD' : '⚪ No signal'} ${S.name}`;
  drawLevels(v);
  renderTicket(v, live, last);
  $('gold').hidden = S.symbol !== 'XAUUSDT';
  if (!S.model || !S.engine) { renderGold(null, false); return blankPlan(live); }
  renderGold(v, live);

  if (v) {
    const m = similar(v.score, v.side), d = (a, b) => `${a > b ? '+' : '−'}${fmt(Math.abs(a - b))} from entry`;
    set('planTitle', `Trade plan: ${word}`);
    html('levels', rows([
      ['Entry price', P(v.entry), 'Open of the candle after the signal'],
      ['Take profit', P(v.target), d(v.target, v.entry)],
      ['Stop-loss', P(v.stop), d(v.stop, v.entry)],
      ['Risk to reward', ratioText(ratio(v.entry, v.stop, v.target, cost).gross), `${netText(ratio(v.entry, v.stop, v.target, cost))} after costs`],
      ['Expected movement', `${pct(m.gross)} before costs`, `<span class="${cls(m.mean)}">${pct(m.mean)} after costs</span>`],
      ['Confidence', m.n ? `${m.winPct.toFixed(0)}%` : 'Unknown', `won after costs, ${m.n.toLocaleString()} similar past signals`],
      ['Estimated duration', `${m.mins.toFixed(1)} min`, `closes at ${HOLD_BARS} min at the latest`]]));
    set('planNote', S.model.metals ? 'If your broker fills you at a different price, use the distances from entry, not the exact prices.' : 'Decision support only. No order is placed.');
  } else {
    blankPlan(live);
  }
  renderIndicators(live);
  renderMethods(live);
}

const ratioText = x => `1 : ${x.toFixed(1)}`;
const netText = r => (r.net > 0 ? ratioText(r.net) : 'No reward left');
/** The whole trade at the top of the page: live while it runs, then its result until the next signal. */
function renderTicket(v, live, last) {
  if (!live || !S.book) return html('ticket', '');
  const item = (label, value, sub, c = '') => `<li><span>${label}</span><b class="${c}">${value}</b><span>${sub}</span></li>`, sgn = x => `${x >= 0 ? '+' : '−'}${fmt(Math.abs(x))}`;
  const h = S.history[0], t = v ?? (last ? { ...last, t: last.entryT, exit: last.done ? (last.done.startsWith('Stop') ? last.stop : last.target) : null, how: last.done?.replace(' hit', '') } : h && { ...h, how: CLOSED[h.why] });
  if (!t) return html('ticket', '');
  const r = ratio(t.entry, t.stop, t.target, cost), sell = t.side < 0;
  // to close a SELL you buy at the ask; to close a BUY you sell at the bid
  const move = t.side * ((v || t.exit === null ? (sell ? S.book.ask : S.book.bid) : t.exit) - t.entry), R = Math.abs(move / r.risk).toFixed(1);
  const fifth = v || t.exit === null ? item(v ? 'Right now' : 'Closing', sgn(move), `${move >= 0 ? '+' : '−'}${R}× the risk, before costs`, cls(move)) : item(`Closed at ${P(t.exit)}`, sgn(move), `${t.how}. ${pct((move / t.entry) * 1e4 - cost)} after costs`, cls(move));
  const tiles = `<ul class="${v ? '' : 'past'}">${item(sell ? 'SELL at' : 'BUY at', P(t.entry), 'Entry', cls(t.side))}${item('Stop-loss', P(t.stop), `Risk ${fmt(r.risk)}`, 'sell')}${item('Take profit', P(t.target), `Reward ${fmt(r.reward)}`, 'buy')}${item('Risk to reward', ratioText(r.gross), `After costs: ${netText(r)}`)}${fifth}</ul>`;
  const at = new Date(v ? v.entryT : t.t).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  if (!v) return html('ticket', `<p class="was">Last signal: <b class="${cls(t.side)}">${sell ? 'SELL' : 'BUY'}</b>, ${at}. ${t.exit === null ? 'Closing now.' : 'It has closed, so don\'t trade it.'}</p>${tiles}`);
  const m = similar(v.score, v.side), s = isGold() ? size(limits, v.entry, r.risk, cost) : null;
  html('ticket', `${tiles}<p>${NAMES[method]}, 3-minute trade. Signal at ${at}. ${m.n ? `Similar past signals won ${m.winPct.toFixed(0)}% after costs. ` : ''}${s ? `Your limits allow ${s.oz.toFixed(2)} oz (${s.lots.toFixed(3)} lots). ` : ''}Closes by ${clock(v.endT)} at the latest.</p>`);
}

// ---------- gold risk desk ----------
const limits = { ...DEFAULTS, ...store.get('gold:limits', {}) };
let alerts = store.get('gold:alerts', []);
function renderGold(v, live) {
  if (S.symbol !== 'XAUUSDT') return;
  const mark = $('gVerdict');
  if (!live || !S.book) { mark.className = 'dim'; set('gVerdict', 'Paused until live data returns'); html('gRules', ''); return set('gNote', ''); }
  const price = (S.book.bid + S.book.ask) / 2, amount = s => `${s.oz.toFixed(3)} oz (${s.lots.toFixed(4)} lots), about $${s.value.toFixed(0)}`;
  if (!v) {
    const stop = S.engine.last.ind.atr * 1.5, s = size(limits, price, stop, cost);
    mark.className = 'dim'; set('gVerdict', 'No signal to check'); html('gRules', '');
    return set('gNote', `If one fired now with a typical stop ${fmt(stop)} away, your limits allow ${amount(s)}. It would lose about $${s.loss.toFixed(2)} at the stop. Set by ${s.limit}.`);
  }
  const now = S.feed.now(), day = new Date(now).setHours(0, 0, 0, 0);
  const r = check(limits, { side: v.side, age: (now - v.entryT) / 1000, stopDist: Math.abs(v.entry - v.stop), price: v.entry, cost, now, today: S.history.filter(h => h.t >= day && h.t !== v.entryT).length + 1 });
  mark.className = r.pass ? 'buy' : 'sell';
  set('gVerdict', r.pass ? `PASS: up to ${amount(r.size)}` : 'BLOCK: outside your limits');
  html('gRules', r.rules.map(x => `<tr><td>${x.name}</td><td>${x.text}</td><td class="${x.ok ? 'buy' : 'sell'}">${x.ok ? 'Pass' : 'Block'}</td></tr>`).join(''));
  const t = summarise(S.test, cost);
  set('gNote', `${r.pass ? `Loses about $${r.size.loss.toFixed(2)} if the stop is hit. ` : ''}A pass only means the trade fits your limits.${t.high < 0 ? ' This method still lost money in testing.' : ''}`);
}
/** Price when the last New York gold day ended, at 17:00. */
function lastClose() { for (let i = S.bars.length - 1; i >= 0; i--) if (nyTime(S.bars[i].t).h === 16 && nyTime(S.bars[i].t + MIN).h === 17) return S.bars[i].c; return 0; }
function renderAlerts() {
  html('aList', alerts.map((a, i) => `<li class="${a.rang ? 'rang' : ''}"><span>${{ above: 'Rises to', below: 'Falls to', move: 'Moves' }[a.type]} ${a.value.toLocaleString('en-US')}${a.type === 'move' ? '%' : ''}${a.rang ? `: rang ${clock(a.rang)} at ${a.at.toFixed(2)}` : ''}</span><span>${a.rang ? `<button data-reset="${i}">Reset</button> ` : ''}<button data-del="${i}">Remove</button></span></li>`).join(''));
}
function saveAlerts() { store.set('gold:alerts', alerts); renderAlerts(); }
function checkAlerts(b) {
  if (S.symbol !== 'XAUUSDT' || S.status.state !== 'live' || !S.bars || !shift.known) return; // until the price on screen is settled, an alert could ring a few dollars early
  const raw = (b.bid + b.ask) / 2, price = raw + shift.off; // alerts follow the price shown on the page
  for (const a of alerts) if (rings({ ...a, ref: a.type === 'move' && !a.rang ? lastClose() : 0 }, a.type === 'move' ? raw : price)) {
    a.rang = Date.now(); a.at = price; saveAlerts(); beep(1, true);
    try { if (Notification.permission === 'granted') new Notification(`Gold alert: ${price.toFixed(2)}`); } catch { /* not available on this device */ }
  }
}
for (const e of $('gSet').elements) { if (e.type === 'checkbox') e.checked = limits[e.name]; else e.value = limits[e.name]; }
$('gSet').onsubmit = e => e.preventDefault();
$('gSet').onchange = ({ target: e }) => {
  if (e.type !== 'checkbox' && (!e.checkValidity() || e.value === '')) { e.value = limits[e.name]; return; }
  limits[e.name] = e.type === 'checkbox' ? e.checked : +e.value; store.set('gold:limits', limits); redraw();
};
$('aForm').onsubmit = e => {
  e.preventDefault(); const f = e.target, value = +f.value.value;
  if (!(value > 0)) return;
  alerts.push({ type: f.type.value, value, rang: 0 }); f.value.value = ''; saveAlerts();
  try { if (Notification.permission === 'default') Notification.requestPermission(); } catch { /* not available on this device */ }
};
$('aList').onclick = ({ target: e }) => { if (e.dataset.del) alerts.splice(+e.dataset.del, 1); else if (e.dataset.reset) alerts[+e.dataset.reset].rang = 0; else return; saveAlerts(); };
renderAlerts();
addEventListener('pointerdown', () => { audio ??= new AudioContext(); audio.resume(); }); // browsers only allow sound after a click

function blankPlan(live) {
  set('planTitle', 'Trade plan');
  html('levels', rows([['Entry price', '–'], ['Take profit', '–'], ['Stop-loss', '–'], ['Risk to reward', '–'], ['Expected movement', '–'], ['Confidence', '–'], ['Estimated duration', '–']]));
  set('planNote', live ? 'Levels appear here when a BUY or SELL signal fires.' : 'Paused while there is no live data.');
}

function renderIndicators(live) {
  const i = S.preview || S.engine.last.ind, d = decide(i, S.model), th = S.model.threshold;
  const at = x => 50 + 50 * Math.max(-1, Math.min(1, x / (th * 2)));
  $('needle').style.left = `${live ? at(d.score) : 50}%`; $('tl').style.left = `${at(-th)}%`; $('tr').style.left = `${at(th)}%`;
  const val = [null, null, i.rsi.toFixed(0), i.macdHist.toFixed(S.dp), null, null, null, null, `${(i.flow * 100).toFixed(0)}% buyers`, null, `${i.volX.toFixed(1)}× normal`];
  html('inds', '<tr><th>Indicator</th><th>Reading</th><th>Pushes towards</th></tr>' + FEATURES.map((f, k) => {
    const share = d.parts[k] / th * 100, w = Math.abs(share) < 5 ? '<span class="dim">Neutral</span>' : `<span class="${cls(share)}">${share > 0 ? '▲ BUY' : '▼ SELL'} ${Math.abs(share).toFixed(0)}%</span>`;
    return `<tr><td>${f}</td><td>${live ? val[k] ?? i.x[k].toFixed(2) : '–'}</td><td>${live ? w : '–'}</td></tr>`;
  }).join(''));
}

const range = (a, b) => `${P(a)} to ${P(b)}`;
function renderMethods(live) {
  const e = S.engine, s = e.st, t = e.last.ind.t, v = e.recent(t), px = e.last.ind.close, dir = x => (x > 0 ? 'up' : 'down');
  const badge = x => (!live ? '<b class="dim">–</b>' : x ? `<b class="${cls(x.side)}">${x.side > 0 ? '▲ BUY' : '▼ SELL'}</b>` : '<b class="dim">■ No setup</b>');
  const ups = METHODS.filter(k => v[k]?.side > 0).length, dns = METHODS.filter(k => v[k]?.side < 0).length;
  const crt = !s.prev ? 'Waiting for a full 15-minute range' : `Last 15-min range ${range(s.prev.l, s.prev.h)}. ${s.cur.l < s.prev.l && s.cur.h > s.prev.h ? 'Both ends swept, no read.' : s.cur.l < s.prev.l ? `Low swept, ${px > s.prev.l ? 'back inside' : 'still below'}.` : s.cur.h > s.prev.h ? `High swept, ${px < s.prev.h ? 'back inside' : 'still above'}.` : 'Neither end swept yet.'}`;
  const near = s.zones.filter(z => z.side === s.trend).length;
  const smc = !s.event ? 'Waiting for a break of structure' : `Trend ${dir(s.trend)}, last ${s.event.type} at ${P(s.event.price)}. Price in ${s.range.pos < 0.5 ? 'discount' : 'premium'} (${(s.range.pos * 100).toFixed(0)}% of range). ${near} open zone${near === 1 ? '' : 's'} with the trend.`;
  const ict = `${s.kill ? `${s.kill} kill zone.` : 'Outside the kill zones.'} ${s.armed ? `Swept ${s.armed.name} and shifted ${dir(s.armed.side)}: waiting for a gap retest.` : s.sweep ? `Swept ${s.sweep.name}: waiting for a shift ${dir(s.sweep.side)}.` : 'No recent liquidity sweep.'}${s.pd ? ` Yesterday ${range(s.pd.lo, s.pd.hi)}.` : ''}`;
  const tile = (k, b, text) => `<button data-m="${k}" aria-pressed="${k === method}"><span>${NAMES[k]} ${b}</span><em>${live ? text : 'Paused until live data returns'}</em></button>`;
  html('methods', tile('all', badge(ups > 1 && !dns ? { side: 1 } : dns > 1 && !ups ? { side: -1 } : null), `${ups} say buy, ${dns} say sell. Needs 2 to agree and none against.`)
    + tile('ind', badge(v.ind), 'EMA, RSI, MACD, Bollinger, momentum, price action and volume.') + tile('crt', badge(v.crt), crt) + tile('smc', badge(v.smc), smc) + tile('ict', badge(v.ict), ict));
}

function renderPerformance() {
  const t = summarise(S.byTime, cost), h = summarise([...S.history].reverse(), cost), d = x => new Date(x).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const verdict = t.low > 0 ? ['good', 'Made money after costs in testing.', 'Past results may not continue.'] : t.high < 0 ? ['bad', `${{ all: 'The combined', ind: 'The indicator' }[method] ?? NAMES[method]} signals lost money after costs in testing.`, 'Use them for practice only, not real trades.'] : ['unsure', 'No proven edge.', 'Test results are too close to zero to call.'];
  $('verdict').dataset.v = verdict[0];
  html('verdict', `<b>${verdict[1]}</b> ${verdict[2]} On ${t.n.toLocaleString()} ${S.name} test signals (${NAMES[method]}), ${t.winPct.toFixed(0)}% won and the average result was ${pct(t.mean)} per trade.`);
  const cell = (s, f, c) => (s.n ? `<td class="${c ? c(s) : ''}">${f(s)}</td>` : '<td class="dim">–</td>');
  const row = (n, f, c) => `<tr><td>${n}</td>${cell(h, f, c)}${cell(t, f, c)}</tr>`;
  html('stats', '<tr><th></th><th>Recent</th><th>Backtest</th></tr>' + row('Signals', s => s.n.toLocaleString()) + row('Direction right', s => `${s.rightPct.toFixed(0)}%`) + row('Won after costs', s => `${s.winPct.toFixed(0)}%`)
    + row('Average return', s => pct(s.mean), s => cls(s.mean)) + row('Total, equal stakes', s => `${(s.total / 100).toFixed(1)}%`, s => cls(s.total)) + row('Worst drawdown', s => `${(s.dd / 100).toFixed(1)}%`) + row('Profit factor', s => s.pf.toFixed(2)));
  set('perfNote', `Backtest: ${d(S.model.span.test)} to ${d(S.model.span.to)}, data no method was tuned on.`);
  html('byMethod', '<tr><th>Method</th><th>Signals</th><th>Won</th><th>Average</th></tr>' + Object.keys(NAMES).map(k => { const s = summarise(S.tests[k], cost); return `<tr><td>${NAMES[k]}</td><td>${s.n.toLocaleString()}</td><td>${s.winPct.toFixed(0)}%</td><td class="${cls(s.mean)}">${pct(s.mean)}</td></tr>`; }).join(''));
  const seen = S.history.filter(x => x.live).length;
  set('histNote', `${seen} seen live on this device. The rest were rebuilt by running the same rules on exchange candles, covering about the last two days. History is kept in this browser.`);
  html('log', '<tr><th>Time</th><th>Signal</th><th>Entry</th><th>Stop-loss</th><th>Take profit</th><th>Risk to reward</th><th>Closed at</th><th>Closed by</th><th>After costs</th><th>Result</th><th>Source</th></tr>' + (S.history.slice(0, 200).map(x => {
    const net = x.gross - cost;
    return `<tr><td>${new Date(x.t).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</td><td class="${cls(x.side)}">${x.side > 0 ? '▲ BUY' : '▼ SELL'}</td><td>${P(x.entry)}</td><td>${P(x.stop)}</td><td>${P(x.target)}</td><td>${ratioText(ratio(x.entry, x.stop, x.target, 0).gross)}</td><td>${P(x.exit)}</td><td>${CLOSED[x.why]}</td><td class="${cls(net)}">${pct(net)}</td><td class="${cls(net)}">${net > 0 ? 'Profit' : 'Loss'}</td><td class="dim">${x.live ? 'Live' : 'Rebuilt'}</td></tr>`;
  }).join('') || '<tr><td colspan="11" class="dim">No signals yet</td></tr>'));
}

// ---------- engine wiring ----------
function addTrades(list) {
  const key = `hist:${S.symbol}:${S.version}:${method}`, map = new Map(store.get(key, []).map(x => [x.t, x]));
  const newest = Math.max(0, ...map.keys()); // recorded results are final: a rebuild may only add later ones
  for (const x of list) if (x.t > newest) map.set(x.t, x);
  S.history = [...map.values()].sort((a, b) => b.t - a.t).slice(0, 3000);
  store.set(key, S.history);
}
function step(b) {
  const r = S.engine.onBar(b), i = S.engine.last.ind;
  if (i.ready) for (const k in lines) S.series[k].push({ time: ct(b.t), value: i[k] });
  return r;
}
function onHistory(bars, forming) {
  S.bars = bars; S.engine = new Engine(S.model, method); S.series = { ema9: [], ema21: [], bbUp: [], bbLow: [] }; S.firstT = bars[0].t; S.forming = forming;
  const closed = [];
  for (const b of bars) { const { exit } = step(b); if (exit) closed.push({ ...exit, live: S.liveEntries.has(exit.t) }); }
  addTrades(closed);
  paintChart();
  if (!S.drawn) { S.drawn = true; chart.timeScale().setVisibleLogicalRange({ from: bars.length - 90, to: bars.length + 18 }); }
  S.preview = forming && S.engine.ind.peek(forming);
  renderPerformance(); redraw();
}
function onClosed(b) {
  S.bars.push(b); if (S.bars.length > 4000) S.bars.shift();
  const r = step(b), i = S.engine.last.ind;
  candles.update(cbar(b));
  if (i.ready) for (const k in lines) lines[k].update({ time: ct(b.t), value: i[k] + shift.off });
  S.forming = null; S.preview = null; drawZones();
  if (r.exit) { addTrades([{ ...r.exit, live: S.liveEntries.has(r.exit.t) }]); markers(); renderPerformance(); }
  if (r.signal && S.status.state === 'live') { S.liveEntries.add(b.t + MIN); beep(r.signal.side); }
  redraw();
}
function beep(side, always) {
  if (!(sound || always) || !audio) return;
  [0, 0.18].forEach((d, i) => { const o = audio.createOscillator(), g = audio.createGain(); o.frequency.value = side > 0 ? [520, 780][i] : [520, 350][i]; g.gain.value = 0.15; o.connect(g).connect(audio.destination); o.start(audio.currentTime + d); o.stop(audio.currentTime + d + 0.15); });
}

function useMethod(k) {
  method = k; store.set('method', k); S.liveEntries.clear(); setTests();
  if (S.bars) onHistory(S.bars, S.forming); // same candles, new rules
  render();
}
function setTests() { S.byTime = S.tests[method]; S.test = [...S.byTime].sort((a, b) => a.score - b.score); }

async function select(symbol) {
  S?.feed?.stop();
  const [, name, dp] = INSTRUMENTS.find(x => x[0] === symbol);
  const me = (S = { symbol, name, dp, status: { state: 'connecting', text: 'Connecting' }, history: [], liveEntries: new Set(), book: null });
  store.set('symbol', symbol); shift.apply(true);
  document.querySelectorAll('nav button').forEach(b => b.setAttribute('aria-pressed', b.dataset.s === symbol));
  candles.setData([]); candles.setMarkers([]); candles.applyOptions({ priceFormat: { type: 'price', precision: dp, minMove: 10 ** -dp } });
  for (const k in lines) lines[k].setData([]);
  // never leave the last instrument's numbers under the new name
  html('verdict', 'Loading test results'); $('verdict').dataset.v = '';
  zonesView.zones = [];
  for (const id of ['inds', 'stats', 'log', 'byMethod', 'methods']) html(id, '');
  set('perfNote', ''); set('histNote', ''); $('needle').style.left = '50%';
  render();
  try {
    const [m, others] = await Promise.all([`models/${symbol}.json`, `models/${symbol}.methods.json`].map(async u => { const r = await fetch(u); if (!r.ok) throw 0; return r.json(); }));
    if (S !== me) return;
    S.model = m; S.version = `${m.span.to}:${m.threshold.toFixed(6)}`;
    S.tests = { ind: m.trades.map(([t, side, score, gross, bars]) => ({ t, side, score, gross, bars })) };
    for (const k in others) S.tests[k] = others[k].map(([t, side, gross, bars]) => ({ t, side, score: 0, gross, bars }));
    setTests();
  } catch { if (S === me) { S.error = 'Could not load the strategy. Refresh the page.'; redraw(); } return; }
  pickCost(store.get(`cost:${symbol}`, S.model.cost));
  const mine = fn => (...a) => { if (S === me) fn(...a); };
  me.feed = new Feed(symbol, { history: mine(onHistory), closed: mine(onClosed),
    forming: mine(b => { S.forming = b; S.preview = S.engine.ind.peek(b); candles.update(cbar(b)); redraw(); }),
    book: mine(b => { S.book = b; shift.tick(b); checkAlerts(b); redraw(); }), status: mine(s => { S.status = s; redraw(); }) });
}

function pickCost(bp, custom = !COSTS.some(c => c[0] === bp)) {
  cost = bp; store.set(`cost:${S.symbol}`, bp);
  $('cost').value = custom ? 'custom' : String(bp); $('customWrap').hidden = !custom; $('custom').value = bp / 100;
  if (S.test) { renderPerformance(); redraw(); }
}

$('cost').innerHTML = COSTS.map(([v, n]) => `<option value="${v}">${n}</option>`).join('') + '<option value="custom">Custom</option>';
$('cost').onchange = e => S.test && (e.target.value === 'custom' ? pickCost(cost, true) : pickCost(+e.target.value));
$('custom').onchange = e => { const x = parseFloat(e.target.value); if (S.test && x >= 0 && x <= 5) pickCost(x * 100, true); };
$('sound').onclick = e => { sound = !sound; audio ??= new AudioContext(); audio.resume(); e.target.textContent = sound ? 'Sound on' : 'Sound off'; e.target.setAttribute('aria-pressed', sound); if (sound) beep(1); };
$('methods').onclick = e => { const k = e.target.closest('button')?.dataset.m; if (k && k !== method) useMethod(k); };
$('tabs').innerHTML = INSTRUMENTS.map(([s, n]) => `<button data-s="${s}">${n}</button>`).join('');
$('tabs').onclick = e => e.target.dataset.s && e.target.dataset.s !== S.symbol && select(e.target.dataset.s);
const saved = store.get('symbol');
select(INSTRUMENTS.some(x => x[0] === saved) ? saved : 'XAUUSDT');
