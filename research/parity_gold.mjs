// The live page starts from about 60 days of candles, the backtest from years of them. Both must give the same signals.
import { STRATEGIES, Market, isOpen } from '../public/market.js';
import { load, loadProxy } from './gold.mjs';
const sig = (bars, from) => { const m = new Market(), out = []; for (const b of bars) { if (!isOpen(b.t)) continue; const s = m.push(b); if (b.t >= from) for (const tf of ['M5', 'M15']) for (const k in STRATEGIES) if (s[tf]?.[k]) out.push([b.t, tf, k, s[tf][k].side, s[tf][k].stop.toFixed(4), s[tf][k].score].join()); } return out; };
for (const [name, all] of [['spot', load('XAUUSD.m5.bin').filter(b => b.t > Date.UTC(2025, 5, 1))], ['Binance contract', loadProxy()]]) for (const back of [0, 40, 80, 120]) {
  const end = all.at(-1).t - back * 864e5, bars = all.filter(b => b.t <= end), from = end - 20 * 864e5, full = sig(bars, from), live = sig(bars.filter(b => b.t > end - 60 * 864e5), from);
  const F = new Set(full), L = new Set(live); console.log(name.padEnd(17), new Date(end).toISOString().slice(0, 10), full.length, 'signals, only in backtest', full.filter(x => !L.has(x)).length, 'only live', live.filter(x => !F.has(x)).length);
}
