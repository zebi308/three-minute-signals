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
  /** on: { history(closedBars, formingBar), closed(bar), forming(bar), book({bid,ask}), status({state,lag,text}) } */
  constructor(symbol, on) {
    Object.assign(this, { symbol, on, dead: false, offset: 0, lag: null, lastT: 0, ready: false, loading: false, queue: [], socks: {}, seen: { market: 0, public: 0 }, tries: { market: 0, public: 0 } });
    this.#start();
  }
  now() { return Date.now() + this.offset; } // exchange time: the computer's own clock may be wrong
  stop() { this.dead = true; clearInterval(this.tick); clearInterval(this.sync); clearTimeout(this.retry); for (const w of Object.values(this.socks)) w?.close(); }

  async #start() {
    this.tick = setInterval(() => this.#check(), 500);
    this.sync = setInterval(() => this.#clock().catch(() => {}), 120_000);
    const s = this.symbol.toLowerCase();
    this.#open('market', `${WS}/market/stream?streams=${s}@kline_1m/${s}@markPrice@1s`);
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
      // two overlapping pages, about 49 hours: ICT needs all of yesterday
      const url = `/klines?symbol=${this.symbol}&interval=1m&limit=1500`;
      const [late, early] = await Promise.all([get(url), get(`${url}&endTime=${Math.round(this.now()) - 1450 * MIN}`), this.#clock()]);
      const raw = [...early.filter(k => k[0] < late[0][0]), ...late];
      if (this.dead) return;
      const bars = raw.map(k => ({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], b: +k[9] }));
      const forming = bars.at(-1).t + MIN > this.now() ? bars.pop() : null;
      this.lastT = bars.at(-1).t; this.ready = true;
      this.on.history(bars, forming);
      const q = this.queue; this.queue = [];
      q.forEach(k => this.#kline(k));
    } catch (e) {
      if (!this.dead) this.retry = setTimeout(() => this.#load(), 3000);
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
    if (b.t > this.lastT + MIN) { this.queue = [k]; this.#load(); return; } // missed a candle: rebuild from the exchange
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
