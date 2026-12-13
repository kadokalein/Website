// Support-zone bounces (chart geometry). Buy where price returns to a strong horizontal
// support zone — swing lows clustered within a tolerance, touched at least `minTouches`
// times — and shows it is holding, with a stop just under the zone and a target at the
// next resistance zone above. Trades are taken only when that target pays at least
// `minRR` times the risk AFTER fees and slippage.
//
// Practice this follows:
//  - support/resistance zones from clustered swing pivots, stronger with more touches
//    (Murphy, "Technical Analysis of the Financial Markets", ch. 4; Bulkowski, triple
//    bottoms) — built here with the desk's own findPivots/findLevels and its daily
//    tolerance max(0.5 ATR, 1% of price) over a 150-bar window (src/desk/chart/read.js);
//  - confirmation (`confirm`):
//      'reversal'   — the bar that tested the zone (today or yesterday) closes up on the
//                     day, in the upper half of its range, back above the zone's middle
//                     (hammer / key-reversal family; Nison, Schwager);
//      'divergence' — bullish RSI(14) divergence between the last two CONFIRMED swing
//                     lows: price makes a lower low inside the zone, RSI a higher low
//                     (Murphy ch. 10; Constance Brown);
//      'either' / 'both' — the union / intersection of the two;
//      'none'       — anticipatory: rest a limit bid at the top of the zone (maker fee);
//  - stop below the zone plus an ATR buffer; target the near edge of the nearest
//    resistance zone above; minimum reward:risk 2:1 after costs; time stop.
//
// No look-ahead: everything for day k is computed from candles 0..k. Pivots come from
// findPivots on the window ENDING at k, so a swing low is only used once its `pivotR`
// right-hand bars have closed.

import { findPivots, findLevels } from '../../../src/desk/chart/lines.js';
import { DEFAULT_FEES } from '../../../src/desk/engine/account.js';

const FEES = DEFAULT_FEES;

