import { Feed } from './feed.js';
import { PriceMap, VIEWS, shiftText } from './price.js';
import { H1, H4, M5, Market, RR, STRATEGIES, TFS, isOpen } from './market.js';
import { COSTS, LEAD, RISK, SESSIONS, Trader, inSession, leaders, netR, rank, slot, stats } from './trader.js';

const $ = id => document.getElementById(id), SYMBOL = 'XAUUSDT';
const store = { get(k, d) { try { return JSON.parse(localStorage.getItem(`g5:${k}`)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(`g5:${k}`, JSON.stringify(v)); } catch { /* private mode */ } } };
const pick = (k, ok, d) => { const v = store.get(k, d); return ok(v) ? v : d; };
const U = { tf: pick('tf', v => TFS[v], 'M15'), k: pick('k', v => STRATEGIES[v], 'hybrid'), session: pick('session', v => SESSIONS[v], 'all'), cost: pick('cost', v => COSTS.some(c => c[0] === v), RISK.cost), budget: pick('budget', v => v > 0, 10000), heat: store.get('heat', true) !== false, view: pick('view', v => VIEWS[v], 'spot'), period: 'test', which: 'one' };
const IDS = Object.keys(TFS).flatMap(tf => Object.keys(STRATEGIES).map(k => `${tf}:${k}`));
const id = () => `${U.tf}:${U.k}`, nameOf = x => { const [tf, k] = x.split(':'); return `${STRATEGIES[k]} on ${tf}`; };
const fmt = x => x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
let off = 0, known = false; // added to every contract price on screen
const P = p => fmt(p + off), map = new PriceMap(store.get('map', {}));
const signed = (x, d = 2, unit = '') => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(d)}${unit}`;
const cls = x => (x > 0 ? 'buy' : x < 0 ? 'sell' : 'dim');
const when = t => new Date(t).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
const hm = t => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const day = t => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const CLOSED = { stop: 'Stop-loss', target: 'Take profit', close: 'Daily close', gap: 'Data gap' };
function set(i, text) { const e = $(i); if (e.textContent !== text) e.textContent = text; }
function html(i, h) { const e = $(i); if (e._h !== h) { e._h = h; e.innerHTML = h; } }
const rows = list => list.map(([k, v, sub]) => `<div><dt>${k}</dt><dd>${v}${sub ? `<small>${sub}</small>` : ''}</dd></div>`).join('');

const S = { status: { state: 'connecting', text: 'Connecting' }, book: null, spot: null, m: null, bars: [], forming: null, B: null, error: '' };
const seen = new Set(store.get('seen', []));
let sound = false, audio = null;

// ---------- charts ----------
const LC = window.LightweightCharts, OFF = t => (t - new Date(t).getTimezoneOffset() * 60_000) / 1000; // the chart draws UTC, so shift to local time
const base = { autoSize: true, layout: { background: { color: 'transparent' }, textColor: '#95a1af' }, grid: { vertLines: { color: '#1d252e' }, horzLines: { color: '#1d252e' } }, rightPriceScale: { borderColor: '#28313c' } };
const chart = LC.createChart($('chart'), { ...base, timeScale: { timeVisible: true, borderColor: '#28313c', rightOffset: 22 } });
const candles = chart.addCandlestickSeries({ upColor: '#2ebd85', downColor: '#f6535d', borderVisible: false, wickUpColor: '#2ebd85', wickDownColor: '#f6535d' });
let priceLines = [], lineKey = '';
const overlay = { zones: [], pools: [], attached(p) { this.p = p; }, updateAllViews() {}, paneViews() { return [{ zOrder: () => 'bottom', renderer: () => ({ draw: g => g.useBitmapCoordinateSpace(({ context: c, bitmapSize: z, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
  const X = t => (chart.timeScale().timeToCoordinate(OFF(t)) ?? 0) * hr, Y = p => { const y = candles.priceToCoordinate(p + off); return y === null ? null : y * vr; };
  for (const q of this.zones) { const y1 = Y(q.hi), y2 = Y(q.lo); if (y1 === null || y2 === null) continue; const x = X(q.t); c.fillStyle = q.side > 0 ? '#2ebd8530' : '#f6535d30'; c.fillRect(x, y1, z.width - x, Math.max(1, y2 - y1)); }
  if (!U.heat) return;
  let last = -Infinity; c.font = `${11 * vr}px system-ui`; c.textAlign = 'right';
  for (const q of [...this.pools].sort((a, b) => b.p - a.p)) {
    const y = Y(q.p), h = 9 * vr; if (y === null || y < 0 || y > z.height) continue;
    c.fillStyle = `rgba(232,184,74,${0.1 + 0.11 * Math.min(5, q.w)})`; const x = X(q.t); c.fillRect(x, q.side > 0 ? y - h : y, z.width - x, h);
    if (y - last > 13 * vr) { c.fillStyle = '#e8edf3'; c.fillText(q.name, z.width - 6 * hr, q.side > 0 ? y - 1 * vr : y + h - 0.5 * vr); last = y; }
  }
}) }) }]; } };
candles.attachPrimitive(overlay);
const curveChart = LC.createChart($('curve'), { ...base, timeScale: { borderColor: '#28313c' }, localization: { priceFormatter: x => `${x.toFixed(0)}%` } }), curves = {};
curveChart.subscribeCrosshairMove(p => drawCurveLegend(p));

/** Candles for the chosen timeframe, made from the 5-minute ones the engine uses. */
const slotOf = t => Math.floor(t / TFS[U.tf]) * TFS[U.tf];
function grouped() {
  const out = [];
  for (const b of S.bars.slice(U.tf === 'M5' ? -900 : -2700)) { if (!isOpen(b.t)) continue; const t = slotOf(b.t), x = out.at(-1); if (x?.t === t) { x.h = Math.max(x.h, b.h); x.l = Math.min(x.l, b.l); x.c = b.c; } else out.push({ t, o: b.o, h: b.h, l: b.l, c: b.c }); }
  return out;
}
const cbar = b => ({ time: OFF(b.t), open: b.o + off, high: b.h + off, low: b.l + off, close: b.c + off });
function lastCandle() {
  const f = S.forming; if (!f || !isOpen(f.t)) return null;
  const t = slotOf(f.t), part = S.bars.slice(-3).filter(b => b.t >= t && b.t < f.t), all = [...part, f];
  return { t, o: all[0].o, h: Math.max(...all.map(b => b.h)), l: Math.min(...all.map(b => b.l)), c: f.c };
}
function drawChart(fit) {
  if (!S.m) return;
  const g = grouped(), f = lastCandle(); if (f && g.at(-1)?.t === f.t) g.pop(); if (f) g.push(f);
  S.firstT = g[0]?.t ?? 0; candles.setData(g.map(cbar)); set('chartTitle', `${U.tf} chart`);
  if (fit) chart.timeScale().setVisibleLogicalRange({ from: g.length - 110, to: g.length + 22 });
  drawOverlay(); markers();
}
function drawOverlay() {
  const px = S.bars.at(-1).c, near = (a, b) => Math.abs((a.hi + a.lo) / 2 - px) - Math.abs((b.hi + b.lo) / 2 - px);
  overlay.zones = [...S.m.t[TFS[U.tf]].zones].sort(near).slice(0, 5).concat([...S.m.t[H1].zones].filter(z => z.kind === 'Order block').sort(near).slice(0, 3));
  overlay.pools = S.m.pools.open; overlay.p?.requestUpdate();
}
function markers() {
  const a = active(), f = lastCandle(), list = trades().filter(x => x.t >= S.firstT).map(x => ({ t: x.t, side: x.side }));
  if (a && (f?.t ?? 0) >= slotOf(a.entryT)) list.push({ t: a.entryT, side: a.side, text: `${a.side > 0 ? 'BUY' : 'SELL'} ${P(a.entry)}` });
  candles.setMarkers(list.sort((x, y) => x.t - y.t).map(h => ({ time: OFF(slotOf(h.t)), position: h.side > 0 ? 'belowBar' : 'aboveBar', color: h.side > 0 ? '#2ebd85' : '#f6535d', shape: h.side > 0 ? 'arrowUp' : 'arrowDown', text: h.text })));
}
function drawLevels(v) {
  const key = v ? [off, v.entry, v.stop, v.target, v.side].join() : ''; if (key === lineKey) return;
  lineKey = key; priceLines.forEach(l => candles.removePriceLine(l));
  priceLines = v ? [[v.entry, '#e8edf3', v.side > 0 ? 'BUY here' : 'SELL here'], [v.target, '#2ebd85', 'Take profit'], [v.stop, '#f6535d', 'Stop-loss']].map(([price, color, title]) => candles.createPriceLine({ price: price + off, color, title, lineWidth: 1, lineStyle: 2 })) : [];
  if (S.m) markers();
}

// ---------- engine wiring: the same Market and Trader files the backtest runs ----------
const trader = () => S.T?.[U.session === 'all' ? 'all' : 'own'][id()];
const trades = (x = id()) => S.done?.[U.session === 'all' ? 'all' : 'own'][x] ?? [];
const sessionsNow = () => (U.session === 'all' ? [['all', 'all']] : [['all', 'all'], ['own', U.session]]);
function rebuild() {
  S.m = new Market(); S.T = { all: {}, own: {} }; S.done = { all: {}, own: {} };
  for (const [box, s] of sessionsNow()) for (const x of IDS) { S.T[box][x] = new Trader({ session: s }); S.done[box][x] = []; }
  for (const b of S.bars) step(b);
}
function step(b) {
  if (!isOpen(b.t)) return null; // the contract trades all weekend, gold does not
  const sig = S.m.push(b), fired = [];
  for (const [box] of sessionsNow()) for (const x of IDS) { const [tf, k] = x.split(':'), r = S.T[box][x].onBar(b, sig[tf]?.[k]); if (r.exit) S.done[box][x].push(r.exit); if (r.signal) fired.push([box, x, r.signal]); }
  return fired;
}
function onHistory(bars, forming) { S.bars = bars.slice(); S.forming = forming; rebuild(); drawChart(true); renderAll(); }
function onClosed(b) {
  S.bars.push(b); S.forming = null;
  const fired = step(b);
  if (fired && S.status.state === 'live') for (const [box, x, s] of fired) {
    seen.add(`${x}|${s.t}`);
    if (x === id() && box === (U.session === 'all' ? 'all' : 'own')) { beep(s.side); notify(s); }
  }
  store.set('seen', [...seen].slice(-1500));
  drawChart(); renderAll();
}
function notify(s) { try { if (sound && Notification.permission === 'granted') new Notification(`${s.side > 0 ? 'BUY' : 'SELL'} gold: ${nameOf(id())}`); } catch { /* not available on this device */ } }
function beep(side) {
  if (!sound || !audio) return;
  [0, 0.18].forEach((d, i) => { const o = audio.createOscillator(), g = audio.createGain(); o.frequency.value = side > 0 ? [520, 780][i] : [520, 350][i]; g.gain.value = 0.15; o.connect(g).connect(audio.destination); o.start(audio.currentTime + d); o.stop(audio.currentTime + d + 0.15); });
}

/** The open trade for the chosen strategy, or null. */
function active() {
  const e = trader(), p = e && (e.pos || e.pending); if (!p) return null;
  const f = S.forming, entryT = p.entryT ?? p.t, entry = p.entry ?? (f?.t === p.t ? f.o : p.ref), target = p.target ?? entry + p.side * RR * (entry - p.stop) * p.side;
  const v = { side: p.side, entry, stop: p.stop, target, entryT, why: p.why, score: p.score, done: '' };
  if (f && f.t >= entryT) { if (v.side > 0 ? f.l <= v.stop : f.h >= v.stop) v.done = 'Stop-loss hit'; else if (v.side > 0 ? f.h >= v.target : f.l <= v.target) v.done = 'Take profit hit'; }
  return v;
}

// ---------- fast rendering, several times a second ----------
let dirty = false;
const redraw = () => { if (!dirty) { dirty = true; requestAnimationFrame(() => { dirty = false; render(); }); } };
setInterval(() => { if (document.hidden) render(); else redraw(); }, 500); // hidden tabs pause animation frames; the title must stay truthful
const dur = ms => { const m = Math.max(0, Math.floor(ms / 60_000)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${m % 60}m`; };
function render() {
  const st = S.status, live = st.state === 'live' && S.m, now = S.feed.now();
  $('conn').dataset.state = st.state;
  html('conn', `<i></i><span>${st.text}${st.state === 'live' ? ` <small>${Math.max(0, Math.round(st.lag))} ms</small>` : ''}</span>`);
  $('hero').classList.toggle('stale', !!S.book && st.state !== 'live');
  const px = S.book && (S.book.bid + S.book.ask) / 2, own = U.view === 'contract' || !known;
  set('priceName', own ? 'Binance contract (XAUUSDT)' : U.view === 'mt5' ? 'Gold, matched to your MT5' : 'Spot gold (XAUUSD)');
  set('price', px ? P(px) : '–');
  set('spread', !S.book ? '' : st.state !== 'live' ? `Not live. Last seen ${hm(S.book.t)}` : own ? `Bid ${fmt(S.book.bid)}  Ask ${fmt(S.book.ask)}` : `Binance ${fmt(px)}, shifted ${signed(off)}`);
  set('spot', U.view === 'mt5' && !known ? 'Enter your MT5 price below to match' : U.view === 'spot' && !known ? 'Waiting for the spot price' : U.view === 'mt5' ? `Matched ${when(map.at)}` : '');
  let side = 'wait', word = 'NO SIGNAL', icon = '…', reason = S.error || (st.state === 'connecting' ? 'Loading market data' : 'Signals are paused until live data returns'), timer = '–', label = '', v = null;
  if (live) {
    v = active();
    if (v && !v.done) {
      side = v.side > 0 ? 'buy' : 'sell'; word = side.toUpperCase(); icon = v.side > 0 ? '▲' : '▼';
      const age = now - v.entryT, fresh = age < (U.tf === 'M5' ? 2 : 5) * 60_000;
      reason = `${v.why}. ${fresh ? 'New signal.' : `Given ${dur(age)} ago, so don't chase it.`}`;
      timer = dur(age); label = 'since entry';
    } else {
      side = 'hold'; word = 'HOLD'; icon = '■';
      const w = S.m.view[U.tf]?.[U.k], n = w?.checks.filter(c => c.ok).length, block = trader().refuse(now);
      reason = !isOpen(now) ? 'The gold market is closed' : v ? `${v.done}. Waiting for the next setup.` : !S.m.ready ? 'Not enough history yet' : w?.fired && trader().note ? `Setup complete, but blocked: ${trader().note.toLowerCase()}` : block ? `${block}. No new trades for now.` : `${n} of ${w?.checks.length} conditions met for a ${w?.side > 0 ? 'BUY' : 'SELL'}`;
      v = null; const left = TFS[U.tf] - (now % TFS[U.tf]); timer = `${Math.floor(left / 60_000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}`; label = `to ${U.tf} candle close`;
    }
  }
  $('hero').dataset.side = side; set('word', word); set('icon', icon); set('reason', reason); set('timer', timer); set('timerLabel', label);
  document.title = `${{ buy: '🟢 BUY', sell: '🔴 SELL', hold: '🟡 HOLD' }[side] ?? '⚪ No signal'} Gold ${U.tf}`;
  drawLevels(v); renderTicket(v, live);
  if (S.B && S.m && (S.slot !== slot(now))) renderBest();
}
const lotsFor = (entry, stop) => { const oz = (U.budget * RISK.riskPct) / 100 / (Math.abs(entry - stop) + (entry * U.cost) / 1e4); return { oz, lots: oz / 100 }; };
function renderTicket(v, live) {
  if (!live || !S.book) return html('ticket', '');
  if (!v) {
    const h = trades().at(-1); if (!h) return html('ticket', '');
    const r = netR(h, U.cost);
    return html('ticket', `<p>Last signal: <b class="${cls(h.side)}">${h.side > 0 ? 'BUY' : 'SELL'}</b> at ${P(h.entry)} on ${when(h.t)}, closed at ${P(h.exit)} (${CLOSED[h.why].toLowerCase()}). Result after costs: <span class="${cls(r)}">${signed(r, 2)}× the risk</span></p>`);
  }
  const risk = Math.abs(v.entry - v.stop), reward = Math.abs(v.target - v.entry), fee = (v.entry * U.cost) / 1e4, move = v.side * ((v.side > 0 ? S.book.bid : S.book.ask) - v.entry), z = lotsFor(v.entry, v.stop);
  const item = (l, b, s, c = '') => `<li><span>${l}</span><b class="${c}">${b}</b><span>${s}</span></li>`;
  html('ticket', `<ul>${item(v.side > 0 ? 'BUY at' : 'SELL at', P(v.entry), `Entry`, cls(v.side))}${item('Stop-loss', P(v.stop), `Risk ${fmt(risk)}`, 'sell')}${item('Take profit', P(v.target), `Reward ${fmt(reward)}`, 'buy')}${item('Risk to reward', `1 : ${(reward / risk).toFixed(1)}`, `After costs: 1 : ${Math.max(0, (reward - fee) / (risk + fee)).toFixed(1)}`)}${item('Right now', signed(move), `${signed(move / risk, 1)}× the risk, before costs`, cls(move))}</ul>
  <p>${nameOf(id())}. Signal at ${when(v.entryT)}. Confirmation score ${v.score} of 100. Risking ${RISK.riskPct}% of your account means ${z.oz.toFixed(2)} oz (${z.lots.toFixed(3)} lots). Closes by 17:00 New York at the latest.</p>`);
}

