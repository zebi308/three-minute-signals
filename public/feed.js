// Real-time Binance USD-M futures data, straight from the exchange to the browser.
import { MIN } from './engine.js';
const REST = 'https://fapi.binance.com/fapi/v1', WS = 'wss://fstream.binance.com';
const QUIET = 5000, BOOK_QUIET = 10000, MAX_LAG = 3000;

async function get(path) {
  const r = await fetch(REST + path, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`Exchange replied ${r.status}`);
  return r.json();
}

export class Feed {
  /** opts: candle interval and how many days to load. The default is 1-minute candles over about 49 hours.
   *  on: { history(closedBars, formingBar), closed(bar), forming(bar), book({bid,ask}), status({state,lag,text}) } */
  constructor(symbol, on, { interval = '1m', step = MIN, days = 2 } = {}) {
    Object.assign(this, { symbol, on, interval, step, pages: Math.max(2, Math.ceil(days * 864e5 / (1450 * step))), fails: 0, dead: false, offset: 0, lag: null, lastT: 0, ready: false, loading: false, queue: [], socks: {}, seen: { market: 0, public: 0 }, tries: { market: 0, public: 0 } });
    this.#start();
  }
  now() { return Date.now() + this.offset; } // exchange time: the computer's own clock may be wrong
  stop() { this.dead = true; clearInterval(this.tick); clearInterval(this.sync); clearTimeout(this.retry); for (const w of Object.values(this.socks)) w?.close(); }

  async #start() {
    this.tick = setInterval(() => this.#check(), 500);
    this.sync = setInterval(() => this.#clock().catch(() => {}), 120_000);
    const s = this.symbol.toLowerCase();
    this.#open('market', `${WS}/market/stream?streams=${s}@kline_${this.interval}/${s}@markPrice@1s`);
    this.#open('public', `${WS}/public/stream?streams=${s}@bookTicker`);
    this.#load();
  }
  async #clock() {
    const a = Date.now(), { serverTime } = await get('/time'), b = Date.now();
    this.offset = serverTime - (a + b) / 2;
    this.synced = true;
  }
  async #load() {
    if (this.loading || this.dead) return;
    this.loading = true; this.ready = false;
    try {
      // overlapping pages, newest first; after a dropout only the missing part is fetched again
      const url = `/klines?symbol=${this.symbol}&interval=${this.interval}&limit=1500`, now = Math.round(this.now());
      const need = this.kept ? Math.min(this.pages, Math.ceil((now - this.kept.at(-1).t) / (1450 * this.step)) + 1) : this.pages;
      const got = await Promise.all([this.#clock(), ...Array.from({ length: need }, (_, i) => get(i ? `${url}&endTime=${now - i * 1450 * this.step}` : url))]);
      if (this.dead) return;
      const all = new Map((this.kept ?? []).map(b => [b.t, b]));
      for (const page of got.slice(1).reverse()) for (const k of page) all.set(k[0], { t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], b: +k[9] });
      const bars = [...all.values()].sort((a, b) => a.t - b.t);
      const forming = bars.at(-1).t + this.step > this.now() ? bars.pop() : null;
      this.lastT = bars.at(-1).t; this.ready = true; this.fails = 0;
      if (this.step > MIN) this.kept = bars.slice();
      this.on.history(bars, forming);
      const q = this.queue; this.queue = [];
      q.forEach(k => this.#kline(k));
    } catch (e) {
      if (!this.dead) this.retry = setTimeout(() => this.#load(), Math.min(60_000, 3000 * 2 ** this.fails++));
    } finally { this.loading = false; }
  }
  #open(name, url) {
    if (this.dead) return;
    const w = (this.socks[name] = new WebSocket(url));
    const opened = Date.now();
    this.seen[name] = opened;
    w.onmessage = m => {
      if (this.socks[name] !== w || this.dead) return;
      const d = JSON.parse(m.data).data;
      this.seen[name] = Date.now(); this.tries[name] = 0;
      this.lag = this.lag === null ? this.now() - d.E : this.lag * 0.9 + (this.now() - d.E) * 0.1;
      if (d.e === 'bookTicker') this.on.book({ bid: +d.b, ask: +d.a, t: d.E });
      else if (d.e === 'kline') this.#kline(d.k);
    };
    w.onclose = () => {
      if (this.socks[name] !== w || this.dead) return;
      this.socks[name] = null;
      setTimeout(() => this.#open(name, url), Math.min(15000, 500 * 2 ** this.tries[name]++));
    };
    w.reopen = () => { this.socks[name] = null; w.onclose = null; w.close(); this.#open(name, url); };
  }
  #kline(k) {
    if (!this.ready) { this.queue.push(k); if (this.queue.length > 500) this.queue.shift(); return; }
    const b = { t: k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c, v: +k.v, b: +k.V };
    if (b.t <= this.lastT) return;
    if (b.t > this.lastT + this.step) { this.queue = [k]; this.#load(); return; } // missed a candle: rebuild from the exchange
    if (k.x) { this.lastT = b.t; this.on.closed(b); } else this.on.forming(b);
  }
  #check() {
    const now = Date.now(), up = n => this.socks[n]?.readyState === 1, quiet = n => now - this.seen[n];
    // a socket can die silently, so replace one that has gone quiet
    for (const n of ['market', 'public']) if (this.socks[n] && quiet(n) > 12000) this.socks[n].reopen();
    let state, text;
    if (!navigator.onLine || !up('market') || !up('public')) [state, text] = this.wasLive || !navigator.onLine ? ['offline', 'Disconnected, reconnecting'] : ['connecting', 'Connecting'];
    else if (!this.ready || !this.synced || this.lag === null) [state, text] = ['connecting', 'Loading candles'];
    else if (quiet('market') > QUIET || quiet('public') > BOOK_QUIET) [state, text] = ['offline', 'No data arriving'];
    else if (this.lag > MAX_LAG) [state, text] = ['delayed', `Delayed ${(this.lag / 1000).toFixed(1)}s`];
    else { [state, text] = ['live', 'Live']; this.wasLive = true; }
    this.on.status({ state, text, lag: this.lag });
  }
}
