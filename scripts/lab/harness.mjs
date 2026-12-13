// Strategy lab: a daily, long-only portfolio simulator for testing entry/exit ideas on
// real candles with the desk's own fee, slippage and position-sizing code.
//
// Timing (no look-ahead): signals and exit decisions are made on a day's CLOSE using
// only candles up to that close. Orders fill on the NEXT day — market orders at its
// open (taker fee + slippage), limit orders if its low reaches the limit (maker fee,
// no slippage). Stops and targets are checked intraday from the bar after entry
// (and on the entry bar itself after a fill), stop first when a bar spans both.
//
// A strategy module exports:
//   name, describe
//   prepare(data, ind)            optional, once: extra per-coin series
//   signals(ctx) → [{ sym, score, stop, target?, limit?, maxHoldDays?, riskMult?, setup? }]
//   exit(ctx, pos) → reason|null  optional, evaluated on each close for open positions

import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_FEES, DEFAULT_RISK, newAccount, sizeForRisk, openPosition, closePosition, equity } from '../../src/desk/engine/account.js';
import { computeIndicators } from './indicators.mjs';

export const DAY = 86_400_000;

export function loadDir(dir) {
  const data = {};
  for (const f of fs.readdirSync(dir)) {
    const m = f.match(/^([A-Z0-9.^-]+)_1d\.json$/);
    if (!m) continue;
    const rows = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    data[m[1]] = rows.map((r) => (Array.isArray(r)
      ? { time: r[0], open: r[1], high: r[2], low: r[3], close: r[4], volume: r[5] }
      : r)).filter((c) => c.close > 0 && c.high >= c.low);
  }
  return data;
}

export function backtest({ data, strategy, bench = 'BTC', from = -Infinity, to = Infinity, fees = DEFAULT_FEES, risk = {}, startBalance = 10_000, warmup = 200, tradable = null }) {
  const R = { ...DEFAULT_RISK, maxPositions: 4, maxPositionPct: 25, riskPerTradePct: 1, ...risk };
  const syms = Object.keys(data).sort();
  const ind = Object.fromEntries(syms.map((s) => [s, computeIndicators(data[s])]));
  const idx = Object.fromEntries(syms.map((s) => [s, new Map(data[s].map((c, i) => [c.time, i]))]));
  const extra = strategy.prepare ? strategy.prepare(data, ind, { bench }) : {};
  const calendar = data[bench].map((c) => c.time);
  const acct = newAccount(startBalance, calendar[0]);
  const limitFees = { ...fees, taker: fees.maker, slippage: 0 };
  let pendingEntries = [];          // decided on the previous close
  const pendingExits = new Map();   // sym → reason
  const curve = [];
  const lastPx = {};
  const canTrade = (s) => !tradable || tradable.includes(s);

  for (let d = warmup; d < calendar.length; d++) {
    const t = calendar[d];
    if (t > to) break;
    const live = t >= from;
    // 1) exits decided yesterday fill at today's open
    for (const [sym, reason] of pendingExits) {
      const k = idx[sym].get(t);
      if (k == null || !acct.positions[sym]) continue;
      const px = data[sym][k].open * (1 - fees.slippage);
      const tr = closePosition(acct, sym, px, reason, t);
      if (tr) tr.setup = tr.meta?.setup;
      pendingExits.delete(sym);
    }
    // 2) entries decided yesterday
    for (const o of pendingEntries) {
      const k = idx[o.sym].get(t);
      if (k == null || acct.positions[o.sym]) continue;
      if (Object.keys(acct.positions).length >= R.maxPositions) break;
      const bar = data[o.sym][k];
      let fill, f = fees;
      if (o.limit != null) {
        if (bar.low > o.limit) continue;
        fill = Math.min(bar.open, o.limit); f = limitFees;
      } else fill = bar.open;
      if (fill <= o.stop) continue; // gapped through the stop: skip
      const eq = equity(acct, lastPx);
      const sizeUsd = sizeForRisk(eq, acct.cash, fill, o.stop, { ...R, riskPerTradePct: R.riskPerTradePct * (o.riskMult ?? 1) }, fees);
      const pos = openPosition(acct, { sym: o.sym, dir: 1, entry: fill, stop: o.stop, target: o.target ?? null, sizeUsd, meta: { setup: o.setup ?? strategy.name, score: o.score } }, t, f);
      if (!pos) continue;
      pos.fees = fees;
      pos.entryBarIdx = k; pos.maxHoldDays = o.maxHoldDays ?? null; pos.trailAtr = o.trailAtr ?? null; pos.data = o.data ?? null;
    }
    pendingEntries = [];
    // 3) intraday stops/targets for every open position on today's bar
    for (const pos of Object.values(acct.positions)) {
      const k = idx[pos.sym].get(t);
      if (k == null) continue;
      const bar = data[pos.sym][k];
      if (bar.low <= pos.stop) {
        const px = (bar.open < pos.stop ? bar.open : pos.stop) * (1 - fees.slippage);
        const tr = closePosition(acct, pos.sym, px, pos.stop !== pos.initialStop ? 'Trailing stop' : 'Stop loss', t);
        if (tr) tr.setup = tr.meta?.setup;
        continue;
      }
      if (pos.target != null && bar.high >= pos.target && k > pos.entryBarIdx) { // not on the entry bar: its order of highs and lows is unknown
        const tr = closePosition(acct, pos.sym, Math.max(pos.target, bar.open), 'Target', t, fees.maker);
        if (tr) tr.setup = tr.meta?.setup;
        continue;
      }
      pos.extreme = Math.max(pos.extreme, bar.high);
      if (pos.trailAtr && ind[pos.sym].atr14[k]) {
        const trail = pos.extreme - pos.trailAtr * ind[pos.sym].atr14[k];
        if (trail > pos.stop) pos.stop = trail;
      }
    }
    for (const s of syms) { const k = idx[s].get(t); if (k != null) lastPx[s] = data[s][k].close; }
    // 4) decisions on today's close
    const ctx = { t, d, data, ind, idx, extra, syms, acct, at: (s) => idx[s].get(t), bench };
    for (const pos of Object.values(acct.positions)) {
      const k = idx[pos.sym].get(t);
      if (k == null) continue;
      const held = k - pos.entryBarIdx;
      let reason = null;
      if (pos.maxHoldDays != null && held >= pos.maxHoldDays) reason = `Time stop (${pos.maxHoldDays}d)`;
      if (!reason && strategy.exit) reason = strategy.exit(ctx, pos, k);
      if (reason) pendingExits.set(pos.sym, reason);
    }
    if (live) {
      const sigs = (strategy.signals(ctx) ?? []).filter((s) => !acct.positions[s.sym] && canTrade(s.sym) && s.stop > 0);
      sigs.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
      const free = R.maxPositions - Object.keys(acct.positions).length + pendingExits.size;
      pendingEntries = sigs.slice(0, Math.max(0, free));
    }
    if (live) curve.push({ t, equity: equity(acct, lastPx), open: Object.keys(acct.positions).length });
  }
  return { acct, curve, trades: [...acct.trades].reverse() };
}

