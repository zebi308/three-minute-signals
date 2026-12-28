// CRT, SMC and ICT written as exact rules. Every reading uses closed candles only.
import { MIN, nyTime } from './engine.js';
const K = 3;            // a swing needs 3 lower (or higher) candles on each side
const ZONE_LIFE = 120;  // bars an order block or fair value gap stays valid
export const KILL_ZONES = { 2: 'London', 3: 'London', 4: 'London', 7: 'New York', 8: 'New York', 9: 'New York', 10: 'Silver Bullet', 14: 'Silver Bullet' };

export class Structure {
  constructor() { this.reset(); }
  reset() {
    this.n = 0; this.w = []; this.lastT = null;
    this.cur = this.prev = null;                       // CRT: 15-minute ranges
    this.high = this.low = null; this.trend = 0; this.event = null; this.zones = [];
    this.day = null; this.today = null; this.pd = null; this.asia = null; this.asiaNow = null;
    this.sweep = null; this.armed = null;
  }
  /** Returns { crt, smc, ict }: each null or { side, stop, target, why }. */
  push(b, atr) {
    if (this.lastT !== null && b.t - this.lastT !== MIN) this.reset();
    this.lastT = b.t; this.n++;
    const w = this.w, out = { crt: this.#crt(b, atr), smc: null, ict: null }, ny = nyTime(b.t);
    this.#sessions(b, ny);
    const prior = w.slice(-65, -5);
    w.push(b); if (w.length > 121) w.shift();
    const i = w.length - 1;

    // swings, confirmed K bars late so nothing looks ahead
    if (i >= 2 * K) {
      const p = w[i - K]; let hi = true, lo = true;
      for (let j = i - 2 * K; j <= i; j++) if (j !== i - K) { if (w[j].h >= p.h) hi = false; if (w[j].l <= p.l) lo = false; }
      if (hi) this.high = { p: p.h, t: p.t, broken: false };
      if (lo) this.low = { p: p.l, t: p.t, broken: false };
    }
    // break of structure (with the trend) or change of character (against it)
    let broke = 0;
    if (this.high && !this.high.broken && b.c > this.high.p) { broke = 1; this.high.broken = true; }
    else if (this.low && !this.low.broken && b.c < this.low.p) { broke = -1; this.low.broken = true; }
    if (broke) {
      this.event = { side: broke, type: this.trend === broke ? 'BOS' : 'CHoCH', price: broke > 0 ? this.high.p : this.low.p, t: b.t };
      this.trend = broke;
      for (let j = i - 1; j >= Math.max(0, i - 10); j--) if ((w[j].c - w[j].o) * broke < 0) { this.#zone('Order block', broke, w[j].l, w[j].h, b.t); break; }
    }
    // zones die when a candle closes through them or they get old
    this.zones = this.zones.filter(z => b.t - z.t <= ZONE_LIFE * MIN && (z.side > 0 ? b.c >= z.lo : b.c <= z.hi));

    let H = -Infinity, L = Infinity;
    for (const x of w) { if (x.h > H) H = x.h; if (x.l < L) L = x.l; }
    this.range = { hi: H, lo: L, pos: H > L ? (b.c - L) / (H - L) : 0.5 };
    this.kill = KILL_ZONES[ny.h] ?? null;

    // ICT: a liquidity sweep, then a structure shift, then a return to the fair value gap
    if (this.sweep && b.t - this.sweep.t > 30 * MIN) this.sweep = null;
    if (this.armed && b.t - this.armed.t > 20 * MIN) this.armed = null;
    if (prior.length === 60) {
      let ph = -Infinity, pl = Infinity;
      for (const x of prior) { if (x.h > ph) ph = x.h; if (x.l < pl) pl = x.l; }
      const lows = [["yesterday's low", this.pd?.lo], ['Asian low', this.asia?.lo], ['1-hour low', pl]], highs = [["yesterday's high", this.pd?.hi], ['Asian high', this.asia?.hi], ['1-hour high', ph]];
      const l = lows.find(([, p]) => p !== undefined && b.l < p && b.c > p), h = highs.find(([, p]) => p !== undefined && b.h > p && b.c < p);
      if (l && !h) this.sweep = { side: 1, name: l[0], ext: b.l, t: b.t };
      else if (h && !l) this.sweep = { side: -1, name: h[0], ext: b.h, t: b.t };
      else if (this.sweep) this.sweep.ext = this.sweep.side > 0 ? Math.min(this.sweep.ext, b.l) : Math.max(this.sweep.ext, b.h);
    }
    if (broke && this.sweep?.side === broke && this.sweep.t < b.t) this.armed = { ...this.sweep, from: this.sweep.t, t: b.t };

    // entries: price returns to a zone made earlier and closes away from it
    for (const z of this.zones) {
      if (z.t === b.t || (z.side > 0 ? b.l > z.hi || b.c <= b.o : b.h < z.lo || b.c >= b.o)) continue;
      if (!out.smc && !z.used && z.side === this.trend && (z.side > 0 ? this.range.pos < 0.5 : this.range.pos > 0.5)) {
        z.used = true;
        out.smc = trade(z.side, b.c, z.side > 0 ? z.lo : z.hi, atr, `Back to ${z.kind === 'Order block' ? 'an order block' : 'a fair value gap'} in ${z.side > 0 ? 'discount' : 'premium'}`);
      }
      const a = this.armed;
      if (!out.ict && a && this.kill && z.kind === 'Fair value gap' && z.side === a.side && z.t >= a.from) {
        out.ict = trade(a.side, b.c, a.ext, atr, `Swept ${a.name}, shifted, returned to the gap`);
        this.armed = null;
      }
    }
    // fair value gap: the third candle leaves a hole between itself and the first
    if (i >= 2) {
      const a = w[i - 2];
      if (b.l - a.h > 0.25 * atr) this.#zone('Fair value gap', 1, a.h, b.l, b.t);
      else if (a.l - b.h > 0.25 * atr) this.#zone('Fair value gap', -1, b.h, a.l, b.t);
    }
    return out;
  }
  #zone(kind, side, lo, hi, t) { this.zones.push({ kind, side, lo, hi, t, used: false }); if (this.zones.length > 30) this.zones.shift(); }

  /** CRT: this 15-minute candle runs one end of the last one's range, then closes back inside. */
  #crt(b, atr) {
    const slot = Math.floor(b.t / (15 * MIN));
    if (this.cur?.slot !== slot) { this.prev = this.cur?.n === 15 ? this.cur : null; this.cur = { slot, h: b.h, l: b.l, n: 0, fired: false }; }
    const c = this.cur, p = this.prev;
    c.n++; c.h = Math.max(c.h, b.h); c.l = Math.min(c.l, b.l);
    if (!p || c.fired || p.h - p.l < 2 * atr) return null;
    const mid = (p.h + p.l) / 2, up = c.l < p.l, dn = c.h > p.h;
    if (up === dn) return null;
    const side = up ? 1 : -1;
    if (up ? !(b.c > p.l && b.c < mid) : !(b.c < p.h && b.c > mid)) return null;
    c.fired = true;
    return trade(side, b.c, up ? c.l : c.h, atr, `Swept the last 15-minute ${up ? 'low' : 'high'} and closed back inside`, Math.abs(mid - b.c));
  }
  #sessions(b, ny) {
    if (ny.day !== this.day) { this.pd = this.full ? this.today : null; this.full = this.day !== null || ny.h === 0; this.day = ny.day; this.today = { hi: b.h, lo: b.l }; }
    this.today.hi = Math.max(this.today.hi, b.h); this.today.lo = Math.min(this.today.lo, b.l);
    if (ny.h >= 20) this.asiaNow = this.asiaNow?.day === ny.day ? { day: ny.day, hi: Math.max(this.asiaNow.hi, b.h), lo: Math.min(this.asiaNow.lo, b.l) } : { day: ny.day, hi: b.h, lo: b.l };
    else if (this.asiaNow) { this.asia = this.asiaNow; this.asiaNow = null; }
  }
}

/** Stop just beyond the level, never tighter than 1 ATR; skipped if wider than 5. Default target is twice the stop. */
function trade(side, price, level, atr, why, target) {
  const stop = Math.max(atr, Math.abs(price - level) + 0.1 * atr);
  return stop > 5 * atr ? null : { side, stop, target: target ?? 2 * stop, why };
}
