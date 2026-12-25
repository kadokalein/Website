import { budget, confirmedTrend, independent, trendMultiplier } from './engine/budget.js';
import { waitingTrades } from './engine/waiting.js';
// The Trading Desk pipeline: Briefing → Scout → Analyst → paper execution.
// Pure functions so the browser and the backtest run exactly the same logic.
//
// The desk covers several sectors (crypto, and stock sectors such as pharma or AI).
// Each sector is a "group": it gets its own Briefing and Scout pass, the Analyst
// works up every open candidate, and then all approvals from all sectors are
// ranked together and executed against ONE shared account, so position, sector
// and daily-loss limits apply across everything.

import { readChart } from './chart/read.js';
import { marketRegime, buildBriefing, newsTone } from './agents/briefing.js';
import { scout } from './agents/scout.js';
import { analyze, ANALYST_DEFAULTS } from './agents/analyst.js';
import { STOCK_RULES } from './agents/stocks.js';
import { radarForGroup } from './radar.js';
import {
  DEFAULT_FEES, DEFAULT_RISK, equity, entryBlock, openRiskUsd, openPosition, closePosition, markDay,
} from './engine/account.js';

export const DESK_CONFIG = {
  fees: DEFAULT_FEES,
  risk: DEFAULT_RISK,
  analyst: ANALYST_DEFAULTS,
  diverseSlot: false, // backtest only
  testReclaims: false, // historical experiment only
  allowShorts: false,         // shorts lost money in backtests and Coinbase spot cannot short; paper-only opt-in
  correctionLongs: false,     // crypto breakouts also while BTC is below a still-RISING 200-day average
  execute: true,              // false = advisory: analyse and manage exits, but open nothing
};

// Crypto rules: the original desk.
const CRYPTO_RULES = {
  read: (m) => readChart(m.d1, m.h4 ?? null),
  brief: ({ group, reads, external, balance, config, now }) => {
    const valid = Object.values(reads).filter(Boolean);
    return buildBriefing({
      regime: marketRegime(group.regimeD1 ?? group.market.BTC?.d1),
      breadth: valid.length ? valid.filter((r) => r.d1.bar.close > r.d1.ema50).length / valid.length : null,
      fearGreed: external.fearGreed ?? null,
      news: group.headlines ? newsTone(group.headlines, now) : null,
      balance,
      shortsEnabled: !!config.allowShorts,
      correctionLongs: !!config.correctionLongs,
      now,
    });
  },
  scout: ({ sym, read, brief, now }) => scout({ sym, read, brief, now }),
  analyze: ({ sym, read, brief, candidate, reads, livePrice, group, config }) => analyze({
    sym, read, brief, candidate, btcRead: reads.BTC ?? null,
    fees: group.fees ?? config.fees, livePrice, config: group.analyst ?? config.analyst,
  }),
};

export const RULES = { crypto: CRYPTO_RULES, stock: STOCK_RULES };

const DAY = 86_400_000;

// Reference lines a mean-reversion exit can aim for, from the latest closed daily bar.
const MEAN_REFS = {
  sma5: { label: '5-day average', of: (d) => d.sma5 },
  sma20: { label: '20-day average', of: (d) => d.sma20 },
  reg20: { label: '20-day regression line', of: (d) => d.reg20Mid },
  ema20: { label: '20-day EMA', of: (d) => d.ema20 },
};

