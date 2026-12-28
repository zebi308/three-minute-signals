# Gold Signals

Live BUY / SELL / HOLD signals for gold on M5 and M15 from six strategies, in the browser. It never places orders or connects to an account.

**Test result: over 8 years of real XAUUSD prices, no strategy made a reliable profit after costs.** Treat it as a practice and research tool.

- `public/` is the whole site: static files, no server and no API key.
- `public/index.html` is the gold M5/M15 page. `public/scalp.html` is the earlier 3-minute page, with all six instruments, price alerts and its own backtest. Both pages share the price display (`shift.js`), so an MT5 match made on one applies to the other.
- `npm test` checks both.

## Prices: spot and contract
- **Backtest:** spot XAUUSD (HistData.com, bid prices), January 2019 to 13 November 2026.
- **Live signals:** Binance's gold contract, XAUUSDT. It tracks gold but is not spot, and usually sits a few dollars away. The page can show prices as spot XAUUSD (the default), matched to your MT5 broker, or as the raw contract. `price.js` does this by adding the current gap; signals and results don't change.
- The same rules were also run on the contract itself (December 2025 to December 2026).

## Files for the M5/M15 page
- `market.js`: builds M15, H1 and H4 from closed 5-minute candles; structure, order blocks, gaps, liquidity map, the six strategies and the score.
- `trader.js`: risk limits, sessions, costs, trades, statistics, ranking and the 2-hourly top pick.
- `gold.js`: the page. `feed.js`: exchange connection. `models/gold.json`: backtest results.

The live page and the backtest import the same `market.js` and `trader.js`. `node research/parity_gold.mjs` checks that they give identical signals.

## The strategies
A signal fires only when every line of its on-screen checklist is true at a candle close. Entry is the next 5-minute open.

| Strategy | Rule |
|---|---|
| CRT | Price runs one end of the last H1 candle (M5) or H4 candle (M15), then closes back inside |
| SMC | Return to an order block or gap with the structure, in discount or premium |
| ICT | Sweep, structure shift, return to a gap, inside a kill zone |
| ICT + CRT Hybrid | H4 trend, sweep, CRT, structure shift, gap, return to it, candle close |
| Order Block + Heatmap | H1 structure, rejection from an order block, more estimated liquidity ahead |
| Advanced Liquidity Hybrid | All nine conditions: the hybrid plus an order block, a rejection candle and room for 1:2 |

H4 trend means the 20 EMA against the 50 EMA with price on the same side. The liquidity map is estimated from past highs and lows; it is not order-book data. The 0 to 100 score adds fixed points for things that agree. It is not a chance of winning.

## Risk rules
0.25% risked per trade, 3 trades a day, 0.75% daily loss limit, target always twice the stop, one trade at a time, and everything closed by 17:00 New York. The stop goes beyond the structure; a stop wider than 5 ATR means no trade. If one candle touches both stop and target, it counts as a stop. Limits are counted per strategy. No martingale, no grid.

## Re-run the gold backtest
    python3 research/spot.py 2019 2026      # spot history; needs certifi
    node research/gold.mjs train            # training years only
    node research/publish_gold.mjs          # everything, writes public/models/gold.json
    node research/parity_gold.mjs           # live page must match the backtest

Training is 2019 to 2023 and testing is 2024 onwards. The rules were written before the test years were run and not changed afterwards. Those years have now been seen, so any new rule needs newer data. HistData is missing about 14% of 2023. Its clock is really 5 hours behind London, not fixed UTC-5 as documented; `spot.py` corrects this.

## Put it on GitHub Pages
1. Push the project to a public GitHub repository.
2. Publish the `public/` folder to a `gh-pages` branch: `git subtree split --prefix public -b gh-pages`, then `git push origin gh-pages`.
3. In the repository, open Settings, then Pages. Choose "Deploy from a branch", `gh-pages`, `/ (root)`, and save.
4. For later updates, commit and repeat step 2.

---

# The 3-minute page

Live BUY / SELL / HOLD dashboard for 2-3 minute trades, using real-time Binance futures data in the browser. It never places orders.

**Test result: on unseen data (1 Oct to 27 Dec 2026) every method lost money after costs on all six instruments.** Treat it as a practice and research tool.

- `public/engine.js` holds the rules. The live app and the backtest both import it.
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