export default {
  name: 'support-zones',
  describe: 'Bounce from strong horizontal support (>=3 touches) confirmed by a reversal close or RSI(14) divergence; target next resistance at >=2R after fees',
  params: {
    confirm: 'reversal',   // 'reversal' | 'divergence' | 'either' | 'both' | 'none' (anticipatory limit bid)
    entry: 'market',       // 'market' (next open, taker) | 'limit' (bid at zone top, maker)
    window: 150,           // daily bars of history used for pivots and zones (desk read.js)
    pivotL: 3, pivotR: 3,  // swing-pivot strength (lines.js default)
    tolAtr: 0.5, tolPct: 1, // cluster tolerance = max(tolAtr*ATR, tolPct% of price) (desk read.js)
    minTouches: 3,         // pivots in the support cluster
    minLows: 2,            // of which at least this many are swing LOWS
    resTouches: 2,         // pivots needed for a resistance zone (findLevels default)
    stopAtr: 0.5,          // stop this many ATR below the zone (or the test low if lower)
    minRR: 2,              // net reward:risk after fees and slippage
    maxHold: 30,           // time stop, days
    fromAboveBars: 10,     // zone must be approached from above: a close above it within this many bars
    divMinSep: 5, divMaxSep: 60, // bars between the two swing lows of a divergence
    divMaxAge: 2,          // act within this many bars after the second low is confirmed
    approachAtr: 1,        // 'none'/limit: only bid when price closed within this many ATR above the zone
  },

  prepare(data, ind) {
    const P = this.params;
    const out = {};
    for (const s of Object.keys(data)) {
      const c = data[s], I = ind[s], n = c.length;
      const sig = new Array(n).fill(null);
      for (let k = Math.max(P.window - 1, 30); k < n; k++) {
        const atr = I.atr14[k];
        if (!atr) continue;
        sig[k] = this.setupAt(c, I, k, atr);
      }
      out[s] = sig;
    }
    return { sig: out };
  },

  // The trade plan for coin candles `c` on the close of day k, or null.
  setupAt(c, I, k, atr) {
    const P = this.params;
    const off = k + 1 - P.window;
    const w = c.slice(off, k + 1);                    // candles 0..k only
    const piv = findPivots(w, P.pivotL, P.pivotR);    // pivots confirmed by bar k
    const close = c[k].close;
    const tol = Math.max(P.tolAtr * atr, (P.tolPct / 100) * close);
    const levels = findLevels(w, piv, tol, { minTouches: 1 });
    const supports = levels.filter((z) => z.touches >= P.minTouches && z.lows >= P.minLows);
    if (!supports.length) return null;
    let maxPrevClose = -Infinity;
    for (let j = Math.max(0, k - P.fromAboveBars); j < k; j++) maxPrevClose = Math.max(maxPrevClose, c[j].close);

    const cands = [];
    // Reversal close at the zone.
    if (P.confirm === 'reversal' || P.confirm === 'either' || P.confirm === 'both') {
      const bar = c[k], prev = c[k - 1];
      const testLow = Math.min(bar.low, prev.low);
      const upClose = bar.close > prev.close && I.ibs[k] >= 0.5;
      if (upClose) {
        let best = null;
        for (const z of supports) {
          if (testLow <= z.hi + 0.25 * tol && close >= z.price && maxPrevClose > z.hi && (!best || z.price > best.price)) best = z;
        }
        if (best) cands.push({ zone: best, testLow, kind: 'reversal' });
      }
    }
    // Bullish RSI(14) divergence between the last two confirmed swing lows.
    if (P.confirm === 'divergence' || P.confirm === 'either' || P.confirm === 'both') {
      const lows = piv.filter((p) => p.type === 'L');
      if (lows.length >= 2) {
        const p1 = lows[lows.length - 2], p2 = lows[lows.length - 1];
        const a1 = off + p1.i, a2 = off + p2.i;
        const sep = a2 - a1;
        const r1 = I.rsi14[a1], r2 = I.rsi14[a2];
        let lowSince = Infinity;
        for (let j = a2 + 1; j <= k; j++) lowSince = Math.min(lowSince, c[j].low);
        if (p2.price < p1.price && r1 != null && r2 != null && r2 > r1
          && sep >= P.divMinSep && sep <= P.divMaxSep
          && k - a2 <= P.pivotR + P.divMaxAge && lowSince > p2.price) {
          const z = supports.find((zz) => p2.price >= zz.lo && p2.price <= zz.hi);
          let prevHigh = -Infinity; // approached from above, judged before the second low
          for (let j = Math.max(0, a2 - P.fromAboveBars); j < a2; j++) prevHigh = Math.max(prevHigh, c[j].close);
          if (z && close > z.lo && prevHigh > z.hi) cands.push({ zone: z, testLow: p2.price, kind: 'divergence' });
        }
      }
    }
    let pick = null;
    if (P.confirm === 'both') {
      const r = cands.find((x) => x.kind === 'reversal'), d = cands.find((x) => x.kind === 'divergence');
      if (r && d && r.zone === d.zone) pick = { zone: d.zone, testLow: Math.min(r.testLow, d.testLow), kind: 'rev+div' };
    } else if (cands.length) {
      pick = cands.reduce((a, b) => (b.zone.price > a.zone.price ? b : a));
      if (cands.length === 2 && cands[0].zone === cands[1].zone) pick = { ...pick, testLow: Math.min(cands[0].testLow, cands[1].testLow), kind: 'rev+div' };
    }
    // Anticipatory: rest a bid at the top of the nearest strong zone below price.
    if (P.confirm === 'none') {
      let best = null;
      for (const z of supports) if (z.hi < close && (!best || z.price > best.price)) best = z;
      if (best && close - best.hi <= P.approachAtr * atr) pick = { zone: best, testLow: best.lo, kind: 'bid' };
    }
    if (!pick) return null;

    const z = pick.zone;
    const useLimit = P.entry === 'limit';
    const entry = useLimit ? Math.min(close, z.hi) : close; // market fills at tomorrow's open (≈ today's close)
    const stop = Math.min(z.lo, pick.testLow) - P.stopAtr * atr;
    if (!(stop > 0) || stop >= entry) return null;
    // Target: the near (lower) edge of the nearest resistance zone above price, else the window high.
    let res = null;
    for (const r of levels) {
      if (r === z || r.touches < P.resTouches || r.lo <= close) continue;
      if (!res || r.lo < res.lo) res = r;
    }
    let target = res ? res.lo : -Infinity;
    if (!res) for (const b of w) target = Math.max(target, b.high);
    if (!(target > close)) return null;
    const costIn = useLimit ? FEES.maker : FEES.taker + FEES.slippage;
    const reward = target / entry - 1 - costIn - FEES.maker;            // target exits as a maker fill
    const risk = 1 - stop / entry + costIn + FEES.taker + FEES.slippage; // stop exits as a taker fill
    const rr = reward / risk;
    if (rr < P.minRR) return null;
    return {
      stop, target, rr, limit: useLimit ? entry : undefined,
      setup: `support ${pick.kind}`, zone: { lo: z.lo, hi: z.hi, touches: z.touches, lows: z.lows },
    };
  },

  signals(ctx) {
    const P = this.params, out = [];
    for (const s of ctx.syms) {
      const k = ctx.at(s);
      if (k == null) continue;
      const x = ctx.extra.sig[s][k];
      if (!x) continue;
      out.push({ sym: s, score: x.rr, stop: x.stop, target: x.target, limit: x.limit, maxHoldDays: P.maxHold, setup: x.setup });
    }
    return out;
  },
};
