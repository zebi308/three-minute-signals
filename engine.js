// Shared by the live dashboard and the backtest, so what was tested is what runs.
// A bar is {t, o, h, l, c, v, b}: open time (ms), OHLC, volume, taker-buy volume.
import { Structure } from './structure.js';
export const MIN = 60_000;
export const HOLD_BARS = 3;
export const WARMUP = 120;
export const FEATURES = ['EMA trend', 'EMA 50 distance', 'RSI', 'MACD', 'Bollinger position',
  '1-min momentum', '3-min momentum', 'Price action', 'Order flow (1 min)', 'Order flow (5 min)', 'Volume surge'];

const clip = (x, m = 3) => (Number.isFinite(x) ? Math.max(-m, Math.min(m, x)) : 0);

const nyFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', day: 'numeric', month: 'numeric', hourCycle: 'h23' });
const hourCache = new Map();
/** New York hour, weekday and calendar day, cached by hour. */
export function nyTime(t) {
  const hr = Math.floor(t / 3_600_000);
  if (!hourCache.has(hr)) {
    const p = Object.fromEntries(nyFmt.formatToParts(hr * 3_600_000).map(x => [x.type, x.value]));
    hourCache.set(hr, { h: +p.hour, wd: p.weekday, day: `${p.month}/${p.day}` });
  }
  return hourCache.get(hr);
}
/** Spot gold and silver close Friday 17:00 to Sunday 18:00 New York, and 17:00-18:00 daily. */
export function metalsOpen(t) {
  const { h, wd } = nyTime(t);
  return !(wd === 'Sat' || (wd === 'Fri' && h >= 17) || (wd === 'Sun' && h < 18) || h === 17);
}

/** Incremental indicators. push(bar) commits a closed bar; peek(bar) previews a forming one. */
export class Indicators {
  constructor() { this.s = { n: 0 }; this.win = []; }
  peek(b) { return this.#step(b).out; }
  push(b) {
    const last = this.win.at(-1);
    if (last && b.t - last.t !== MIN) { this.s = { n: 0 }; this.win = []; } // a gap restarts the warm-up
    const r = this.#step(b);
    this.s = r.s;
    this.win.push(b);
    if (this.win.length > 20) this.win.shift();
    return r.out;
  }
  #step(b) {
    const p = this.s, w = this.win, prev = w.at(-1), first = p.n === 0;
    const ema = (k, len, x) => (first ? x : p[k] + (2 / (len + 1)) * (x - p[k]));
    const s = { n: p.n + 1 };
    s.e9 = ema('e9', 9, b.c); s.e21 = ema('e21', 21, b.c); s.e50 = ema('e50', 50, b.c);
    s.e12 = ema('e12', 12, b.c); s.e26 = ema('e26', 26, b.c);
    const macd = s.e12 - s.e26;
    s.sig = ema('sig', 9, macd);
    const d = prev ? b.c - prev.c : 0;
    const tr = prev ? Math.max(b.h - b.l, Math.abs(b.h - prev.c), Math.abs(b.l - prev.c)) : b.h - b.l;
    const wild = (k, x, len = 14) => (first ? x : p[k] + (x - p[k]) / len);
    s.atr = wild('atr', tr); s.atrSlow = wild('atrSlow', tr, 100);
    s.up = wild('up', Math.max(d, 0)); s.dn = wild('dn', Math.max(-d, 0));
    const rsi = s.up + s.dn === 0 ? 50 : (100 * s.up) / (s.up + s.dn);

    const last20 = w.length >= 20 ? w.slice(-19) : w;
    let sum = b.c, vol = b.v;
    for (const x of last20) { sum += x.c; vol += x.v; }
    const n = last20.length + 1, sma = sum / n;
    let sq = (b.c - sma) ** 2;
    for (const x of last20) sq += (x.c - sma) ** 2;
    const sd = Math.sqrt(sq / n), avgVol = vol / n;
    let v5 = b.v, b5 = b.b;
    for (const x of w.slice(-4)) { v5 += x.v; b5 += x.b; }
    const c3 = w.length >= 3 ? w[w.length - 3].c : b.c;
    const a = s.atr || 1e-12, hist = macd - s.sig;

    const x = [
      clip((s.e9 - s.e21) / a), clip((b.c - s.e50) / a / 2), clip((rsi - 50) / 15), clip((hist / a) * 3),
      clip(sd ? (b.c - sma) / sd : 0), clip(d / a), clip((b.c - c3) / a),
      b.h > b.l ? (2 * b.c - b.h - b.l) / (b.h - b.l) : 0,
      b.v ? (2 * b.b) / b.v - 1 : 0, v5 ? (2 * b5) / v5 - 1 : 0,
      avgVol ? Math.sign(b.c - b.o) * Math.min(b.v / avgVol, 4) / 2 : 0,
    ];
    return { s, out: { t: b.t, close: b.c, x, atr: s.atr, ready: s.n >= WARMUP, volRatio: s.atr / (s.atrSlow || 1e-12),
      rsi, macd, macdSignal: s.sig, macdHist: hist, ema9: s.e9, ema21: s.e21, ema50: s.e50,
      bbMid: sma, bbUp: sma + 2 * sd, bbLow: sma - 2 * sd, volX: avgVol ? b.v / avgVol : 0,
      flow: b.v ? b.b / b.v : 0.5 } };
  }
}

/** Predicted move over the next 3 minutes, in ATRs, and each indicator's share of it. */
export function score(x, model) {
  const parts = x.map((v, i) => v * model.weights[i]);
  return { value: parts.reduce((a, b) => a + b, 0), parts };
}

