// Shows contract prices as spot or broker prices. Display only: signals are always worked out on the contract's own candles.
export const VIEWS = { spot: 'Spot XAUUSD', mt5: 'My MT5 broker', contract: 'Binance contract' };
const MATCH = 1500, KEEP = 180_000, FULL = 20, FEW = 5, OLD = 12 * 3_600_000;
const median = l => { const s = [...l].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
/** Free spot quotes arrive every 30 seconds and wobble by most of a dollar, so the gap is a median over about 10 minutes. */
export class PriceMap {
  /** saved, from an earlier visit. gap: spot minus contract. total: broker minus contract. ref: the gap when it was matched. */
  constructor(saved = {}, now = Date.now()) {
    const fresh = now - (saved.gapAt ?? 0) < OLD;
    Object.assign(this, { ticks: [], gaps: [], since: [], total: saved.total ?? null, ref: saved.ref ?? null, at: saved.at ?? 0, gapAt: saved.gapAt ?? 0 });
    this.start = fresh ? saved.gap ?? null : null; this.held = fresh ? saved.held ?? null : null; // carry on from the last visit until there are enough new quotes
  }
  tick(mid, t) { const last = this.ticks.at(-1); if (last && t - last[0] < 200) return; this.ticks.push([t, mid]); while (this.ticks[0][0] < t - KEEP) this.ticks.shift(); }
  /** Compare a spot quote with the contract price at that same moment, not the price now. */
  spot(price, at) {
    const near = this.ticks.filter(x => Math.abs(x[0] - at) <= MATCH);
    if (!near.length) { if (this.ticks.length) this.start ??= price - this.ticks.at(-1)[1]; return; }
    if (this.lastAt === at) return;
    this.lastAt = at; const g = price - near.reduce((a, x) => a + x[1], 0) / near.length;
    this.gaps.push(g); if (this.gaps.length > FULL) this.gaps.shift();
    if (this.total !== null && this.ref === null) { this.since.push(g); if (this.since.length === FULL) this.ref = median(this.since); }
    if (this.gaps.length >= FEW) this.gapAt = at;
    if (this.ref !== null && this.gaps.length === FULL) this.held = this.total + this.gap - this.ref;
  }
  get gap() { return this.gaps.length >= FEW ? median(this.gaps) : this.start ?? (this.gaps.length ? median(this.gaps) : null); }
  /** The price MT5 shows now. Returns an error message, or '' when matched. */
  match(price, bid, t) {
    if (!(price > 0)) return 'Type the price MT5 shows';
    if (!bid) return 'Wait for live prices first';
    if (Math.abs(price / bid - 1) > 0.02) return `That is too far from gold at about ${bid.toFixed(2)}. Check the number and that the MT5 chart is XAUUSD`;
    Object.assign(this, { total: price - bid, ref: null, held: null, since: [], at: t }); return '';
  }
  /** What to add to a contract price, or null when it isn't known yet. A match holds still, then follows only a lasting drift. */
  shift(view) { return view === 'contract' ? 0 : view === 'spot' ? this.gap : this.held ?? this.total; }
  get saved() { return { gap: this.gap ?? undefined, gapAt: this.gapAt, total: this.total, ref: this.ref, held: this.held, at: this.at }; }
}
/** Shift prices written inside a sentence. Distances such as "3.86 away" are left alone. */
export const shiftText = (text, by, fmt) => text.replace(/\d{4,}\.\d\d/g, x => fmt(+x + by));
