import test from 'node:test';
import assert from 'node:assert/strict';
import { PriceMap, shiftText } from '../public/price.js';
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);
test('spot gap uses the contract price at the time of the quote, not the latest', () => {
  const p = new PriceMap(); for (let i = 0; i <= 60; i++) p.tick(3600 + i, i * 1000);
  p.spot(3604, 10_000); near(p.shift('spot'), -6); near(p.shift('contract'), 0); assert.equal(p.shift('mt5'), null);
});
const feed = (p, from, n, spot, contract = 3600) => { for (let i = 0; i < n; i++) { const t = from + i * 30_000; p.tick(contract, t); p.spot(typeof spot === 'function' ? spot(i) : spot, t); } };
test('noisy or bad spot quotes barely move the gap', () => {
  const p = new PriceMap(); feed(p, 0, 20, i => (i === 7 ? 3570 : 3594 + [0.8, -0.8, 0.3, -0.3, 0][i % 5])); assert.ok(Math.abs(p.shift('spot') + 6) < 0.31);
});
test('an MT5 match shows exactly that price and does not slide with quote noise', () => {
  const p = new PriceMap(); p.tick(3600, 0); p.spot(3595.8, 9_999); assert.equal(p.match(3593.4, 3600, 10_000), '');
  for (let k = 0; k < 19; k++) { feed(p, 30_000 * (k + 1), 1, 3594 + (k % 2 ? 0.8 : -0.8)); near(3600 + p.shift('mt5'), 3593.4); }
});
test('after that it follows a lasting drift, also on a later visit', () => {
  const p = new PriceMap(); p.match(3593.4, 3600, 0); feed(p, 30_000, 20, 3594); near(p.shift('mt5'), -6.6);
  feed(p, 9e5, 20, 3592); near(p.shift('mt5'), -8.6);
  const q = new PriceMap(p.saved, 2e6); near(q.shift('mt5'), -8.6); feed(q, 2e6, 20, 3592); near(q.shift('mt5'), -8.6);
  near(new PriceMap(p.saved, 2e6 + 864e5).shift('mt5'), -6.6);
});
test('a wrong MT5 number is refused and changes nothing', () => {
  const p = new PriceMap({ total: -5.5 }); for (const x of [0, NaN, 359.3, 4000]) assert.ok(p.match(x, 3600, 1)); near(p.shift('mt5'), -5.5);
});
test('prices inside sentences shift, distances do not', () => assert.equal(shiftText('3600.10 to 3610.00, 3.86 away', -6, x => x.toFixed(2)), '3594.10 to 3604.00, 3.86 away'));
