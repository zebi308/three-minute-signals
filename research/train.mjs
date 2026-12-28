// node research/train.mjs SYMBOL  -> research/data/SYMBOL.json
// Learn weights on TRAIN, choose settings on TUNE, measure once on TEST.
import { readFileSync, writeFileSync } from 'node:fs';
import { Engine, Indicators, blocked, score, summarise, metalsOpen, FEATURES, HOLD_BARS } from '../public/engine.js';
const D = new URL('./data/', import.meta.url), sym = process.argv[2];
const metals = sym.startsWith('XA');
const COST = { XAUUSDT: 1.5 }[sym] ?? 10.5; // round-trip bp; gold uses the user's broker costs, the rest exchange taker fees
const TUNE = Date.UTC(2026, 7, 1), TEST = Date.UTC(2026, 9, 1), PRE = 300;

const buf = readFileSync(new URL(`${sym}.bin`, D));
const f = new Float64Array(buf.buffer, buf.byteOffset, buf.length / 8), bars = [];
for (let i = 0; i < f.length; i += 7) bars.push({ t: f[i], o: f[i + 1], h: f[i + 2], l: f[i + 3], c: f[i + 4], v: f[i + 5], b: f[i + 6] });
const at = t => { const i = bars.findIndex(b => b.t >= t); return i < 0 ? bars.length : i; };
const iTune = at(TUNE), iTest = at(TEST);

// ridge regression of the next 3-minute move (in ATRs) on the indicators
const K = FEATURES.length, A = Array.from({ length: K }, () => new Float64Array(K)), B = new Float64Array(K);
const ind = new Indicators(), rows = [];
for (let i = 0; i < iTune - HOLD_BARS - 1; i++) {
  const q = ind.push(bars[i]);
  if (blocked(q, { metals })) continue;
  const y = Math.max(-4, Math.min(4, (bars[i + HOLD_BARS].c - bars[i + 1].o) / q.atr));
  rows.push(q.x);
  for (let a = 0; a < K; a++) { B[a] += q.x[a] * y; for (let b = 0; b < K; b++) A[a][b] += q.x[a] * q.x[b]; }
}
for (let a = 0; a < K; a++) A[a][a] += rows.length * 0.01;
const M = A.map((r, i) => [...r, B[i]]);
for (let i = 0; i < K; i++) for (let j = 0; j < K; j++) if (j !== i) { const m = M[j][i] / M[i][i]; for (let k = i; k <= K; k++) M[j][k] -= m * M[i][k]; }
const weights = M.map((r, i) => r[K] / r[i]);
const mags = rows.map(x => Math.abs(score(x, { weights }).value)).sort((a, b) => a - b);

const run = (m, from, to) => {
  const e = new Engine(m), out = [];
  for (let i = Math.max(0, from - PRE); i < to; i++) { const r = e.onBar(bars[i]); if (r.exit && r.exit.t >= bars[from].t) out.push(r.exit); }
  return out;
};
let best = null; const tried = [];
for (const q of [0.9, 0.95, 0.98, 0.99]) for (const [stopAtr, targetAtr] of [[1.5, 1.5], [2, 2], [3, 3], [1.5, 2.5]]) {
  const m = { weights, metals, threshold: mags[Math.floor(mags.length * q)], stopAtr, targetAtr };
  const s = summarise(run(m, iTune, iTest), COST);
  tried.push({ q, stopAtr, targetAtr, n: s.n, gross: s.gross, mean: s.mean });
  if (s.n >= 300 && (!best || s.mean > best.s.mean)) best = { m, s, q };
}
const m = best.m, train = summarise(run(m, 0, iTune), COST), trades = run(m, iTest, bars.length), test = summarise(trades, COST);
writeFileSync(new URL(`${sym}.json`, D), JSON.stringify({ ...m, cost: COST, quantile: best.q, train, tune: best.s, test, tried,
  span: { from: bars[0].t, tune: TUNE, test: TEST, to: bars.at(-1).t },
  trades: trades.map(t => [t.t, t.side, +Math.abs(t.score).toFixed(4), +t.gross.toFixed(2), t.bars, t.why]) }));
const show = (k, s) => `  ${k.padEnd(6)} n ${String(s.n).padStart(6)}  right ${s.rightPct.toFixed(1)}%  gross ${s.gross.toFixed(2)}bp  net ${s.mean.toFixed(2)}bp [${s.low.toFixed(2)}, ${s.high.toFixed(2)}]  won after costs ${s.winPct.toFixed(1)}%`;
console.log([`${sym} cost ${COST}bp  top ${((1 - best.q) * 100).toFixed(0)}%  stop ${m.stopAtr} target ${m.targetAtr}`, show('train', train), show('tune', best.s), show('TEST', test),
  '  weights ' + weights.map((w, i) => `${FEATURES[i]} ${w.toFixed(3)}`).join(', ')].join('\n'));
