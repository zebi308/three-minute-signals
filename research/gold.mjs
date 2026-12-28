// node research/gold.mjs [train]   All six strategies on M5 and M15, same candles and costs for each. Rules were fixed before the test years were run.
import { readFileSync, writeFileSync } from 'node:fs';
import { H1, Market, STRATEGIES, TFS, isOpen } from '../public/market.js';
import { COSTS, RISK, SESSIONS, Trader, netR, rank, stats } from '../public/trader.js';
export const TEST = Date.UTC(2024, 0, 1), KEYS = Object.keys(TFS).flatMap(tf => Object.keys(STRATEGIES).map(k => ({ id: `${tf}:${k}`, tf, k })));
/** Every session is run separately, because skipping a trade changes which ones follow it. */
export function run(bars, sessions = ['all'], from = 0) {
  const m = new Market(), T = []; for (const x of KEYS) for (const s of sessions) T.push({ ...x, s, e: new Trader({ session: s }), out: [], signals: 0 });
  for (const b of bars) { if (!isOpen(b.t)) continue; const sig = m.push(b); for (const x of T) { const r = x.e.onBar(b, sig[x.tf]?.[x.k]); if (r.signal) x.signals++; if (r.exit && r.exit.t >= from) x.out.push(r.exit); } }
  return T;
}
export function load(name) { const b = readFileSync(new URL(`./data/${name}`, import.meta.url)), f = new Float64Array(b.buffer, b.byteOffset, b.length / 8), out = []; for (let i = 0; i < f.length; i += 6) out.push({ t: f[i], o: f[i + 1], h: f[i + 2], l: f[i + 3], c: f[i + 4] }); return out; }
/** Binance's 1-minute gold contract as 5-minute candles. */
export function loadProxy() { const b = readFileSync(new URL('./data/XAUUSDT.bin', import.meta.url)), f = new Float64Array(b.buffer, b.byteOffset, b.length / 8), out = []; for (let i = 0; i < f.length; i += 7) { const t = Math.floor(f[i] / 3e5) * 3e5, x = out.at(-1); if (x?.t === t) { x.h = Math.max(x.h, f[i + 2]); x.l = Math.min(x.l, f[i + 3]); x.c = f[i + 4]; } else out.push({ t, o: f[i + 1], h: f[i + 2], l: f[i + 3], c: f[i + 4] }); } return out; }
const show = s => (s.n ? `${String(s.n).padStart(5)} win ${s.win.toFixed(1)}% pf ${(s.pf ?? 0).toFixed(2)} rr ${(s.rr ?? 0).toFixed(2)} exp ${s.exp.toFixed(3).padStart(6)}R [${s.low.toFixed(3)},${s.high.toFixed(3)}] net ${s.net.toFixed(1).padStart(6)}% dd ${s.dd.toFixed(1).padStart(4)}% streak ${s.streak}` : '    0');
if (/\/gold\.mjs$/.test(process.argv[1])) {
  const trainOnly = process.argv[2] === 'train', bars = load('XAUUSD.m5.bin').filter(b => !trainOnly || b.t < TEST), t0 = Date.now();
  const T = run(bars);
  for (const x of T.filter(x => x.s === 'all')) { const A = x.out.filter(t => t.t < TEST), B = x.out.filter(t => t.t >= TEST); console.log(x.id.padEnd(11), 'TRAIN', show(stats(A)), '| gross', stats(A, 0).exp?.toFixed(3), trainOnly ? JSON.stringify(A.reduce((o, t) => (o[t.why] = (o[t.why] || 0) + 1, o), {})) : `\n            TEST  ${show(stats(B))} | gross ${stats(B, 0).exp?.toFixed(3)}`); }
  console.log(((Date.now() - t0) / 1000).toFixed(0) + 's');
}
