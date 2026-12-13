// Adaptive regime switch: per coin and per day, statistics decide whether to fish for a
// mean-reversion bounce or to follow a breakout.
//
//   Regime (all from candles up to today's close):
//     • variance ratio VR(5) over 120 days (Lo & MacKinlay 1988): < 1 → returns
//       anti-persistent (Hurst H = 0.5 + ln VR / (2 ln 5) < 0.5), > 1 → persistent.
//     • 50-day least-squares line: R² (how much of the price path a straight line explains)
//       and its angle (arctan of slope per ATR; 45° = one ATR per day).
//   Mean-reversion entry (MR regime, and not a falling knife: angle50 ≥ −angleKnife):
//     close ≤ fitted 20-day regression line − |zEntry| standard errors. Buy with a post-only
//     limit at that close (maker fee, no slippage) — a fee-aware choice made up front
//     because ~2% taker round trips are what sink classic dip-buying in this data.
//     Target: the 20-day midline projected one day ahead (resting limit sell, maker fee);
//     fallback exit at the next open once a close is back above the current midline;
//     stop mrStopAtr × ATR below the signal close; time stop mrMaxHold days.
//   Trend entry (trend regime): close above the highest high of the prior brkN days
//     (Donchian / Turtle breakout). Market order at the next open, stop trStopAtr × ATR,
//     then a chandelier trail trailAtr × ATR below the highest high since entry.
//   Optional Ehlers timing filter (cycle = 1): an MR setup (regZ20 ≤ zEntry within the last
//     cycWin days, close still below the midline) only triggers once Ehlers' sine-wave
//     indicator, computed on high-pass-detrended prices, turns up — LeadSine crossing above
//     Sine, i.e. the measured dominant cycle passing its trough.
//
// regime = 'vr'   MR if VR < vrMR;                     trend if VR ≥ vrTR
//          'r2'   MR if R²50 < r2TR;                   trend if R²50 ≥ r2TR and angle50 > 0
//          'both' MR if VR < vrMR;                     trend if VR ≥ vrTR and R²50 ≥ r2TR and angle50 > 0
// (the falling-knife guard angle50 ≥ −angleKnife applies to MR in every mode)
//
// Lab result (data to 2026-11-22, split 2025-06-01): DROPPED. Defaults are V4, picked on
// in-sample (regime 'both', VR < 0.8, Ehlers timing on): in-sample +26.5% PF 4.9 on 26
// trades, out-of-sample −2.3% PF 0.7 on 15. The mean-reversion leg lost in-sample and
// out-of-sample in every variant; the Ehlers filter's "gain" was deleting most MR trades.
// In-sample profit came mostly from trend breakouts in the late-2023 rally. Variants:
//   V1 --set regime=vr --set vrMR=1 --set cycle=0   V2 --set regime=r2 --set cycle=0
//   V3 --set cycle=0                                 V4 defaults

const RAD = Math.PI / 180;

// Ehlers' sine-wave indicator, Cybernetic Analysis for Stocks and Futures (2004) style:
//   1. Cycle = 2-pole high-pass of a 4-bar WMA of (H+L)/2 — removes the trend (detrending).
//   2. Dominant-cycle period from the Hilbert transform: phase change per bar of the
//      (I1, Q1) phasor, clamped, median of 5, smoothed (the "CyclePeriod" routine).
//   3. Phase = arctangent of a one-period discrete Fourier sum of Cycle over that period.
//   Sine = sin(phase), LeadSine = sin(phase + 45°).
// Every value at bar i is a recursion over bars 0..i only — causal by construction.
export function ehlersSineWave(candles, alpha = 0.07) {
  const n = candles.length;
  const price = candles.map((c) => (c.high + c.low) / 2);
  const smooth = new Array(n).fill(0), cycle = new Array(n).fill(0);
  const q1 = new Array(n).fill(0), i1 = new Array(n).fill(0), dPhase = new Array(n).fill(0);
  const instP = new Array(n).fill(0), period = new Array(n).fill(0);
  const sine = new Array(n).fill(null), lead = new Array(n).fill(null);
  const a = alpha;
  for (let i = 0; i < n; i++) {
    smooth[i] = i >= 3 ? (price[i] + 2 * price[i - 1] + 2 * price[i - 2] + price[i - 3]) / 6 : price[i];
    if (i < 7) {
      cycle[i] = i >= 2 ? (price[i] - 2 * price[i - 1] + price[i - 2]) / 4 : 0;
      continue;
    }
    cycle[i] = (1 - a / 2) ** 2 * (smooth[i] - 2 * smooth[i - 1] + smooth[i - 2])
      + 2 * (1 - a) * cycle[i - 1] - (1 - a) ** 2 * cycle[i - 2];
    q1[i] = (0.0962 * cycle[i] + 0.5769 * cycle[i - 2] - 0.5769 * cycle[i - 4] - 0.0962 * cycle[i - 6]) * (0.5 + 0.08 * instP[i - 1]);
    i1[i] = cycle[i - 3];
    let dp = dPhase[i - 1];
    if (q1[i] !== 0 && q1[i - 1] !== 0) {
      dp = (i1[i] / q1[i] - i1[i - 1] / q1[i - 1]) / (1 + (i1[i] * i1[i - 1]) / (q1[i] * q1[i - 1]));
    }
    dPhase[i] = Math.min(1.1, Math.max(0.1, dp));
    const med = [dPhase[i], dPhase[i - 1], dPhase[i - 2], dPhase[i - 3], dPhase[i - 4]].sort((x, y) => x - y)[2];
    const dc = med === 0 ? 15 : (2 * Math.PI) / med + 0.5;
    instP[i] = 0.33 * dc + 0.67 * instP[i - 1];
    period[i] = 0.15 * instP[i] + 0.85 * period[i - 1];
    const P = Math.floor(period[i]);
    if (P < 2 || i - P + 1 < 0) continue;
    let re = 0, im = 0;
    for (let c = 0; c < P; c++) {
      re += Math.sin((2 * Math.PI * c) / P) * cycle[i - c];
      im += Math.cos((2 * Math.PI * c) / P) * cycle[i - c];
    }
    let ph = im !== 0 ? Math.atan(re / im) / RAD : 90 * Math.sign(re);
    ph += 90;
    if (im < 0) ph += 180;
    if (ph > 315) ph -= 360;
    sine[i] = Math.sin(ph * RAD);
    lead[i] = Math.sin((ph + 45) * RAD);
  }
  return { cycle, period, sine, lead };
}

