// Percentages are entry limits. Market moves and gaps can exceed them.
export const STANDARD = { riskPerTradePct: 1, maxPositionPct: 25, maxInvestedPct: 75, maxPositions: 3, maxOpenRiskPct: 3, maxPerSector: 2 };
export const EXPANDED = { ...STANDARD, riskPerTradePct: 1.15, maxPositionPct: 30, maxInvestedPct: 85, maxPositions: 4 };

export function budget({ equity, cash, invested, openRisk, entry, stop, costs, rules, multiplier = 1, cap = rules.maxPositionPct }) {
  if (![equity, cash, invested, openRisk, entry, stop, costs, multiplier, cap].every(Number.isFinite)
    || Math.min(entry, stop, equity, cash, multiplier, cap) <= 0 || entry === stop || Math.min(invested, openRisk, costs) < 0) return 0;
  const loss = Math.abs(entry - stop) / entry + costs;
  const available = Math.min(equity * rules.riskPerTradePct * multiplier / 100, equity * rules.maxOpenRiskPct / 100 - openRisk);
  const size = Math.min(available / loss, equity * Math.min(cap, rules.maxPositionPct) / 100,
    equity * rules.maxInvestedPct / 100 - invested, cash * 0.98);
  return Number.isFinite(size) ? Math.max(0, Math.floor(size * 100) / 100) : 0;
}

// Use the larger allowance only on confirmed trends. Avoid adding size into euphoria.
export function confirmedTrend(d, brief, analysis) {
  return analysis.dir === 1 && brief.allowLong && d.trend === 'up' && d.volRatio >= 1.2
    && d.ibs >= 0.65 && d.ret30 > 0 && (brief.fearGreed?.value ?? 50) < 80;
}

export function liveBudget(acct, positions, prices, paper, price, rules) {
  if (!acct.verified || acct.cash > acct.equity || paper.dir !== 1 || !(price > paper.stop)) return 0;
  let deployed = 0, openRisk = 0;
  const costs = asset => asset === 'stock' ? 0.001 : 0.020;
  for (const p of positions) {
    if (p.status !== 'open' || !(p.qty > 0 && p.entryPrice > 0 && p.stop > 0)) return 0;
    const mark = prices[p.sym] ?? p.entryPrice;
    deployed += p.qty * Math.max(mark, p.entryPrice);
    openRisk += p.qty * (Math.max(0, p.entryPrice - p.stop) + p.entryPrice * costs(p.asset));
  }
  const boosted = paper.meta?.confirmed === true;
  return budget({ equity: acct.equity, cash: acct.cash, invested: Math.max(deployed, acct.equity - acct.cash),
    openRisk, entry: price, stop: paper.stop, costs: costs(paper.asset), rules,
    cap: Math.min(boosted ? rules.maxPositionPct : STANDARD.maxPositionPct, paper.sector === 'pharma' ? 20 : Infinity),
    multiplier: Math.min(1, paper.meta?.riskMult ?? 1) * (boosted ? 1 : Math.min(1, 1 / rules.riskPerTradePct)) });
}

// Pearson correlation of 30 synchronized, closed daily crypto returns.
// Incomplete, misaligned or constant series cannot qualify for another slot.
export function independent(a,b) {
  if (!a || !b || a.length < 31 || b.length < 31) return false;
  const x = a.slice(-31), y = b.slice(-31);
  let sx=0, sy=0, xx=0, yy=0, xy=0;
  for (let i=0;i<=30;i++) {
    if (x[i].time !== y[i].time || !(x[i].close > 0 && y[i].close > 0)) return false;
    if (!i) continue;
    if (x[i].time - x[i-1].time !== 86400000) return false;
    const u=x[i].close/x[i-1].close-1, v=y[i].close/y[i-1].close-1;
    sx+=u; sy+=v; xx+=u*u; yy+=v*v; xy+=u*v;
  }
  const vx=30*xx-sx*sx, vy=30*yy-sy*sy;
  return vx > 1e-12 && vy > 1e-12 && (30*xy-sx*sy)/Math.sqrt(vx*vy) < 0.6;
}
