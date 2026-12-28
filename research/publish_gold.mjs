// node research/publish_gold.mjs   Writes public/models/gold.json: every number on the page's backtest dashboard comes from here.
import { mkdirSync, writeFileSync } from 'node:fs';
import { COSTS, LEAD, RISK, SESSIONS, leaders, netR, rank, slot, stats } from '../public/trader.js';
import { KEYS, TEST, load, loadProxy, run } from './gold.mjs';
const r4 = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? +v.toFixed(4) : v]));
/** What following the 2-hourly "best right now" pick would have done: only trades that start while their strategy is on top. */
export function follow(byId, from, to, place = 0) {
  const all = Object.entries(byId).flatMap(([id, l]) => l.filter(t => t.t >= from && t.t < to).map(t => ({ id, ...t }))).sort((a, b) => a.t - b.t);
  const out = [], memo = new Map(); let free = 0;
  for (const t of all) { const s = slot(t.t); if (!memo.has(s)) memo.set(s, leaders(byId, s, RISK.cost)[place]?.id); if (memo.get(s) === t.id && t.t >= free) { out.push(t); free = t.end; } }
  return out;
}
export function publish(T, bars) {
  const from = bars[0].t, to = bars.at(-1).t, R = {}, all = Object.fromEntries(T.filter(x => x.s === 'all').map(x => [x.id, x.out])), start = from + 90 * 864e5;
  for (const x of T) { const A = x.out.filter(t => t.t < TEST), B = x.out.filter(t => t.t >= TEST); (R[x.id] ??= {})[x.s] = COSTS.map(([c]) => ({ train: r4(stats(A, c)), test: r4(stats(B, c)), all: r4(stats(x.out, c)) })); }
  const curve = {}; for (const id in all) { let eq = 1; const m = new Map(); for (const t of all[id]) { eq *= 1 + (netR(t, RISK.cost) * RISK.riskPct) / 100; const d = new Date(t.end); m.set(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000, +(100 * (eq - 1)).toFixed(2)); } curve[id] = [...m]; }
  const every = Object.values(all).flat().filter(t => t.t >= TEST), bands = [[0, 39], [40, 59], [60, 79], [80, 100]].map(([a, z]) => ({ a, z, ...r4(stats(every.filter(t => t.score >= a && t.score <= z))) }));
  const lead = { train: r4(stats(follow(all, start, TEST))), test: r4(stats(follow(all, TEST, to + 1))), second: r4(stats(follow(all, TEST, to + 1, 1))) };
  const px = loadProxy(), P = run(px), proxy = { from: px[0].t, to: px.at(-1).t, res: Object.fromEntries(P.map(x => [x.id, r4(stats(x.out))])) };
  const out = { made: to, from, test: TEST, to, risk: RISK, costs: COSTS, R, curve, bands, lead, proxy };
  mkdirSync(new URL('../public/models/', import.meta.url), { recursive: true }); writeFileSync(new URL('../public/models/gold.json', import.meta.url), JSON.stringify(out));
  const f = s => (s.n ? `${s.n} trades, win ${s.win.toFixed(1)}%, pf ${s.pf?.toFixed(2)}, exp ${s.exp.toFixed(3)}R [${s.low.toFixed(3)}, ${s.high.toFixed(3)}], net ${s.net.toFixed(1)}%, dd ${s.dd.toFixed(1)}%` : 'none');
  console.log('\nFollow the 2-hourly leader  train', f(lead.train), '\n                            test ', f(lead.test), '\n              second place  test ', f(lead.second));
  console.log('Score bands (test)'); for (const b of bands) console.log(` ${b.a}-${b.z}`, f(b));
  console.log('Binance contract', new Date(proxy.from).toISOString().slice(0, 10), 'to', new Date(proxy.to).toISOString().slice(0, 10)); for (const id in proxy.res) console.log(' ', id.padEnd(11), f(proxy.res[id]));
  for (const tf of ['M5', 'M15']) console.log(tf, 'rank:', rank(KEYS.filter(x => x.tf === tf).map(x => ({ id: x.k, s: R[x.id].all[0].all, oos: R[x.id].all[0].test })), 100).map(x => `${x.id}(${x.points})`).join(' '));
  const good = []; for (const id in R) for (const s in R[id]) { const { train: a, test: b } = R[id][s][0]; if (a.exp > 0 || b.exp > 0) good.push(`${id} ${s}: train ${a.exp}R n${a.n}, test ${b.exp}R n${b.n} [${b.low}, ${b.high}]${a.exp > 0 && b.exp > 0 ? ' BOTH' : ''}${a.low > 0 && b.low > 0 ? ' PROVEN' : ''}`); }
  console.log('Above zero after costs in either period, of', Object.keys(R).length * Object.keys(SESSIONS).length, 'combinations:\n ' + good.join('\n '));
}
const bars = load('XAUUSD.m5.bin'); publish(run(bars, Object.keys(SESSIONS)), bars);