// ---------- slow rendering, on each closed candle or a setting change ----------
function renderAll() { renderBest(); renderSlow(); renderHistory(); redraw(); }
function renderSlow() {
  for (const [box, val] of [['tf', U.tf], ['period', U.period], ['which', U.which]]) for (const b of $(box).children) b.setAttribute('aria-pressed', b.dataset.v === val);
  if (S.B) renderBacktest();
  if (!S.m?.view[U.tf]) { html('methods', Object.entries(STRATEGIES).map(([k, n]) => tile(k, n, '<b class="dim">–</b>', 'Loading candles')).join('')); return; }
  const V = S.m.view[U.tf], w = V[U.k], up = w.side > 0;
  html('methods', Object.entries(STRATEGIES).map(([k, n]) => {
    const e = S.T[U.session === 'all' ? 'all' : 'own'][`${U.tf}:${k}`], p = e.pos || e.pending, q = V[k], met = q.checks.filter(c => c.ok).length;
    return tile(k, n, p ? `<b class="${cls(p.side)}">${p.side > 0 ? '▲ BUY' : '▼ SELL'}</b>` : '<b class="dim">■ HOLD</b>', p ? `Open since ${hm(p.entryT ?? p.t)}` : `${met} of ${q.checks.length} for a ${q.side > 0 ? 'BUY' : 'SELL'}`);
  }).join(''));
  set('checksTitle', `${up ? 'BUY' : 'SELL'} checklist: ${STRATEGIES[U.k]}`);
  const held = trader().pos || trader().pending, fired = held?.checks ? held : null, block = trader().refuse(S.bars.at(-1).t + M5);
  const list = fired ? [...fired.checks, { name: 'Risk limits passed', ok: true }] : [...w.checks, { name: 'Risk limits passed', ok: !block, text: block }];
  if (fired) set('checksTitle', `${fired.side > 0 ? 'BUY' : 'SELL'} checklist: ${STRATEGIES[U.k]}`);
  set('checksNote', fired ? `As it was when the open signal fired, ${hm(fired.entryT ?? fired.t)}.` : `Read at the ${U.tf} close, ${hm(w.t + TFS[U.tf])}. A signal needs every line ticked.`);
  html('checkList', list.map(c => `<li class="${c.ok ? 'ok' : 'no'}"><b class="${c.ok ? 'buy' : 'dim'}" aria-label="${c.ok ? 'met' : 'not met'}">${c.ok ? '✓' : '✗'}</b><span>${c.name}</span>${c.text ? `<small>${shiftText(c.text, off, fmt)}</small>` : ''}</li>`).join(''));
  const dir = x => (x > 0 ? '<span class="buy">Bullish</span>' : x < 0 ? '<span class="sell">Bearish</span>' : 'Mixed'), T = S.m.t, tf = TFS[U.tf], q = S.m.setup[tf].s, sw = [q[1] && { ...q[1], side: 1 }, q[-1] && { ...q[-1], side: -1 }].filter(Boolean).sort((a, b) => b.t - a.t)[0], gaps = T[tf].zones.filter(z => z.kind === 'Fair value gap');
  const g = s => gaps.filter(z => z.side === s).length, t = S.feed.now(), inS = ['london', 'ny'].filter(s => inSession(t, s)).map(s => SESSIONS[s]);
  html('context', rows([['H4 trend', dir(T[H4].bias), 'Main direction'], ['H1 structure', dir(T[H1].trend), T[H1].event ? `Last ${T[H1].event.type} at ${P(T[H1].event.price)}` : ''], [`${U.tf} structure`, dir(T[tf].trend)], ['Liquidity sweep', sw ? sw.name[0].toUpperCase() + sw.name.slice(1) : 'None recent', sw ? `At ${hm(sw.t)}, points ${sw.side > 0 ? 'up' : 'down'}` : ''],
    ['Open fair value gaps', `${g(1)} up, ${g(-1)} down`], ['Session', inS.length ? inS.join(' and ') : 'Asian or between sessions']]));
  const e = trader();
  html('risk', rows([['Trades taken', `${e.taken} of ${RISK.maxDay}`], ['Lost today', `${e.lost.toFixed(2)}%`, `Limit ${RISK.lossPct}%`], ['Risk per trade', `${RISK.riskPct}%`, `$${((U.budget * RISK.riskPct) / 100).toFixed(2)} of $${U.budget.toLocaleString('en-US')}`], ['New trades', block ? '<span class="sell">Blocked</span>' : '<span class="buy">Allowed</span>', block]]));
  html('score', `<span class="big">${w.score.score}</span> of 100 for a ${up ? 'BUY' : 'SELL'}<div class="bar"><i style="width:${w.score.score}%"></i></div><table>${w.score.parts.map(p => `<tr><td>${p.name}</td><td class="${p.ok ? 'buy' : 'dim'}">${p.ok ? `✓ ${p.pts}` : `✗ 0 of ${p.pts}`}</td></tr>`).join('')}</table>`);
  const bands = S.B?.bands, hi = bands?.at(-1);
  set('scoreNote', `Fixed points for what agrees right now. It is not a chance of winning.${hi ? ` In the unseen years, signals scoring 80 or more won ${hi.win.toFixed(0)}% and averaged ${signed(hi.exp, 2)}× the risk after costs.` : ''}`);
  const px = S.bars.at(-1).c, open = S.m.pools.open, hiP = open.filter(p => p.side > 0).sort((a, b) => a.p - b.p).slice(0, 6).reverse(), loP = open.filter(p => p.side < 0).sort((a, b) => b.p - a.p).slice(0, 6), obs = T[H1].zones.filter(z => z.kind === 'Order block');
  const row = p => `<tr><td>${p.name}</td><td>${P(p.p)}</td><td><div class="bar" title="Strength ${p.w} of 6"><i style="width:${(100 * Math.min(6, p.w)) / 6}%"></i></div></td><td>${signed(p.p - px)}</td></tr>`;
  html('pools', `<tr><th>Possible target</th><th>Price</th><th>Estimated strength</th><th>Distance</th></tr>${hiP.map(row).join('')}<tr class="now"><td>Last close</td><td>${P(px)}</td><td></td><td></td></tr>${loP.map(row).join('')}${obs.map(z => `<tr><td class="${cls(z.side)}">H1 ${z.side > 0 ? 'bullish' : 'bearish'} order block</td><td colspan="2">${P(z.lo)} to ${P(z.hi)}</td><td>${signed((z.lo + z.hi) / 2 - px)}</td></tr>`).join('')}`);
}
const tile = (k, n, badge, text) => `<button data-k="${k}" aria-pressed="${k === U.k}"><span>${n}</span>${badge}<em>${text}</em></button>`;

