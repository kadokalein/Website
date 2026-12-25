// Position sizing, shared by the paper account and live trading so both follow the same rules.
//
// The owner's rules: no cap on trades per day, on open positions or per sector; one trade may use
// up to 20% of the portfolio, as long as the cash is there. Within that, the size comes from the
// distance to the stop: a stop-out should cost about 1% of the portfolio (1.15% on a confirmed
// trend), so a trade with a wide stop is smaller than 20%. Prices can gap past a stop.
export const LIMITS = {
  riskPerTradePct: 1.15,  // most of the portfolio lost at the stop, estimated costs included
  normalRiskPct: 1,       // the same, without a confirmed trend
  maxPositionPct: 20,     // largest single trade
  // No limit (null). Backtests can still set numbers with --set risk.maxPositions=4 etc.
  maxPositions: null, maxPerSector: null, maxNewTradesPerDay: null, maxInvestedPct: null, maxOpenRiskPct: null,
};

const CASH_USE = 0.98; // leaves room for fees and slippage

// Dollars for one trade; 0 when it cannot be sized.
export function budget({ equity, cash, invested = 0, openRisk = 0, entry, stop, costs, rules = LIMITS, multiplier = 1, cap = rules.maxPositionPct }) {
  if (![equity, cash, invested, openRisk, entry, stop, costs, multiplier, cap].every(Number.isFinite)
    || Math.min(entry, stop, equity, cash, multiplier, cap) <= 0 || entry === stop || Math.min(invested, openRisk, costs) < 0) return 0;
  const loss = Math.abs(entry - stop) / entry + costs;
  let risk = equity * rules.riskPerTradePct * multiplier / 100;
  if (rules.maxOpenRiskPct != null) risk = Math.min(risk, equity * rules.maxOpenRiskPct / 100 - openRisk);
  let size = Math.min(risk / loss, equity * Math.min(cap, rules.maxPositionPct) / 100, cash * CASH_USE);
  if (rules.maxInvestedPct != null) size = Math.min(size, equity * rules.maxInvestedPct / 100 - invested);
  return Number.isFinite(size) ? Math.max(0, Math.floor(size * 100) / 100) : 0;
}

// Dollars for a trade the owner authorized by hand: the shares the desk wanted, at today's price,
// within the 20% cap and the cash.
export function authorizedSize({ equity, cash, shares, price, rules = LIMITS }) {
  if (![equity, cash, shares, price].every((v) => Number.isFinite(v) && v > 0)) return 0;
  return Math.floor(Math.min(shares * price, equity * rules.maxPositionPct / 100, cash * CASH_USE) * 100) / 100;
}

// The full risk allowance is only for confirmed trends, and not in extreme greed.
export function confirmedTrend(d, brief, analysis) {
  return analysis.dir === 1 && brief.allowLong && d.trend === 'up' && d.volRatio >= 1.2
    && d.ibs >= 0.65 && d.ret30 > 0 && (brief.fearGreed?.value ?? 50) < 80;
}

export const trendMultiplier = (confirmed, rules = LIMITS) =>
  (confirmed ? 1 : Math.min(1, (rules.normalRiskPct ?? 1) / rules.riskPerTradePct));

// Live size for a paper position, from the Coinbase balance and today's price.
export function liveBudget(acct, positions, paper, price, rules = LIMITS) {
  if (!acct.verified || acct.cash > acct.equity || paper.dir !== 1 || !(price > paper.stop)) return 0;
  // A buy Coinbase has not confirmed yet may not have left the cash balance: wait for it.
  if (positions.some((p) => p.status === 'pending')) return 0;
  return budget({
    equity: acct.equity, cash: acct.cash, entry: price, stop: paper.stop, rules,
    costs: paper.asset === 'stock' ? 0.001 : 0.020,
    multiplier: Math.min(1, paper.meta?.riskMult ?? 1) * trendMultiplier(paper.meta?.confirmed === true, rules),
  });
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
