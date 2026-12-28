// Turns signals into trades under fixed risk rules. The backtest and the live page both use this file.
import { M5, RR, goldDay, isOpen } from './market.js';
import { nyTime } from './engine.js';
export const RISK = { riskPct: 0.25, maxDay: 3, lossPct: 0.75, cost: 1.5 };   // cost: round trip in basis points (spread, commission and slippage)
export const COSTS = [[1.5, 'Typical gold broker: 0.015%'], [3, 'Expensive broker: 0.03%'], [0.8, 'Raw-spread account: 0.008%'], [0, 'No costs (not realistic)']];
export const SESSIONS = { all: 'All hours', london: 'London', ny: 'New York', overlap: 'London and New York overlap' };
const ldn = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: 'numeric', hourCycle: 'h23' }), cache = new Map();
const londonHour = t => { const k = Math.floor(t / 3_600_000); if (!cache.has(k)) cache.set(k, +ldn.format(k * 3_600_000)); return cache.get(k); };
/** Sessions are 08:00 to 17:00 on each city's own clock, so summer time is handled for both. */
export function inSession(t, s) {
  if (s === 'all') return true;
  const L = londonHour(t), N = nyTime(t).h, l = L >= 8 && L < 17, n = N >= 8 && N < 17;
  return s === 'london' ? l : s === 'ny' ? n : l && n;
}
/** Profit in R after costs: one R is everything lost at the stop, costs included. */
export function netR(t, cost) { const fee = (t.entry * cost) / 1e4; return (t.side * (t.exit - t.entry) - fee) / (Math.abs(t.entry - t.stop) + fee); }

/** One position at a time, in at the next 5-minute open, out at the stop, 1:2 target or the daily gold close. */
export class Trader {
  constructor({ session = 'all', ...risk } = {}) { Object.assign(this, { session, risk: { ...RISK, ...risk }, pos: null, pending: null, day: null, taken: 0, lost: 0, note: '' }); }
  onBar(b, sig) {
    const out = { exit: null, signal: null }, day = goldDay(b.t);
    if (day !== this.day) { this.day = day; this.taken = 0; this.lost = 0; }
    if (this.pending) {
      const q = this.pending, risk = (b.o - q.stop) * q.side; this.pending = null;
      if (b.t === q.t && risk > 0 && risk <= 1.5 * q.dist && risk >= 0.5 * q.dist) { this.pos = { ...q, entryT: b.t, entry: b.o, target: b.o + q.side * RR * risk }; this.taken++; }
      else out.skipped = true; // price jumped too far between the signal and the entry
    }
    const p = this.pos;
    if (p) {
      let px = null, why = '';
      if (b.t !== p.entryT && b.t - this.lastT > 12 * M5) { px = b.o; why = 'gap'; }
      else if (p.side > 0 ? b.l <= p.stop : b.h >= p.stop) { px = p.side > 0 ? Math.min(p.stop, b.o) : Math.max(p.stop, b.o); why = 'stop'; } // the stop comes first when one candle touches both
      else if (p.side > 0 ? b.h >= p.target : b.l <= p.target) { px = p.target; why = 'target'; }
      else if (!isOpen(b.t + M5)) { px = b.c; why = 'close'; }
      if (px !== null) {
        const { side, entry, stop, target, score, why: setup } = p;
        out.exit = { t: p.entryT, end: b.t + M5, side, entry, stop, target, exit: px, why, score, setup };
        this.lost -= Math.min(0, netR(out.exit, this.risk.cost)) * this.risk.riskPct; this.pos = null;
      }
    }
    this.lastT = b.t;
    if (sig) {
      this.note = this.refuse(b.t + M5);
      if (!this.note) { this.pending = { ...sig, t: b.t + M5, dist: Math.abs(b.c - sig.stop), ref: b.c }; out.signal = this.pending; }
      else out.refused = this.note;
    }
    return out;
  }
  /** Why no new trade may open at time t, or '' if one may. */
  refuse(t) {
    const { maxDay, lossPct, riskPct } = this.risk, same = goldDay(t) === this.day;
    if (this.pos || this.pending) return 'A trade is already open';
    if (!isOpen(t) || !isOpen(t + 12 * M5 - 1)) return 'Gold closes within the hour';
    if (same && this.taken >= maxDay) return `${maxDay} trades already taken today`;
    if (same && this.lost > 0 && this.lost + riskPct > lossPct + 1e-9) return 'Another loss would pass the daily limit';
    if (!inSession(t, this.session)) return `Outside ${SESSIONS[this.session]}`;
    return '';
  }
}

/** Results after costs with a fixed share of the account risked on each trade. */
export function stats(trades, cost = RISK.cost, riskPct = RISK.riskPct) {
  const n = trades.length; if (!n) return { n: 0 };
  let up = 0, down = 0, wins = 0, eq = 1, peak = 1, dd = 0, run = 0, streak = 0, sum = 0, sq = 0;
  for (const t of trades) {
    const r = netR(t, cost); sum += r; sq += r * r;
    if (r > 0) { up += r; wins++; run = 0; } else { down -= r; streak = Math.max(streak, ++run); }
    eq *= 1 + (r * riskPct) / 100; peak = Math.max(peak, eq); dd = Math.max(dd, 1 - eq / peak);
  }
  const mean = sum / n, se = Math.sqrt(Math.max(0, sq / n - mean ** 2) / Math.max(1, n - 1)), losses = n - wins;
  return { n, wins, losses, win: (100 * wins) / n, pf: down ? up / down : null, rr: wins && losses ? up / wins / (down / losses) : null, exp: mean, low: mean - 1.96 * se, high: mean + 1.96 * se, net: 100 * (eq - 1), dd: 100 * dd, streak };
}

/** Rank by win rate, profit factor, expectancy, drawdown and, when given, unseen-data expectancy: the lowest total of places wins.
 *  list: { id, s: stats, oos?: stats }. Strategies with fewer than min trades are left out. */
export function rank(list, min) {
  const ok = list.filter(x => x.s.n >= min), place = f => { const v = ok.map(f).sort((a, b) => b - a); return x => v.indexOf(f(x)); };
  const ps = [x => x.s.win, x => x.s.pf ?? 0, x => x.s.exp, x => -x.s.dd, ...(ok.every(x => x.oos?.n) ? [x => x.oos.exp] : [])].map(place);
  return ok.map(x => ({ ...x, points: ps.reduce((a, p) => a + p(x), 0) })).sort((a, b) => a.points - b.points || b.s.exp - a.s.exp);
}

/** The "best right now" pick: every strategy ranked on trades that finished in the last 60 days, refreshed every 2 hours. */
export const LEAD = { days: 60, every: 2 * 3_600_000, min: 10 };
export const slot = t => Math.floor(t / LEAD.every) * LEAD.every;
export function leaders(byId, t, cost) {
  const at = slot(t), from = at - LEAD.days * 864e5;
  return rank(Object.entries(byId).map(([id, l]) => ({ id, s: stats(l.filter(x => x.end <= at && x.end > from), cost) })), LEAD.min);
}