const plain = s => `${s.win.toFixed(0)}% won, ${signed(s.net, 1)}% after costs, ${s.n} trades`;
function renderBest() {
  if (!S.B || !S.done) return html('best', '<h2>Best strategies right now</h2><p>Loading results</p>');
  const now = S.feed.now(); S.slot = slot(now);
  const top = leaders(S.done.all, now, U.cost).slice(0, 2), f = S.B.lead.test, L = longRank();
  const made = top[0]?.s.exp > 0;
  html('best', `<h2><span>Best over the last ${LEAD.days} days</span><small>Updated ${hm(S.slot)}, next at ${hm(S.slot + LEAD.every)}</small></h2>
    ${top.map((x, i) => `<button data-id="${x.id}"><span>${i ? 'Second' : 'Top pick'}</span><b>${nameOf(x.id)}</b><span class="${cls(x.s.net)}">${plain(x.s)}</span></button>`).join('') || '<p>Not enough recent trades to rank</p>'}
    <p>${!top.length || made ? '' : 'Even the top pick lost money recently. '}${L ? `Over eight years the steadiest was <b>${nameOf(L.id)}</b>. ` : ''}Following each new top pick through ${new Date(S.B.test).getUTCFullYear()} to ${new Date(S.B.to).getUTCFullYear()} would have ${f.net < 0 ? 'lost' : 'made'} ${Math.abs(f.net).toFixed(1)}%${f.net < 0 ? ', so use this for practice, not real money.' : '.'}</p>`);
}

