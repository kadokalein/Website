# Strategy lab

Tests trading ideas on real daily candles before any of them reach the Trading Desk.

```
node scripts/lab/run.mjs scripts/lab/strategies/<file>.mjs [--set key=value] [--trades]
node scripts/lab/fetch-data.mjs crypto|stocks      # download history for every desk coin / stock
node scripts/lab/run.mjs <file> --data scripts/lab/data/stocks --bench SPY --fees stock
```

- `harness.mjs`: a daily, long-only portfolio simulator built on the desk's own fee, slippage and position-sizing code (`src/desk/engine/account.js`).
  - Decisions use a day's close; orders fill the next day.
  - Market orders fill at the open (taker fee plus slippage). Limit orders fill only if the next day's low reaches them (maker fee).
- `indicators.mjs`:
  - least-squares regression channels (slope, fit, standard error, R²) and the regression angle (arctangent of slope per ATR)
  - the variance ratio (a Hurst estimate)
  - residual returns versus BTC (rolling beta)
  - Mayer multiple, RSI(2/3/14), IBS, volume ratio
- **Reports:** every report separates in-sample (before 2025-06-01) from out-of-sample (2025-06-01 on). Settings are chosen on the in-sample period only; the out-of-sample period is the honest test.

## Results so far (crypto, 9 coins, 2023-09 → 2026-11-22, Coinbase fees: 0.9% taker, 0.5% maker, 0.1% slippage)

Out-of-sample is the 2025-06 → 2026-11 bear market. Over it BTC buy-and-hold lost 42% (worst drop 53%) and the alts lost 32–79%.

| Idea (file) | In-sample | Out-of-sample | Verdict |
|---|---|---|---|
| Current desk: 20-day breakouts only while BTC > 200-day average (`scripts/desk-backtest.mjs`) | +22.7% (2023), +3.5% (2024) | −3.5% (2025), +3.2% (2026) | keep — sat out the bear market |
| RSI(2) dip buying, Connors (`connors-rsi2.mjs`) | −12.8% | −4.6%; −25.4% without the 200-day filter | drop — ~2% round-trip fees exceed the bounces |
| Relative-strength leaders while BTC < 200-day average (`leaders.mjs`) | +5.5% (2 trades) | −5.8%, PF 0.2 | drop |
| Residual reversion vs BTC, Avellaneda–Lee s-score (`residual-reversion.mjs`) | +14.7% (≈90% of it BTC beta) | −7.4%, PF 0.5 | drop |
| Selling-climax reversals (`capitulation.mjs`) | +4.4% | −8.0%, PF 0.2 | drop |
| Mayer multiple < 0.8 value buying (`value-mayer.mjs`) | +12.9% | +2.5% (from carried-over trades; new entries lost, PF 0.7) | drop |
| Adaptive: variance ratio / regression R² & angle / Ehlers sine wave (`adaptive-regime.mjs`) | +26.5% | −2.3%, PF 0.7 | drop |
| Support-zone bounces with RSI divergence (`support-zones.mjs`) | −0.2% | −9.9%, PF 0.2 | drop |

- **What it means:** on daily crypto charts, buying weakness during a bear market lost money after Coinbase's fees in every form tested. The bounces are real but smaller than the costs, and "cheap" kept getting cheaper.
- **Is the desk's caution justified?** In this data, yes. The desk stayed near flat while holding lost about 40%.

## Follow-up on the full download (scripts/lab/fetch-data.mjs)

**Crypto, 28 coins, Jul 2021 → Dec 2026** (adds the 2022 crash). Run with `node scripts/desk-backtest.mjs scripts/lab/data/crypto`.

- **Current desk:** +8.5% overall, worst drop 12.1%, 63 trades.
  - No trades in 2022, while BTC fell about 64%.
  - +18.9% in 2023; −1.1% in 2024, −5.5% in 2025, −0.4% in 2026.
- **Breakouts also allowed while BTC is below a *rising* 200-day average** (`--set correctionLongs=1`): +9.3% overall, worst drop 10.1%.
  - It lost in 2022 (−1.5%) and 2025 (−3.8%).
  - Not enough to switch on: it is left off (`DESK_CONFIG.correctionLongs`).

**Stocks, 77 symbols, Jan 2016 → Dec 2026.** Coinbase charges no commission on stocks. The split is in-sample 2017–2021 and out-of-sample 2022–2026.

Lab test of `stock-dips.mjs`: buy when the 2-day RSI is 10 or less; exit on a close above the 5-day average, at a 3-ATR stop, or after 10 days.

| Variant | In-sample | Out-of-sample |
|---|---|---|
| Uptrend only (above 200-day average) | +67.3%, Sharpe 1.4 | +17.5%, PF 1.1 |
| …plus S&P 500 above its 200-day average | +61.3%, Sharpe 1.3 | +17.4% |
| …plus IBS < 0.25 | +34.9%, Sharpe 0.9 | −1.6% |
| …plus top-30% relative strength | +40.8%, Sharpe 1.2 | +48.2%, PF 1.5 (not chosen: ranked lower in-sample) |
| **…limit 1% under the close (chosen in-sample)** | **+69.3%, Sharpe 1.5** | **+30.8%, PF 1.3, worst drop 9.5%** |
| Dips in any trend, or in falling stocks only | about break-even | about break-even — no edge |

Through the real desk pipeline (`node scripts/desk-backtest-stocks.mjs`, desk limits: 3 positions, 2 per sector, 2 new trades a day):

| | Total 2017–2026 | Out-of-sample 2022–2026 | Worst drop | Trades |
|---|---|---|---|---|
| Breakouts only (previous rules) | +18.6% | +1.3%, PF 1.00 | 17.2% | 251 |
| Breakouts + dips in uptrends (current rules) | +105.4% | +19.7%, PF 1.15 | 13.5% | 852 |
| SPY buy-and-hold, same dates | +262.9% | | | |

Caveats:
- **Survivorship:** the stock list is today's companies.
- **Fading edge:** it is weaker since 2022 (2025: −5.6%).
- **The index won over the decade:** holding SPY beat everything here; the desk's advantage is much smaller drawdowns.