/** Why the engine must stay on HOLD, or null if a signal is allowed. */
export function blocked(ind, model, hold = HOLD_BARS) {
  if (!ind.ready) return 'Warming up: needs 2 hours of unbroken candles';
  if (model.metals && !(metalsOpen(ind.t + MIN) && metalsOpen(ind.t + (hold + 1) * MIN)))
    return 'The underlying metals market is closed or about to close';
  if (ind.volRatio > 3) return 'Volatility is over 3 times normal';
  if (ind.volRatio < 0.3) return 'The market is too quiet to read';
  return null;
}

export function decide(ind, model) {
  const s = score(ind.x, model), why = blocked(ind, model);
  const side = why || Math.abs(s.value) < model.threshold ? 0 : Math.sign(s.value);
  return { side, score: s.value, parts: s.parts, blocked: why };
}

export const METHODS = ['ind', 'crt', 'smc', 'ict'];
const AGREE_BARS = 5;

/** One position at a time. A signal on a closed bar enters at the next bar's open.
 *  strategy: 'ind', 'crt', 'smc', 'ict', or 'all' (two or more methods agree within 5 candles, none against). */
export class Engine {
  constructor(model, strategy = 'ind', hold = HOLD_BARS) {
    Object.assign(this, { m: model, strategy, hold, ind: new Indicators(), st: new Structure(), votes: {}, pos: null, pending: null, last: null });
  }
  onBar(b) {
    const out = { exit: null, signal: null };
    if (this.pending) {
      const q = this.pending; this.pending = null;
      if (b.t === q.t + MIN) this.pos = { ...q, entryT: b.t, ...levels(q, b.o), bars: 0 };
    }
    if (this.pos) {
      const p = this.pos; p.bars++;
      const broken = b.t !== p.entryT + (p.bars - 1) * MIN;
      let px = null, why = '';
      if (broken) { px = b.o; why = 'data gap'; }
      else if ((p.side > 0 ? b.l <= p.stop : b.h >= p.stop)) { px = p.side > 0 ? Math.min(p.stop, b.o) : Math.max(p.stop, b.o); why = 'stop'; } // stop first if both touched
      else if ((p.side > 0 ? b.h >= p.target : b.l <= p.target)) { px = p.target; why = 'target'; }
      else if (p.bars >= this.hold) { px = b.c; why = 'time'; }
      if (px !== null) {
        out.exit = { t: p.entryT, side: p.side, score: p.score, entry: p.entry, stop: p.stop, target: p.target, exit: px, why,
          bars: p.bars, setup: p.why, gross: (p.side * (px - p.entry)) / p.entry * 1e4 }; // basis points
        this.pos = null;
      }
    }
    const ind = this.ind.push(b), d = decide(ind, this.m), found = this.st.push(b, ind.atr);
    const why = blocked(ind, this.m, this.hold);
    found.ind = d.side ? { side: d.side, stop: ind.atr * this.m.stopAtr, target: ind.atr * this.m.targetAtr, why: 'Indicators line up' } : null;
    for (const k of METHODS) if (found[k]) this.votes[k] = { ...found[k], t: b.t };
    const s = why ? null : this.strategy === 'all' ? this.#agree(b.t) : found[this.strategy];
    this.last = { ind, d, found, blocked: why };
    if (s && !this.pos) {
      this.pending = { side: s.side, stopDist: s.stop, targetDist: s.target, why: s.why, score: this.strategy === 'ind' ? d.score : 0, t: b.t };
      out.signal = this.pending;
    }
    return out;
  }
  /** Each method's vote, if it gave one within the last 5 candles. */
  recent(t) { return Object.fromEntries(METHODS.map(k => [k, this.votes[k] && t - this.votes[k].t < AGREE_BARS * MIN ? this.votes[k] : null])); }
  #agree(t) {
    const v = Object.entries(this.recent(t)).filter(([, x]) => x), fresh = v.filter(([, x]) => x.t === t);
    if (v.length < 2 || !fresh.length || v.some(([, x]) => x.side !== v[0][1].side)) return null;
    const s = (fresh.find(([k]) => k !== 'ind') ?? fresh[0])[1];
    return { ...s, why: `${v.map(([k]) => (k === 'ind' ? 'Indicators' : k.toUpperCase())).join(' and ')} agree` };
  }
}

export const levels = (q, entry) => ({ entry, stop: entry - q.side * q.stopDist, target: entry + q.side * q.targetDist });

/** Summary after round-trip costs in basis points (1 bp = 0.01%). */
export function summarise(trades, cost) {
  const n = trades.length;
  if (!n) return { n: 0 };
  const net = trades.map(t => t.gross - cost), mean = net.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(net.reduce((a, x) => a + (x - mean) ** 2, 0) / Math.max(1, n - 1));
  const win = net.filter(x => x > 0), up = win.reduce((a, b) => a + b, 0), down = -net.filter(x => x < 0).reduce((a, b) => a + b, 0);
  let eq = 0, peak = 0, dd = 0;
  for (const x of net) { eq += x; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); }
  return { n, winPct: (100 * win.length) / n, rightPct: (100 * trades.filter(t => t.gross > 0).length) / n,
    gross: mean + cost, mean, low: mean - 1.96 * sd / Math.sqrt(n), high: mean + 1.96 * sd / Math.sqrt(n), pf: down ? up / down : Infinity, total: eq, dd };
}