// ---------- backtest dashboard ----------
const ci = () => COSTS.findIndex(c => c[0] === U.cost), res = (x, p) => S.B.R[x][U.session][ci()][p];
const ranked = (list, get = res) => rank(list.map(x => ({ id: x, s: get(x, 'all'), oos: get(x, 'test') })), 100);
const longRank = () => ranked(IDS, (x, p) => S.B.R[x].all[ci()][p])[0]; // the banner is always all hours, like the live ranking beside it
function renderBacktest() {
  const { from, test, to } = S.B, span = { test: `${day(test)} to ${day(to)}`, train: `${day(from)} to ${day(test - 864e5)}`, all: `${day(from)} to ${day(to)}` };
  const t = res(id(), 'test'), a = res(id(), 'train'), good = t.n && a.n && t.low > 0 && a.low > 0;
  $('verdict').dataset.v = good ? 'good' : t.exp > 0 || !(t.n >= 30) ? 'unsure' : 'bad';
  html('verdict', !(t.n >= 30) ? `<b>Too few trades to judge.</b> ${nameOf(id())} gave only ${t.n} trades in the unseen years, so its results say very little. Use it for practice, not real money.` : `<b>${good ? 'Made money after costs in both test periods.' : t.exp > 0 ? 'Not proven.' : `${nameOf(id())} lost money after costs in testing.`}</b> ${good ? 'Past results may not continue.' : t.exp > 0 ? `It gained in the unseen years${a.exp > 0 ? ', but that could still be luck.' : ' but lost in the training years, so this could be luck.'}` : 'Use it for practice, not real money.'} Unseen years: ${t.n.toLocaleString()} trades, ${t.win.toFixed(0)}% won, ${signed(t.net, 1)}% overall.`);
  const by = tf => IDS.filter(x => x.startsWith(`${tf}:`)), R = Object.fromEntries(Object.keys(TFS).map(tf => [tf, ranked(by(tf))])), any = IDS.some(x => res(x, 'test').low > 0 && res(x, 'train').low > 0);
  html('btBest', `${Object.keys(TFS).map(tf => (R[tf][0] ? `Best on ${tf}: <b>${STRATEGIES[R[tf][0].id.split(':')[1]]}</b>` : `${tf}: too few trades to rank`)).join('. ')}. ${any ? '' : 'None made a reliable profit after costs.'}`);
  set('btNote', `Real XAUUSD spot prices, ${span[U.period]}, ${SESSIONS[U.session].toLowerCase()}, costs ${(U.cost / 100).toFixed(3)}% per trade, ${RISK.riskPct}% risked each time. Rank adds up places for win rate, profit factor, average result and drawdown over all years, plus the average in the unseen years. Under 100 trades isn't ranked. "Average" is in multiples of the amount risked.`);
  const c = (s, f, k) => `<td class="${s.n && k ? cls(k(s)) : ''}">${s.n ? f(s) : '–'}</td>`;
  html('btTable', '<tr><th>Strategy</th><th>Rank</th><th>Trades</th><th>Won</th><th>Lost</th><th>Win rate</th><th>Profit factor</th><th>Actual risk to reward</th><th>Average</th><th>Net profit</th><th>Max drawdown</th><th>Losses in a row</th><th>Unseen average</th></tr>' + Object.keys(TFS).map(tf => {
    const place = Object.fromEntries(R[tf].map((x, i) => [x.id, i + 1]));
    return `<tr class="grp"><td colspan="13">${tf}</td></tr>` + by(tf).sort((x, y) => (place[x] ?? 99) - (place[y] ?? 99)).map(x => { const s = res(x, U.period), o = res(x, 'test'); return `<tr data-id="${x}" class="${x === id() ? 'sel' : ''}"><td>${STRATEGIES[x.split(':')[1]]}</td><td>${place[x] ?? '–'}</td>${c(s, s => s.n.toLocaleString())}${c(s, s => s.wins.toLocaleString())}${c(s, s => s.losses.toLocaleString())}${c(s, s => `${s.win.toFixed(1)}%`)}${c(s, s => (s.pf ?? 0).toFixed(2), s => s.pf - 1)}${c(s, s => (s.rr ? `1 : ${s.rr.toFixed(2)}` : '–'))}${c(s, s => signed(s.exp, 3), s => s.exp)}${c(s, s => signed(s.net, 1, '%'), s => s.net)}${c(s, s => `${s.dd.toFixed(1)}%`)}${c(s, s => s.streak)}${c(o, s => signed(s.exp, 3), s => s.exp)}</tr>`; }).join('');
  }).join(''));
  set('curveName', U.tf); set('curveNote', `All hours at ${(RISK.cost / 100).toFixed(3)}% cost, by month. Before ${day(test)} is training, after it is unseen.`);
  for (const k in STRATEGIES) { curves[k] ??= curveChart.addLineSeries({ lineWidth: 2, priceLineVisible: false, lastValueVisible: false }); curves[k].applyOptions({ color: k === U.k ? '#5aa9f8' : '#56616e', lineWidth: k === U.k ? 2 : 1 }); curves[k].setData(S.B.curve[`${U.tf}:${k}`].map(([time, value]) => ({ time, value }))); }
  if (S.curveKey !== U.tf) { S.curveKey = U.tf; curveChart.timeScale().fitContent(); } drawCurveLegend();
  const P = S.B.proxy, B = S.B.lead, line = s => (s.n ? `<td>${s.n.toLocaleString()}</td><td>${s.win.toFixed(0)}%</td><td class="${cls(s.exp)}">${signed(s.exp, 3)}</td><td class="${cls(s.net)}">${signed(s.net, 1, '%')}</td>` : '<td>0</td><td>–</td><td>–</td><td>–</td>'), head = n => `<tr><th>${n}</th><th>Trades</th><th>Won</th><th>Average</th><th>Net</th></tr>`;
  html('extra', `<div><h3>Does a higher score help?</h3><p>All strategies, unseen years. Higher scores did better, but still lost after costs.</p><table>${head('Score')}${S.B.bands.map(b => `<tr><td>${b.a} to ${b.z}</td>${line(b)}</tr>`).join('')}</table>
    <h3>Does following the best recent strategy help?</h3><p>Switching every 2 hours to whichever led the last ${LEAD.days} days.</p><table>${head('Pick')}<tr><td>Top pick, training years</td>${line(B.train)}</tr><tr><td>Top pick, unseen years</td>${line(B.test)}</tr><tr><td>Second pick, unseen years</td>${line(B.second)}</tr></table></div>
    <div><h3>Same rules on the Binance gold contract</h3><p>${day(P.from)} to ${day(P.to)}. This is the instrument the live signals use.</p><table>${head('Strategy')}${IDS.map(x => `<tr><td>${nameOf(x)}</td>${line(P.res[x])}</tr>`).join('')}</table></div>`);
}
function drawCurveLegend(p) {
  if (!S.B) return;
  const at = k => p?.seriesData?.get(curves[k])?.value ?? S.B.curve[`${U.tf}:${k}`].at(-1)?.[1];
  $('curve').dataset.legend = ''; let el = $('curveLegend'); if (!el) { el = document.createElement('p'); el.id = 'curveLegend'; el.className = 'note'; $('curve').after(el); }
  const h = Object.entries(STRATEGIES).map(([k, n]) => `<span style="white-space:nowrap;margin-right:16px${k === U.k ? ';color:var(--text)' : ''}"><i class="k" style="background:${k === U.k ? '#5aa9f8' : '#56616e'}"></i>${n} ${signed(at(k) ?? 0, 1, '%')}</span>`).join(' ');
  if (el._h !== h) { el._h = h; el.innerHTML = h; }
}

