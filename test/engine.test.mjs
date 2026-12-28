import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { Structure } from '../public/structure.js';
import { Engine, Indicators, MIN, WARMUP, blocked, decide, metalsOpen, summarise } from '../public/engine.js';
const dir = new URL('../public/models/', import.meta.url);
const model = JSON.parse(readFileSync(new URL('BTCUSDT.json', dir)));
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const t0 = Date.UTC(2026, 9, 7, 12);
const make = n => { let c = 100; return Array.from({ length: n }, (_, i) => { const o = c; c += (rnd() - 0.5) * 0.2; return { t: t0 + i * MIN, o, c, h: Math.max(o, c) + rnd() * 0.05, l: Math.min(o, c) - rnd() * 0.05, v: 10 + rnd() * 10, b: 5 + rnd() * 5 }; }); };
const loose = { ...model, threshold: 0.005 };
const replay = (bars, m = loose, k = 'ind') => { const e = new Engine(m, k); return bars.map(b => e.onBar(b).exit).filter(Boolean); };

test('no look-ahead: changing later candles never changes earlier trades', () => {
  const a = make(1500), b = a.map((x, i) => (i > 1000 ? { ...x, c: x.c * 2, h: x.h * 2, o: x.o * 2, l: x.l * 2 } : x));
  const cut = a[995].t, f = l => l.filter(x => x.t < cut);
  assert.ok(f(replay(a)).length > 20); assert.deepEqual(f(replay(a)), f(replay(b)));
});
test('previewing a forming candle does not disturb the engine', () => {
  const p = new Indicators(), q = new Indicators();
  for (const b of make(300)) { p.peek({ ...b, c: b.c + 1 }); assert.deepEqual(p.peek(b), p.peek(b)); assert.deepEqual(p.push(b), q.push(b)); }
});
test('a candle that touches stop and target counts as a stop', () => {
  const e = new Engine(loose), bars = make(400); let i = 0;
  while (!e.pending) e.onBar(bars[i++]);
  const b = bars[i], side = e.pending.side, r = e.onBar({ ...b, h: b.o + 50, l: b.o - 50 });
  assert.equal(r.exit.why, 'stop'); assert.ok(r.exit.gross < 0); assert.equal(r.exit.side, side); assert.equal(r.exit.entry, b.o);
});
test('trades never outlast three candles or overlap', () => {
  const x = replay(make(3000)); assert.ok(x.every(t => t.bars <= 3));
  for (let i = 1; i < x.length; i++) assert.ok(x[i].t >= x[i - 1].t + x[i - 1].bars * MIN);
});
test('a data gap forces a new warm-up', () => {
  const b = make(300), s = new Indicators(); b.slice(0, 200).forEach(x => s.push(x));
  const o = s.push(b[210]); assert.equal(o.ready, false); assert.match(blocked(o, model), /Warming/); assert.equal(decide(o, model).side, 0); assert.ok(WARMUP > 100);
});
test('metals hours follow New York time in summer and winter', () => {
  for (const [d, open] of [['2026-07-10T20:30Z', 1], ['2026-07-10T21:30Z', 0], ['2026-12-11T21:30Z', 1], ['2026-12-11T22:30Z', 0], ['2026-12-12T12:00Z', 0], ['2026-12-13T22:30Z', 0], ['2026-12-13T23:30Z', 1], ['2026-12-15T22:30Z', 0]]) assert.equal(metalsOpen(Date.parse(d)), !!open, d);
});
test('costs are subtracted and published test results match their trades', () => {
  assert.equal(summarise([{ gross: 5 }, { gross: 1 }], 2).mean, 1);
  for (const f of readdirSync(dir).filter(x => !x.includes('methods') && x !== 'gold.json')) { const m = JSON.parse(readFileSync(new URL(f, dir))), s = summarise(m.trades.map(x => ({ gross: x[3] })), m.cost); assert.ok(Math.abs(s.mean - m.test.mean) < 0.01, f); assert.ok(m.trades[0][0] >= m.span.test); }
});

test('CRT, SMC, ICT and combined signals have no look-ahead', () => {
  const a = make(6000), b = a.map((x, i) => (i > 5000 ? { ...x, c: x.c * 2, h: x.h * 2, o: x.o * 2, l: x.l * 2 } : x)), cut = a[4995].t;
  for (const k of ['crt', 'smc', 'ict', 'all']) { const f = l => l.filter(x => x.t < cut), A = f(replay(a, loose, k)); assert.ok(A.length > 3, `${k} ${A.length}`); assert.deepEqual(A, f(replay(b, loose, k)), k); }
});
const bar = (i, o, h, l, c) => ({ t: t0 + i * MIN, o, h, l, c, v: 1, b: 0.5 });
test('CRT fires once when the last 15-minute low is swept and reclaimed', () => {
  const s = new Structure(); let r;
  for (let i = 0; i < 15; i++) s.push(bar(i, 100, 101, 99, 100), 0.5);
  r = s.push(bar(15, 99.5, 99.6, 98.5, 98.8), 0.5); assert.equal(r.crt, null, 'still below the low');
  r = s.push(bar(16, 98.8, 99.4, 98.7, 99.3), 0.5); assert.equal(r.crt.side, 1); assert.ok(Math.abs(r.crt.target - 0.7) < 1e-9); assert.ok(Math.abs(r.crt.stop - 0.85) < 1e-9);
  assert.equal(s.push(bar(17, 99.3, 99.5, 98.9, 99.4), 0.5).crt, null);
});
test('SMC marks a fair value gap and drops it once price closes through', () => {
  const s = new Structure(); s.push(bar(0, 100, 100.5, 99.5, 100), 1); s.push(bar(1, 100, 103, 100, 103), 1); s.push(bar(2, 103, 104, 102, 104), 1);
  const z = s.zones.find(x => x.kind === 'Fair value gap'); assert.deepEqual([z.side, z.lo, z.hi], [1, 100.5, 102]);
  s.push(bar(3, 104, 104, 99, 99.2), 1); assert.ok(!s.zones.includes(z));
});
