// Support-zone bounces (chart geometry). Buy where price returns to a strong horizontal
// support zone — swing pivots clustered within a tolerance, touched at least `minTouches`
// times, mostly as swing lows — with a stop just under the zone and a target at the near
// edge of the next resistance zone above. A trade is only taken when that target pays at
// least `minRR` times the risk AFTER fees and slippage.
//
// Practice this follows:
//  - support/resistance zones from clustered swing pivots, stronger with more touches and
//    with role reversal (Murphy, "Technical Analysis of the Financial Markets", ch. 4;
//    Bulkowski on triple bottoms) — built with the desk's own findPivots/findLevels, its
//    daily tolerance max(0.5 ATR, 1% of price) and 150-bar window (src/desk/chart/read.js);
//    resistance = any >=2-touch level, as the desk's analyst uses for its "obstacle";
//  - confirmation (`confirm`):
//      'reversal'   — the bar that tested the zone (today or yesterday) closes up on the
//                     day, in the upper half of its range, back above the zone's middle
//                     (hammer / key-reversal family: Nison; Schwager);
//      'divergence' — bullish RSI(14) divergence between the last two CONFIRMED swing
//                     lows: price makes a lower low inside the zone, RSI a higher low
//                     (Murphy ch. 10; Constance Brown);
//      'either'     — reversal OR divergence;   'both' — both on the same zone;
//      'none'       — anticipatory: no confirmation, just bid at the zone;
//  - entry (`entry`):
//      'market' — next day's open (taker fee + slippage);
//      'limit'  — resting bid at the top of the zone (maker fee, no slippage). With a
//                 confirmation it is the "buy the retest" order, kept `bidDays` days after
//                 the confirmation while no close has broken the zone; with 'none' it is
//                 the anticipatory bid, placed when price closed within `approachAtr` ATR
//                 above the zone;
//  - optional trend filter (`trend` 1): coin closed above its 200-day average (Murphy:
//    support holds best in a primary uptrend; the 200-day filter as in Connors);
//  - stop `stopAtr` ATR below the zone (or below the test low if lower); target = near
//    edge of the nearest resistance zone above (else the window high); time stop.
//
// No look-ahead: everything for day k comes from candles 0..k. Pivots are found on the
// window ENDING at k, so a swing low is used only once its `pivotR` right-hand bars closed.
//
// Result (lab data 2023-09..2026-11, split 2025-06-01): DROPPED. Defaults are the in-sample
// pick (confirmed bounce + retest bid): in-sample -0.2% PF 1.0, out-of-sample -9.9% PF 0.2
// on 17 trades. The other three variants (confirmed market entry, anticipatory bid, bid +
// 200-day filter) also lost in-sample. The 2R-after-fees rule leaves few setups, and bids
// at the zone fill mostly when price is slicing through it (~1 in 4 stopped the same day).

import { findPivots, findLevels } from '../../../src/desk/chart/lines.js';
import { DEFAULT_FEES } from '../../../src/desk/engine/account.js';

const FEES = DEFAULT_FEES;