function renderHistory() {
  if (!S.done) return;
  const from = S.feed.now() - LEAD.days * 864e5, ids = U.which === 'one' ? [id()] : IDS;
  const list = ids.flatMap(x => trades(x).filter(t => t.end > from).map(t => ({ id: x, ...t }))).sort((a, b) => b.t - a.t), s = stats([...list].reverse(), U.cost), n = list.filter(x => seen.has(`${x.id}|${x.t}`)).length;
  set('histNote', `Last ${LEAD.days} days: ${s.n ? `${s.n} trades, ${s.win.toFixed(0)}% won, ${signed(s.exp, 2)}× the risk on average after costs` : 'no trades'}. ${n} seen live in this browser. The rest were rebuilt from exchange candles with the same rules.`);
  html('log', '<tr><th>Time</th><th>Strategy</th><th>Signal</th><th>Entry</th><th>Stop-loss</th><th>Take profit</th><th>Closed at</th><th>Closed by</th><th>Score</th><th>Result</th><th>Source</th></tr>' + (list.slice(0, 200).map(x => { const r = netR(x, U.cost); return `<tr><td>${when(x.t)}</td><td>${nameOf(x.id)}</td><td class="${cls(x.side)}">${x.side > 0 ? '▲ BUY' : '▼ SELL'}</td><td>${P(x.entry)}</td><td>${P(x.stop)}</td><td>${P(x.target)}</td><td>${P(x.exit)}</td><td>${CLOSED[x.why]}</td><td>${x.score}</td><td class="${cls(r)}">${signed(r, 2)}× risk</td><td class="dim">${seen.has(`${x.id}|${x.t}`) ? 'Live' : 'Rebuilt'}</td></tr>`; }).join('') || '<tr><td colspan="11" class="dim">No signals in this period</td></tr>'));
}

