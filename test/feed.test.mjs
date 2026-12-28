import test from 'node:test';
import assert from 'node:assert/strict';
import { MIN } from '../public/engine.js';
const T0 = Date.UTC(2026, 11, 28, 12, 0, 10), SKEW = 29000; // this computer runs 29 s fast, as the real one did
const tick = () => new Promise(r => setImmediate(r));

test('connection states: live, delayed, silent, dropped, missed candle', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: T0 + SKEW });
  AbortSignal.timeout = () => undefined;
  const server = () => Date.now() - SKEW, socks = []; let loads = 0, down = false;
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });
  globalThis.WebSocket = class { constructor(u) { this.u = u; this.readyState = 1; socks.push(this); } close() { this.readyState = 3; this.onclose?.(); } };
  globalThis.fetch = async u => {
    if (down) throw new Error('down');
    if (u.includes('/time')) return { ok: true, json: async () => ({ serverTime: server() }) };
    if (u.includes('endTime')) return { ok: true, json: async () => [] };
    loads++; const cur = Math.floor(server() / MIN) * MIN;
    return { ok: true, json: async () => Array.from({ length: 5 }, (_, i) => [cur - (4 - i) * MIN, 1, 1, 1, 1, 1, 0, 0, 0, 1]) };
  };
  const { Feed } = await import('../public/feed.js');
  let st, closed = [];
  const f = new Feed('X', { history() {}, closed: b => closed.push(b.t), forming() {}, book() {}, status: s => (st = s) });
  const flush = async () => { for (let i = 0; i < 12; i++) await tick(); };
  const cur = n => socks.filter(s => s.u.includes(`/${n}/`)).at(-1);
  const beat = (late = 0) => { for (const n of ['market', 'public']) if (cur(n).readyState === 1) cur(n).onmessage({ data: JSON.stringify({ data: { e: n === 'public' ? 'bookTicker' : 'markPriceUpdate', E: server() - late, b: 1, a: 1 } }) }); };
  const go = async (s, late, on = true) => { for (let i = 0; i < s; i++) { if (on) beat(late); t.mock.timers.tick(1000); await flush(); } };
  const kline = (T, x) => cur('market').onmessage({ data: JSON.stringify({ data: { e: 'kline', E: server(), k: { t: T, o: 1, h: 1, l: 1, c: 1, v: 1, V: 1, x } } }) });

  await flush(); await go(3);
  assert.equal(st.state, 'live'); assert.ok(Math.abs(st.lag) < 1100, `lag ${st.lag}`);
  await go(40, 6000); assert.equal(st.state, 'delayed');
  await go(60); assert.equal(st.state, 'live');
  await go(7, 0, false); assert.equal(st.state, 'offline');
  const before = socks.length; await go(8, 0, false); assert.ok(socks.length > before, 'silent sockets are replaced');
  await go(60); assert.equal(st.state, 'live');
  cur('public').close(); t.mock.timers.tick(500); assert.equal(st.state, 'offline');
  await go(60); assert.equal(st.state, 'live');
  const c = Math.floor(server() / MIN) * MIN, n = loads; kline(c + 5 * MIN, false); await flush();
  assert.equal(loads, n + 1, 'a missed candle reloads history'); assert.equal(closed.length, 0);
  navigator.onLine = false; t.mock.timers.tick(500); assert.equal(st.state, 'offline');
  f.stop();
});
