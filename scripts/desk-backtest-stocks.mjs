// Backtest the Trading Desk's stock sectors through the real pipeline (src/desk/pipeline.js),
// assembling each day's sector groups the way src/desk/DeskProvider.jsx does: SPY as the
// market, each sector's ETF and gauge, relative-strength ranks across all followed stocks.
//
//   node scripts/desk-backtest-stocks.mjs [dataDir] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--split YYYY-MM-DD] [--trades]
//
// dataDir (default scripts/lab/data/stocks, from scripts/lab/fetch-data.mjs stocks) holds
// <SYM>_1d.json files. Decisions use closed daily bars; fills happen at the next day's open
// (or, for limit-entry setups, when the next day trades down to the limit). Stocks pay no
// commission; slippage as in STOCK_FEES.

import fs from 'node:fs';
import path from 'node:path';
import { runDesk, DESK_CONFIG } from '../src/desk/pipeline.js';
import { rsScore } from '../src/desk/agents/stocks.js';
import { newAccount, stepPosition, markDay, summarize, STOCK_FEES } from '../src/desk/engine/account.js';
import { atrSeries } from '../src/desk/chart/ta.js';

const DAY = 86_400_000;
const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const dataDir = args[0] && !args[0].startsWith('--') ? args[0] : 'scripts/lab/data/stocks';
const from = opt('--from') ? Date.parse(opt('--from')) : Date.parse('2017-01-01');
const to = opt('--to') ? Date.parse(opt('--to')) : Infinity;
const split = Date.parse(opt('--split') ?? '2022-01-01');

// Sector definitions, read from src/desk/universe.js (it imports app modules Node cannot load).
const uni = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '../src/desk/universe.js'), 'utf8');
const SECTORS = [];
for (const m of uni.matchAll(/\{\s*id: '([a-z]+)', label: '([^']+)', kind: 'stock', benchmark: '([A-Z]+)'([^}]*?)symbols: \[([^\]]*)\]/gs)) {
  const extra = m[4];
  SECTORS.push({
    id: m[1], label: m[2], benchmark: m[3],
    gauge: extra.match(/gauge: '([A-Z]+)'/)?.[1] ?? null,
    riskMult: Number(extra.match(/riskMult: ([0-9.]+)/)?.[1] ?? 1),
    symbols: [...m[5].matchAll(/'([A-Z.]+)'/g)].map((x) => x[1]),
  });
}

const load = (sym) => {
  const f = path.join(dataDir, `${sym}_1d.json`);
  if (!fs.existsSync(f)) return null;
  return JSON.parse(fs.readFileSync(f, 'utf8')).map(([time, open, high, low, close, volume]) => ({ time, open, high, low, close, volume, date: new Date(time).toISOString().slice(0, 10) }));
};
const data = {};
for (const sym of new Set(['SPY', 'QQQ', 'USO', ...SECTORS.flatMap((s) => [s.benchmark, ...s.symbols])])) { const d = load(sym); if (d) data[sym] = d; }
const index = Object.fromEntries(Object.keys(data).map((s) => [s, new Map(data[s].map((c, i) => [c.time, i]))]));
const atr = Object.fromEntries(Object.keys(data).map((s) => [s, atrSeries(data[s], 14)]));

function percentiles(values) {
  const entries = Object.entries(values).filter(([, v]) => v != null);
  const sorted = entries.map(([, v]) => v).sort((a, b) => a - b);
  const out = {};
  for (const [k, v] of entries) { let below = 0; for (const x of sorted) if (x < v) below++; out[k] = sorted.length > 1 ? (below / (sorted.length - 1)) * 100 : 50; }
  return out;
}
const upTo = (sym, k) => data[sym].slice(Math.max(0, k - 299), k + 1);

