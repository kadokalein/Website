// Opportunity radar: for every asset in a sector, how stretched below its normal range it is
// ("possible bargain") and how strong it is against its market ("leader"), from the same chart
// read the agents use. It ranks; it does not trade. The Scout's setups decide trades.
//
// Each measure is turned into a 0..100 score so different assets compare on one scale:
//   stretch  — close vs its 20-day regression line, in standard errors (linear least squares)
//   oversold — 14-day and 2-day RSI
//   cheap    — price vs its 200-day average (the "Mayer multiple") and drawdown from the 1-year high
//   support  — distance above the nearest support zone, in ATRs (chart geometry)
//   strength — 20/60-day return minus the benchmark's (relative strength)

import { nearestBelow } from './chart/lines.js';

const clamp = (v, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, v));
const lin = (v, at0, at100) => (v == null ? null : clamp(((v - at0) / (at100 - at0)) * 100));

export function radarEntry(sym, read, benchRead = null) {
  if (!read) return null;
  const d = read.d1;
  const sup = nearestBelow(d.levels, read.price);
  const supAtr = sup && d.atr ? (read.price - sup.price) / d.atr : null;
  const rel = (k) => (benchRead && d[k] != null && benchRead.d1[k] != null ? d[k] - benchRead.d1[k] : null);
  const rs20 = rel('ret20'), rs60 = rel('ret60');

  const parts = {
    stretch: lin(d.regZ20, 0, -3),             // 3 standard errors below the line = 100
    oversold: d.rsi == null ? null : clamp(0.6 * lin(d.rsi, 50, 20) + 0.4 * (lin(d.rsi2, 50, 5) ?? 0)),
    cheap: d.mayer == null ? null : clamp(0.6 * lin(d.mayer, 1.05, 0.6) + 0.4 * (lin(d.drawdown52, -5, -60) ?? 0)),
    support: supAtr == null ? null : lin(supAtr, 3, 0), // sitting on support = 100
    strength: rs20 == null && rs60 == null ? null : lin(0.5 * (rs20 ?? rs60) + 0.5 * (rs60 ?? rs20), -5, 25),
  };
  const val = (k) => parts[k] ?? 0;
  const bargain = Math.round(0.3 * val('stretch') + 0.25 * val('oversold') + 0.3 * val('cheap') + 0.15 * val('support'));
  return {
    sym, price: read.price, barTime: d.bar.time,
    bargain, leader: Math.round(parts.strength ?? 0),
    parts,
    facts: {
      regZ20: d.regZ20, rsi: d.rsi, rsi2: d.rsi2, mayer: d.mayer, drawdown52: d.drawdown52,
      support: sup?.price ?? null, supportTouches: sup?.touches ?? null, supAtr,
      rs20, rs60, trend: d.trend,
    },
  };
}

// → { bargains: top N by bargain score, leaders: top N by strength, benchmark }
//   benchRead: the read strength is measured against (BTC for crypto, the sector fund for stocks)
export function radarForGroup(reads, benchRead = null, benchSym = null, n = 5) {
  const rows = Object.entries(reads)
    .map(([sym, r]) => radarEntry(sym, r, sym === benchSym ? null : benchRead))
    .filter(Boolean)
    .map(({ parts, ...row }) => ({ ...row, parts, why: radarWhy({ facts: row.facts }) }));
  return {
    benchmark: benchSym,
    bargains: [...rows].sort((a, b) => b.bargain - a.bargain).slice(0, n),
    leaders: rows.filter((r) => r.sym !== benchSym && r.facts.rs60 != null).sort((a, b) => b.leader - a.leader).slice(0, n),
  };
}

// One plain-English line explaining a radar row.
export function radarWhy(row) {
  const f = row.facts, out = [];
  if (f.regZ20 != null && f.regZ20 <= -1) out.push(`${Math.abs(f.regZ20).toFixed(1)} std. errors below its 20-day trend line`);
  if (f.rsi != null && f.rsi <= 35) out.push(`RSI ${f.rsi.toFixed(0)}`);
  if (f.mayer != null && f.mayer < 0.95) out.push(`${((1 - f.mayer) * 100).toFixed(0)}% under its 200-day average`);
  if (f.drawdown52 != null && f.drawdown52 <= -25) out.push(`${Math.abs(f.drawdown52).toFixed(0)}% off its 1-year high`);
  if (f.supAtr != null && f.supAtr <= 1.5) out.push(`near support at ${f.support.toPrecision(4)} (${f.supportTouches} touches)`);
  if (f.rs60 != null && Math.abs(f.rs60) >= 5) out.push(`${f.rs60 >= 0 ? '+' : ''}${f.rs60.toFixed(0)} pts vs benchmark over 60 days`);
  return out.join(' · ') || 'Nothing unusual';
}
