# Reversal trading results

The revised rule improved the original replay. It lost money in the independent historical test. Keep it in simulation. Trading Desk → History → Rebounds now tracks these setups and their modeled exits without submitting orders.

## What distinguished winners

The first 82 observations spanned 35 distinct alert timestamps. Each outcome was measured from the next open to the close 72 hours after the alert, net of modeled fees and slippage. No single condition separated every winner from every loss.

| Observation | 25 profitable alerts | 57 losing alerts |
|---|---:|---:|
| Next four-hour candle closed above the alert high | 16 (64%) | 12 (21%) |
| Bitcoin rose during the alert candle and was still down ≥5% over 72 hours | 15 (60%) | 11 (19%) |
| Median asset move over the preceding 72 hours | −7.04% | −2.59% |
| Median alert candle open-to-close gain | 1.32% | 0.72% |
| Median Bitcoin open-to-close gain during the same candle | 1.21% | 0.35% |
| Median daily RSI | 28.96 | 29.94 |
| Median volume vs previous six candles | 1.32× | 1.33× |

The first row uses information that arrived four hours later. The revised test delays entry accordingly. The apparent confirmation advantage reversed in the final sample, where 11/27 winners and 15/28 losses cleared the high.

## Rule tested

1. Keep the existing oversold recovery alert. At that close require Bitcoin to finish above its four-hour open and at least 5% below its close 72 hours earlier.
2. Require the next closed four-hour candle to close above the alert high without touching the alert low. Model entry at the following open. Skip a gap to or below the stop.
3. Stop at the original alert low. Take profit at entry plus twice the distance from entry to stop. Exit any remaining position 72 hours from the original alert, or 68 hours from modeled entry. A gap through the stop fills at the worse open. When both levels are touched on one bar the stop takes priority.
4. Charge 0.9% fees and 0.1% slippage on each side, including profit targets. Actual [Coinbase fees](https://help.coinbase.com/en/coinbase/trading-and-funding/advanced-trade/advanced-trade-fees) vary. The simulation does not establish fill availability.

## Results

| Period and role | Baseline mean | Revised wins | Distinct entry times | Revised mean | Worst trade | Higher costs¹ |
|---|---:|---:|---:|---:|---:|---:|
| 2026 discovery | −2.47% | 10/10 | 4 | +4.60% | +2.94% | +3.77% |
| 2022–25 tuning | −1.09% | 12/23 | 9 | +1.76% | −13.65% | +0.95% |
| 2018–21 independent check | −0.11% | 2/10 | 8 | −3.49% | −9.15% | −4.26% |

¹ Stress case uses 1.2% fees plus 0.2% slippage each way. All returns are mean percentage changes per simulated position except the worst-trade column. They are not account returns. Trades can overlap and share exposure. Giving each entry time equal weight still produced −2.98% on the independent check.

I compared six entry filters across five exit policies. The original three-times-risk target won 10/10 in discovery but averaged −0.82% in the second period. I then chose the two-times-risk target, making that second sample part of tuning. I froze this revised rule before examining the third period. The final check uses older data and a different asset mix. It is independent of parameter selection, not a prospective test. The 43 selected trades across all periods averaged +1.20%, but the pooled result includes the data used to select the rule.

For DOGE on December 16, the revised simulation waited until December 17 at 00:00 UTC, entered at $0.04402, set the stop at $0.04255 and exited at $0.04696 for +4.57% after costs. The previous +12.06% figure involved an earlier entry and a full three-day hold.

## Data and reproducibility

I used public four-hour [Coinbase candles](https://api.coinbase.com/api/v3/brokerage/market/products/DOGE-USD/candles?start=1793577600&end=1797897600&granularity=FOUR_HOUR&limit=300), aggregated into UTC daily closes, with 60 days of warm-up and a 72-hour cooldown per symbol. The input windows were November 17, 2025–December 21, 2026, November 1, 2021–October 24, 2025 and August 11, 2018–October 31, 2021. Eight or nine assets were available depending on listing history. XRP has a trading-history gap between samples. The selected windows avoid missing Bitcoin bars. No brokerage credentials or live orders were used.

The source archive includes raw candles, per-alert CSV files, test summaries and scripts. From its project directory, run these commands with Node.js 22 or newer.

```sh
node --test scripts/desk.test.mjs
node scripts/reversal-study.mjs scripts/rebound-data
node scripts/reversal-study.mjs scripts/rebound-validation
node scripts/reversal-study.mjs scripts/rebound-finaltest
```

The CSV columns from follow through trough are later observations. Only follow and retest are used by the revised rule, after waiting for the next close. Blank simulated entry fields indicate skipped trades.
