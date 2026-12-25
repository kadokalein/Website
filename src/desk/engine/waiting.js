// Trades the desk has lined up but not placed yet, and the owner's "Authorize" for them.
//
// waitingTrades() lists three kinds of setup after each scan:
//   'price' — a limit buy (stock dips) waiting for the price to come down to the limit
//   'close' — a chart just short of its breakout line, waiting for a daily close through it
//   'ready' — approved, but held back for now (market closed, no live price, entries paused…)
// A setup is listed only if nothing but the price is missing: one the Analyst would still turn
// down after the price got there is not waiting for a price.
//
// authorizeEntry() opens one now, at the current price, with the number of shares the desk had
// planned (at most 20% of the portfolio, and only with cash that is there).

import { equity, entryBlock, openPosition, DEFAULT_RISK } from './account.js';
import { authorizedSize } from './budget.js';

// Checks that only say "the price is not there yet".
const PRICE_CHECKS = new Set(['Closed through the line', 'Not chasing', 'In the buy zone', 'Price came down to the limit']);
const onlyPriceMissing = (a) => a.must.every((c) => c.pass || PRICE_CHECKS.has(c.name));

// results: analyzeGroup output with .group; analyzeAt(result, scout, price): the Analyst's work-up
// at a price; sizeOf(result, analysis): { sizeUsd, confirmed, riskMult, fees } as the desk would size it.
export function waitingTrades({ results, account, livePrices = {}, analyzeAt, sizeOf }) {
  const out = [];
  const add = (r, a, { status, trigger, waitingFor, scout, since = null, expires = null }) => {
    const d = r.reads[a.sym].d1;
    const { sizeUsd, confirmed, riskMult, fees } = sizeOf(r, a);
    const dip = a.plan.exitPlan?.type === 'mean';
    out.push({
      key: `${r.group.id}:${a.sym}:${d.bar.time}`,
      sym: a.sym, sector: r.group.id, sectorLabel: r.group.label, asset: r.group.kind, dir: a.dir,
      setup: a.setupLabel ?? (a.dir > 0 ? 'Breakout' : 'Breakdown'), status, trigger, waitingFor,
      price: livePrices[a.sym] ?? null, lastClose: d.bar.close, signalBar: d.bar.time,
      sizeUsd, shares: sizeUsd / a.plan.entry, confirmed, riskMult, fees,
      plan: {
        sym: a.sym, dir: a.dir, entry: a.plan.entry, stop: a.plan.stop, stopPct: a.plan.stopPct,
        stopDist: Math.abs(a.plan.entry - a.plan.stop), stopFixed: dip,   // a dip's stop hangs on the signal close, a breakout's on the entry
        trailAtr: a.plan.trailAtr ?? null, breakevenR: a.plan.breakevenR ?? null, target: a.plan.target ?? null,
        exitPlan: a.plan.exitPlan ?? null, exitLevel: a.plan.exitLevel ?? null, exitRule: a.plan.exitRule ?? null,
      },
      checklist: a.checklist, scored: a.scored,
      must: a.must.map((c) => (!c.pass && PRICE_CHECKS.has(c.name) ? { ...c, waiting: true } : c)),
      reason: scout?.reason ?? null, note: a.note ?? null, since, expires,
      indicators: { rsi: d.rsi, volRatio: d.volRatio, adx: d.adx, atrPct: d.atrPct, ret30: d.ret30, ema50: d.ema50, high52: d.high52 ?? null },
    });
  };

  for (const r of results) {
    const scoutOf = Object.fromEntries(r.scouts.map((s) => [s.sym, s]));
    for (const a of r.analyses) {
      if (a.sizeUsd || account.positions[a.sym]) continue;
      if (account.signals?.[a.sym] === r.reads[a.sym].d1.bar.time) continue; // already traded this signal
      if (a.decision !== 'REJECT') {
        add(r, a, { status: 'ready', trigger: a.plan.entry, scout: scoutOf[a.sym],
          waitingFor: (a.note ?? 'the next scan').replace(/^Approved but not taken: /, '').replace(/^Approved — /, '') });
      } else if (a.plan.exitPlan?.type === 'mean' && onlyPriceMissing(a)) {
        const limit = scoutOf[a.sym].level;
        add(r, a, { status: 'price', trigger: limit, scout: scoutOf[a.sym], waitingFor: 'the price to dip to the limit' });
      }
    }
    for (const s of Object.values(r.watch)) {
      if (account.positions[s.sym]) continue;
      const d = r.reads[s.sym].d1;
      let level = s.level;
      if (s.setup === 'reclaim') { // back above its average; the buy still needs the breakout line, and that has to be near
        level = d.rangeHigh;
        if (level - d.bar.close > Math.max(d.atr, 0.04 * d.bar.close)) continue;
      }
      const a = analyzeAt(r, { ...s, level, setup: 'breakout' }, level);
      if (!onlyPriceMissing(a)) continue;
      add(r, a, { status: 'close', trigger: level, scout: s, since: s.since, expires: s.expires,
        waitingFor: `a daily close ${s.dir > 0 ? 'above' : 'below'} the line` });
    }
  }
  // Nearest to its price first.
  const gap = (o) => (o.status === 'ready' ? -1 : Math.abs(o.trigger / (o.price ?? o.lastClose) - 1));
  return out.sort((x, y) => gap(x) - gap(y));
}

// Changes `account` and returns { pos }, or returns { error } and leaves positions and cash alone.
export function authorizeEntry({ account, order, price, now, prices = {}, rules = DEFAULT_RISK }) {
  const { sym, dir, plan } = order;
  if (account.positions[sym]) return { error: `${sym} is already an open position.` };
  if (!(price > 0)) return { error: `No current price for ${sym} right now. Try again in a moment.` };
  const stop = plan.stopFixed ? plan.stop : price - dir * plan.stopDist;
  if (!(stop > 0) || !(dir * (price - stop) > 0)) return { error: `${sym} is already past the plan's stop, so the plan no longer holds.` };
  const marks = { ...prices, [sym]: price };
  const block = entryBlock(account, now, marks, rules, order.sector);
  if (block) return { error: `${block}.` };
  const fees = order.fees;
  const sizeUsd = authorizedSize({ equity: equity(account, marks), cash: account.cash, shares: order.shares, price: price * (1 + dir * fees.slippage), rules });
  const pos = openPosition(account, {
    sym, dir, entry: price, stop, sizeUsd, asset: order.asset, sector: order.sector,
    trailAtr: plan.trailAtr, breakevenR: plan.breakevenR, target: plan.target, exitPlan: plan.exitPlan,
    meta: {
      confirmed: order.confirmed, riskMult: order.riskMult, setup: order.setup, checklist: order.checklist,
      summary: `Authorized by you before the desk's price. ${order.reason ?? ''}`.trim(),
      exitLevel: plan.exitLevel, sectorLabel: order.sectorLabel, authorized: now,
    },
  }, now, fees);
  if (!pos) return { error: 'There is less than $10 of cash available for this trade.' };
  pos.signalBar = order.signalBar;
  (account.signals ??= {})[sym] = order.signalBar; // the desk will not buy the same signal again
  return { pos };
}
