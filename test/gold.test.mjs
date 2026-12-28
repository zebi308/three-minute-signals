import test from 'node:test';
import assert from 'node:assert/strict';
import { M5, M15, Market, RR, STRATEGIES, goldDay, isOpen } from '../public/market.js';
import { Trader, inSession, netR, rank, stats } from '../public/trader.js';

// repeatable random gold-like candles, only while the market is open
function walk(days, seed = 7, start = Date.UTC(2026, 1, 1)) {
  const r = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) - 0.5, out = []; let p = 3500;
  for (let t = start; t < start + days * 864e5; t += M5) {
    if (!isOpen(t)) continue;
    const o = p, c = o + (r() + r() + r()) * 6; out.push({ t, o, c, h: Math.max(o, c) + Math.abs(r()) * 3, l: Math.min(o, c) - Math.abs(r()) * 3 }); p = c;
  }
  return out;
}
const bars = walk(150);
function play(list) {
  const m = new Market(), T = {}, log = []; for (const tf of ['M5', 'M15']) for (const k in STRATEGIES) T[`${tf}:${k}`] = { e: new Trader(), exits: [] };
  for (const b of list) { const s = m.push(b); for (const id in T) { const [tf, k] = id.split(':'), x = s[tf]?.[k]; if (x) log.push({ id, ...x }); const r = T[id].e.onBar(b, x); if (r.exit) T[id].exits.push(r.exit); } }
  return { m, T, log };
}
const full = play(bars), strip = l => JSON.stringify(l.map(({ id, side, stop, t, score }) => ({ id, side, stop, t, score })));

