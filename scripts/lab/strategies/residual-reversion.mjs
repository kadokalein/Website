// Residual (idiosyncratic) mean reversion against BTC — a long-only, spot version of the
// statistical arbitrage of Avellaneda & Lee, "Statistical arbitrage in the U.S. equities
// market" (Quantitative Finance, 2010), and of the short-term residual reversal of Blitz,
// Huij, Lansdorp & Verbeek (Journal of Financial Markets, 2013).
//
// Each altcoin's daily log return is regressed on BTC's over a rolling window
// (r = a + beta * rBTC + e). The residual e is the part of the move BTC does not explain.
// When the recent cumulative residual is extremely negative — the coin fell much more
// than its BTC beta explains — buy it, betting that the idiosyncratic part reverts.
// BTC is the benchmark and is never traded. Spot only, so the position keeps its BTC beta.
//
// Two ways to score "extremely negative" (param `model`):
//   'ou'  Avellaneda & Lee: cumulate the window's residuals into X(t), fit an AR(1) /
//         Ornstein-Uhlenbeck process X(n+1) = a + b X(n) + zeta, and take the s-score
//         s = (X(t) - m) / sigma_eq with m = a/(1-b), sigma_eq = sqrt(var(zeta)/(1-b^2)).
//         With an intercept in the regression X(t) = 0, so s = -m / sigma_eq; m is centred
//         on the cross-sectional average as in the paper. Only coins whose mean-reversion
//         time 1/kappa = -1/ln(b) is under `maxTau` days are traded.
//   'z'   residualVsBench: z-score of the last `cum` days' summed residual against its own
//         `zWindow`-day history (residual-reversal style).
//
// Entry: score <= `entry` (and optional confirmation filters), as a limit buy at the
// signal day's close (maker fee) for the next day. Stop: `stopAtr` x ATR14 below the
// signal close. Exit: score back above `exitScore` (next open), or after `maxHold` days.

import { residualVsBench } from '../indicators.mjs';

function olsBeta(x, y) {
  const n = x.length;
  let sx = 0, sy = 0;
  for (let i = 0; i < n; i++) { sx += x[i]; sy += y[i]; }
  const mx = sx / n, my = sy / n;
  let sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) { sxx += (x[i] - mx) ** 2; sxy += (x[i] - mx) * (y[i] - my); }
  const b = sxx > 0 ? sxy / sxx : 0;
  return { b, a: my - b * mx };
}

// Avellaneda-Lee OU fit for every slot of one coin. Slot i uses returns i-window+1..i only.
function ouFit(candles, bench, window) {
  const bIdx = new Map(bench.map((c, i) => [c.time, i]));
  const n = candles.length;
  const r = new Array(n).fill(null), rb = new Array(n).fill(null);
  for (let i = 1; i < n; i++) {
    const k = bIdx.get(candles[i].time);
    if (k == null || k < 1 || bIdx.get(candles[i - 1].time) !== k - 1) continue;
    r[i] = Math.log(candles[i].close / candles[i - 1].close);
    rb[i] = Math.log(bench[k].close / bench[k - 1].close);
  }
  const m = new Array(n).fill(null), sigEq = new Array(n).fill(null), tau = new Array(n).fill(null);
  for (let i = window; i < n; i++) {
    const xs = [], ys = [];
    let ok = true;
    for (let j = i - window + 1; j <= i; j++) {
      if (r[j] == null || rb[j] == null) { ok = false; break; }
      xs.push(rb[j]); ys.push(r[j]);
    }
    if (!ok) continue;
    const { a: alpha, b: beta } = olsBeta(xs, ys);
    const X = [];
    let cum = 0;
    for (let j = 0; j < window; j++) { cum += ys[j] - alpha - beta * xs[j]; X.push(cum); }
    const { a, b } = olsBeta(X.slice(0, -1), X.slice(1));
    if (!(b > 0 && b < 1)) continue; // not mean-reverting over this window
    let vz = 0;
    for (let j = 0; j < window - 1; j++) vz += (X[j + 1] - a - b * X[j]) ** 2;
    vz /= window - 1;
    m[i] = a / (1 - b);
    sigEq[i] = Math.sqrt(vz / (1 - b * b));
    tau[i] = -1 / Math.log(b);
  }
  return { m, sigEq, tau };
}