export default {
  name: 'support-zones',
  describe: 'Bounce from strong horizontal support (>=3 touches); stop under the zone, target the next resistance at >=2R after fees',
  params: {
    confirm: 'either',     // 'reversal' | 'divergence' | 'either' | 'both' | 'none'
    entry: 'limit',        // 'market' | 'limit'   (defaults = variant V2, the in-sample pick)
    trend: 0,              // 1: only when the coin closed above its 200-day average
    window: 150,           // daily bars used for pivots and zones (desk read.js)
    pivotL: 3, pivotR: 3,  // swing-pivot strength (lines.js default)
    tolAtr: 0.5, tolPct: 1, // cluster tolerance = max(tolAtr*ATR, tolPct% of price) (desk read.js)
    minTouches: 3,         // pivots in the support cluster
    minLows: 2,            // of which at least this many are swing LOWS
    resTouches: 2,         // pivots for a resistance level (findLevels / desk default)
    stopAtr: 0.5,          // stop buffer below the zone, in ATR
    minRR: 2,              // net reward:risk after fees and slippage
    maxHold: 30,           // time stop, days
    fromAboveBars: 10,     // zone approached from above: a close above it within this many bars before the test
    divMinSep: 5, divMaxSep: 60, // bars between the two swing lows of a divergence
    divMaxAge: 2,          // divergence usable this many bars after the second low is confirmed
    bidDays: 5,            // confirm + 'limit': keep the retest bid this many days
    approachAtr: 1,        // 'none': bid only when price closed within this many ATR above the zone
  },

  prepare(data, ind) {
    const P = this.params;
    const sig = {};
    for (const s of Object.keys(data)) {
      const c = data[s], I = ind[s], n = c.length;
      const geo = new Array(n).fill(null), conf = new Array(n).fill(null);
      sig[s] = new Array(n).fill(null);
      for (let k = Math.max(P.window - 1, 30); k < n; k++) {
        if (!I.atr14[k]) continue;
        geo[k] = this.geometry(c, k, I.atr14[k]);
        conf[k] = this.confirmation(c, I, k, geo[k]);
        sig[s][k] = this.plan(c, I, k, geo, conf);
      }
    }
    return { sig };
  },

  // Pivots, zones and supports on the window ending at day k (candles 0..k only).
  geometry(c, k, atr) {
    const P = this.params;
    const off = k + 1 - P.window;
    const w = c.slice(off, k + 1);
    const piv = findPivots(w, P.pivotL, P.pivotR);
    const tol = Math.max(P.tolAtr * atr, (P.tolPct / 100) * c[k].close);
    const levels = findLevels(w, piv, tol, { minTouches: 1 });
    let windowHigh = -Infinity;
    for (const b of w) windowHigh = Math.max(windowHigh, b.high);
    return {
      off, piv, tol, atr, levels, windowHigh,
      supports: levels.filter((z) => z.touches >= P.minTouches && z.lows >= P.minLows),
    };
  },

  // Was support confirmed on day k? → { zone, testLow, kind } or null.
  confirmation(c, I, k, g) {
    const P = this.params;
    if (P.confirm === 'none' || !g.supports.length) return null;
    const maxCloseBefore = (j) => { let m = -Infinity; for (let i = Math.max(0, j - P.fromAboveBars); i < j; i++) m = Math.max(m, c[i].close); return m; };
    const close = c[k].close;
    const found = [];
    if (P.confirm !== 'divergence') {
      const bar = c[k], prev = c[k - 1];
      const testLow = Math.min(bar.low, prev.low);
      if (bar.close > prev.close && I.ibs[k] >= 0.5) {
        let best = null;
        for (const z of g.supports) {
          if (testLow <= z.hi + 0.25 * g.tol && close >= z.price && maxCloseBefore(k - 1) > z.hi && (!best || z.price > best.price)) best = z;
        }
        if (best) found.push({ zone: best, testLow, kind: 'reversal' });
      }
    }
    if (P.confirm !== 'reversal') {
      const lows = g.piv.filter((p) => p.type === 'L');
      if (lows.length >= 2) {
        const p1 = lows[lows.length - 2], p2 = lows[lows.length - 1];
        const a1 = g.off + p1.i, a2 = g.off + p2.i, sep = a2 - a1;
        const r1 = I.rsi14[a1], r2 = I.rsi14[a2];
        let lowSince = Infinity;
        for (let j = a2 + 1; j <= k; j++) lowSince = Math.min(lowSince, c[j].low);
        if (p2.price < p1.price && r1 != null && r2 != null && r2 > r1
          && sep >= P.divMinSep && sep <= P.divMaxSep
          && k - a2 <= P.pivotR + P.divMaxAge && lowSince > p2.price) {
          const z = g.supports.find((zz) => p2.price >= zz.lo && p2.price <= zz.hi);
          if (z && close > z.lo && maxCloseBefore(a2) > z.hi) found.push({ zone: z, testLow: p2.price, kind: 'divergence' });
        }
      }
    }
    if (!found.length) return null;
    if (P.confirm === 'both') {
      const [a, b] = found;
      return b && a.zone === b.zone ? { zone: a.zone, testLow: Math.min(a.testLow, b.testLow), kind: 'rev+div' } : null;
    }
    if (found.length === 2 && found[0].zone === found[1].zone) return { zone: found[0].zone, testLow: Math.min(found[0].testLow, found[1].testLow), kind: 'rev+div' };
    return found.reduce((a, b) => (b.zone.price > a.zone.price ? b : a));
  },

  // The order for tomorrow, decided on day k's close, or null.
  plan(c, I, k, geo, conf) {
    const P = this.params, g = geo[k], close = c[k].close;
    if (P.trend && !(I.sma[200][k] != null && close > I.sma[200][k])) return null;
    let pick = null;
    if (P.confirm === 'none') {
      let best = null;
      for (const z of g.supports) if (z.hi < close && (!best || z.price > best.price)) best = z;
      if (best && close - best.hi <= P.approachAtr * g.atr) pick = { zone: best, testLow: best.lo, kind: 'bid' };
    } else if (P.entry === 'market') {
      pick = conf[k];
    } else {
      // Retest bid: the latest confirmation within bidDays whose zone no close has broken since.
      for (let j = k; j >= Math.max(0, k - P.bidDays) && !pick; j--) {
        if (!conf[j]) continue;
        let held = true;
        for (let i = j; i <= k; i++) if (c[i].close < conf[j].zone.lo) { held = false; break; }
        if (held) pick = conf[j];
        break;
      }
    }
    if (!pick) return null;

    const z = pick.zone;
    const useLimit = P.entry === 'limit';
    const entry = useLimit ? Math.min(close, z.hi) : close; // a market order fills at tomorrow's open (≈ today's close)
    const stop = Math.min(z.lo, pick.testLow) - P.stopAtr * g.atr;
    if (!(stop > 0) || stop >= entry) return null;
    let res = null;
    for (const r of g.levels) {
      if (r === z || r.touches < P.resTouches || r.lo <= close) continue;
      if (!res || r.lo < res.lo) res = r;
    }
    const target = res ? res.lo : g.windowHigh;
    if (!(target > close)) return null;
    const costIn = useLimit ? FEES.maker : FEES.taker + FEES.slippage;
    const reward = target / entry - 1 - costIn - FEES.maker;            // the target fills as a maker order
    const risk = 1 - stop / entry + costIn + FEES.taker + FEES.slippage; // the stop fills as a taker order
    const rr = reward / risk;
    if (rr < P.minRR) return null;
    return { stop, target, rr, limit: useLimit ? entry : undefined, setup: `support ${pick.kind}` };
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