// Why an open position should be closed on this daily close, or null. Each position carries
// the exit plan of the setup that opened it:
//   { type: 'channel' }                         trend trades: close below the N-day low (default)
//   { type: 'mean', ref: 'sma5'|'sma20'|… }     dip buys: back at the average they stretched from
//   { type: 'valuation', mayerExit: 1.1 }       value buys: price back above 1.1× its 200-day average
//   maxHoldDays (any type)                      time limit, counted in days since the entry signal
export function exitReason(pos, read) {
  const d = read.d1;
  const plan = pos.exitPlan ?? { type: 'channel' };
  const c = d.bar.close;
  const held = Math.floor((d.bar.time - (pos.signalBar ?? pos.entryTime)) / DAY);
  if (plan.type === 'mean') {
    const ref = MEAN_REFS[plan.ref] ?? MEAN_REFS.sma5;
    const v = ref.of(d);
    if (v != null && (pos.dir > 0 ? c >= v : c <= v)) return `Back at its ${ref.label}`;
  } else if (plan.type === 'valuation') {
    if (d.mayer != null && d.mayer >= (plan.mayerExit ?? 1.1)) return `Valuation recovered (${d.mayer.toFixed(2)}× its 200-day average)`;
    if (plan.channelDays && d.exitLowPrev != null && c < d.exitLowPrev && held >= (plan.minHoldDays ?? 0)) return 'Trailing channel exit';
  } else if (pos.dir > 0 ? c < d.exitLowPrev : c > d.exitHighPrev) {
    return 'Trailing channel exit';
  }
  if (plan.maxHoldDays != null && held >= plan.maxHoldDays) return `Time limit (${plan.maxHoldDays} days)`;
  return null;
}

// One sector: Briefing, exits on open positions, Scout, Analyst.
//   group:      { id, label, kind: 'crypto'|'stock', market: { SYM: { d1, h4? } }, regimeD1?, sectorD1?, headlines?, fees?, analyst? }
//   livePrices: { SYM: price } where fills happen (fresh prices only when config.requireLivePrice)
//   watch:      { SYM: scoutResult } carried between cycles for this group
export function analyzeGroup({ now, group, account, watch = {}, external = {}, livePrices = {}, prices = {}, config = DESK_CONFIG }) {
  const rules = RULES[group.kind] ?? CRYPTO_RULES;
  const reads = {};
  for (const [sym, m] of Object.entries(group.market)) reads[sym] = rules.read(m, group);
  const priceOf = (sym) => livePrices[sym] ?? reads[sym]?.price;

  // ── Agent 1: Briefing ─────────────────────────────────────────────────────
  const eq = equity(account, prices);
  const brief = rules.brief({
    group, reads, external, config, now,
    balance: { paper: { equity: eq, cash: account.cash }, coinbase: external.coinbase ?? null },
  });
  brief.group = { id: group.id, label: group.label, kind: group.kind };

  // ── Manage open positions in this group: trailing channel exit on the latest closed day ─
  const closed = [];
  for (const pos of Object.values(account.positions)) {
    if ((pos.sector ?? 'crypto') !== group.id) continue;
    const r = reads[pos.sym];
    if (!r || pos.managedBar === r.d1.bar.time || r.d1.bar.time < pos.signalBar) continue;
    if (config.requireLivePrice && livePrices[pos.sym] == null) continue; // no fresh price: decide next run
    pos.managedBar = r.d1.bar.time;
    if (!pos.exitPlan || pos.exitPlan.type === 'channel') pos.meta.exitLevel = pos.dir > 0 ? r.d1.exitLow : r.d1.exitHigh;
    else if (pos.exitPlan.type === 'mean') pos.meta.exitLevel = (MEAN_REFS[pos.exitPlan.ref] ?? MEAN_REFS.sma5).of(r.d1) ?? pos.meta.exitLevel;
    const reason = r.d1.bar.time > pos.signalBar ? exitReason(pos, r) : null;
    if (reason) closed.push(closePosition(account, pos.sym, priceOf(pos.sym), reason, now));
  }

  // ── Agent 2: Scout ────────────────────────────────────────────────────────
  const scouts = [];
  for (const sym of Object.keys(group.market)) {
    const s = rules.scout({ sym, read: reads[sym], brief, now, group });
    if (config.testReclaims && s.setup === 'reclaim') s.verdict = 'OPEN';
    s.held = !!account.positions[sym];
    s.sector = group.id;
    scouts.push(s);
  }

  // Saved-for-later list: add new WATCH items, keep the original expiry, drop stale ones.
  const nextWatch = {};
  for (const s of scouts) {
    if (s.verdict !== 'WATCH' || s.held) continue;
    const prev = watch[s.sym];
    const same = prev && prev.dir === s.dir;
    nextWatch[s.sym] = { ...s, since: same ? prev.since : now, expires: same ? prev.expires : s.expires };
    if (nextWatch[s.sym].expires <= now) delete nextWatch[s.sym];
  }

  // ── Agent 3: Analyst ──────────────────────────────────────────────────────
  const analyses = [];
  for (const s of scouts) {
    if (s.verdict !== 'OPEN' || s.held) continue;
    const a = rules.analyze({ sym: s.sym, read: reads[s.sym], brief, candidate: s, reads, livePrice: priceOf(s.sym), group, config, external });
    if (s.setup === 'reclaim') { a.riskMult = 0.5; a.setupLabel = 'EMA recovery'; }
    a.fromWatch = !!watch[s.sym];
    a.sector = group.id;
    a.asset = group.kind;
    a.rank = a.rank ?? a.passed / Math.max(1, a.total);
    analyses.push(a);
  }
  analyses.sort((x, y) => y.rank - x.rank);

  // Opportunity radar: possible bargains and leaders in this sector, for display.
  const benchSym = group.kind === 'crypto' ? 'BTC' : group.benchmark ?? null;
  const benchRead = group.kind === 'crypto' ? reads.BTC ?? null : group.sectorD1 ? readChart(group.sectorD1, null) : null;
  const radar = radarForGroup(reads, benchRead, benchSym);

  return { brief, reads, scouts, analyses, closed, watch: nextWatch, radar };
}

