// Long-horizon "buy when cheap" (price-only valuation), held for weeks to months.
//
// Valuation anchor (how cheap):
//   anchor 'mayer' — Mayer multiple = close / 200-day SMA (Trace Mayer, 2017). Readings
//                    below ~0.8 are the commonly cited "deep value" zone that marked
//                    past BTC bear-market lows (LookIntoBitcoin / Glassnode commentary).
//   anchor 'dd'    — drawdown from the 365-day high of at least entryDd % (the crypto
//                    "buy the 50% drawdown" heuristic; long-term reversal à la
//                    De Bondt & Thaler 1985).
// Confirmation (the decline is slowing — never buy a falling knife on valuation alone):
//   confirm 'sma20' — close back above its 20-day average.
//   confirm 'turn'  — 20-day regression slope above zero AND a higher swing low (lowest
//                     low of the last 10 days above the lowest low of the 30 days before).
// Exit: valuation normalises (Mayer multiple back to exitMayer or higher, at the next
// open), a wide initial stop of stopAtr × ATR(14) below the signal close, an optional
// chandelier trail of trailAtr × ATR from the highest high (LeBeau), and a time stop.
//
// Variants tested (in-sample choice; see the lab notes in the final report):
//   V1  anchor=mayer entryMayer=0.8 confirm=sma20 exitMayer=1.2 stopAtr=3 trailAtr=0   ← defaults
//   V2  anchor=dd entryDd=50  (rest as V1)
//   V3  confirm=turn          (rest as V1)
//   V4  exitMayer=1.0 trailAtr=3 (rest as V1)
//
// No look-ahead: everything at slot k uses candles 0..k only.
export default {
  name: 'value-mayer',
  params: { anchor: 'mayer', entryMayer: 0.8, entryDd: 50, confirm: 'sma20', exitMayer: 1.2, stopAtr: 3, trailAtr: 0, maxHold: 365, riskMult: 1 },

  prepare(data) {
    const out = {};
    for (const [s, c] of Object.entries(data)) {
      const n = c.length;
      const hi365 = new Array(n).fill(null), lowRecent = new Array(n).fill(null), lowPrior = new Array(n).fill(null);
      for (let k = 0; k < n; k++) {
        let hi = -Infinity;
        for (let j = Math.max(0, k - 364); j <= k; j++) hi = Math.max(hi, c[j].high);
        hi365[k] = hi;
        if (k >= 39) {
          let a = Infinity, b = Infinity;
          for (let j = k - 9; j <= k; j++) a = Math.min(a, c[j].low);
          for (let j = k - 39; j <= k - 10; j++) b = Math.min(b, c[j].low);
          lowRecent[k] = a; lowPrior[k] = b;
        }
      }
      out[s] = { hi365, lowRecent, lowPrior };
    }
    return out;
  },

  // Is `sym` cheap and turning at slot k? Returns { cheap, turning, mayer, ddPct } or null.
  state(ind, extra, sym, k, P = this.params) {
    const I = ind[sym], X = extra[sym];
    if (k == null || I.mayer[k] == null || I.atr14[k] == null || I.sma[20][k] == null || I.reg20.slope[k] == null) return null;
    const mayer = I.mayer[k];
    const ddPct = (1 - I.close[k] / X.hi365[k]) * 100;
    const cheap = P.anchor === 'dd' ? ddPct >= P.entryDd : mayer < P.entryMayer;
    const turning = P.confirm === 'turn'
      ? I.reg20.slope[k] > 0 && X.lowRecent[k] != null && X.lowRecent[k] > X.lowPrior[k]
      : I.close[k] > I.sma[20][k];
    return { cheap, turning, mayer, ddPct };
  },

  signals(ctx) {
    const P = this.params, out = [];
    for (const s of ctx.syms) {
      const k = ctx.at(s);
      const st = this.state(ctx.ind, ctx.extra, s, k, P);
      if (!st || !st.cheap || !st.turning) continue;
      // Already at/above the exit level: nothing to collect.
      if (st.mayer >= P.exitMayer) continue;
      const I = ctx.ind[s];
      out.push({
        sym: s,
        score: P.anchor === 'dd' ? st.ddPct : -st.mayer,   // cheapest first
        stop: I.close[k] - P.stopAtr * I.atr14[k],
        maxHoldDays: P.maxHold,
        trailAtr: P.trailAtr > 0 ? P.trailAtr : null,
        riskMult: P.riskMult,
        setup: P.anchor === 'dd' ? 'Deep drawdown' : 'Mayer value',
      });
    }
    return out;
  },

  exit(ctx, pos, k) {
    const m = ctx.ind[pos.sym].mayer[k];
    return m != null && m >= this.params.exitMayer ? `Valuation normal (Mayer ${m.toFixed(2)})` : null;
  },
};