// ── Reporting ────────────────────────────────────────────────────────────────
export function stats(trades, curve) {
  const out = { trades: trades.length };
  if (curve?.length > 1) {
    let peak = -Infinity, dd = 0;
    for (const p of curve) { peak = Math.max(peak, p.equity); dd = Math.max(dd, (peak - p.equity) / peak); }
    out.returnPct = (curve.at(-1).equity / curve[0].equity - 1) * 100;
    const years = (curve.at(-1).t - curve[0].t) / (365.25 * DAY);
    out.cagrPct = years > 0 ? ((curve.at(-1).equity / curve[0].equity) ** (1 / years) - 1) * 100 : null;
    out.maxDdPct = dd * 100;
    out.exposurePct = (curve.filter((p) => p.open > 0).length / curve.length) * 100;
    const rets = curve.slice(1).map((p, i) => p.equity / curve[i].equity - 1);
    const m = rets.reduce((a, v) => a + v, 0) / rets.length;
    const sd = Math.sqrt(rets.reduce((a, v) => a + (v - m) ** 2, 0) / rets.length);
    out.sharpe = sd > 0 ? (m / sd) * Math.sqrt(365) : null;
  }
  if (trades.length) {
    const wins = trades.filter((x) => x.net > 0);
    const gw = wins.reduce((s, x) => s + x.net, 0), gl = -trades.filter((x) => x.net <= 0).reduce((s, x) => s + x.net, 0);
    out.winPct = (wins.length / trades.length) * 100;
    out.pf = gl > 0 ? gw / gl : Infinity;
    out.avgR = trades.reduce((s, x) => s + x.r, 0) / trades.length;
    out.avgNetPct = trades.reduce((s, x) => s + x.netPct, 0) / trades.length;
    out.net = trades.reduce((s, x) => s + x.net, 0);
    out.avgHoldD = trades.reduce((s, x) => s + (x.exitTime - x.entryTime), 0) / trades.length / DAY;
    out.tradeDays = new Set(trades.map((x) => Math.floor(x.entryTime / DAY))).size;
  }
  return out;
}

const f1 = (v, w = 7) => (v == null ? '—' : (typeof v === 'number' ? (Math.abs(v) === Infinity ? '∞' : v.toFixed(1)) : String(v))).padStart(w);

export function fmtStats(label, s) {
  return `${label.padEnd(16)} ret ${f1(s.returnPct)}%  cagr ${f1(s.cagrPct)}%  maxDD ${f1(s.maxDdPct)}%  sharpe ${f1(s.sharpe, 5)}  trades ${f1(s.trades, 4)}  win ${f1(s.winPct, 5)}%  PF ${f1(s.pf, 5)}  avgR ${f1(s.avgR, 5)}  avg ${f1(s.avgNetPct, 5)}%  hold ${f1(s.avgHoldD, 4)}d  in-mkt ${f1(s.exposurePct, 5)}%`;
}

// In-sample / out-of-sample split by calendar date, plus per-year lines.
export function report(name, res, { split }) {
  const { curve, trades } = res;
  const lines = [`== ${name}`];
  lines.push(fmtStats('ALL', stats(trades, curve)));
  const isC = curve.filter((p) => p.t < split), oosC = curve.filter((p) => p.t >= split);
  lines.push(fmtStats('in-sample', stats(trades.filter((x) => x.entryTime < split), isC)));
  lines.push(fmtStats('OUT-OF-SAMPLE', stats(trades.filter((x) => x.entryTime >= split), oosC)));
  const years = [...new Set(curve.map((p) => new Date(p.t).getUTCFullYear()))];
  for (const y of years) {
    const c = curve.filter((p) => new Date(p.t).getUTCFullYear() === y);
    lines.push(fmtStats(`  ${y}`, stats(trades.filter((x) => new Date(x.entryTime).getUTCFullYear() === y), c)));
  }
  const bySetup = {};
  for (const x of trades) (bySetup[x.setup ?? x.meta?.setup ?? '?'] ??= []).push(x);
  if (Object.keys(bySetup).length > 1) for (const [k, v] of Object.entries(bySetup)) lines.push(fmtStats(`  [${k}]`.slice(0, 16), stats(v)));
  return lines.join('\n');
}