// How much the desk would put into one approved trade right now.
function sizeOf({ account, prices, group, brief, read, a, config, extra = false }) {
  const fees = group.fees ?? config.fees;
  const confirmed = confirmedTrend(read.d1, brief, a);
  const riskMult = (extra ? 0.5 : 1) * (group.riskMult ?? 1) * (a.riskMult ?? 1);
  const invested = Object.values(account.positions).reduce((sum, p) =>
    sum + p.qty * (prices[p.sym] ?? p.lastPrice ?? p.entry), 0);
  const sizeUsd = budget({ equity: equity(account, prices), cash: account.cash, invested,
    openRisk: openRiskUsd(account), entry: a.plan.entry, stop: a.plan.stop, rules: config.risk,
    costs: 2 * (fees.taker + fees.slippage),
    multiplier: riskMult * trendMultiplier(confirmed, config.risk),
    cap: Math.min(group.maxPositionPct ?? Infinity, config.risk.maxPositionPct) });
  return { sizeUsd, confirmed, riskMult, fees };
}

// Execute approvals from every group against the shared account, best-ranked first.
//   results:    [{ group, analyses, reads }] from analyzeGroup
//   holds:      { all: reason|null, groups: { id: reason }, syms: { SYM: reason } } — no new entries
export function executeApprovals({ now, account, results, livePrices = {}, prices = {}, holds = {}, config = DESK_CONFIG }) {
  account.signals ??= {};
  const pool = [];
  for (const { group, analyses, reads, brief } of results) {
    for (const a of analyses) if (a.decision !== 'REJECT') pool.push({ a, group, brief, read: reads[a.sym] });
  }
  pool.sort((x, y) => y.a.rank - x.a.rank);

  const opened = [];
  for (const { a, group, brief, read } of pool) {
    const bar = read.d1.bar.time;
    if (account.signals[a.sym] === bar) { a.note = 'Already acted on this signal'; continue; }
    if (!config.execute) { a.note = 'Approved — auto-trading is paused, so nothing was opened'; continue; }
    const hold = holds.all ?? holds.groups?.[group.id] ?? holds.syms?.[a.sym];
    if (hold) { a.note = `Approved but not taken: ${hold}`; continue; }
    if (config.requireLivePrice && livePrices[a.sym] == null) { a.note = 'Approved but not taken: no live price right now — will re-check next run'; continue; }
    const confirmed = confirmedTrend(read.d1, brief, a);
    const peers = Object.values(account.positions).filter(p => p.sector === 'crypto');
    const diversified = group.id === 'crypto' && confirmed && peers.length === 2
      && config.risk.maxPerSector === 2 && peers.every(p => p.dir === 1 && !holds.syms?.[p.sym]
        && independent(read.d1.window, group.market[p.sym]?.d1));
    const extra = config.diverseSlot && diversified;
    const limits = extra ? { ...config.risk, maxPerSector: 3 } : config.risk;
    const block = entryBlock(account, now, prices, limits, group.id);
    if (block) { a.note = `Approved but not taken: ${block}${diversified ? ' · Lower correlation with both holdings (research only)' : ''}`; continue; }
    const { sizeUsd, riskMult, fees } = sizeOf({ account, prices, group, brief, read, a, config, extra });
    const pos = openPosition(account, {
      sym: a.sym, dir: a.dir, entry: a.plan.entry, stop: a.plan.stop, sizeUsd, asset: group.kind, sector: group.id,
      trailAtr: a.plan.trailAtr ?? null, breakevenR: a.plan.breakevenR ?? null,
      target: a.plan.target ?? null, exitPlan: a.plan.exitPlan ?? null,
      meta: { confirmed, riskMult, extra, setup: a.setupLabel ?? (a.dir > 0 ? 'Breakout' : 'Breakdown'), checklist: a.checklist, summary: a.summary, exitLevel: a.plan.exitLevel, sectorLabel: group.label },
    }, now, fees);
    if (!pos) { a.note = 'Approved but not taken: less than $10 of cash is available'; continue; }
    pos.signalBar = bar;
    account.signals[a.sym] = bar;
    a.note = `Opened ${a.dir > 0 ? 'long' : 'short'} — $${sizeUsd.toFixed(0)}`;
    a.sizeUsd = sizeUsd;
    opened.push(pos);
  }
  return opened;
}

