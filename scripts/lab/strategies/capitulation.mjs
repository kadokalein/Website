// Capitulation / selling-climax reversal (long only, daily).
//
// Idea (Wyckoff "selling climax", Nison's hammer, Bollinger's return to the middle band):
// after a multi-day crash, forced sellers dump into a volume spike; when that day closes
// well off its low, or a later day closes back above the climax day's high, the flush is
// often over and price snaps back toward its mean. Unlike RSI(2) dip-buying the target is
// the 20-day average, which after a real crash is far enough away to beat ~2% fees.
//
// Climax day c (only candles 0..c):
//   drop    7-day return measured to c's LOW is ≤ dropZ std-devs below the coin's own
//           trailing `zWindow`-day distribution of 7-day returns, OR c's low sits ≤ regZ
//           standard errors below the 20-day regression line
//   volume  volRatio ≥ volMin (vs the 20-day average volume)
// Reversal sign / entry:
//   trigger 'hammer'   c is today and IBS ≥ ibsMin (close in the upper part of the range)
//   trigger 'confirm'  first close above c's high within `confirmDays` days after c
//   entry 'market'     buy next open (taker)
//   entry 'limit'      hammer only: resting buy at the climax bar's midpoint (or today's
//                      close if lower), re-issued for `limitDays` closes while intact (maker)
// Stop: lowest low since c minus stopBuf·ATR. Exit: limit target at the 20-day average
// (maker fee), or a close back at the (falling) 20-day average, or target = entry + targetR·R
// when target 'R'; time stop maxHold days. Skips setups whose target is < minRewardPct away
// or < minRR times the stop distance (the move must clearly beat round-trip costs).
//
// Variants tried (all fixed before any backtest; picked by in-sample return among those
// with ≥8 in-sample trades and in-sample PF > 1). Lab results, 9 coins, split 2025-06-01:
//                                          in-sample               out-of-sample
//   V1 hammer / market / sma20 / 10d   +4.4% PF 2.2 21 trades   -8.0% PF 0.2 18 trades  ← defaults
//   V2 hammer / limit  / sma20 / 10d   +4.1% PF 1.8 20 trades   -7.6% PF 0.2 14 trades
//   V3 confirm / market / sma20 / 10d  -0.4% PF 0.0  1 trade    -1.4% PF 0.0  2 trades
//   V4 hammer / market / 2R / 15d      +2.4% PF 1.2 32 trades  -10.4% PF 0.2 21 trades
// Verdict: DROP. The in-sample edge came from a handful of market-wide flushes in a bull
// market (2024); in the 2025-26 bear the hammers kept breaking their climax lows.

function rollingZ(values, window) {
  // z of values[k] against values[k-window+1..k]; uses only data up to k.
  const out = new Array(values.length).fill(null);
  for (let k = 0; k < values.length; k++) {
    if (k < window - 1) continue;
    let s = 0, s2 = 0, n = 0;
    for (let j = k - window + 1; j <= k; j++) { const v = values[j]; if (v == null) continue; s += v; s2 += v * v; n++; }
    if (n < window * 0.8) continue;
    const m = s / n, sd = Math.sqrt(Math.max(0, s2 / n - m * m));
    out[k] = sd > 0 ? { m, sd } : null;
  }
  return out;
}

export default {
  name: 'capitulation',
  params: {
    trigger: 'hammer', entry: 'market', target: 'sma20',
    dropZ: -2, regZ: -3, zWindow: 180, volMin: 2, ibsMin: 0.5,
    confirmDays: 3, limitDays: 3, stopBuf: 0.25, targetR: 2,
    minRewardPct: 4, minRR: 1, maxHold: 10,
  },

  prepare(data, ind) {
    const P = this.params, extra = {};
    for (const s of Object.keys(data)) {
      const c = data[s], I = ind[s];
      const dist = rollingZ(I.ret7, P.zWindow);
      const zLow = c.map((b, k) => {
        if (k < 7 || !dist[k]) return null;
        return ((b.low / c[k - 7].close - 1) * 100 - dist[k].m) / dist[k].sd;
      });
      const regLow = c.map((b, k) => (I.reg20.se[k] ? (b.low - I.reg20.fit[k]) / I.reg20.se[k] : null));
      extra[s] = { zLow, regLow };
    }
    return extra;
  },

  signals(ctx) {
    const P = this.params, out = [];
    for (const s of ctx.syms) {
      const k = ctx.at(s); if (k == null || k < 10) continue;
      const I = ctx.ind[s], E = ctx.extra[s], c = ctx.data[s];
      const atr = I.atr14[k], sma20 = I.sma[20][k];
      if (atr == null || sma20 == null) continue;
      const climax = (j) => E.zLow[j] != null && E.regLow[j] != null && I.volRatio[j] != null
        && (E.zLow[j] <= P.dropZ || E.regLow[j] <= P.regZ) && I.volRatio[j] >= P.volMin;
      const lowSince = (j) => { let m = Infinity; for (let i = j; i <= k; i++) m = Math.min(m, c[i].low); return m; };

      let cIdx = null, entryRef = I.close[k], limit;
      if (P.trigger === 'hammer') {
        const span = P.entry === 'limit' ? P.limitDays : 1;
        for (let j = k; j > k - span; j--) {
          if (!climax(j) || I.ibs[j] < P.ibsMin) continue;
          if (j < k && lowSince(j + 1) < c[j].low) break; // climax low broken: setup void
          cIdx = j; break;
        }
        if (cIdx == null) continue;
        if (P.entry === 'limit') { limit = Math.min((c[cIdx].high + c[cIdx].low) / 2, I.close[k]); entryRef = limit; }
      } else if (P.trigger === 'confirm') {
        for (let j = k - 1; j >= k - P.confirmDays; j--) {
          if (j < 0 || !climax(j)) continue;
          if (I.close[k] <= c[j].high) continue;
          let first = true;
          for (let i = j + 1; i < k; i++) if (I.close[i] > c[j].high) first = false;
          if (first) { cIdx = j; break; }
        }
        if (cIdx == null) continue;
      } else continue;

      const stop = lowSince(cIdx) - P.stopBuf * atr;
      const risk = entryRef - stop;
      if (!(risk > 0)) continue;
      const target = P.target === 'R' ? entryRef + P.targetR * risk : sma20;
      const reward = target - entryRef;
      if (reward / entryRef * 100 < P.minRewardPct || reward / risk < P.minRR) continue;
      out.push({
        sym: s, score: -(E.zLow[cIdx] ?? 0), stop, target, limit,
        maxHoldDays: P.maxHold,
        setup: `capitulation-${P.trigger}`,
      });
    }
    return out;
  },

  exit(ctx, pos, k) {
    if (this.params.target !== 'sma20') return null;
    const I = ctx.ind[pos.sym];
    return I.sma[20][k] != null && I.close[k] >= I.sma[20][k] ? 'Back at 20-day average' : null;
  },
};
