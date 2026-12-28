import { Engine, FEATURES, HOLD_BARS, MIN, decide, levels, summarise } from './engine.js';
import { Feed } from './feed.js';

const $ = id => document.getElementById(id);
const INSTRUMENTS = [['XAUUSDT', 'Gold', 2], ['XAGUSDT', 'Silver', 3], ['BTCUSDT', 'Bitcoin', 1], ['ETHUSDT', 'Ethereum', 2], ['SOLUSDT', 'Solana', 2], ['XRPUSDT', 'XRP', 4]];
const COSTS = [[1.5, 'Gold broker: 0.015% ($0.30 spread + commission)'], [4.5, 'Exchange maker orders: 0.045%'], [10.5, 'Exchange taker orders: 0.105%']];
const store = { get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } } };
const pct = bp => `${bp >= 0 ? '+' : ''}${(bp / 100).toFixed(3)}%`;
const clock = t => new Date(t).toLocaleTimeString([], { hour12: false });
const cls = x => (x > 0 ? 'buy' : x < 0 ? 'sell' : 'dim');

let S = null, sound = false, audio = null, cost = 0;

// ---------- chart ----------
const LC = window.LightweightCharts;
const chart = LC.createChart($('chart'), { autoSize: true, layout: { background: { color: 'transparent' }, textColor: '#95a1af' }, grid: { vertLines: { color: '#1d252e' }, horzLines: { color: '#1d252e' } }, timeScale: { timeVisible: true, borderColor: '#28313c', rightOffset: 6 }, rightPriceScale: { borderColor: '#28313c' } });
const candles = chart.addCandlestickSeries({ upColor: '#2ebd85', downColor: '#f6535d', borderVisible: false, wickUpColor: '#2ebd85', wickDownColor: '#f6535d' });
const line = color => chart.addLineSeries({ color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
const lines = { ema9: line('#e8b84a'), ema21: line('#5aa9f8'), bbUp: line('#56616e'), bbLow: line('#56616e') };
let priceLines = [], lineKey = '';
const ct = t => (t - new Date(t).getTimezoneOffset() * MIN) / 1000; // the chart draws UTC, so shift to local time
const cbar = b => ({ time: ct(b.t), open: b.o, high: b.h, low: b.l, close: b.c });

function drawLevels(v) {
  const key = v ? [v.entry, v.stop, v.target].join() : '';
  if (key === lineKey) return;
  lineKey = key;
  priceLines.forEach(l => candles.removePriceLine(l));
  priceLines = v ? [[v.entry, '#e8edf3', 'Entry'], [v.target, '#2ebd85', 'Exit'], [v.stop, '#f6535d', 'Stop']].map(([price, color, title]) => candles.createPriceLine({ price, color, title, lineWidth: 1, lineStyle: 2 })) : [];
}
function markers() {
  candles.setMarkers(S.history.filter(h => h.t >= S.firstT).sort((a, b) => a.t - b.t).map(h => ({ time: ct(h.t), position: h.side > 0 ? 'belowBar' : 'aboveBar', color: h.side > 0 ? '#2ebd85' : '#f6535d', shape: h.side > 0 ? 'arrowUp' : 'arrowDown' })));
}

// ---------- the current trade, derived from the same engine the backtest used ----------
function active() {
  const { engine: e, forming: f } = S, p = e.pos || e.pending;
  if (!p) return null;
  const entryT = p.entryT ?? p.t + MIN;
  const lv = e.pos ? p : levels(p.side, f && f.t === entryT ? f.o : e.last.ind.close, p.atr, S.model);
  const v = { side: p.side, score: Math.abs(p.score), atr: p.atr, entryT, endT: entryT + HOLD_BARS * MIN, entry: lv.entry, stop: lv.stop, target: lv.target, done: null };
  if (f && f.t >= entryT) {
    if (v.side > 0 ? f.l <= v.stop : f.h >= v.stop) v.done = 'Stop-loss hit';
    else if (v.side > 0 ? f.h >= v.target : f.l <= v.target) v.done = 'Exit price hit';
  }
  return v;
}

/** Measured, never invented: how the 300 closest-strength signals did in the unseen test period. */
function similar(strength) {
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
  set('pname', `${S.name} (${S.symbol})`);
  set('price', S.book ? fmt((S.book.bid + S.book.ask) / 2) : '–');
  set('spread', !S.book ? '' : st.state === 'live' ? `Bid ${fmt(S.book.bid)}  Ask ${fmt(S.book.ask)}` : `Not live. Last seen ${clock(S.book.t)}`);

  let side = 'wait', word = 'NO SIGNAL', icon = '…', reason = S.error || (st.state === 'connecting' ? 'Connecting to the exchange' : 'Signals are paused until live data returns'), v = null;
  let timer = '–', label = '';
  if (live) {
    const now = S.feed.now(); v = active();
    if (v && !v.done && now < v.endT) {
      side = v.side > 0 ? 'buy' : 'sell'; word = side.toUpperCase(); icon = v.side > 0 ? '▲' : '▼';
      const age = Math.max(0, Math.round((now - v.entryT) / 1000));
      reason = age > 45 ? `Given ${Math.floor(age / 60)}m ${age % 60}s ago. Too late to enter.` : `Fresh signal, ${age}s old`;
      const left = Math.max(0, Math.ceil((v.endT - now) / 1000));
      timer = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`; label = 'until time exit';
    } else {
      side = 'hold'; word = 'HOLD'; icon = '■';
      const d = S.engine.last.d;
      reason = v?.done ? `${v.done}. Waiting for the next setup.` : d.blocked || 'No clear opportunity right now';
      v = null;
      const left = Math.max(0, Math.ceil((MIN - (now % MIN)) / 1000));
      timer = `0:${String(left).padStart(2, '0')}`; label = 'to next check';
    }
  }
  $('hero').dataset.side = side; set('word', word); set('icon', icon); set('reason', reason); set('timer', timer); set('timerLabel', label);
  document.title = `${side === 'buy' ? '🟢 BUY' : side === 'sell' ? '🔴 SELL' : side === 'hold' ? '🟡 HOLD' : '⚪ No signal'} ${S.name}`;
  drawLevels(v);
  if (!S.model || !S.engine) return blankPlan(live);

  if (v) {
    const m = similar(v.score), d = (a, b) => `${a > b ? '+' : '−'}${fmt(Math.abs(a - b))} from entry`;
    set('planTitle', `Trade plan: ${word}`);
    html('levels', rows([
      ['Entry price', fmt(v.entry), 'Open of the candle after the signal'],
      ['Exit price', fmt(v.target), d(v.target, v.entry)],
      ['Stop-loss', fmt(v.stop), d(v.stop, v.entry)],
      ['Expected movement', `${pct(m.gross)} before costs`, `<span class="${cls(m.mean)}">${pct(m.mean)} after costs</span>`],
      ['Confidence', `${m.winPct.toFixed(0)}%`, `won after costs, ${m.n} similar past signals`],
      ['Estimated duration', `${m.mins.toFixed(1)} min`, `closes at ${HOLD_BARS} min at the latest`]]));
    set('planNote', S.model.metals ? 'Prices are for the Binance contract. On another broker, use the distances from entry, not the exact prices.' : 'Decision support only. No order is placed.');
  } else {
    blankPlan(live);
  }
  renderIndicators(live);
}

function blankPlan(live) {
  set('planTitle', 'Trade plan');
  html('levels', rows([['Entry price', '–'], ['Exit price', '–'], ['Stop-loss', '–'], ['Expected movement', '–'], ['Confidence', '–'], ['Estimated duration', '–']]));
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

function renderPerformance() {
  const t = summarise(S.byTime, cost), h = summarise([...S.history].reverse(), cost), d = x => new Date(x).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const verdict = t.low > 0 ? ['good', 'Made money after costs in testing.', 'Past results may not continue.'] : t.high < 0 ? ['bad', 'These signals lost money after costs in testing.', 'Use them for practice only, not real trades.'] : ['unsure', 'No proven edge.', 'Test results are too close to zero to call.'];
  $('verdict').dataset.v = verdict[0];
  html('verdict', `<b>${verdict[1]}</b> ${verdict[2]} On ${t.n.toLocaleString()} unseen ${S.name} signals, ${t.winPct.toFixed(0)}% won and the average result was ${pct(t.mean)} per trade.`);
  const cell = (s, f, c) => (s.n ? `<td class="${c ? c(s) : ''}">${f(s)}</td>` : '<td class="dim">–</td>');
  const row = (n, f, c) => `<tr><td>${n}</td>${cell(h, f, c)}${cell(t, f, c)}</tr>`;
  html('stats', '<tr><th></th><th>Recent</th><th>Backtest</th></tr>' + row('Signals', s => s.n.toLocaleString()) + row('Direction right', s => `${s.rightPct.toFixed(0)}%`) + row('Won after costs', s => `${s.winPct.toFixed(0)}%`)
    + row('Average return', s => pct(s.mean), s => cls(s.mean)) + row('Total, equal stakes', s => `${(s.total / 100).toFixed(1)}%`, s => cls(s.total)) + row('Worst drawdown', s => `${(s.dd / 100).toFixed(1)}%`) + row('Profit factor', s => s.pf.toFixed(2)));
  set('perfNote', `Backtest: ${d(S.model.span.test)} to ${d(S.model.span.to)}, data the strategy never saw while it was being built.`);
  const seen = S.history.filter(x => x.live).length;
  set('histNote', `${seen} seen live on this device. The rest were rebuilt by running the same rules on exchange candles, so nothing is missing from the last day. History is kept in this browser.`);
  html('log', '<tr><th>Time</th><th>Signal</th><th>Entry</th><th>Exit</th><th>Closed by</th><th>After costs</th><th>Result</th><th>Source</th></tr>' + (S.history.slice(0, 200).map(x => {
    const net = x.gross - cost;
    return `<tr><td>${new Date(x.t).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</td><td class="${cls(x.side)}">${x.side > 0 ? '▲ BUY' : '▼ SELL'}</td><td>${fmt(x.entry)}</td><td>${fmt(x.exit)}</td><td>${{ stop: 'Stop-loss', target: 'Exit price', time: '3 min limit', 'data gap': 'Data gap' }[x.why]}</td><td class="${cls(net)}">${pct(net)}</td><td class="${cls(net)}">${net > 0 ? 'Profit' : 'Loss'}</td><td class="dim">${x.live ? 'Live' : 'Rebuilt'}</td></tr>`;
  }).join('') || '<tr><td colspan="8" class="dim">No signals yet</td></tr>'));
}

// ---------- engine wiring ----------
function addTrades(list) {
  const key = `hist:${S.symbol}:${S.version}`, map = new Map(store.get(key, []).map(x => [x.t, x]));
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
  S.engine = new Engine(S.model); S.series = { ema9: [], ema21: [], bbUp: [], bbLow: [] }; S.firstT = bars[0].t; S.forming = forming;
  const closed = [];
  for (const b of bars) { const { exit } = step(b); if (exit) closed.push({ ...exit, live: S.liveEntries.has(exit.t) }); }
  addTrades(closed);
  candles.setData([...bars, ...(forming ? [forming] : [])].map(cbar));
  for (const k in lines) lines[k].setData(S.series[k]);
  if (!S.drawn) { S.drawn = true; chart.timeScale().setVisibleLogicalRange({ from: bars.length - 90, to: bars.length + 6 }); }
  S.preview = forming && S.engine.ind.peek(forming);
  markers(); renderPerformance(); redraw();
}
function onClosed(b) {
  const r = step(b), i = S.engine.last.ind;
  candles.update(cbar(b));
  if (i.ready) for (const k in lines) lines[k].update({ time: ct(b.t), value: i[k] });
  S.forming = null; S.preview = null;
  if (r.exit) { addTrades([{ ...r.exit, live: S.liveEntries.has(r.exit.t) }]); markers(); renderPerformance(); }
  if (r.signal && S.status.state === 'live') { S.liveEntries.add(b.t + MIN); beep(r.signal.side); }
  redraw();
}
function beep(side) {
  if (!sound || !audio) return;
  [0, 0.18].forEach((d, i) => { const o = audio.createOscillator(), g = audio.createGain(); o.frequency.value = side > 0 ? [520, 780][i] : [520, 350][i]; g.gain.value = 0.15; o.connect(g).connect(audio.destination); o.start(audio.currentTime + d); o.stop(audio.currentTime + d + 0.15); });
}

async function select(symbol) {
  S?.feed?.stop();
  const [, name, dp] = INSTRUMENTS.find(x => x[0] === symbol);
  const me = (S = { symbol, name, dp, status: { state: 'connecting', text: 'Connecting' }, history: [], liveEntries: new Set(), book: null });
  store.set('symbol', symbol);
  document.querySelectorAll('nav button').forEach(b => b.setAttribute('aria-pressed', b.dataset.s === symbol));
  candles.setData([]); candles.setMarkers([]); candles.applyOptions({ priceFormat: { type: 'price', precision: dp, minMove: 10 ** -dp } });
  for (const k in lines) lines[k].setData([]);
  // never leave the last instrument's numbers under the new name
  html('verdict', 'Loading test results'); $('verdict').dataset.v = '';
  for (const id of ['inds', 'stats', 'log']) html(id, '');
  set('perfNote', ''); set('histNote', ''); $('needle').style.left = '50%';
  render();
  try {
    const r = await fetch(`models/${symbol}.json`);
    if (!r.ok) throw 0;
    const m = await r.json();
    if (S !== me) return;
    S.model = m; S.version = `${m.span.to}:${m.threshold.toFixed(6)}`;
    S.test = m.trades.map(([t, side, score, gross, bars, why]) => ({ t, side, score, gross, bars, why }));
    S.byTime = S.test; S.test = [...S.test].sort((a, b) => a.score - b.score);
  } catch { if (S === me) { S.error = 'Could not load the strategy. Refresh the page.'; redraw(); } return; }
  pickCost(store.get(`cost:${symbol}`, S.model.cost));
  const mine = fn => (...a) => { if (S === me) fn(...a); };
  me.feed = new Feed(symbol, { history: mine(onHistory), closed: mine(onClosed),
    forming: mine(b => { S.forming = b; S.preview = S.engine.ind.peek(b); candles.update(cbar(b)); redraw(); }),
    book: mine(b => { S.book = b; redraw(); }), status: mine(s => { S.status = s; redraw(); }) });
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
$('tabs').innerHTML = INSTRUMENTS.map(([s, n]) => `<button data-s="${s}">${n}</button>`).join('');
$('tabs').onclick = e => e.target.dataset.s && e.target.dataset.s !== S.symbol && select(e.target.dataset.s);
const saved = store.get('symbol');
select(INSTRUMENTS.some(x => x[0] === saved) ? saved : 'XAUUSDT');
