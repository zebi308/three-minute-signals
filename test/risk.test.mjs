import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS, check, newsWindow, ratio, rings, size } from '../public/risk.js';
const quiet = Date.parse('2026-12-28T16:00Z'), base = { side: 1, age: 5, stopDist: 3, price: 3600, cost: 1.5, today: 1, now: quiet };
const failed = r => r.rules.filter(x => !x.ok).map(x => x.name);
test('size never loses more than the risk limit, or spends over a cap', () => {
  for (const stop of [0.5, 3, 40, 300]) for (const allowMargin of [true, false]) {
    const s = size({ ...DEFAULTS, allowMargin }, 3600, stop, 1.5);
    assert.ok(s.loss <= 25 + 1e-6 && s.value <= 2000 + 1e-6); if (!allowMargin) assert.ok(s.value <= 2500);
  }
  const s = size({ ...DEFAULTS, maxOrder: 1e9, allowMargin: true }, 3600, 3, 1.5); // 25 / (3 + 0.54)
  assert.equal(s.oz, 7.062); assert.equal(s.limit, 'your risk per trade');
  assert.equal(size(DEFAULTS, 3600, 3, 1.5).limit, 'your largest order');
  assert.equal(size({ ...DEFAULTS, maxOrder: 1e9 }, 3600, 3, 1.5).limit, 'your position cap');
});
test('each rule blocks on its own', () => {
  assert.equal(check(DEFAULTS, base).pass, true);
  assert.deepEqual(failed(check(DEFAULTS, { ...base, side: -1 })), ['Direction']);
  assert.equal(check({ ...DEFAULTS, allowShort: true }, { ...base, side: -1 }).pass, true);
  assert.deepEqual(failed(check(DEFAULTS, { ...base, age: 46 })), ['Timing']);
  assert.deepEqual(failed(check(DEFAULTS, { ...base, today: 11 })), ['Daily limit']);
  assert.deepEqual(failed(check({ ...DEFAULTS, budget: 10 }, base)), ['Order size']);
  assert.deepEqual(failed(check(DEFAULTS, { ...base, now: Date.parse('2026-12-28T13:30Z') })), ['News window']);
});
test('news windows follow New York through daylight saving, not weekends', () => {
  assert.ok(newsWindow(Date.parse('2026-07-08T12:30Z'))); assert.equal(newsWindow(Date.parse('2026-07-08T13:30Z')), null);
  assert.ok(newsWindow(Date.parse('2026-12-09T19:00Z'))); assert.equal(newsWindow(Date.parse('2026-12-12T13:30Z')), null);
});
test('alerts ring once at the level', () => {
  assert.ok(rings({ type: 'above', value: 10 }, 10)); assert.ok(!rings({ type: 'above', value: 10 }, 9.9)); assert.ok(rings({ type: 'below', value: 10 }, 9));
  assert.ok(rings({ type: 'move', value: 1, ref: 100 }, 99)); assert.ok(!rings({ type: 'move', value: 1, ref: 100 }, 100.5)); assert.ok(!rings({ type: 'above', value: 10, rang: 1 }, 12));
});
test('risk to reward works for both sides and counts costs', () => {
  const sell = ratio(3600, 3603, 3594, 0), buy = ratio(3600, 3597, 3606, 0);
  assert.equal(sell.gross, 2); assert.equal(buy.gross, 2); assert.equal(sell.net, 2);
  assert.ok(Math.abs(ratio(3600, 3603, 3594, 1.5).net - 5.46 / 3.54) < 1e-9);
  assert.ok(ratio(48000, 48040, 47960, 10.5).net < 0, 'costs larger than the reward');
});
