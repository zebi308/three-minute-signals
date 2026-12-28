# 3-Minute Signals

Live BUY / SELL / HOLD dashboard for 2-3 minute trades, using real-time Binance futures data in the browser. It never places orders.

**Test result: on unseen data (1 Oct to 27 Dec 2026) every method lost money after costs on all six instruments.** Treat it as a practice and research tool.

- `public/` is the whole app: static files, no server and no API key.
- `public/engine.js` holds the rules. The live app and the backtest both import it.
- Published to GitHub Pages from the `gh-pages` branch.
- `npm test` checks the engine and the connection handling.

## The methods
Pick one, or "All together" (at least two agree within 5 candles and none disagree).

- **Indicators:** described below.
- **CRT:** the current 15-minute candle runs one end of the previous 15-minute range, then a 1-minute candle closes back inside. Exit at the middle of the range.
- **SMC:** after a break of structure (BOS) or change of character (CHoCH), price returns to an order block or fair value gap, in discount for buys or premium for sells.
- **ICT:** price sweeps yesterday's, the Asian session's or the last hour's high or low, structure shifts, then price returns to a fair value gap during a London, New York or Silver Bullet window.

Traders define CRT, SMC and ICT differently. These are one fixed set of rules, in `public/structure.js`, chosen before testing and not tuned. A 60-minute hold was also tested and lost money too.

## Gold risk desk
Shown for gold only. Sizing, PASS/BLOCK checks and price alerts are adapted from the budget, risk, alerts and news skills in [trader-skill](https://github.com/Jakeschincariol/trader-skill) (MIT, Jake Schincariol). Its other skills cover stocks only (fund filings, Congress trades, company accounts, tax lots) and don't apply to gold.

The rules are in `public/risk.js`. They limit losses; they don't predict prices. The news windows are the usual US release times, not a live calendar, and skipping them made no clear difference over a year of gold (`node research/news_window.mjs`).

## How an indicator signal is made
Eleven indicator readings (EMA, RSI, MACD, Bollinger, momentum, price action, order flow, volume) are weighted by a regression fitted to past 3-minute moves. A signal fires when a 1-minute candle closes and the combined score passes a threshold. It enters at the next open and leaves at the exit price, the stop, or after 3 minutes. If a candle touches both stop and exit, it counts as a stop.

Confidence is the share of past test signals that made money after your costs: the 300 closest in strength for indicators, or all in the same direction for the other methods.

## Re-run the backtest
    python3 research/download.py 2026-12-27     # last full UTC day; needs certifi
    for s in XAUUSDT XAGUSDT BTCUSDT ETHUSDT SOLUSDT XRPUSDT; do node research/train.mjs $s; done
    for s in XAUUSDT XAGUSDT BTCUSDT ETHUSDT SOLUSDT XRPUSDT; do node research/methods.mjs $s; done
    python3 research/publish.py                 # writes public/models/
    node research/parity.mjs                    # live feed must reproduce the backtest

Weights are fitted up to 31 Jul, settings chosen on Aug-Sep, and results measured once from 1 Oct. If you change the rules, move those dates forward and test on new data: the current test period has now been seen.