// ---------- controls ----------
function choose(p, replay) { Object.assign(U, p); for (const k of ['tf', 'k', 'session', 'cost', 'budget', 'heat']) store.set(k, U[k]); if (S.m) { if (replay) rebuild(); lineKey = ''; drawChart('tf' in p); } renderAll(); }
const seg = (box, k) => { $(box).onclick = e => { const v = e.target.dataset.v; if (v && v !== U[k]) choose({ [k]: v }); }; };
seg('tf', 'tf'); seg('period', 'period'); seg('which', 'which');
const jump = e => { const x = e.target.closest('[data-id]')?.dataset.id; if (x) { const [tf, k] = x.split(':'); choose({ tf, k }); } };
$('best').onclick = jump; $('btTable').onclick = jump;
$('methods').onclick = e => { const k = e.target.closest('button')?.dataset.k; if (k) choose({ k }); };
$('session').innerHTML = Object.entries(SESSIONS).map(([v, n]) => `<option value="${v}">${n}</option>`).join(''); $('session').value = U.session; $('session').onchange = e => choose({ session: e.target.value }, true);
$('cost').innerHTML = COSTS.map(([v, n]) => `<option value="${v}">${n}</option>`).join(''); $('cost').value = String(U.cost); $('cost').onchange = e => choose({ cost: +e.target.value });
$('budget').value = U.budget; $('budget').onchange = e => { const v = +e.target.value; if (v > 0) choose({ budget: v }); else e.target.value = U.budget; };
const heatLabel = () => { $('heat').textContent = U.heat ? 'Heatmap on' : 'Heatmap off'; $('heat').setAttribute('aria-pressed', U.heat); };
$('heat').onclick = () => { choose({ heat: !U.heat }); heatLabel(); }; heatLabel();
$('sound').onclick = e => { sound = !sound; audio ??= new AudioContext(); audio.resume(); e.target.textContent = sound ? 'Sound on' : 'Sound off'; e.target.setAttribute('aria-pressed', sound); if (sound) beep(1); try { if (sound && Notification.permission === 'default') Notification.requestPermission(); } catch { /* not available on this device */ } };

