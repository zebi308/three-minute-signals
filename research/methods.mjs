// node research/methods.mjs SYMBOL. Rules were fixed before this ran; nothing here is tuned.
import { readFileSync, writeFileSync } from 'node:fs';
import { Engine, summarise } from '../public/engine.js';
const D = new URL('./data/', import.meta.url), sym = process.argv[2], base = JSON.parse(readFileSync(new URL(`${sym}.json`, D)));
const buf = readFileSync(new URL(`${sym}.bin`, D)), f = new Float64Array(buf.buffer, buf.byteOffset, buf.length / 8), TEST = base.span.test;
const pack = l => l.map(t => [t.t, t.side, +Math.abs(t.score).toFixed(4), +t.gross.toFixed(2), t.bars, t.why]);
const runs = []; for (const hold of [3, 60]) for (const s of ['ind', 'crt', 'smc', 'ict', 'all']) runs.push({ s, hold, e: new Engine(base, s, hold), out: [] });
for (let i = 0; i < f.length; i += 7) { const b = { t: f[i], o: f[i + 1], h: f[i + 2], l: f[i + 3], c: f[i + 4], v: f[i + 5], b: f[i + 6] }; for (const r of runs) { const x = r.e.onBar(b).exit; if (x) r.out.push(x); } }
const c = s => (s.n ? `${String(s.n).padStart(6)} gross ${s.gross.toFixed(2).padStart(6)} net ${s.mean.toFixed(2).padStart(7)} [${s.low.toFixed(2)}, ${s.high.toFixed(2)}] won ${s.winPct.toFixed(0)}%` : '     0');
const lines = [`${sym} (cost ${base.cost}bp)      before 1 Oct                                          | 1 Oct onwards`], res = {};
for (const r of runs) {
  const A = r.out.filter(x => x.t < TEST), B = r.out.filter(x => x.t >= TEST), a = summarise(A, base.cost), b = summarise(B, base.cost);
  lines.push(`  ${r.s} ${String(r.hold).padStart(2)}m ${c(a).padEnd(62)} | ${c(b)}${a.low > 0 && b.low > 0 ? '  <== PASS' : ''}`);
  res[`${r.s}-${r.hold}`] = { before: a, after: b, trades: pack(B) };
}
writeFileSync(new URL(`${sym}.methods.json`, D), JSON.stringify(res));
const same = res['ind-3'].trades.length === base.trades.length && res['ind-3'].trades.every((t, i) => t[0] === base.trades[i][0] && t[3] === base.trades[i][3]);
console.log(lines.join('\n') + `\n  indicator strategy unchanged by the refactor: ${same}`);
