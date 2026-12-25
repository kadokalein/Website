# Promethea trading desk review

## What constrained the strategy

The original desk targeted 1% of equity at the stop, capped each live position at 25%, and allowed three positions with two per sector. The paper account already had a 3% combined stop-risk limit. The supplied project contains trading rules and historical candles. It contains no account-specific execution history to explain the reported $10 week.

The strategy trades daily closes. In the nine-coin replay, 347 candidates reached analysis, two failed, and 311 approvals ran into the crypto sector limit. The remaining 34 trades lasted an average of 27 days. Signals can repeat on successive days. Those 311 observations include overlapping bets and losses.

## What changed

Paper trading now allows four positions across sectors and up to 85% gross exposure at entry. The normal risk budget stays at 1%. Confirmed longs can use up to 1.15% with a 30% position ceiling. A rising trend requires price and the 20-day exponential moving average above the 50-day average, positive 30-day performance, volume at least 1.2 times normal and a close in the top 35% of the range. A supplied crypto Fear & Greed reading of 80 or more blocks the increase. A missing reading leaves the price and volume tests in force. These thresholds are experimental.

Paper stocks use 20% normally and 25% on confirmed trends. Pharma retains half risk and a 20% cap. Live standard caps are 25% per position, 75% overall and three positions. Expanded live caps are 30% for confirmed trends, 25% otherwise, 85% overall and four positions. Live pharma is capped at 20%. Both modes limit the desk to two positions per sector. With crypto alone, two qualifying positions can therefore use at most 60% at entry before the stop budget further reduces them. No leveraged sizing or minimum allocation was added.

For example, with $5,000 equity, a 12% stop and 2% estimated round-trip costs, a 1% budget allows about $357. The higher budget allows about $411, subject to remaining cash and portfolio limits. Tighter stops can increase size, but moving stops just to force larger orders changes the trade.

The 3% combined estimate uses entry-to-stop distance and estimated costs for bot positions. Other holdings count toward live invested capital through account equity less available cash. The daily halt blocks new orders at a 2% decline from the observed UTC-day starting equity. Neither mechanism caps actual losses. Prices can gap, orders can fail, and withdrawals and deposits affect the equity measurement. See [Coinbase order types](https://www.coinbase.com/en-ar/learn/advanced-trading/order-types) and [CME position sizing](https://www.cmegroup.com/education/courses/trade-and-risk-management/proper-position-size).

## Replay results

Nine supplied crypto histories, September 21, 2023 through November 22, 2026. The later run starts fresh on January 2, 2025. Returns are cumulative in USD on $5,000. Drawdown uses daily equity. The model uses next-open entries after closed daily candles, 0.9% taker fees and 0.1% slippage per side as configured. The original simulator applies slippage on entries and stop exits, with channel exits at the quoted open. The BTC reference includes both costs on purchase and sale.

| Scenario | Return | Worst drawdown | Closed trades | Later return |
|---|---:|---:|---:|---:|
| Original | +26.4% | 11.7% | 34 | −1.8% |
| Updated paper defaults | +30.9% | 12.9% | 34 | −1.9% |
| Allow three crypto positions | +32.2% | 14.9% | 51 | −3.0% |
| Third position at half risk with lower correlation | +39.2% | 16.1% | 42 | −3.6% |
| Also buy 20-day recoveries at half risk | +20.8% | 12.4% | 35 | −2.8% |
| Hold BTC | +121.0% | — | — | −36.5% |

The updated strategy won 44% of closed trades, paid $277 in fees and gained $1,546. Two trades entered in 2023 contributed about $1,007. Higher assumed costs of 1.2% taker and 0.2% slippage cut the full return to 27.0%. The small sample and concentration make extrapolation unreliable. These runs reuse the same history and are exploratory. The later period is a sensitivity check, not an untouched validation set. Historical news, sentiment, four-hour confirmations, live fills and stock data were unavailable for these runs. The stock rules and real broker execution remain unvalidated.

## Evidence and decisions

- [Liu and Tsyvinski](https://www.nber.org/papers/w24877) found historical crypto momentum and attention effects. [Time Series Momentum](https://www.aqr.com/insights/research/journal-article/time-series-momentum) covers other markets and horizons. These motivated testing trend continuation. Neither validates these exact triggers.
- [Alternative.me](https://alternative.me/crypto/fear-and-greed-index/) incorporates volatility and momentum or volume. Counting it as independent confirmation risks double counting. The desk uses extreme greed to withhold extra size. A strong recovery after an intraday selloff enters observation only. The test required broad participation and a close back above the 20-day average on increased volume.
- The third-slot test required 30 aligned daily returns and correlation below 0.60 with each existing long. The later losses and deeper drawdown argue for tracking these setups before trading them. Skipped entries now show the first observed quote and the seventh subsequent daily close. These are gross moves, with no simulated stops or fees.
- [SEC Form 13F guidance](https://www.sec.gov/rules-regulations/staff-guidance/frequently-asked-questions-about-form-13f) allows a reporting delay of up to 45 days after quarter-end. Holdings can be stale. [ETF ownership research](https://www.nber.org/papers/w20071) links ownership to volatility, which does not specify trade direction. The [BLS CPI calendar](https://www.bls.gov/schedule/news_release/cpi.htm) identifies release timing. No new institutional copying, inflation forecasts or fund-flow trades were enabled without timestamped inputs.
- [CME's video on closing positions](https://www.youtube.com/watch?v=V3w9FqcBeNI) and [FINRA's discussion of frequent trading](https://syndication.finra.org/content/frequent-intraday-trading-understanding-basics) informed the review of exits and trading costs. Social-media profit claims were excluded from performance assumptions.

## Local use and verification

Run the following in the project folder with Node.js and npm.

```sh
npm ci
npm run dev
node --test scripts/desk.test.mjs
npm run backtest
npm run backtest -- --from 2025-01-01
npm run backtest -- --set testReclaims=1
npm run backtest -- --set diverseSlot=1
npm run backtest -- --set risk.maxPerSector=3
npm run backtest -- --set fees.taker=0.012 --set fees.slippage=0.002
```

The scanner lets you select a card's price to change the main chart. Trading Desk shows skipped signals. Portfolio shows simulated equity and exposure. The Live page has a separate Expanded live limits checkbox for administrators while automatic trading is off. Existing live mode preferences persist in browser storage. A deployment could affect an already enabled account because live signals follow paper openings. Review the mode before deploying. The browser and its proxy need to remain available for automated execution and stock stop monitoring.

Seven automated tests, web and iOS web builds, and changed-file lint passed. Browser checks used isolated sample data and covered the scanner, desk, portfolio and live page at 320, 390 and 1380 pixels. No exchange orders, account changes, native device tests or deployment were performed.