// Whole desk, many groups. Returns per-group results plus what was opened/closed.
export function runDesk({ now, account, groups, watch = {}, external = {}, livePrices = {}, holds = {}, config = DESK_CONFIG }) {
  const prices = {};
  for (const g of groups) {
    for (const [sym, m] of Object.entries(g.market)) {
      const p = livePrices[sym] ?? m.d1[m.d1.length - 1]?.close;
      if (p != null) prices[sym] = p;
    }
  }
  const results = groups.map((group) => ({
    group,
    ...analyzeGroup({ now, group, account, watch: watch[group.id] ?? {}, external, livePrices, prices, config }),
  }));
  const opened = executeApprovals({ now, account, results, livePrices, prices, holds, config });
  markDay(account, now, prices);
  const waiting = waitingTrades({
    results, account, livePrices,
    analyzeAt: (r, candidate, price) => (RULES[r.group.kind] ?? CRYPTO_RULES).analyze({
      sym: candidate.sym, read: r.reads[candidate.sym], brief: r.brief, candidate, reads: r.reads, livePrice: price, group: r.group, config, external,
    }),
    sizeOf: (r, a) => sizeOf({ account, prices, group: r.group, brief: r.brief, read: r.reads[a.sym], a, config }),
  });
  return {
    groups: results.map(({ group, brief, scouts, analyses, closed, watch: w, reads, radar }) => ({ id: group.id, label: group.label, kind: group.kind, brief, scouts, analyses, closed, watch: w, reads, radar })),
    opened, waiting,
    closed: results.flatMap((r) => r.closed),
  };
}

// Single crypto group — the original API, used by the crypto backtest.
//   market: { SYM: { d1, h4? } } — must include BTC
export function runCycle({ now, market, account, watch = {}, external = {}, livePrices = {}, holds = {}, config = DESK_CONFIG }) {
  const group = { id: 'crypto', label: 'Crypto', kind: 'crypto', market, headlines: external.headlines ?? null, fees: config.fees };
  const res = runDesk({ now, account, groups: [group], watch: { crypto: watch }, external, livePrices, holds, config });
  const g = res.groups[0];
  return { brief: g.brief, reads: g.reads, scouts: g.scouts, analyses: g.analyses, opened: res.opened, closed: res.closed, watch: g.watch };
}
