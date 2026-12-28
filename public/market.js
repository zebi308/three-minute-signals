// Gold M5/M15 market reading and the six strategies. Closed candles only: nothing here ever sees a forming candle.
// Everything is built from 5-minute candles {t, o, h, l, c}; M15, H1 and H4 are made from them.
import { metalsOpen, nyTime } from './engine.js';
export const M5 = 300_000, M15 = 3 * M5, H1 = 12 * M5, H4 = 48 * M5;
export const TFS = { M5, M15 };
export const STRATEGIES = { crt: 'CRT', smc: 'SMC', ict: 'ICT', hybrid: 'ICT + CRT Hybrid', obliq: 'Order Block + Heatmap', adv: 'Advanced Liquidity Hybrid' };
export const RR = 2;            // take profit is always twice the stop
export const MAX_STOP = 5;      // ATRs; a wider structure stop means no trade
const K = 3;                    // a swing needs 3 lower (or higher) candles on each side
const ZONE_LIFE = 120;          // candles an order block or gap stays valid
const SETUP_LIFE = 48;          // candles a sweep, CRT or structure shift stays usable in the hybrids
const KILL = { 2: 'London', 3: 'London', 4: 'London', 7: 'New York', 8: 'New York', 9: 'New York', 10: 'Silver Bullet', 14: 'Silver Bullet' };
const HR = 3_600_000;
/** The gold day runs 18:00 to 17:00 New York, so shift by 6 hours. */
export const goldDay = t => nyTime(t + 6 * HR).day;
const zoneOf = h => (h >= 18 || h < 3 ? 'Asian' : h < 8 ? 'London' : 'New York');
export const isOpen = metalsOpen;