export default {
  name: 'residual-reversion',
  // Defaults = the variant chosen on IN-SAMPLE results (V1, Avellaneda & Lee as published).
  // Lab result: +14.7% in-sample (PF 2.2) but -7.4% out-of-sample (PF 0.5); ~90% of the
  // in-sample gross P&L was BTC beta during the holds. Verdict: drop. See the bottom note.
  params: {
    model: 'ou',       // 'ou' (Avellaneda-Lee s-score) or 'z' (cumulative-residual z-score)
    window: 60,        // days in the rolling beta regression
    cum: 10,           // 'z': days of residual summed
    zWindow: 120,      // 'z': history for the z-score
    maxTau: 30,        // 'ou': max mean-reversion time in days
    entry: -1.25,      // buy when score <= entry
    exitScore: -0.5,   // sell (next open) when score >= exitScore
    turnUp: 0,         // 1: today's residual must be positive (the slide has paused)
    btcRet3Min: -100,  // BTC's 3-day return must be above this (%); -100 = off
    stopAtr: 3,        // stop = signal close - stopAtr * ATR14
    maxHold: 30,       // time stop in days
    limitEntry: 1,     // 1: limit buy at the signal close (maker fee); 0: market at next open
  },

  prepare(data, ind, { bench }) {
    const P = this.params;
    const syms = Object.keys(data).filter((s) => s !== bench);
    const res = {}, ou = {};
    for (const s of syms) {
      res[s] = residualVsBench(data[s], data[bench], { window: P.window, cum: P.cum, zWindow: P.zWindow });
      if (P.model === 'ou') ou[s] = ouFit(data[s], data[bench], P.window);
    }
    // Score per coin per slot (lower = more oversold idiosyncratically).
    const score = {};
    if (P.model === 'ou') {
      // Cross-sectional mean of m on each date, over the alts with a valid fit that day.
      const byTime = new Map();
      for (const s of syms) data[s].forEach((c, i) => {
        if (ou[s].m[i] == null) return;
        const e = byTime.get(c.time) ?? { sum: 0, n: 0 };
        e.sum += ou[s].m[i]; e.n++; byTime.set(c.time, e);
      });
      for (const s of syms) score[s] = data[s].map((c, i) => {
        const { m, sigEq } = ou[s];
        if (m[i] == null || !(sigEq[i] > 0)) return null;
        const e = byTime.get(c.time);
        return -(m[i] - e.sum / e.n) / sigEq[i];
      });
    } else for (const s of syms) score[s] = res[s].z;
    return { syms, res, ou, score };
  },

  signals(ctx) {
    const P = this.params, out = [];
    const { syms, res, ou, score } = ctx.extra;
    const kb = ctx.at(ctx.bench);
    const btcRet3 = kb == null ? null : ctx.ind[ctx.bench].ret3[kb];
    if (btcRet3 == null || btcRet3 <= P.btcRet3Min) return out;
    for (const s of syms) {
      const k = ctx.at(s); if (k == null) continue;
      const I = ctx.ind[s], sc = score[s][k];
      if (sc == null || I.atr14[k] == null || sc > P.entry) continue;
      if (P.model === 'ou' && !(ou[s].tau[k] < P.maxTau)) continue;
      if (P.turnUp && !(res[s].resid[k] > 0)) continue;
      const close = I.close[k];
      out.push({
        sym: s, score: -sc,
        stop: close - P.stopAtr * I.atr14[k],
        limit: P.limitEntry ? close : undefined,
        maxHoldDays: P.maxHold,
        setup: `residual ${P.model}`,
      });
    }
    return out;
  },

  exit(ctx, pos, k) {
    const sc = ctx.extra.score[pos.sym]?.[k];
    return sc != null && sc >= this.params.exitScore ? 'Residual normalised' : null;
  },
};

// Variants tried (all: 3 ATR stop, limit entry at the signal close, BTC never traded):
//   V1 --set model=ou --set entry=-1.25 --set exitScore=-0.5 --set turnUp=0 --set btcRet3Min=-100 --set maxHold=30   (defaults)
//   V2 --set model=z  --set entry=-2    --set exitScore=0    --set turnUp=0 --set btcRet3Min=-100 --set maxHold=10
//   V3 --set model=z  --set entry=-2    --set exitScore=0    --set turnUp=1 --set btcRet3Min=-5   --set maxHold=10
//   V4 --set model=ou --set entry=-1.25 --set exitScore=-0.5 --set turnUp=1 --set btcRet3Min=-5   --set maxHold=30
// None is profitable out-of-sample with PF > 1.2 and enough trades; the residual edge that
// does show up (V2) is smaller than the ~1.5% round-trip cost.