/** Re-draws only when the shift has really moved, so the chart doesn't twitch. */
function applyShift(force) {
  const x = map.shift(U.view), now = x !== null, to = x ?? 0;
  if (!force && now === known && Math.abs(to - off) < 0.3) return;
  off = to; known = now; lineKey = ''; if (S.m) drawChart(); renderAll();
}
async function spot() {
  try {
    const r = await fetch('https://api.gold-api.com/price/XAU', { signal: AbortSignal.timeout(8000) }), d = await r.json(), at = Date.parse(d.updatedAt), now = S.feed.now();
    if (d.price > 0 && now - at < 120_000 && isOpen(now)) { map.spot(d.price, at); store.set('map', map.saved); applyShift(); } // a closed market's last price says nothing about the gap
  } catch { /* the last known gap stays in use */ }
}
function showView() { $('match').hidden = U.view !== 'mt5'; $('view').value = U.view; $('toMt5').hidden = U.view === 'mt5'; }
function setView(v) { U.view = v; store.set('view', v); showView(); applyShift(true); }
$('view').innerHTML = Object.entries(VIEWS).map(([v, n]) => `<option value="${v}">${n}</option>`).join(''); $('view').onchange = e => setView(e.target.value);
$('toMt5').onclick = () => { setView('mt5'); $('mt5').focus(); };
$('match').onsubmit = e => {
  e.preventDefault(); const now = S.feed.now();
  const bad = S.status.state !== 'live' ? 'Wait for live prices first' : !isOpen(now) ? 'Gold is closed. Match when it opens' : map.match(+$('mt5').value, S.book?.bid, now);
  $('matchNote').className = bad ? 'sell' : 'buy'; set('matchNote', bad || 'Matched. If it drifts from MT5, enter the price again.');
  if (!bad) { store.set('map', map.saved); $('mt5').value = ''; applyShift(true); }
};
showView();
S.feed = new Feed(SYMBOL, { history: onHistory, closed: onClosed, forming: b => { S.forming = b; const f = S.m && lastCandle(); if (f) candles.update(cbar(f)); redraw(); }, book: b => { S.book = b; map.tick((b.bid + b.ask) / 2, b.t); redraw(); }, status: s => { S.status = s; redraw(); } }, { interval: '5m', step: M5, days: 104 });
applyShift(true); setTimeout(spot, 2500); setInterval(spot, 15_000);
renderSlow();
fetch('models/gold.json').then(r => (r.ok ? r.json() : Promise.reject())).then(B => { S.B = B; renderAll(); }).catch(() => { html('btBest', 'Could not load the backtest results. Refresh the page.'); });
window.addEventListener('online', spot);
