# Why DOGE was missed on December 16, 2026

All timestamps use UTC. This is a historical reconstruction from [Coinbase daily DOGE candles](https://api.exchange.coinbase.com/products/DOGE-USD/candles?granularity=86400&start=2026-03-01T00:00:00Z&end=2026-12-22T00:00:00Z), [four-hour DOGE candles](https://api.coinbase.com/api/v3/brokerage/market/products/DOGE-USD/candles?start=1793577600&end=1797897600&granularity=FOUR_HOUR&limit=300) and [daily BTC candles](https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=86400&start=2026-03-01T00:00:00Z&end=2026-12-22T00:00:00Z). The exact screen, timeframe and broker log from the original decision were unavailable.

## What the desk knew

At the December 15 close DOGE was $0.04413, down 9.0% in seven days. Daily RSI (14) was 28.9. An overbought label could reflect another timeframe or a later reading. The coin detail screen uses a threshold of 70, while the crypto analyst scores RSI as a supporting factor. [Fidelity's RSI guide](https://www.fidelity.com/learning-center/trading-investing/technical-analysis/technical-indicator-guide/RSI) explains why readings can persist during a strong trend.

The desk required a daily breakout above the prior 20-day high of $0.06076 and 50-day exponential average near $0.05911. Bitcoin was about 36% below its 200-day average. The earlier recovery watch also required an uptrend. Relaxing RSI alone would not have triggered an entry.

## A separate observation rule

The new observer checks unheld crypto assets independently of breakout permission. It requires a previous daily RSI at or below 35 and a seven-day loss of at least 5%. A completed four-hour candle must touch or undercut the preceding six candles' low, close above its open and the previous close, finish in the top third of its range and record at least 70% of the preceding six bars' average volume.

The first alert was possible at 20:00 on December 16. The low had been $0.04255 and the alert close was $0.04359. A later close above $0.04368 confirmed follow-through at 00:00 on December 17. A retest of the low cancels the watch. Confirmation must occur within three bars. Alerts have a 72-hour same-symbol cooldown. Data gaps block evaluation.

Open Trading Desk → DOGE replay to step through the example. Overview shows active alerts, History retains observed alerts and Research contains the underlying screens. External alerts follow the existing signal notification preference under Alert settings. The site must be running to observe a new candle. The observer has no path to submit orders.

## Would automatically buying work?

The nine-market test used 2,400 four-hour bars per asset from November 17, 2025 through December 21, 2026. It reserved 60 days for indicator warm-up, aggregated daily closes and omitted observations without 72 hours of subsequent data. It modeled the next open, an exit 72 hours later and 0.9% fees plus 0.1% slippage per side. This is an event study without portfolio constraints or stops. Alerts in different assets can coincide. Returns apply to the hypothetical position.

- December 16 DOGE gained 12.06% net from $0.04357 to $0.04981. The December 8 DOGE example lost 5.80%.
- DOGE had three positive results out of eight, averaging −1.97% after costs.
- Across all nine assets, 25 of 82 results were positive. The average net move was −2.47%.

The rule was designed after examining December 16. The test includes it, so this is exploratory evidence. No automatic rebound buying was enabled. Reproduce the results in the updated source package with `node scripts/rebound-replay.mjs scripts/rebound-data`. Run the nine regression tests with `node --test scripts/desk.test.mjs`.
