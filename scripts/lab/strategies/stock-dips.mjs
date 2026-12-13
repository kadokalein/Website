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
  params: { mode: 'trend', rsiMax: 10, stopAtr: 3, maxHold: 10, riskMult: 0.5, ibsMax: 1, market: 0, rsMin: 0, limitPct: 0 },
  // market 1: only while SPY closes above its 200-day average. rsMin: only stocks whose 60-day
  // return ranks at or above this percentile among the stocks followed. limitPct: buy with a
  // limit this % under the signal close (fills only if the next day trades down to it).
  signals(ctx) {
    const P = this.params, out = [];
    if (P.market) {
      const ks = ctx.idx.SPY?.get(ctx.t);
      const S = ctx.ind.SPY;
      if (ks == null || S.sma[200][ks] == null || S.close[ks] <= S.sma[200][ks]) return out;
    }
    let rank = null;
    if (P.rsMin) {
      const rows = ctx.syms.filter((s) => !ETFS.has(s)).map((s) => { const k = ctx.at(s); return [s, k == null ? null : ctx.ind[s].ret60[k]]; }).filter(([, v]) => v != null).sort((a, b) => a[1] - b[1]);
      rank = Object.fromEntries(rows.map(([s], i) => [s, (i / Math.max(1, rows.length - 1)) * 100]));
    }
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
      if (rank && !(rank[s] >= P.rsMin)) continue;
      const limit = P.limitPct ? I.close[k] * (1 - P.limitPct / 100) : undefined;
      out.push({ sym: s, score: -I.rsi2[k] + (up ? 50 : 0) + (rank ? rank[s] / 10 : 0), stop: I.close[k] - P.stopAtr * I.atr14[k], limit, maxHoldDays: P.maxHold, riskMult: mult, setup: up ? 'Dip in uptrend' : 'Dip in downtrend' });
    }
    return out;
  },
  exit(ctx, pos, k) {
    const I = ctx.ind[pos.sym];
    return I.close[k] > I.sma[5][k] ? 'Closed above 5-day average' : null;
  },
};
