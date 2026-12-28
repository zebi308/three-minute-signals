// Gold risk desk. Rules adapted from the budget, risk, alerts and news skills in
// https://github.com/Jakeschincariol/trader-skill (MIT, Jake Schincariol). Stocks-only parts are left out.
export const DEFAULTS = { budget: 10000, riskPct: 0.25, bufferPct: 10, maxPositionPct: 25, maxOrder: 2000, minOrder: 5, maxPerDay: 10, allowShort: false, allowMargin: false };
const LATE = 45; // seconds after entry when a 3-minute signal is too old to follow
const OZ_PER_LOT = 100;

const ny = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' });
export const NEWS_WINDOWS = [['08:20', '08:45', 'US data releases'], ['09:55', '10:15', 'US data releases'], ['13:50', '14:45', 'Fed announcements']];
/** The usual US release times. This knows the clock, not whether something is really due today. */
export function newsWindow(t) {
  const p = Object.fromEntries(ny.formatToParts(t).map(x => [x.type, x.value]));
  if (p.weekday === 'Sat' || p.weekday === 'Sun') return null;
  const now = `${p.hour}:${p.minute}`, w = NEWS_WINDOWS.find(([a, b]) => a <= now && now < b);
  return w ? { until: w[1], name: w[2] } : null;
}

/** Ounces to trade: the smallest of the risk limit and the spending limits. cost is round-trip, in basis points. */
export function size(cfg, price, stopDist, cost) {
  const perOz = stopDist + (price * cost) / 1e4;                       // what one ounce loses at the stop, costs included
  const caps = [['your risk per trade', (cfg.budget * cfg.riskPct) / 100 / perOz], ['your largest order', cfg.maxOrder / price]];
  if (!cfg.allowMargin) caps.push(['your position cap', (cfg.budget * cfg.maxPositionPct) / 100 / price], ['your cash buffer', (cfg.budget * (1 - cfg.bufferPct / 100)) / price]);
  const [limit, raw] = caps.reduce((a, b) => (b[1] < a[1] ? b : a));
  const oz = Math.max(0, Math.floor(raw * 1000 + 1e-9) / 1000);
  return { oz, lots: oz / OZ_PER_LOT, value: oz * price, loss: oz * perOz, limit };
}

/** PASS or BLOCK with every reason. trade: { side, age, stopDist } */
export function check(cfg, { side, age, stopDist, price, cost, today, now }) {
  const s = size(cfg, price, stopDist, cost), news = newsWindow(now), rules = [
    ['Direction', !(side < 0 && !cfg.allowShort), side < 0 ? (cfg.allowShort ? 'Short selling is on' : 'This is a SELL and short selling is off') : 'Buying'],
    ['Order size', s.value >= cfg.minOrder && s.oz > 0, `$${s.value.toFixed(0)}, set by ${s.limit}`],
    ['Daily limit', today <= cfg.maxPerDay, `Signal ${today} today, limit ${cfg.maxPerDay}`],
    ['News window', !news, news ? `${news.name} are usually out now. Clear at ${news.until} New York time` : 'No usual US release time now'],
    ['Timing', age <= LATE, age <= LATE ? 'Fresh enough to follow' : 'Too late to enter'],
  ].map(([name, ok, text]) => ({ name, ok, text }));
  return { pass: rules.every(r => r.ok), rules, size: s };
}

/** Risk to reward for one trade, before and after round-trip costs (basis points). net is 0 or less when costs eat the whole reward. */
export function ratio(entry, stop, target, cost) {
  const risk = Math.abs(entry - stop), reward = Math.abs(target - entry), fee = (entry * cost) / 1e4;
  return { risk, reward, fee, gross: reward / risk, net: (reward - fee) / (risk + fee) };
}

/** Alert rules ring once. type: above | below | move (percent from ref, either way). */
export function rings(a, price) {
  if (a.rang) return false;
  if (a.type === 'above') return price >= a.value;
  if (a.type === 'below') return price <= a.value;
  return a.ref > 0 && Math.abs(price / a.ref - 1) * 100 >= a.value;
}
