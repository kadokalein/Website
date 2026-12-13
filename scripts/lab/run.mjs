// Run one lab strategy:  node scripts/lab/run.mjs scripts/lab/strategies/<name>.mjs [options]
//   --data DIR         candle files <SYM>_1d.json (default scripts/backtest-data)
//   --bench SYM        benchmark/calendar (default BTC)
//   --split DATE       in-sample before, out-of-sample from (default 2025-06-01)
//   --from/--to DATE   limit the test window
//   --fees crypto|stock
//   --risk PCT  --maxpos N
//   --set key=value    override strategy.params
//   --trades           list every trade
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadDir, backtest, report } from './harness.mjs';
import { DEFAULT_FEES, STOCK_FEES } from '../../src/desk/engine/account.js';

const args = process.argv.slice(2);
const opt = (k, d = null) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const mod = await import(pathToFileURL(path.resolve(args[0])).href);
const strategy = mod.default ?? mod;
args.forEach((a, i) => { if (a === '--set') { const [k, v] = args[i + 1].split('='); strategy.params[k] = isNaN(Number(v)) ? v : Number(v); } });
const data = loadDir(opt('--data', 'scripts/backtest-data'));
const bench = opt('--bench', 'BTC');
const split = Date.parse(opt('--split', '2025-06-01'));
const res = backtest({
  data, strategy, bench,
  from: opt('--from') ? Date.parse(opt('--from')) : -Infinity,
  to: opt('--to') ? Date.parse(opt('--to')) : Infinity,
  fees: opt('--fees') === 'stock' ? STOCK_FEES : DEFAULT_FEES,
  risk: { riskPerTradePct: Number(opt('--risk', 1)), maxPositions: Number(opt('--maxpos', 4)) },
  tradable: opt('--only') ? opt('--only').split(',') : null,
});
console.log(report(`${strategy.name} ${JSON.stringify(strategy.params ?? {})}`, res, { split }));
if (args.includes('--trades')) {
  const d = (t) => new Date(t).toISOString().slice(0, 10);
  for (const x of res.trades) console.log(`${d(x.entryTime)} → ${d(x.exitTime)}  ${x.sym.padEnd(6)} ${(x.netPct >= 0 ? '+' : '') + x.netPct.toFixed(1)}%  ${x.r.toFixed(2)}R  ${x.setup ?? ''}  ${x.reason}`);
}