export default {
  name: 'adaptive-regime',
  params: {
    regime: 'both',   // 'vr' | 'r2' | 'both'
    vrMR: 0.8,        // MR regime when VR(5) < this (0.8 ≈ 1 s.e. below 1 ⇔ Hurst < 0.43)
    vrTR: 1,          // trend regime when VR(5) ≥ this
    r2TR: 0.5,        // trend regime needs the 50-day line to explain ≥ this share of variance
    angleKnife: 5,    // no MR entries while the 50-day line falls steeper than this (degrees)
    zEntry: -2,       // regZ20 at or below this = deep oversold vs the 20-day channel
    mrLimit: 1,       // 1 = post-only limit buy at the signal close; 0 = market at next open
    mrStopAtr: 2.5,
    mrMaxHold: 10,
    brkN: 20,
    trStopAtr: 2,
    trailAtr: 3,
    trend: 1,         // 0 = mean-reversion leg only
    cycle: 1,         // 1 = Ehlers sine-wave trough timing for MR entries
    cycWin: 3,
  },
  prepare(data) {
    const out = {};
    for (const s of Object.keys(data)) out[s] = ehlersSineWave(data[s]);
    return out;
  },
  regimeOf(I, k) {
    const P = this.params;
    const vr = I.vr[k], r2 = I.reg50.r2[k], ang = I.angle50[k];
    if (vr == null || r2 == null || ang == null) return null;
    let mr, tr;
    if (P.regime === 'vr') { mr = vr < P.vrMR; tr = vr >= P.vrTR; }
    else if (P.regime === 'r2') { mr = r2 < P.r2TR; tr = r2 >= P.r2TR && ang > 0; }
    else { mr = vr < P.vrMR; tr = vr >= P.vrTR && r2 >= P.r2TR && ang > 0; }
    if (mr && ang < -P.angleKnife) mr = false; // falling knife
    return mr ? 'MR' : tr ? 'TR' : null;
  },
  signals(ctx) {
    const P = this.params, out = [];
    for (const s of ctx.syms) {
      const k = ctx.at(s);
      if (k == null || k < Math.max(P.brkN, P.cycWin) + 1) continue;
      const I = ctx.ind[s], C = ctx.data[s];
      const close = I.close[k], atr = I.atr14[k];
      const fit = I.reg20.fit[k], slope = I.reg20.slope[k], z = I.regZ20[k];
      if (atr == null || fit == null || z == null) continue;
      const regime = this.regimeOf(I, k);
      if (regime === 'MR') {
        let armed = z <= P.zEntry;
        if (P.cycle) {
          const W = ctx.extra[s];
          let dipped = false, crossed = false;
          for (let j = k - P.cycWin + 1; j <= k; j++) {
            if (I.regZ20[j] != null && I.regZ20[j] <= P.zEntry) dipped = true;
            if (W.sine[j] != null && W.sine[j - 1] != null && W.lead[j] > W.sine[j] && W.lead[j - 1] <= W.sine[j - 1]) crossed = true;
          }
          armed = dipped && crossed && W.lead[k] > W.sine[k] && close < fit;
        }
        if (!armed) continue;
        out.push({
          sym: s, score: 2 - z,
          stop: close - P.mrStopAtr * atr,
          target: fit + slope,
          ...(P.mrLimit ? { limit: close } : {}),
          maxHoldDays: P.mrMaxHold,
          setup: 'MR channel dip', data: { leg: 'MR' },
        });
      } else if (regime === 'TR' && P.trend) {
        let hh = -Infinity;
        for (let j = k - P.brkN; j < k; j++) hh = Math.max(hh, C[j].high);
        if (close <= hh) continue;
        out.push({
          sym: s, score: 1 + I.reg50.r2[k],
          stop: close - P.trStopAtr * atr,
          trailAtr: P.trailAtr,
          setup: 'TR breakout', data: { leg: 'TR' },
        });
      }
    }
    return out;
  },
  exit(ctx, pos, k) {
    if (pos.data?.leg !== 'MR') return null;
    const I = ctx.ind[pos.sym];
    return I.reg20.fit[k] != null && I.close[k] >= I.reg20.fit[k] ? 'Back at channel midline' : null;
  },
};
