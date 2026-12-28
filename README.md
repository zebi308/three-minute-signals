# 3-Minute Signals

Live BUY / SELL / HOLD dashboard for 2-3 minute trades, using real-time Binance futures data in the browser. It never places orders.

**Test result: on unseen data (1 Oct to 27 Dec 2026) the signals lost money after costs on all six instruments.** Treat it as a practice and research tool.

- `public/` is the whole app: static files, no server and no API key.
- `public/engine.js` holds the rules. The live app and the backtest both import it.
- Published to GitHub Pages from the `gh-pages` branch.
- `npm test` checks the engine and the connection handling.

## How a signal is made
Eleven indicator readings (EMA, RSI, MACD, Bollinger, momentum, price action, order flow, volume) are weighted by a regression fitted to past 3-minute moves. A signal fires when a 1-minute candle closes and the combined score passes a threshold. It enters at the next open and leaves at the exit price, the stop, or after 3 minutes. If a candle touches both stop and exit, it counts as a stop.

Confidence is the share of the 300 most similar signals in the unseen test period that made money after your costs.

## Re-run the backtest
    python3 research/download.py 2026-12-27     # last full UTC day; needs certifi
    for s in XAUUSDT XAGUSDT BTCUSDT ETHUSDT SOLUSDT XRPUSDT; do node research/train.mjs $s; done
    cp research/data/*.json public/models/
    node research/parity.mjs                    # live feed must reproduce the backtest

Weights are fitted up to 31 Jul, settings chosen on Aug-Sep, and results measured once from 1 Oct. If you change the rules, move those dates forward and test on new data: the current test period has now been seen.
