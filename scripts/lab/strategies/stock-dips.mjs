// Stock dip-buying (zero commission on Coinbase stocks, so small rebounds can pay):
//   mode 'trend'  — Connors RSI(2): buy a 2-day RSI under rsiMax while the stock is above its
//                   200-day average (a pullback inside an uptrend); exit on a close above the
//                   5-day average. The best-documented short-term stock edge.
//   mode 'any'    — the same entry in any trend, at riskMult size (buying weakness in a falling stock).
//   mode 'both'   — trend dips at full size, falling-stock dips at riskMult size.
// Stop: stopAtr ATRs below the close; time limit maxHold trading days.
// Run with: --data scripts/lab/data/stocks --bench SPY --fees stock
const ETFS = new Set(['SPY', 'QQQ', 'USO', 'XLV', 'SMH', 'XLE', 'XLU', 'XLK']);
export default {
  name: 'stock-dips',
  params: { mode: 'both', rsiMax: 10, stopAtr: 3, maxHold: 10, riskMult: 0.5, ibsMax: 1 },
  signals(ctx) {
    const P = this.params, out = [];
    for (const s of ctx.syms) {
      if (ETFS.has(s)) continue;
      const k = ctx.at(s); if (k == null) continue;
      const I = ctx.ind[s];
      if (I.rsi2[k] == null || I.sma[200][k] == null || I.atr14[k] == null) continue;
      if (I.rsi2[k] > P.rsiMax || I.ibs[k] > P.ibsMax) continue;
      const up = I.close[k] > I.sma[200][k];
      if (P.mode === 'trend' && !up) continue;
      const mult = up ? 1 : P.riskMult;
      if (P.mode === 'any' && up) continue;
      out.push({ sym: s, score: -I.rsi2[k] + (up ? 50 : 0), stop: I.close[k] - P.stopAtr * I.atr14[k], maxHoldDays: P.maxHold, riskMult: mult, setup: up ? 'Dip in uptrend' : 'Dip in downtrend' });
    }
    return out;
  },
  exit(ctx, pos, k) {
    const I = ctx.ind[pos.sym];
    return I.close[k] > I.sma[5][k] ? 'Closed above 5-day average' : null;
  },
};
