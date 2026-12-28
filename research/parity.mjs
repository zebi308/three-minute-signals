// The live REST feed must reproduce the published backtest trades exactly.
import { readFileSync } from 'node:fs';
import { Engine, MIN } from '../public/engine.js';
await Promise.all(['XAUUSDT', 'XAGUSDT', 'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT'].map(async s => {
  const m = JSON.parse(readFileSync(new URL(`../public/models/${s}.json`, import.meta.url)));
  const start = Date.UTC(2026, 11, 22), e = new Engine(m), got = [];
  for (let p = 0; p < 4; p++) {
    const r = await (await fetch(`https://fapi.binance.com/fapi/v1/klines?symbol=${s}&interval=1m&limit=1500&startTime=${start + p * 1500 * MIN}`)).json();
    for (const k of r) { const x = e.onBar({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], b: +k[9] }).exit; if (x) got.push(x); }
  }
  const from = start + 1500 * MIN, to = start + 5990 * MIN, A = got.filter(x => x.t > from && x.t < to), B = m.trades.filter(x => x[0] > from && x[0] < to);
  const same = A.filter(x => B.some(y => y[0] === x.t && y[1] === x.side && Math.abs(y[3] - x.gross) < 0.006)).length;
  console.log(s, 'live path', A.length, 'backtest', B.length, 'identical', same);
}));
