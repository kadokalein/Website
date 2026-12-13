// Per-coin indicator arrays for the strategy lab. Every array is index-aligned with the
// coin's candles; slot k only uses candles 0..k (no look-ahead). Warm-up slots are null.

import { smaSeries, emaSeries, rsiSeries, atrSeries } from '../../src/desk/chart/ta.js';

export function rollingStd(values, n) {
  const out = new Array(values.length).fill(null);
  let s = 0, s2 = 0;
  for (let i = 0; i < values.length; i++) {
    s += values[i]; s2 += values[i] * values[i];
    if (i >= n) { s -= values[i - n]; s2 -= values[i - n] * values[i - n]; }
    if (i >= n - 1) out[i] = Math.sqrt(Math.max(0, s2 / n - (s / n) ** 2));
  }
  return out;
}

// Least-squares line through the last n closes (x = 0..n-1): slope per bar, fitted value
// at the latest bar, standard error of the residuals and R². Linear algebra in closed form.
export function linreg(values, n) {
  const len = values.length;
  const slope = new Array(len).fill(null), fit = new Array(len).fill(null);
  const se = new Array(len).fill(null), r2 = new Array(len).fill(null);
  const sx = (n * (n - 1)) / 2, sxx = ((n - 1) * n * (2 * n - 1)) / 6, den = n * sxx - sx * sx;
  for (let i = n - 1; i < len; i++) {
    let sy = 0, sxy = 0, syy = 0;
    for (let j = 0; j < n; j++) { const y = values[i - n + 1 + j]; sy += y; sxy += j * y; syy += y * y; }
    const b = (n * sxy - sx * sy) / den;
    const a = (sy - b * sx) / n;
    const ssTot = syy - (sy * sy) / n;
    let ssRes = 0;
    for (let j = 0; j < n; j++) { const e = values[i - n + 1 + j] - (a + b * j); ssRes += e * e; }
    slope[i] = b; fit[i] = a + b * (n - 1);
    se[i] = Math.sqrt(ssRes / Math.max(1, n - 2));
    r2[i] = ssTot > 0 ? 1 - ssRes / ssTot : 0;
  }
  return { slope, fit, se, r2 };
}

// Variance ratio VR(q) over the last n daily log returns: <1 mean-reverting, >1 trending.
// Hurst estimate H ≈ 0.5 + ln(VR) / (2 ln q).
export function varianceRatio(closes, n = 120, q = 5) {
  const out = new Array(closes.length).fill(null);
  const lr = closes.map((c, i) => (i ? Math.log(c / closes[i - 1]) : 0));
  for (let i = n + q; i < closes.length; i++) {
    let m = 0;
    for (let j = i - n + 1; j <= i; j++) m += lr[j];
    m /= n;
    let v1 = 0;
    for (let j = i - n + 1; j <= i; j++) v1 += (lr[j] - m) ** 2;
    v1 /= n - 1;
    let vq = 0, cnt = 0;
    for (let j = i - n + q; j <= i; j++) {
      let r = 0;
      for (let k = j - q + 1; k <= j; k++) r += lr[k];
      vq += (r - q * m) ** 2; cnt++;
    }
    vq /= Math.max(1, cnt - 1);
    out[i] = v1 > 0 ? vq / (q * v1) : null;
  }
  return out;
}

