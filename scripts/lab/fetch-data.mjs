// Downloads daily price history for the strategy lab.
//
//   node scripts/lab/fetch-data.mjs crypto [outDir]   every desk coin, from Coinbase Exchange (public API)
//   node scripts/lab/fetch-data.mjs stocks [outDir]   every desk stock + SPY/QQQ/USO + sector ETFs
//
// Files are written as <SYM>_1d.json: [[timeMs, open, high, low, close, volume], …] oldest
// first — the format scripts/desk-backtest.mjs and scripts/lab/run.mjs read. Stock prices
// are split- and dividend-adjusted so long backtests are not distorted by splits.
// Default outDir: scripts/lab/data/crypto or scripts/lab/data/stocks.

import fs from 'node:fs';
import path from 'node:path';

const DAY = 86_400_000;
const UA = { 'User-Agent': 'promethea-desk-backtest/1.0 (+https://github.com/kadokalein/Website)' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');

// Symbol lists come from the desk's own source, so the lab tests exactly what the desk trades.
function deskLists() {
  const consts = fs.readFileSync(path.join(root, 'src/constants.js'), 'utf8');
  const crypto = [...consts.match(/DESK_SYMBOLS = \[([\s\S]*?)\]/)[1].matchAll(/'([A-Z0-9]+)'/g)].map((m) => m[1]);
  const uni = fs.readFileSync(path.join(root, 'src/desk/universe.js'), 'utf8');
  const stocks = new Set(['SPY', 'QQQ', 'USO']);
  for (const m of uni.matchAll(/benchmark: '([A-Z]+)'/g)) if (m[1] !== 'BTC') stocks.add(m[1]);
  for (const m of uni.matchAll(/symbols: \[([^\]]*)\]/g)) for (const s of m[1].matchAll(/'([A-Z.]+)'/g)) stocks.add(s[1]);
  return { crypto, stocks: [...stocks] };
}

async function getJson(url) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(url, { headers: UA });
    if (res.status === 429) { await sleep(2000 * (attempt + 1)); continue; }
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return res.json();
  }
  throw new Error(`rate limited: ${url}`);
}

// Coinbase Exchange candles: at most 300 per request, newest first, [sec, low, high, open, close, vol].
async function cryptoHistory(sym, since) {
  const rows = new Map();
  let end = Math.floor(Date.now() / DAY) * DAY;
  while (end > since) {
    const start = Math.max(since, end - 299 * DAY);
    const url = `https://api.exchange.coinbase.com/products/${sym}-USD/candles?granularity=86400&start=${new Date(start).toISOString()}&end=${new Date(end).toISOString()}`;
    let batch;
    try { batch = await getJson(url); } catch (e) { if (/HTTP 404/.test(e.message)) return []; throw e; }
    if (!Array.isArray(batch) || !batch.length) break;
    for (const [t, low, high, open, close, volume] of batch) rows.set(t * 1000, [t * 1000, open, high, low, close, volume]);
    end = start - DAY;
    await sleep(250);
  }
  const today = Math.floor(Date.now() / DAY) * DAY;
  return [...rows.values()].filter((r) => r[0] < today).sort((a, b) => a[0] - b[0]); // closed days only
}

// Yahoo Finance chart API: adjusted daily bars.
async function stockHistory(sym, since) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?period1=${Math.floor(since / 1000)}&period2=${Math.floor(Date.now() / 1000)}&interval=1d&events=div%2Csplit`;
  const j = await getJson(url);
  const r = j?.chart?.result?.[0];
  if (!r?.timestamp) throw new Error(`no data for ${sym}`);
  const q = r.indicators.quote[0];
  const adj = r.indicators.adjclose?.[0]?.adjclose;
  const out = [];
  r.timestamp.forEach((t, i) => {
    const c = q.close[i];
    if (c == null || q.open[i] == null) return;
    const f = adj?.[i] != null ? adj[i] / c : 1; // apply the adjustment to every price
    // US session date at midnight UTC, like the crypto files.
    const d = new Date((t + r.meta.gmtoffset) * 1000).toISOString().slice(0, 10);
    out.push([Date.parse(d), q.open[i] * f, q.high[i] * f, q.low[i] * f, c * f, q.volume[i] ?? 0]);
  });
  const today = new Date().toISOString().slice(0, 10);
  return out.filter((row) => new Date(row[0]).toISOString().slice(0, 10) < today);
}

const [kind = 'crypto', outArg] = process.argv.slice(2);
const lists = deskLists();
const outDir = path.resolve(outArg ?? path.join(root, 'scripts/lab/data', kind));
fs.mkdirSync(outDir, { recursive: true });
const since = Date.parse(kind === 'crypto' ? '2021-01-01' : '2016-01-01');
const syms = kind === 'crypto' ? lists.crypto : lists.stocks;
const failed = [];
for (const sym of syms) {
  try {
    const rows = kind === 'crypto' ? await cryptoHistory(sym, since) : await stockHistory(sym, since);
    if (rows.length < 60) { failed.push(`${sym} (only ${rows.length} days)`); continue; }
    fs.writeFileSync(path.join(outDir, `${sym}_1d.json`), JSON.stringify(rows));
    console.log(`${sym.padEnd(6)} ${rows.length} days  ${new Date(rows[0][0]).toISOString().slice(0, 10)} → ${new Date(rows.at(-1)[0]).toISOString().slice(0, 10)}`);
  } catch (e) { failed.push(`${sym} (${e.message})`); }
  await sleep(kind === 'crypto' ? 300 : 600);
}
if (failed.length) console.log(`\nNot downloaded: ${failed.join(', ')}`);
