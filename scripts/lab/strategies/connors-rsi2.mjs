// Short-term mean reversion (Connors, "Short Term Trading Strategies That Work", 2008):
// buy when the 2-day RSI is deeply oversold; exit when price closes back above its 5-day
// average. The classic version only buys above the 200-day average; `trendFilter` 0 drops it.
export default {
  name: 'connors-rsi2',
  params: { rsiMax: 10, trendFilter: 1, stopAtr: 2.5, maxHold: 10 },
  signals(ctx) {
    const P = this.params, out = [];
    for (const s of ctx.syms) {
      const k = ctx.at(s); if (k == null) continue;
      const I = ctx.ind[s];
      if (I.rsi2[k] == null || I.sma[200][k] == null || I.atr14[k] == null) continue;
      if (I.rsi2[k] > P.rsiMax) continue;
      if (P.trendFilter && I.close[k] < I.sma[200][k]) continue;
      out.push({ sym: s, score: -I.rsi2[k], stop: I.close[k] - P.stopAtr * I.atr14[k], maxHoldDays: P.maxHold, setup: 'RSI2 dip' });
    }
    return out;
  },
  exit(ctx, pos, k) {
    const I = ctx.ind[pos.sym];
    return I.close[k] > I.sma[5][k] ? 'Closed above 5-day average' : null;
  },
};