export function computeIndicators(candles) {
  const close = candles.map((c) => c.close);
  const vol = candles.map((c) => c.volume);
  const atr14 = atrSeries(candles, 14);
  const sma = Object.fromEntries([5, 10, 20, 50, 100, 200].map((n) => [n, smaSeries(close, n)]));
  const ema = Object.fromEntries([20, 50].map((n) => [n, emaSeries(close, n)]));
  const std20 = rollingStd(close, 20);
  const reg20 = linreg(close, 20), reg50 = linreg(close, 50);
  const volAvg20 = smaSeries(vol, 20);
  const vr = varianceRatio(close, 120, 5);
  const n = candles.length;
  const ret = (k) => close.map((c, i) => (i >= k ? (c / close[i - k] - 1) * 100 : null));
  return {
    close, vol, atr14, sma, ema, std20, reg20, reg50, volAvg20, vr,
    rsi2: rsiSeries(candles, 2), rsi3: rsiSeries(candles, 3), rsi14: rsiSeries(candles, 14),
    z20: close.map((c, i) => (std20[i] ? (c - sma[20][i]) / std20[i] : null)),
    regZ20: close.map((c, i) => (reg20.se[i] ? (c - reg20.fit[i]) / reg20.se[i] : null)),
    // Angle of the 50-day regression line, in degrees, with one ATR per bar = 45°.
    angle50: reg50.slope.map((b, i) => (b != null && atr14[i] ? (Math.atan(b / atr14[i]) * 180) / Math.PI : null)),
    ibs: candles.map((c) => (c.high > c.low ? (c.close - c.low) / (c.high - c.low) : 0.5)),
    volRatio: vol.map((v, i) => (volAvg20[i] ? v / volAvg20[i] : null)),
    ret1: ret(1), ret3: ret(3), ret5: ret(5), ret7: ret(7), ret20: ret(20), ret60: ret(60),
    mayer: close.map((c, i) => (sma[200][i] ? c / sma[200][i] : null)),
    n,
  };
}

// Daily log returns of `sym` regressed on BTC's over a rolling window: beta, and the
// z-score of the last `cum` days' residual (idiosyncratic) return against its own history.
export function residualVsBench(candles, bench, { window = 60, cum = 10, zWindow = 120 } = {}) {
  const bIdx = new Map(bench.map((c, i) => [c.time, i]));
  const n = candles.length;
  const r = new Array(n).fill(null), rb = new Array(n).fill(null);
  for (let i = 1; i < n; i++) {
    const k = bIdx.get(candles[i].time);
    if (k == null || k < 1 || bIdx.get(candles[i - 1].time) !== k - 1) continue;
    r[i] = Math.log(candles[i].close / candles[i - 1].close);
    rb[i] = Math.log(bench[k].close / bench[k - 1].close);
  }
  const beta = new Array(n).fill(null), resid = new Array(n).fill(null);
  for (let i = window; i < n; i++) {
    let sx = 0, sy = 0, sxx = 0, sxy = 0, m = 0;
    for (let j = i - window + 1; j <= i; j++) {
      if (r[j] == null || rb[j] == null) continue;
      sx += rb[j]; sy += r[j]; sxx += rb[j] * rb[j]; sxy += rb[j] * r[j]; m++;
    }
    if (m < window * 0.8) continue;
    const vb = sxx / m - (sx / m) ** 2;
    const b = vb > 0 ? (sxy / m - (sx / m) * (sy / m)) / vb : 1;
    beta[i] = b;
    if (r[i] != null && rb[i] != null) resid[i] = r[i] - b * rb[i];
  }
  const cumRes = new Array(n).fill(null);
  for (let i = cum; i < n; i++) {
    let s = 0, ok = true;
    for (let j = i - cum + 1; j <= i; j++) { if (resid[j] == null) { ok = false; break; } s += resid[j]; }
    if (ok) cumRes[i] = s;
  }
  const z = new Array(n).fill(null);
  for (let i = zWindow; i < n; i++) {
    const xs = [];
    for (let j = i - zWindow + 1; j <= i; j++) if (cumRes[j] != null) xs.push(cumRes[j]);
    if (xs.length < zWindow * 0.7 || cumRes[i] == null) continue;
    const m = xs.reduce((a, v) => a + v, 0) / xs.length;
    const sd = Math.sqrt(xs.reduce((a, v) => a + (v - m) ** 2, 0) / xs.length);
    z[i] = sd > 0 ? (cumRes[i] - m) / sd : null;
  }
  return { beta, resid, cumRes, z };
}