test('no look-ahead and no repainting: cutting off or changing the future never changes a past signal', () => {
  assert.ok(full.log.length > 500);
  for (const cut of [20000, 24001, 28002]) {
    const last = bars[cut - 1].t, past = full.log.filter(x => x.t <= last);
    assert.equal(strip(play(bars.slice(0, cut)).log), strip(past));
    const wild = bars.map((b, i) => (i < cut ? b : { ...b, o: b.o * 1.2, h: b.h * 1.3, l: b.l * 0.8, c: b.c * 1.1 }));
    assert.equal(strip(play(wild).log.filter(x => x.t <= last)), strip(past));
  }
});
test('M15 signals only appear when a 15-minute candle has closed', () => {
  const m = new Market();
  for (const b of bars.slice(0, 5000)) { const s = m.push(b); assert.ok(s.M5); if (s.M15) assert.equal((b.t + M5) % M15, 0); }
});
test('higher timeframe candles match the 5-minute candles inside them', () => {
  const m = new Market(); let cut = 0;
  for (const b of bars.slice(0, 9000)) m.push(b), cut = b.t;
  for (const tf of [M15, 12 * M5, 48 * M5]) for (const x of m.t[tf].w.slice(1)) {
    const inside = bars.filter(b => b.t >= x.t && b.t < x.t + tf);
    assert.deepEqual([x.o, x.h, x.l, x.c], [inside[0].o, Math.max(...inside.map(b => b.h)), Math.min(...inside.map(b => b.l)), inside.at(-1).c]);
    assert.ok(x.t + tf <= cut + M5);
  }
});
test('every trade can be rebuilt from the candles alone, with no overlaps and no more than 3 a day', () => {
  const at = new Map(bars.map((b, i) => [b.t, i])); let n = 0;
  for (const id in full.T) {
    let end = 0; const perDay = {};
    for (const x of full.T[id].exits) {
      n++; assert.ok(x.t >= end, 'overlap'); end = x.end;
      perDay[goldDay(x.t)] = (perDay[goldDay(x.t)] ?? 0) + 1; assert.ok(perDay[goldDay(x.t)] <= 3);
      assert.ok(full.log.some(s => s.id === id && s.t + M5 * (id.startsWith('M15') ? 3 : 1) === x.t && s.side === x.side), 'enters on the open after its signal closed');
      assert.equal(x.entry, bars[at.get(x.t)].o);
      assert.ok(Math.abs(x.side * (x.target - x.entry) - RR * x.side * (x.entry - x.stop)) < 1e-9);
      let px = null, why;
      for (let i = at.get(x.t); px === null; i++) {
        const b = bars[i];
        if (x.side > 0 ? b.l <= x.stop : b.h >= x.stop) [px, why] = [x.side > 0 ? Math.min(b.o, x.stop) : Math.max(b.o, x.stop), 'stop'];
        else if (x.side > 0 ? b.h >= x.target : b.l <= x.target) [px, why] = [x.target, 'target'];
        else if (!isOpen(b.t + M5)) [px, why] = [b.c, 'close'];
      }
      assert.deepEqual([x.exit, x.why], [px, why]);
    }
  }
  assert.ok(n > 300);
});
test('the daily loss limit and trade limit stop new trades', () => {
  const day = Date.UTC(2026, 5, 10, 8), bar = (i, l = 99.5) => ({ t: day + i * M5, o: 100, h: 100.5, l, c: 100 }), sig = { side: 1, stop: 99 };
  const play = risk => { const e = new Trader(risk); let taken = 0; for (let i = 0; i < 40; i++) { const r = e.onBar(bar(i, i % 2 ? 98 : 99.5), i % 2 ? null : sig); if (r.exit) taken++; } return [taken, e.refuse(day + 41 * M5)]; };
  assert.deepEqual(play({ maxDay: 3 }), [3, '3 trades already taken today']);
  const [n, why] = play({ maxDay: 50 }); assert.equal(n, 3); assert.match(why, /daily limit/);
});
test('sessions follow each city through its own clock changes', () => {
  assert.equal(inSession(Date.UTC(2026, 0, 14, 7, 30), 'london'), false); assert.equal(inSession(Date.UTC(2026, 6, 15, 7, 30), 'london'), true);
  assert.equal(inSession(Date.UTC(2026, 0, 14, 12, 30), 'ny'), false); assert.equal(inSession(Date.UTC(2026, 6, 15, 12, 30), 'ny'), true);
  assert.equal(inSession(Date.UTC(2026, 2, 18, 12, 30), 'overlap'), true); // US has changed its clocks, the UK has not
  assert.equal(inSession(Date.UTC(2026, 0, 14, 12, 30), 'overlap'), false);
});
test('results are in R after costs: a stop is exactly -1, and the statistics add up', () => {
  const T = (exit) => ({ side: 1, entry: 1000, stop: 990, exit });
  assert.ok(Math.abs(netR(T(990), 10) + 1) < 1e-12); assert.ok(Math.abs(netR(T(1020), 10) - 19 / 11) < 1e-12);
  const s = stats([T(1020), T(990), T(990), T(1020)], 0);
  assert.equal(s.win, 50); assert.equal(s.pf, 2); assert.equal(s.rr, 2); assert.equal(s.exp, 0.5); assert.equal(s.streak, 2);
  assert.ok(Math.abs(s.net - 100 * (1.005 ** 2 * 0.9975 ** 2 - 1)) < 1e-9); assert.ok(Math.abs(s.dd - 100 * (1 - 0.9975 ** 2)) < 1e-9);
});
test('ranking ignores strategies with too few trades', () => {
  const x = (id, n, win, exp) => ({ id, s: { n, win, pf: 1 + exp, exp, dd: 5 - exp } });
  assert.deepEqual(rank([x('a', 100, 40, 0.1), x('lucky', 4, 100, 2), x('b', 100, 45, 0.2)], 30).map(r => r.id), ['b', 'a']);
});
test('a signal is exactly a complete checklist', () => { for (const s of full.log) assert.ok(s.checks.length >= 4 && s.checks.every(c => c.ok) && s.score >= 0 && s.score <= 100); });