const config = { ...structuredClone(DESK_CONFIG), requireLivePrice: true };
const acct = newAccount(10_000, data.SPY[0].time);
let watch = {};
const curve = [];
const cal = data.SPY;
for (let d = 260; d < cal.length - 1; d++) {
  const t = cal[d].time;
  if (t < from || t > to) continue;
  const now = t + DAY - 1;
  const at = (s) => index[s]?.get(t);
  const daily = {};
  for (const s of Object.keys(data)) { const k = at(s); if (k != null && k >= 60) daily[s] = upTo(s, k); }
  const rsRaw = {}, etfRaw = {};
  for (const s of SECTORS) {
    for (const sym of s.symbols) if (daily[sym]?.length >= 70) rsRaw[sym] = rsScore(daily[sym]);
    if (daily[s.benchmark]?.length >= 70) etfRaw[s.id] = rsScore(daily[s.benchmark]);
  }
  const rsRank = percentiles(rsRaw), sectorRank = percentiles(etfRaw);
  // Fills happen during the NEXT session: its open is the "live" price for market orders and
  // its low decides limit orders (see pipeline.executeApprovals / plan.limit).
  const livePrices = {}, sessionLow = {}, sessionOpen = {}, next = {};
  for (const s of Object.keys(daily)) { const k = at(s); const nx = data[s][k + 1]; if (nx) { livePrices[s] = nx.open; sessionLow[s] = nx.low; sessionOpen[s] = nx.open; next[s] = nx; } }
  const groups = SECTORS.map((s) => {
    const market = {};
    for (const sym of s.symbols) if (daily[sym]?.length >= 200) market[sym] = { d1: daily[sym] };
    return {
      id: s.id, label: s.label, kind: 'stock', benchmark: s.benchmark, gauge: s.gauge, market,
      regimeD1: daily.SPY, sectorD1: daily[s.benchmark] ?? null, gaugeD1: s.gauge ? daily[s.gauge] ?? null : null,
      headlines: null, fees: STOCK_FEES, rsRank, sectorRank: sectorRank[s.id] ?? 50, marketOpen: true,
      riskMult: s.riskMult, maxPositionPct: 25,
    };
  }).filter((g) => Object.keys(g.market).length && g.regimeD1?.length >= 200);
  const res = runDesk({ now, account: acct, groups, watch, livePrices, external: { sessionLow, sessionOpen }, config });
  watch = Object.fromEntries(res.groups.map((g) => [g.id, g.watch]));
  // Next session: stops, targets and trails on its bar.
  const closes = {};
  for (const [s, bar] of Object.entries(next)) {
    const pos = acct.positions[s];
    if (pos && pos.entryTime < bar.time) stepPosition(acct, s, bar, atr[s][at(s) + 1] ?? null);
    closes[s] = bar.close;
  }
  curve.push({ t: next.SPY?.time ?? t, equity: markDay(acct, (next.SPY?.time ?? t) + DAY - 1, closes), open: Object.keys(acct.positions).length });
}

// ── Report ───────────────────────────────────────────────────────────────────
const pct = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`;
const dd = (pts) => { let peak = -Infinity, m = 0; for (const p of pts) { peak = Math.max(peak, p.equity); m = Math.max(m, (peak - p.equity) / peak); } return m * 100; };
const line = (label, trades, pts) => {
  const ret = pts?.length > 1 ? pct((pts.at(-1).equity / pts[0].equity - 1) * 100) : '—';
  if (!trades.length) return `${label.padEnd(15)} ${String(ret).padStart(7)}  no trades`;
  const w = trades.filter((x) => x.net > 0);
  const gw = w.reduce((s, x) => s + x.net, 0), gl = -trades.filter((x) => x.net <= 0).reduce((s, x) => s + x.net, 0);
  return `${label.padEnd(15)} ${String(ret).padStart(7)}  maxDD ${pts?.length > 1 ? dd(pts).toFixed(1) : '—'}%  trades ${String(trades.length).padStart(4)}  win ${Math.round((w.length / trades.length) * 100)}%  PF ${(gl ? gw / gl : Infinity).toFixed(2)}  avg ${(trades.reduce((s, x) => s + x.netPct, 0) / trades.length).toFixed(2)}%  hold ${(trades.reduce((s, x) => s + (x.exitTime - x.entryTime), 0) / trades.length / DAY).toFixed(0)}d`;
};
const trades = [...acct.trades].reverse();
const sum = summarize(acct);
const d0 = (t) => new Date(t).toISOString().slice(0, 10);
console.log(`Stock desk backtest  ${d0(curve[0].t)} → ${d0(curve.at(-1).t)}   sectors: ${SECTORS.map((s) => s.id).join(' ')}   (${Object.keys(data).length} symbols)`);
console.log(`Start $${acct.startBalance} → End $${sum.equity.toFixed(0)} (${pct(sum.totalPct)})   in the market ${((curve.filter((p) => p.open > 0).length / curve.length) * 100).toFixed(0)}% of days`);
console.log(line('ALL', trades, curve));
console.log(line('in-sample', trades.filter((x) => x.entryTime < split), curve.filter((p) => p.t < split)));
console.log(line('OUT-OF-SAMPLE', trades.filter((x) => x.entryTime >= split), curve.filter((p) => p.t >= split)));
for (const y of [...new Set(curve.map((p) => new Date(p.t).getUTCFullYear()))]) {
  console.log(line(`  ${y}`, trades.filter((x) => new Date(x.entryTime).getUTCFullYear() === y), curve.filter((p) => new Date(p.t).getUTCFullYear() === y)));
}
const bySetup = {};
for (const x of trades) (bySetup[x.meta?.setup ?? '?'] ??= []).push(x);
for (const [k, v] of Object.entries(bySetup)) console.log(line(`  [${k}]`.slice(0, 15), v));
const spy = curve.length ? (data.SPY[index.SPY.get(curve.at(-1).t)]?.close / data.SPY[index.SPY.get(curve[0].t)]?.close - 1) * 100 : null;
if (spy != null) console.log(`SPY buy-and-hold over the same dates: ${pct(spy)}`);
if (args.includes('--trades')) for (const x of trades) console.log(`${d0(x.entryTime)} → ${d0(x.exitTime)}  ${x.sym.padEnd(5)} ${pct(x.netPct).padStart(7)}  ${x.r.toFixed(2)}R  ${x.meta?.setup ?? ''}  ${x.reason}`);
