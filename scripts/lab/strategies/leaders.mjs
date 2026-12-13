// "Leaders": relative-strength breakouts while the market is weak.
//
// Idea (O'Neil / IBD "leaders hold up in corrections"; Antonacci's relative momentum;
// Blitz, Huij & Martens 2011 "residual momentum"): when Bitcoin is below its 200-day
// average the desk buys nothing. A coin that is still beating BTC over 30 and 60 days,
// sits above its own 50-day average and closes above its 20-day range high is decoupling
// from the weak market, so it may be worth buying anyway.
//
// Entry (decided on the close, market order at the next open):
//   regime  'weak' = BTC close < BTC 200-day SMA (when the desk refuses longs),
//           'strong' = BTC above it, 'all' = ignore the regime
//   close > highest high of the previous `rangeDays` days (the desk's 20-day box)
//   close > the coin's 50-day SMA
//   rs=1: 30- and 60-day return each more than `rsMin` percentage points above BTC's
//         over the same dates; resid=1 also needs a positive `residDays`-day residual
//         return vs BTC (the part of the move not explained by beta to BTC)
// Stop: `stopAtr` × ATR(14) below the signal close (the desk's 3-ATR stop).
// Exit: close below the lowest low of the previous `exitLow` days (Turtle System 1 / the
//   desk's 10-day-low exit), and/or a chandelier trail `trailAtr` × ATR below the highest
//   high since entry (LeBeau). 0 switches either off.
//
// Run: node scripts/lab/run.mjs scripts/lab/strategies/leaders.mjs [--set key=value]
//
// Lab result (data to 2026-11-22, split 2025-06-01): DROPPED. Defaults are the variant
// picked on in-sample return (RS 30/60 > BTC, 10-day-low exit), but it had only 2
// in-sample trades and lost out-of-sample (13 trades, PF 0.2). Every in-sample BTC-below-
// 200-day day was a bull-market correction; in the 2025-26 bear, breakouts failed with or
// without the RS filter. Controls: --set regime=all | --set rs=0 | --set regime=strong.
import { residualVsBench } from '../indicators.mjs';

export default {
  name: 'leaders',
  describe: 'Relative-strength 20-day breakouts while BTC is below its 200-day average',
  params: {
    regime: 'weak', rs: 1, rsMin: 0, resid: 0, residDays: 30,
    rangeDays: 20, stopAtr: 3, exitLow: 10, trailAtr: 0,
    minStopPct: 5.5, maxStopPct: 25,
  },

  prepare(data, ind, { bench }) {
    const out = {};
    for (const s of Object.keys(data)) {
      out[s] = s === bench ? null : residualVsBench(data[s], data[bench], { window: 60, cum: this.params.residDays, zWindow: 120 });
    }
    return out;
  },

  signals(ctx) {
    const P = this.params, out = [];
    const B = ctx.bench, kb = ctx.idx[B].get(ctx.t);
    if (kb == null) return out;
    const IB = ctx.ind[B];
    if (IB.sma[200][kb] == null) return out;
    const weak = IB.close[kb] < IB.sma[200][kb];
    if (P.regime === 'weak' && !weak) return out;
    if (P.regime === 'strong' && weak) return out;

    // Return of `sym` over the `n` bars ending at k, and BTC's over the same dates.
    const excess = (s, k, n) => {
      if (k < n) return null;
      const C = ctx.data[s];
      const b0 = ctx.idx[B].get(C[k - n].time);
      if (b0 == null) return null;
      return (C[k].close / C[k - n].close - IB.close[kb] / IB.close[b0]) * 100;
    };

    for (const s of ctx.syms) {
      const k = ctx.at(s); if (k == null || k < P.rangeDays) continue;
      const I = ctx.ind[s], C = ctx.data[s];
      const close = I.close[k], atr = I.atr14[k];
      if (I.sma[50][k] == null || atr == null) continue;
      let hi = -Infinity;
      for (let j = k - P.rangeDays; j < k; j++) hi = Math.max(hi, C[j].high);
      if (!(close > hi && close > I.sma[50][k])) continue;

      const rs30 = excess(s, k, 30), rs60 = excess(s, k, 60);
      if (P.rs) {
        if (rs30 == null || rs60 == null || rs30 <= P.rsMin || rs60 <= P.rsMin) continue;
        if (P.resid) {
          const cr = ctx.extra[s]?.cumRes[k];
          if (cr == null || cr <= 0) continue;
        }
      }
      const stop = close - P.stopAtr * atr;
      const stopPct = ((close - stop) / close) * 100;
      if (stopPct < P.minStopPct || stopPct > P.maxStopPct) continue; // the desk's fee/volatility guards
      out.push({
        sym: s, score: rs30 ?? 0, stop,
        trailAtr: P.trailAtr > 0 ? P.trailAtr : undefined,
        setup: weak ? 'weak-mkt breakout' : 'strong-mkt breakout',
      });
    }
    return out;
  },

  exit(ctx, pos, k) {
    const P = this.params;
    if (!P.exitLow || k < P.exitLow) return null;
    const C = ctx.data[pos.sym];
    let lo = Infinity;
    for (let j = k - P.exitLow; j < k; j++) lo = Math.min(lo, C[j].low);
    return C[k].close < lo ? `Closed below ${P.exitLow}-day low` : null;
  },
};
