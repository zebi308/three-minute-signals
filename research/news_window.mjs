// Does skipping the usual US release windows help gold? Whole year, every method, 3-minute exits.
import { readFileSync } from 'node:fs';
import { Engine, summarise } from '../public/engine.js';
import { newsWindow } from '../public/risk.js';
const D = new URL('./data/', import.meta.url), m = JSON.parse(readFileSync(new URL('XAUUSDT.json', D)));
const buf = readFileSync(new URL('XAUUSDT.bin', D)), f = new Float64Array(buf.buffer, buf.byteOffset, buf.length / 8);
const runs = ['ind', 'crt', 'smc', 'ict', 'all'].map(k => ({ k, e: new Engine(m, k), out: [] }));
for (let i = 0; i < f.length; i += 7) { const b = { t: f[i], o: f[i + 1], h: f[i + 2], l: f[i + 3], c: f[i + 4], v: f[i + 5], b: f[i + 6] }; for (const r of runs) { const x = r.e.onBar(b).exit; if (x) r.out.push(x); } }
const c = s => `${String(s.n).padStart(6)} net ${s.mean.toFixed(2)}bp [${s.low.toFixed(2)}, ${s.high.toFixed(2)}] won ${s.winPct.toFixed(0)}%`;
for (const r of runs) console.log(r.k.padEnd(4), 'in window', c(summarise(r.out.filter(t => newsWindow(t.t)), m.cost)), ' | outside', c(summarise(r.out.filter(t => !newsWindow(t.t)), m.cost)));
