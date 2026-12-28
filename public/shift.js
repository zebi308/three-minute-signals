// The price display shared by both pages: spot gold, the user's MT5 broker, or the raw contract. The choice and the match are shared too.
import { PriceMap, VIEWS } from './price.js';
import { metalsOpen } from './engine.js';
const $ = id => document.getElementById(id);
const get = (k, d) => { try { return JSON.parse(localStorage.getItem(`g5:${k}`)) ?? d; } catch { return d; } }, put = (k, v) => { try { localStorage.setItem(`g5:${k}`, JSON.stringify(v)); } catch { /* private mode */ } };
/** page: { gold(): is gold on screen, now(), live(): is data live, book(): {bid, ask} or null, changed(): redraw everything } */
export function priceShift(page) {
  const map = new PriceMap(get('map', {})), saved = get('view', 'spot');
  const me = { off: 0, known: false, view: VIEWS[saved] ? saved : 'spot', map, tick(b) { if (page.gold()) map.tick((b.bid + b.ask) / 2, b.t); }, apply, own: () => me.view === 'contract' || !me.known };
  /** Redraws only when the shift has really moved, so the chart doesn't twitch. */
  function apply(force) {
    const x = page.gold() ? map.shift(me.view) : 0, now = x !== null, to = x ?? 0;
    if (!force && now === me.known && Math.abs(to - me.off) < 0.3) return;
    me.off = to; me.known = now; show(); page.changed();
  }
  function show() { const g = page.gold(); $('match').hidden = !g || me.view !== 'mt5'; $('toMt5').hidden = !g || me.view === 'mt5'; $('view').closest('label').hidden = !g; $('view').value = me.view; }
  function setView(v) { me.view = v; put('view', v); apply(true); }
  async function spot() {
    if (!page.gold()) return;
    try {
      const r = await fetch('https://api.gold-api.com/price/XAU', { signal: AbortSignal.timeout(8000) }), d = await r.json(), at = Date.parse(d.updatedAt), now = page.now();
      if (page.gold() && d.price > 0 && now - at < 120_000 && metalsOpen(now)) { map.spot(d.price, at); put('map', map.saved); apply(); } // a closed market's last price says nothing about the gap
    } catch { /* the last known gap stays in use */ }
  }
  $('view').innerHTML = Object.entries(VIEWS).map(([v, n]) => `<option value="${v}">${n}</option>`).join('');
  $('view').onchange = e => setView(e.target.value);
  $('toMt5').onclick = () => { setView('mt5'); $('mt5').focus(); };
  $('match').onsubmit = e => {
    e.preventDefault(); const now = page.now();
    const bad = !page.live() ? 'Wait for live prices first' : !metalsOpen(now) ? 'Gold is closed. Match when it opens' : map.match(+$('mt5').value, page.book()?.bid, now);
    $('matchNote').className = bad ? 'sell' : 'buy'; $('matchNote').textContent = bad || 'Matched. If it drifts from MT5, enter the price again.';
    if (!bad) { put('map', map.saved); $('mt5').value = ''; apply(true); }
  };
  setTimeout(spot, 2500); setInterval(spot, 15_000); addEventListener('online', spot);
  return me;
}
