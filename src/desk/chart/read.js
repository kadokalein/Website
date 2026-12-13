// One "read" of an asset's chart: everything the Scout and Analyst look at,
// computed once from CLOSED candles. The daily frame is required; the 4-hour
// frame is optional detail (null when not supplied).

import { emaSeries, smaSeries, atrSeries, rsiSeries, adxSeries, bbWidthSeries, percentRank, highest, lowest, last } from './ta.js';
import { findPivots, findLevels, fitTrendline, marketStructure, classifyShape } from './lines.js';
import { calcMACD } from '../../utils/indicators.js';

export const RANGE_DAYS = 20;   // the box whose edges are the breakout / breakdown lines
export const EXIT_DAYS = 10;    // trailing exit channel
const D1_WINDOW = 150;
const H4_WINDOW = 240;

// opts.rangeDays / opts.exitDays override the breakout box and trailing-exit lengths
// (stocks use different ones than crypto).
export function readChart(d1, h4 = null, { rangeDays = RANGE_DAYS, exitDays = EXIT_DAYS } = {}) {
  if (!d1 || d1.length < 60) return null;
  const n = d1.length;
  const bar = d1[n - 1];
  const closes = d1.map((c) => c.close);
  const close = bar.close;

  const atrS = atrSeries(d1, 20);
  const atr = last(atrS);
  const ema20 = last(emaSeries(closes, 20));
  const ema50S = emaSeries(closes, 50);
  const ema50 = last(ema50S);
  const sma200S = smaSeries(closes, 200);
  const sma200 = last(sma200S);
  const sma200Prev = sma200S[n - 23] ?? null; // ~one month earlier
  const sma150 = last(smaSeries(closes, 150));
  const sma50 = last(smaSeries(closes, 50));
  const rsiS = rsiSeries(d1, 14);
  const adxS = adxSeries(d1, 14);
  const bbw = bbWidthSeries(d1, 20, 2);

  // The box: highs/lows of the RANGE_DAYS days BEFORE the latest closed day.
  const rangeHigh = highest(d1, n - 1 - rangeDays, n - 2);
  const rangeLow = lowest(d1, n - 1 - rangeDays, n - 2);
  // Trailing-exit channel includes the latest day (it applies from tomorrow).
  const exitLow = lowest(d1, n - exitDays, n - 1);
  const exitHigh = highest(d1, n - exitDays, n - 1);
  // The channel the latest close is judged against (the EXIT_DAYS days before it).
  const exitLowPrev = lowest(d1, n - 1 - exitDays, n - 2);
  const exitHighPrev = highest(d1, n - 1 - exitDays, n - 2);
  // 52-week (≈252 trading days, or 365 crypto days) extremes, using what history there is.
  const yearBars = Math.min(n, 252);
  const high52 = highest(d1, n - yearBars, n - 1);
  const high52Prev = highest(d1, n - 1 - yearBars, n - 2); // the 52-week high BEFORE the latest bar
  const low50 = lowest(d1, n - 1 - rangeDays, n - 2, 'low');
  const low52 = lowest(d1, n - yearBars, n - 1, 'low');

  let volAvg = 0;
  for (let i = n - 21; i < n - 1; i++) volAvg += d1[i].volume;
  volAvg /= 20;

  const w = d1.slice(-D1_WINDOW);
  const pivots = findPivots(w, 2, 2);
  const tol = Math.max(0.5 * atr, 0.01 * close);
  const levels = findLevels(w, pivots, tol);
  const support = fitTrendline(w, pivots, 'support', 0.35 * atr, { minSpan: 7, maxSlopePctPerBar: 4 });
  const resistance = fitTrendline(w, pivots, 'resistance', 0.35 * atr, { minSpan: 7, maxSlopePctPerBar: 4 });
  const structure = marketStructure(pivots);

  let trend = 'flat';
  if (close > ema50 && ema20 > ema50) trend = 'up';
  else if (close < ema50 && ema20 < ema50) trend = 'down';

  const ret = (bars) => (n > bars ? (close / closes[n - 1 - bars] - 1) * 100 : null);

  // Mean-reversion and value measures (all from closed bars up to the latest).
  const sma5 = last(smaSeries(closes, 5));
  const sma20 = last(smaSeries(closes, 20));
  const reg20 = regressionChannel(closes, 20);
  const rsi2 = last(rsiSeries(d1, 2));
  const rsi14Prev = rsiS[n - 2] ?? null;
  const volAvgOk = volAvg > 0;

  const read = {
    price: close,
    time: bar.time,
    d1: {
      bar, prevClose: closes[n - 2],
      atr, atrPct: (atr / close) * 100,
      ema20, ema50, sma200, sma200Prev, sma150, sma50, trend, high52, low52, high52Prev, low50, rangeDays, exitDays,
      rsi: last(rsiS), adx: last(adxS.adx), adxPrev: adxS.adx[n - 4],
      macd: calcMACD(d1),
      bbwRankBefore: percentRank(bbw.slice(0, -1), 120), // compression going INTO the latest bar
      volRatio: volAvg > 0 ? bar.volume / volAvg : 0,
      rangeHigh, rangeLow, exitLow, exitHigh, exitLowPrev, exitHighPrev,
      pivots, levels, support, resistance, structure,
      shape: classifyShape(support, resistance, 0.15),
      window: w, offset: n - w.length, tol,
      ret7: ret(7), ret30: ret(30), ret3: ret(3), ret20: ret(20), ret60: ret(60), ret90: ret(90),
      sma5, sma20, rsi2, rsi14Prev,
      // Least-squares line through the last 20 closes: where price "should" be, and how far
      // below it the latest close sits in standard errors (negative = stretched below).
      reg20Mid: reg20?.fit ?? null, reg20Se: reg20?.se ?? null, reg20Slope: reg20?.slope ?? null,
      regZ20: reg20 && reg20.se > 0 ? (close - reg20.fit) / reg20.se : null,
      // Price vs its 200-day average (the "Mayer multiple"): below 1 = under its long-run trend.
      mayer: sma200 ? close / sma200 : null,
      drawdown52: high52 > 0 ? (close / high52 - 1) * 100 : null,
      ibs: bar.high > bar.low ? (close - bar.low) / (bar.high - bar.low) : 0.5,
      lowerWick: bar.high > bar.low ? (Math.min(bar.open, close) - bar.low) / (bar.high - bar.low) : 0,
      volRatioOk: volAvgOk,
    },
    h4: null,
  };

  if (h4 && h4.length >= 120) {
    const m = h4.length;
    const hc = h4.map((c) => c.close);
    const atr4 = last(atrSeries(h4, 14));
    const w4 = h4.slice(-H4_WINDOW);
    const piv4 = findPivots(w4, 3, 3);
    const tol4 = Math.max(0.5 * atr4, 0.004 * last(hc));
    const sup4 = fitTrendline(w4, piv4, 'support', 0.35 * atr4);
    const res4 = fitTrendline(w4, piv4, 'resistance', 0.35 * atr4);
    read.price = last(hc);
    read.time = h4[m - 1].time;
    read.h4 = {
      atr: atr4,
      ema20: last(emaSeries(hc, 20)), ema50: last(emaSeries(hc, 50)),
      rsi: last(rsiSeries(h4, 14)),
      pivots: piv4, levels: findLevels(w4, piv4, tol4), support: sup4, resistance: res4,
      structure: marketStructure(piv4), shape: classifyShape(sup4, res4),
      window: w4, offset: m - w4.length, tol: tol4,
    };
  }
  return read;
}

// Least-squares line through the last n values (x = 0..n-1): fitted value at the latest
// point, slope per bar, standard error of the residuals, R².
export function regressionChannel(values, n) {
  if (!values || values.length < n) return null;
  const ys = values.slice(-n);
  const sx = (n * (n - 1)) / 2, sxx = ((n - 1) * n * (2 * n - 1)) / 6;
  let sy = 0, sxy = 0, syy = 0;
  ys.forEach((y, j) => { sy += y; sxy += j * y; syy += y * y; });
  const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
  const icpt = (sy - slope * sx) / n;
  let ssRes = 0;
  ys.forEach((y, j) => { ssRes += (y - (icpt + slope * j)) ** 2; });
  const ssTot = syy - (sy * sy) / n;
  return { fit: icpt + slope * (n - 1), slope, se: Math.sqrt(ssRes / Math.max(1, n - 2)), r2: ssTot > 0 ? 1 - ssRes / ssTot : 0 };
}

// Keep only candles that have fully closed as of `now` (ms).
export function closedOnly(candles, barMs, now) {
  let end = candles.length;
  while (end > 0 && candles[end - 1].time + barMs > now) end--;
  return end === candles.length ? candles : candles.slice(0, end);
}