/** Structure on one timeframe: ATR, swings, breaks of structure, order blocks and fair value gaps. */
export class Track {
  constructor(tf) { Object.assign(this, { tf, w: [], atr: 0, high: null, low: null, trend: 0, event: null, zones: [], swing: null, e20: null, e50: null, n: 0 }); }
  push(b) {
    const w = this.w, prev = w.at(-1), tr = prev ? Math.max(b.h, prev.c) - Math.min(b.l, prev.c) : b.h - b.l;
    this.atr = prev ? this.atr + (tr - this.atr) / 14 : tr;
    this.e20 = prev ? this.e20 + (b.c - this.e20) * 2 / 21 : b.c; this.e50 = prev ? this.e50 + (b.c - this.e50) * 2 / 51 : b.c;
    this.n++; w.push(b); if (w.length > 121) w.shift();
    const i = w.length - 1; this.swing = [];
    if (i >= 2 * K) {                                           // confirmed 3 candles late, so it can't look ahead
      const p = w[i - K]; let hi = true, lo = true;
      for (let j = i - 2 * K; j <= i; j++) if (j !== i - K) { if (w[j].h >= p.h) hi = false; if (w[j].l <= p.l) lo = false; }
      if (hi) { this.high = { p: p.h, t: p.t, broken: false }; this.swing.push({ side: 1, p: p.h, t: p.t }); }
      if (lo) { this.low = { p: p.l, t: p.t, broken: false }; this.swing.push({ side: -1, p: p.l, t: p.t }); }
    }
    this.zones = this.zones.filter(z => b.t - z.t <= ZONE_LIFE * this.tf && (z.side > 0 ? b.c >= z.lo : b.c <= z.hi));
    let broke = 0;
    if (this.high && !this.high.broken && b.c > this.high.p) { broke = 1; this.high.broken = true; }
    else if (this.low && !this.low.broken && b.c < this.low.p) { broke = -1; this.low.broken = true; }
    if (broke) {
      this.event = { side: broke, type: this.trend === broke ? 'BOS' : 'CHoCH', price: broke > 0 ? this.high.p : this.low.p, t: b.t };
      this.trend = broke;
      for (let j = i - 1; j >= Math.max(0, i - 10); j--) if ((w[j].c - w[j].o) * broke < 0) { this.#zone('Order block', broke, w[j].l, w[j].h, b.t, w[j].t); break; }
    }
    if (i >= 2) {
      const a = w[i - 2];
      if (b.l - a.h > 0.25 * this.atr) this.#zone('Fair value gap', 1, a.h, b.l, b.t, a.t);
      else if (a.l - b.h > 0.25 * this.atr) this.#zone('Fair value gap', -1, b.h, a.l, b.t, a.t);
    }
    let H = -Infinity, L = Infinity; for (const x of w) { if (x.h > H) H = x.h; if (x.l < L) L = x.l; }
    this.pos = H > L ? (b.c - L) / (H - L) : 0.5;
    this.broke = broke;
  }
  /** ready is when the zone became known: only later candles may trade it. */
  #zone(kind, side, lo, hi, t, from) { this.zones.push({ kind, side, lo, hi, t, from, ready: t + this.tf, used: {} }); if (this.zones.length > 30) this.zones.shift(); }
  /** H4 filter: the 20 EMA against the 50 EMA, with price on the same side. */
  get bias() { const c = this.w.at(-1)?.c; return this.n < 60 ? 0 : this.e20 > this.e50 && c > this.e50 ? 1 : this.e20 < this.e50 && c < this.e50 ? -1 : 0; }
}

/** Estimated liquidity: where stops probably sit. Built from past highs and lows, not from an order book. */
class Pools {
  constructor() { Object.assign(this, { list: [], day: null, sess: null }); }
  onM5(b) {
    const { h } = nyTime(b.t), day = goldDay(b.t), s = zoneOf(h);
    if (this.day && this.day.key !== day) { this.list = this.list.filter(p => !p.daily); this.prev = this.day; this.#add("Previous day's", 3, this.day, b.t, 36 * HR, true); this.day = null; }
    if (this.sess && (this.sess.key !== s || this.sess.day !== day)) { this.#add(`${this.sess.key} session`, 2, this.sess, b.t, 24 * HR); this.last = { ...this.last, [this.sess.key]: this.sess }; this.sess = null; }
    this.day ??= { key: day, hi: b.h, lo: b.l }; this.sess ??= { key: s, day, hi: b.h, lo: b.l };
    for (const r of [this.day, this.sess]) { r.hi = Math.max(r.hi, b.h); r.lo = Math.min(r.lo, b.l); }
    for (const p of this.list) if (p.hit === null && (p.side > 0 ? b.h > p.p : b.l < p.p)) p.hit = b.t;
    this.list = this.list.filter(p => (p.hit === null ? b.t < p.dies : b.t - p.hit < 4 * HR)); // swept pools leave the map; kept briefly so a slower timeframe can see the sweep
  }
  #add(name, w, r, t, life, daily = false) { this.list.push({ name: `${name} high`, side: 1, p: r.hi, w, t, hit: null, dies: t + life, daily, seen: {} }, { name: `${name} low`, side: -1, p: r.lo, w, t, hit: null, dies: t + life, daily, seen: {} }); }
  swing(s, tf, now, tol) {
    // the swing is confirmed late: skip it if price has already traded through
    const w = tf === H1 ? 2 : 1, dies = now + (tf === H1 ? 240 : 72) * HR;
    const near = this.list.find(p => p.hit === null && p.side === s.side && p.swing && Math.abs(p.p - s.p) <= tol);
    if (!near) return void this.list.push({ name: `${tf === H1 ? 'H1' : 'M15'} swing ${s.side > 0 ? 'high' : 'low'}`, side: s.side, p: s.p, w, t: s.t, hit: null, dies, swing: true, seen: {} });
    if (Math.abs(near.t - s.t) < H1) { near.w = Math.max(near.w, w); if (w === 2) near.name = `H1 swing ${s.side > 0 ? 'high' : 'low'}`; near.dies = Math.max(near.dies, dies); return; }
    near.w = Math.min(6, near.w + w); near.name = `Equal ${s.side > 0 ? 'highs' : 'lows'}`; near.t = s.t; near.dies = Math.max(near.dies, dies);
    near.p = s.side > 0 ? Math.max(near.p, s.p) : Math.min(near.p, s.p);
  }
  get open() { return this.list.filter(p => p.hit === null); }
  /** Pull of the open pools on one side: heavier and nearer counts for more. */
  pull(side, price, unit) { let x = 0; for (const p of this.list) if (p.hit === null && p.side === side) x += p.w / (1 + Math.abs(p.p - price) / unit); return x; }
}

/** CRT: a range candle, a run beyond one end of it, then a close back inside. */
class Crt {
  constructor(range) { Object.assign(this, { range, cur: null, prev: null, event: null }); }
  push(b, atr, tf) {
    const slot = Math.floor(b.t / this.range);
    if (this.cur?.slot !== slot) { this.prev = this.cur && this.cur.n * tf >= 0.6 * this.range ? this.cur : null; this.cur = { slot, h: b.h, l: b.l, n: 0, fired: false }; }
    const c = this.cur, p = this.prev; c.n++; c.h = Math.max(c.h, b.h); c.l = Math.min(c.l, b.l);
    this.ok = !!p && p.h - p.l >= 2 * atr;
    this.swept = !p || (c.l < p.l) === (c.h > p.h) ? 0 : c.l < p.l ? 1 : -1;
    this.fresh = 0;
    if (!this.ok || !this.swept || c.fired) return;
    const mid = (p.h + p.l) / 2, s = this.swept;
    if (s > 0 ? b.c > p.l && b.c < mid : b.c < p.h && b.c > mid) { c.fired = true; this.fresh = s; this.event = { side: s, t: b.t, ext: s > 0 ? c.l : c.h }; }
  }
}

/** ICT as on the 3-minute page: sweep, shift, return to the gap, inside a kill zone. */
class Ict {
  constructor() { this.sweep = this.armed = null; }
  push(b, E, pools) {
    if (this.sweep && b.t - this.sweep.t > 30 * E.tf) this.sweep = null;
    if (this.armed && b.t - this.armed.t > 20 * E.tf) this.armed = null;
    const prior = E.w.slice(-66, -6);
    if (prior.length === 60) {
      let H = -Infinity, L = Infinity; for (const x of prior) { if (x.h > H) H = x.h; if (x.l < L) L = x.l; }
      const d = pools.prev, a = pools.last?.Asian;
      const l = [["previous day's low", d?.lo], ['Asian low', a?.lo], ['recent low', L]].find(([, p]) => p !== undefined && b.l < p && b.c > p);
      const h = [["previous day's high", d?.hi], ['Asian high', a?.hi], ['recent high', H]].find(([, p]) => p !== undefined && b.h > p && b.c < p);
      if (l && !h) this.sweep = { side: 1, name: l[0], ext: b.l, t: b.t };
      else if (h && !l) this.sweep = { side: -1, name: h[0], ext: b.h, t: b.t };
      else if (this.sweep) this.sweep.ext = this.sweep.side > 0 ? Math.min(this.sweep.ext, b.l) : Math.max(this.sweep.ext, b.h);
    }
    if (E.broke && this.sweep?.side === E.broke && this.sweep.t < b.t) this.armed = { ...this.sweep, from: this.sweep.t, t: b.t };
  }
}

/** The hybrids' shared setup: a pool is swept, then structure shifts the other way. Kept for each direction. */
class Setup {
  constructor() { this.s = { 1: null, '-1': null }; }
  push(b, E, pools) {
    for (const side of [1, -1]) {
      let q = this.s[side];
      if (q && (b.t - q.t > SETUP_LIFE * E.tf || (side > 0 ? b.c < q.ext : b.c > q.ext))) q = this.s[side] = null;
      // a sweep trades through the pool and closes back within 3 candles
      const p = pools.list.filter(p => p.side === -side && p.hit !== null && p.hit >= b.t - 2 * E.tf && !p.seen[E.tf] && (side > 0 ? b.c > p.p : b.c < p.p)).sort((x, y) => y.w - x.w)[0];
      if (p) {
        p.seen[E.tf] = true;
        const last3 = E.w.slice(-3), ext = side > 0 ? Math.min(...last3.map(x => x.l)) : Math.max(...last3.map(x => x.h));
        if (!q || (ext - q.ext) * side < 0) q = this.s[side] = { name: /^(M15|H1)/.test(p.name) ? p.name : p.name.toLowerCase(), ext, t: b.t, mss: null };
      }
      if (q && E.broke === side && b.t > q.t && !q.mss) q.mss = { t: b.t, price: E.event.price };
    }
  }
}

const touches = (z, b) => (z.side > 0 ? b.l <= z.hi && b.c >= z.lo : b.h >= z.lo && b.c <= z.hi);
const word = s => (s > 0 ? 'bullish' : 'bearish');

export class Market {
  constructor() {
    this.t = { [M5]: new Track(M5), [M15]: new Track(M15), [H1]: new Track(H1), [H4]: new Track(H4) };
    this.pools = new Pools(); this.agg = {}; this.lastT = null;
    this.crt = { [M5]: new Crt(H1), [M15]: new Crt(H4) }; this.ict = { [M5]: new Ict(), [M15]: new Ict() }; this.setup = { [M5]: new Setup(), [M15]: new Setup() };
    this.view = {};
  }
  /** Feed one closed 5-minute candle. Returns { M5: {strategy: signal|null}, M15: {...}|null }. */
  push(b) {
    const out = { M5: null, M15: null }, end = b.t + M5;
    for (const tf of [H4, H1, M15]) { const a = this.agg[tf]; if (a && a.t !== Math.floor(b.t / tf) * tf) this.#close(tf); } // its last 5 minutes never traded
    this.pools.onM5(b);
    const done = {};
    for (const tf of [H4, H1, M15]) {
      const t = Math.floor(b.t / tf) * tf, a = this.agg[tf];
      if (!a) this.agg[tf] = { t, o: b.o, h: b.h, l: b.l, c: b.c }; else { a.h = Math.max(a.h, b.h); a.l = Math.min(a.l, b.l); a.c = b.c; }
      if (end % tf === 0) done[tf] = this.#close(tf);
    }
    this.#track(M5, b);
    out.M5 = this.#signals(M5, b);
    if (done[M15]) out.M15 = this.#signals(M15, done[M15]);
    this.lastT = b.t;
    return out;
  }
  #close(tf) { const b = this.agg[tf]; this.agg[tf] = null; this.#track(tf, b); return b; }
  #track(tf, b) {
    const E = this.t[tf]; E.push(b);
    if (tf === M15 || tf === H1) for (const s of E.swing) if (!E.w.some(x => x.t > s.t && (s.side > 0 ? x.h > s.p : x.l < s.p))) this.pools.swing(s, tf, b.t + tf, 0.1 * (this.t[H1].atr || E.atr));
    if (tf === M5 || tf === M15) { this.crt[tf].push(b, E.atr, tf); this.ict[tf].push(b, E, this.pools); this.setup[tf].push(b, E, this.pools); }
  }
  get ready() { return this.t[H4].n >= 60; }

  #signals(tf, b) {
    const name = tf === M5 ? 'M5' : 'M15', sig = {}, view = {};
    for (const k in STRATEGIES) {
      const both = [1, -1].map(side => { const r = this.#rule(k, tf, b, side); return { side, ...r, met: r.checks.filter(c => c.ok).length }; });
      const hit = this.ready ? both.find(r => r.checks.every(c => c.ok)) : null, lean = hit ?? (both[1].met > both[0].met ? both[1] : both[0]);
      view[k] = { t: b.t, side: lean.side, checks: lean.checks, fired: !!hit, score: this.score(tf, b, lean.side) };
      sig[k] = null;
      if (hit) { hit.use?.(); sig[k] = { side: hit.side, stop: hit.stop.px, why: hit.why, checks: hit.checks, ...view[k].score, t: b.t, tf: name }; }
    }
    this.view[name] = view;
    return sig;
  }
  #stop(side, b, level, atr, cap = atr) {
    if (level === undefined || level === null) return { ok: false };
    const d = Math.max(atr, (b.c - level) * side + 0.1 * atr);
    return { ok: d <= MAX_STOP * cap, d, px: b.c - side * d };
  }
  /** Room to run: an open pool at least 2R away and no opposing H1 order block before it. */
  #room(side, b, d) {
    if (!d) return { ok: false, text: 'Needs a stop first' };
    const goal = b.c + side * RR * d, pool = this.pools.open.filter(p => p.side === side && (p.p - goal) * side >= 0).sort((x, y) => (x.p - y.p) * side)[0];
    const wall = this.t[H1].zones.find(z => z.kind === 'Order block' && z.side === -side && (side > 0 ? z.lo > b.c && z.lo < goal : z.hi < b.c && z.hi > goal));
    return { ok: !!pool && !wall, pool, text: wall ? 'An opposing H1 order block is in the way' : pool ? `${pool.name} at ${pool.p.toFixed(2)}` : 'No pool far enough away' };
  }
  /** Every condition for one strategy and direction. A signal fires only when all are true, so the checklist on screen is the rule itself. */
  #rule(k, tf, b, side) {
    const E = this.t[tf], up = side > 0, C = (name, ok, text = '') => ({ name, ok: !!ok, text }), closed = (b.c - b.o) * side > 0;
    const zones = (tr, kind, key) => tr.zones.filter(z => z.side === side && (!kind || z.kind === kind) && z.ready <= b.t && !z.used[key]);
    const far = z => (z ? (up ? z.lo : z.hi) : null);
    const stopCheck = s => C('Stop fits the structure', s.ok, s.d ? `${s.d.toFixed(2)} away` : 'No level yet');
    const h4 = this.t[H4].bias, trend = C(`H4 trend ${word(side)}`, h4 === side, h4 ? `H4 is ${word(h4)}` : 'H4 is mixed');
    if (k === 'crt') {
      const c = this.crt[tf], big = tf === M5 ? 'H1' : 'H4', s = this.#stop(side, b, c.swept === side ? (up ? c.cur.l : c.cur.h) : null, E.atr);
      return { stop: s, why: `Swept the last ${big} ${up ? 'low' : 'high'} and closed back inside`, checks: [
        C(`${big} range candle is set`, c.ok, c.prev ? `${c.prev.l.toFixed(2)} to ${c.prev.h.toFixed(2)}` : 'Waiting for a full candle'), C(`Range ${up ? 'low' : 'high'} swept`, c.swept === side),
        C('Closed back inside the range', c.fresh === side), stopCheck(s)] };
    }
    if (k === 'smc') {
      const open = zones(E, null, 'smc'), z = open.find(q => touches(q, b)), s = this.#stop(side, b, far(z), E.atr);
      return { stop: s, use: () => { z.used.smc = true; }, why: z && `Back to ${z.kind === 'Order block' ? 'an order block' : 'a fair value gap'} in ${up ? 'discount' : 'premium'}`, checks: [
        C(`Structure is ${word(side)}`, E.trend === side, E.event ? `Last ${E.event.type} at ${E.event.price.toFixed(2)}` : ''), C(`Price in ${up ? 'discount' : 'premium'}`, up ? E.pos < 0.5 : E.pos > 0.5, `${(E.pos * 100).toFixed(0)}% of range`),
        C('Order block or gap open', open.length, `${open.length} open`), C('Price returned to it', z), C(`${up ? 'Bullish' : 'Bearish'} candle closed`, closed), stopCheck(s)] };
    }
    if (k === 'ict') {
      const q = this.ict[tf], a = q.armed?.side === side ? q.armed : null, sw = a ?? (q.sweep?.side === side ? q.sweep : null), kz = KILL[nyTime(b.t).h];
      const gaps = a ? zones(E, 'Fair value gap', 'ict').filter(z => z.t >= a.from) : [], z = gaps.find(g => touches(g, b)), s = this.#stop(side, b, a?.ext, E.atr);
      return { stop: s, use: () => { q.armed = null; }, why: a && `Swept the ${a.name}, shifted, returned to the gap`, checks: [
        C(`${up ? 'Sell' : 'Buy'}-side liquidity swept`, sw, sw?.name ?? ''), C(`${up ? 'Bullish' : 'Bearish'} structure shift`, a), C(`${up ? 'Bullish' : 'Bearish'} fair value gap`, gaps.length),
        C('Price returned to the gap', z), C(`${up ? 'Bullish' : 'Bearish'} candle closed`, closed), C('Inside a kill zone', kz, kz ?? 'Outside'), stopCheck(s)] };
    }
    const reject = closed && (up ? b.c - b.l : b.h - b.c) >= 0.6 * (b.h - b.l) && (up ? Math.min(b.o, b.c) - b.l : b.h - Math.max(b.o, b.c)) >= 0.2 * (b.h - b.l);
    if (k === 'obliq') {
      const H = this.t[H1], open = [...zones(E, 'Order block', 'obliq'), ...zones(H, 'Order block', 'obliq')], z = open.find(q => touches(q, b)), s = this.#stop(side, b, far(z), E.atr);
      const pull = this.pools.pull(side, b.c, H.atr || 1), against = this.pools.pull(-side, b.c, H.atr || 1), room = this.#room(side, b, s.d);
      return { stop: s, use: () => { z.used.obliq = true; }, why: `Rejected from an order block with more estimated liquidity ${up ? 'above' : 'below'}`, checks: [
        C(`H1 structure ${word(side)}`, H.trend === side), C(`${up ? 'Bullish' : 'Bearish'} order block open`, open.length, `${open.length} open`), C('Price returned to it', z), C('Rejection candle closed', reject),
        C(`More estimated liquidity ${up ? 'above' : 'below'}`, pull > against, `${pull.toFixed(1)} against ${against.toFixed(1)}`), C('Room for 1 : 2', room.ok, room.text), stopCheck(s)] };
    }
    // the hybrids: the advanced one always reads its setup on M15, then enters on M5 or M15
    const adv = k === 'adv', T = adv ? this.t[M15] : E, q = this.setup[T.tf].s[side], ev = this.crt[T.tf].event;
    const crt = q && ev?.side === side && Math.abs(ev.t - q.t) <= SETUP_LIFE * T.tf && b.t - ev.t <= SETUP_LIFE * T.tf;
    const gaps = q ? zones(T, 'Fair value gap', k).filter(z => z.t >= q.t) : [], first = [trend,
      C(`${up ? 'Sell' : 'Buy'}-side liquidity swept`, q, q?.name ?? ''), C(`${up ? 'Bullish' : 'Bearish'} CRT confirmed`, crt), C(`${up ? 'Bullish' : 'Bearish'} structure shift`, q?.mss, q?.mss ? `Broke ${q.mss.price.toFixed(2)}` : '')];
    const use = () => { this.setup[T.tf].s[side] = null; };
    if (!adv) {
      const z = gaps.find(g => touches(g, b)), s = this.#stop(side, b, q?.ext, E.atr);
      return { stop: s, use, why: q && `Swept the ${q.name}, CRT and structure shift agree, returned to the gap`, checks: [...first,
        C(`${up ? 'Bullish' : 'Bearish'} fair value gap`, gaps.length), C('Price returned to the gap', z), C(`${up ? 'Bullish' : 'Bearish'} candle closed`, closed), stopCheck(s)] };
    }
    const obs = [...zones(T, 'Order block', k), ...zones(this.t[H1], 'Order block', k)], z = [...obs, ...gaps].find(g => touches(g, b)), s = this.#stop(side, b, far(z), E.atr, T.atr), room = this.#room(side, b, s.d);
    return { stop: s, use, why: q && `Swept the ${q.name}, all nine conditions met`, checks: [...first,
      C(`${up ? 'Bullish' : 'Bearish'} order block valid`, obs.length, `${obs.length} open`), C(`${up ? 'Bullish' : 'Bearish'} fair value gap`, gaps.length), C('Price returned to the block or gap', z), C('Rejection candle closed', reject),
      C('Room for 1 : 2', room.ok, room.text), stopCheck(s)] };
  }
  /** Confirmation score, 0 to 100. Fixed points for each thing that agrees; it is not a probability of winning. */
  score(tf, b, side) {
    const E = this.t[tf], near = a => a && b.t - a.t <= SETUP_LIFE * tf, q = this.setup[tf].s[side], ev = this.crt[tf].event, zone = kind => E.zones.some(z => z.side === side && z.kind === kind);
    const parts = [['H4 trend agrees', 20, this.t[H4].bias === side], ['H1 structure agrees', 10, this.t[H1].trend === side], ['Liquidity swept', 15, q], ['CRT agrees', 15, near(ev) && ev.side === side],
      ['Structure shifted', 15, q?.mss || (near(E.event) && E.event.side === side)], ['Order block open', 10, zone('Order block')], ['Fair value gap open', 5, zone('Fair value gap')],
      ['More liquidity that way', 10, this.pools.pull(side, b.c, this.t[H1].atr || 1) > this.pools.pull(-side, b.c, this.t[H1].atr || 1)]].map(([name, pts, ok]) => ({ name, pts, ok: !!ok }));
    return { score: parts.reduce((a, p) => a + (p.ok ? p.pts : 0), 0), parts };
  }
}
