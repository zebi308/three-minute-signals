// The live REST feed must reproduce the published backtest trades exactly.
import { readFileSync } from 'node:fs';
import { Engine, MIN } from '../public/engine.js';
await Promise.all(['XAUUSDT', 'XAGUSDT', 'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT'].map(async s => {
  const m = JSON.parse(readFileSync(new URL(`../public/models/${s}.json`, import.meta.url)));
  const start = Date.UTC(2026, 11, 22), keys = ['ind', 'crt', 'smc', 'ict', 'all'], es = keys.map(k => new Engine(m, k)), gots = keys.map(() => []);
  const others = JSON.parse(readFileSync(new URL(`../public/models/${s}.methods.json`, import.meta.url)));
  for (let p = 0; p < 4; p++) {
    const r = await (await fetch(`https://fapi.binance.com/fapi/v1/klines?symbol=${s}&interval=1m&limit=1500&startTime=${start + p * 1500 * MIN}`)).json();
    for (const k of r) { const bar = { t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], b: +k[9] }; es.forEach((e, i) => { const x = e.onBar(bar).exit; if (x) gots[i].push(x); }); }
  }
  const line = keys.map((k, i) => {
    const got = gots[i], trades = k === 'ind' ? m.trades.map(x => [x[0], x[1], x[3]]) : others[k];
    const from = start + 2900 * MIN, to = start + 5990 * MIN, A = got.filter(x => x.t > from && x.t < to), B = trades.filter(x => x[0] > from && x[0] < to);
  const same = A.filter(x => B.some(y => y[0] === x.t && y[1] === x.side && Math.abs(y[2] - x.gross) < 0.006)).length;
    return `${k} ${same}/${B.length}${A.length === B.length ? '' : ` (live ${A.length})`}`;
  });
  console.log(s, 'identical trades:', line.join('  '));
}));
