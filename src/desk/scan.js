// One scan of the Trading Desk: read prices, charts and news, manage the paper positions and
// run the pipeline. Used by the pages (DeskProvider.jsx) and by the server (src/server/desk.js),
// so both follow exactly the same rules. It changes the `st` it is given; saving is up to the caller.

import { DESK_SYMBOLS } from '../constants';
import { bitcoinBounce, reversalPlan } from './engine/reversalPlan.js';
import { needsBounceScan, rebound, FOUR } from './engine/rebound.js';
import { reviewSignals } from './engine/review.js';
import { stepPosition, STOCK_FEES } from './engine/account';
import { loadDaily, loadPrices, load4h, TF } from './data/market';
import { explainMarketError } from '../lib/coinbaseMarket';
import { fetchHeadlines, fetchMarketHeadlines, sectorHeadlines, fetchFearGreed } from './data/news';
import { fetchCoinbaseBalance } from './data/balance';
import { getStockDaily, refreshStockDaily, getStockQuotes, stockDataStatus } from './data/stocks';
import { usMarketStatus } from './data/usMarket';
import { loadTdKey } from '../lib/twelveData';
import { pageLink } from '../lib/platform';
import { closedOnly, readChart } from './chart/read';
import { atrSeries, last } from './chart/ta';
import { rsScore, dipCandidateRsi } from './agents/stocks';
import { runDesk, DESK_CONFIG } from './pipeline';
import { SECTORS, STOCK_SECTORS, MARKET_BENCHMARK, EXTRA_GAUGES, stockSymbols } from './universe';

const BRIEFING_MS = 60 * 60_000;  // re-read news, Fear & Greed and the balance
const LOG_MAX = 150;
const STOCK_MIN_BARS = 200;       // the stock rules need a 200-day average
const MAX_STOCK_QUOTES = 6;       // live stock prices per run (Twelve Data free plan budget)
let dipRotation = 0;              // which dip candidates get this run's spare live quotes

export const money = (v) => `${v < 0 ? '-' : ''}$${Math.abs(v).toFixed(2)}`;
const labelOf = (id) => SECTORS.find((s) => s.id === id)?.label ?? id;
const dayOf = (t) => new Date(t).toISOString().slice(0, 10);

const PASSED_MAX = 300;
const PASSED_PER_SECTOR = 3;

// The "passed on" log: each day, the top possible bargains in every sector that the desk did
// NOT buy, with the price at the time — so the page can show what happened to them since.
function notePassed(passed, groups, account, now) {
  const seen = new Set(passed.map((p) => `${p.sector}:${p.sym}:${p.day}`));
  const add = [];
  for (const g of groups) {
    for (const row of (g.radar?.bargains ?? []).slice(0, PASSED_PER_SECTOR)) {
      // Keyed by the chart's latest daily bar, so weekends and holidays add nothing new.
      const day = new Date(row.barTime ?? now).toISOString().slice(0, 10);
      const key = `${g.id}:${row.sym}:${day}`;
      if (seen.has(key) || account.positions[row.sym] || !(row.price > 0)) continue;
      seen.add(key);
      add.push({ sym: row.sym, sector: g.id, sectorLabel: g.label, day, time: now, price: row.price, score: row.bargain, why: row.why });
    }
  }
  return add.length ? [...add, ...passed].slice(0, PASSED_MAX) : passed;
}

// Percentile rank (0–100) of each value within the set.
function percentiles(values) {
  const entries = Object.entries(values).filter(([, v]) => v != null);
  const sorted = entries.map(([, v]) => v).sort((a, b) => a - b);
  const out = {};
  for (const [k, v] of entries) {
    let below = 0;
    for (const x of sorted) if (x < v) below++;
    out[k] = sorted.length > 1 ? (below / (sorted.length - 1)) * 100 : 50;
  }
  return out;
}

// loadStocks: starts the slow download of stock charts (the server holds it back until after trading).
// followStocks: stocks held live, which always get a price. stockQuotes: false = spend nothing on live stock prices.
export async function scanDesk({ now, st, settings, forceBriefing = false, step = () => {}, followStocks = [], stockQuotes: withQuotes = true, loadStocks = refreshStockDaily }) {
  const sectorsOn = settings.sectors ?? {};
  // ── Agent 1 inputs: news, sentiment, balance (hourly) ──────────────────
  if (forceBriefing || now - (st.external.fetchedAt ?? 0) >= BRIEFING_MS) {
    step('briefing', 'Reading headlines, sentiment and balance');
    const [news, market, fearGreed, coinbase] = await Promise.all([
      fetchHeadlines().catch(() => ({ headlines: [], sources: [] })),
      fetchMarketHeadlines().catch(() => ({ headlines: [], sources: [] })),
      fetchFearGreed(),
      fetchCoinbaseBalance(),
    ]);
    st.external = {
      headlines: news.headlines, sources: news.sources,
      marketHeadlines: market.headlines, marketSources: market.sources,
      fearGreed, coinbase, fetchedAt: now,
    };
  }

  const groups = [], placeholders = [], notices = [];
  const holds = { all: null, groups: {}, syms: {} };
  const live = {};

  // ── Crypto (Coinbase) ──────────────────────────────────────────────────
  const cryptoMarket = {};
  if (sectorsOn.crypto !== false) {
    step('scout', 'Checking crypto charts', { done: 0, total: DESK_SYMBOLS.length });
    const day = await loadDaily(DESK_SYMBOLS, now, (done, total) => {
      if (total) step('scout', `Downloading crypto charts (${total} out of date)`, { done, total });
    });
    const quotes = await loadPrices(DESK_SYMBOLS);
    for (const sym of DESK_SYMBOLS) {
      const closed = day.daily[sym];
      if (!closed || closed.length < 60) continue;
      cryptoMarket[sym] = { d1: closed };
      const fresh = quotes[sym] ?? day.forming[sym];   // only fresh prices — never yesterday's close
      if (fresh != null) live[sym] = fresh;
    }
    if (!cryptoMarket.BTC) {
      const why = day.errors.BTC ? explainMarketError(day.errors.BTC) : 'Coinbase returned too little Bitcoin history.';
      placeholders.push({ id: 'crypto', status: 'error', statusText: `Could not load Bitcoin's daily chart from Coinbase. ${why}` });
    } else {
      const lastErr = Object.values(day.errors).find((e) => e?.kind !== 'not-listed');
      if (day.stale.BTC) {
        holds.groups.crypto = `crypto charts are out of date (latest ${dayOf(day.stale.BTC)})`;
        notices.push(`Coinbase has not provided the latest daily candles, so crypto is shown from saved charts up to ${dayOf(day.stale.BTC)} with no new crypto trades until they refresh.${lastErr ? ` ${explainMarketError(lastErr)}` : ''}`);
      } else {
        const staleSyms = Object.keys(day.stale).filter((s) => cryptoMarket[s]);
        for (const s of staleSyms) holds.syms[s] = `${s}'s daily chart is out of date (latest ${dayOf(day.stale[s])})`;
        const missing = Object.keys(day.errors).filter((s) => day.errors[s]?.kind !== 'not-listed' && !cryptoMarket[s]);
        const affected = [...new Set([...staleSyms, ...missing])];
        if (affected.length) notices.push(`${affected.length} coin${affected.length === 1 ? '' : 's'} could not be refreshed (${affected.slice(0, 6).join(', ')}${affected.length > 6 ? '…' : ''}) — no new trades on ${affected.length === 1 ? 'it' : 'them'}.`);
      }
      // 4-hour charts for open crypto positions and anything through its line.
      const need = new Set(Object.values(st.account.positions).filter((p) => (p.asset ?? 'crypto') === 'crypto').map((p) => p.sym));
      for (const [sym, m] of Object.entries(cryptoMarket)) {
        const r = readChart(m.d1);
        if (r && (r.d1.bar.close > r.d1.rangeHigh || r.d1.bar.close < r.d1.rangeLow)) need.add(sym);
      }
      const list = [...need].filter((s) => cryptoMarket[s]);
      step('analyst', `Loading 4-hour crypto charts for ${list.length} candidate${list.length === 1 ? '' : 's'}`);
      const h4 = await Promise.all(list.map((sym) => load4h(sym)));
      list.forEach((sym, i) => {
        if (!h4[i]) return;
        cryptoMarket[sym].h4 = closedOnly(h4[i], TF['4H'].ms, Math.min(now, h4[i].fetchedAt ?? now));
        if (live[sym] == null) live[sym] = h4[i][h4[i].length - 1].close;
      });
      if (!Object.keys(quotes).length) notices.push('Live crypto prices were unavailable this run. The desk will not open or close a trade without a fresh price.');
      groups.push({
        id: 'crypto', label: 'Crypto', kind: 'crypto', benchmark: 'BTC', market: cryptoMarket,
        headlines: st.external.headlines, fees: DESK_CONFIG.fees,
      });
    }
  }

  // ── Stocks (Twelve Data) ───────────────────────────────────────────────
  const enabledStock = STOCK_SECTORS.filter((s) => sectorsOn[s.id] !== false);
  const mkt = usMarketStatus(now);
  const stockDaily = {};
  const stockQuotes = {};
  if (enabledStock.length) {
    if (!loadTdKey()) {
      for (const s of enabledStock) placeholders.push({ id: s.id, status: 'no-key', statusText: 'Add your free Twelve Data key on the Portfolio page so the desk can read stock charts.' });
    } else {
      step('scout', 'Checking stock charts');
      const list = stockSymbols(sectorsOn);
      const heldStock = Object.values(st.account.positions).filter((p) => p.asset === 'stock').map((p) => p.sym);
      const liveStock = followStocks;
      const priority = [MARKET_BENCHMARK, ...EXTRA_GAUGES, ...enabledStock.map((s) => s.benchmark), ...heldStock, ...liveStock];
      Promise.resolve(loadStocks(list, { priority })).catch(() => {}); // background; this run uses what is already stored
      const { daily, stale } = await getStockDaily(list);
      Object.assign(stockDaily, daily);

      // Relative strength across every stock the desk follows, and across sector ETFs.
      const rsRaw = {}, etfRaw = {};
      for (const s of enabledStock) {
        for (const sym of s.symbols) if (daily[sym]?.length >= 70) rsRaw[sym] = rsScore(daily[sym]);
        if (daily[s.benchmark]?.length >= 70) etfRaw[s.id] = rsScore(daily[s.benchmark]);
      }
      const rsRank = percentiles(rsRaw);
      const sectorRank = percentiles(etfRaw);

      // Live quotes (market hours only): held positions first, then fresh breakouts.
      const candidates = [];
      for (const s of enabledStock) for (const sym of s.symbols) {
        const c = daily[sym];
        if (!c || c.length < 60) continue;
        const prevHigh = Math.max(...c.slice(-51, -1).map((b) => b.high));
        if (c[c.length - 1].close > prevHigh) candidates.push(sym);
      }
      // Dip candidates need a live quote to know whether their limit buy was reached. The
      // quote carries the session's low, so checking each one once in a while is enough
      // (a resting limit order fills whenever the price touches it): most oversold first,
      // the rest rotated through the spare quotes run by run.
      const dipList = [];
      for (const s of enabledStock) for (const sym of s.symbols) { const r = dipCandidateRsi(daily[sym]); if (r != null) dipList.push([sym, r]); }
      dipList.sort((a, b) => a[1] - b[1]);
      const top = dipList.slice(0, 2).map(([sym]) => sym);
      const rest = dipList.slice(2).map(([sym]) => sym);
      const off = rest.length ? dipRotation++ % rest.length : 0;
      const dips = [...top, ...rest.slice(off), ...rest.slice(0, off)];
      // Held positions first, then breakouts and dips taking turns, so neither crowds out the other.
      const quoteSyms = [...new Set([...heldStock, ...liveStock])];
      for (let i = 0; quoteSyms.length < MAX_STOCK_QUOTES && (i < candidates.length || i < dips.length); i++) {
        for (const sym of [candidates[i], dips[i]]) if (sym && !quoteSyms.includes(sym) && quoteSyms.length < MAX_STOCK_QUOTES) quoteSyms.push(sym);
      }
      quoteSyms.splice(MAX_STOCK_QUOTES);
      if (withQuotes && mkt.open && quoteSyms.length) {
        step('analyst', `Getting live prices for ${quoteSyms.length} stock${quoteSyms.length === 1 ? '' : 's'}`);
        const q = await getStockQuotes(quoteSyms).catch(() => ({ quotes: {} }));
        // Only quotes from today's session: right after the open a provider can still serve
        // yesterday's open/high/low/close, which must not fill a limit order or price a trade.
        for (const [sym, quote] of Object.entries(q.quotes ?? {})) {
          if (quote?.price > 0 && quote.time != null && mkt.openedAt != null && quote.time >= mkt.openedAt) { live[sym] = quote.price; stockQuotes[sym] = quote; }
        }
      }

      const staleStocks = Object.entries(stale).filter(([, d]) => d != null).map(([s]) => s);
      for (const s of staleStocks) holds.syms[s] = `${s}'s daily chart is not up to date yet`;
      for (const s of enabledStock) {
        const market = {};
        for (const sym of s.symbols) if (daily[sym]?.length >= STOCK_MIN_BARS) market[sym] = { d1: daily[sym] };
        const spy = daily[MARKET_BENCHMARK];
        if (!spy || spy.length < STOCK_MIN_BARS || !Object.keys(market).length) {
          const st2 = stockDataStatus();
          placeholders.push({ id: s.id, status: 'loading', statusText: st2.error ?? `Loading stock history from Twelve Data (${st2.loaded}/${st2.total} ready). The free plan allows 8 symbols a minute, so the first load takes about 12 minutes.` });
          continue;
        }
        if (!mkt.open) holds.groups[s.id] = `the US stock market is closed (${mkt.label})`;
        groups.push({
          id: s.id, label: s.label, kind: 'stock', benchmark: s.benchmark, gauge: s.gauge ?? null, market,
          regimeD1: spy, sectorD1: daily[s.benchmark] ?? null, gaugeD1: s.gauge ? daily[s.gauge] ?? null : null,
          headlines: sectorHeadlines(st.external.marketHeadlines ?? [], s),
          fees: STOCK_FEES, rsRank, sectorRank: sectorRank[s.id] ?? 50, marketOpen: mkt.open,
          riskMult: s.riskMult ?? 1,
        });
      }
    }
  }

  // ── Stops: replay bars since each position was last checked, so a stop hit
  //    while the site was closed is still honoured, then test the live price.
  const stopped = [];
  for (const pos of Object.values(st.account.positions)) {
    let trade = null;
    if ((pos.asset ?? 'crypto') === 'crypto') {
      const bars = cryptoMarket[pos.sym]?.h4 ?? [];
      const from = pos.steppedTo ?? pos.entryTime;
      for (const bar of bars) {
        if (bar.time < from) continue;
        trade = stepPosition(st.account, pos.sym, bar, null);
        if (trade) break;
        pos.steppedTo = bar.time + TF['4H'].ms;
      }
      const px = live[pos.sym];
      if (!trade && px != null) trade = stepPosition(st.account, pos.sym, { time: now, open: px, high: px, low: px, close: px }, null);
    } else {
      const bars = stockDaily[pos.sym] ?? [];
      const atr = bars.length > 20 ? last(atrSeries(bars, 14)) : null;
      const entryDay = new Date(pos.entryTime).toISOString().slice(0, 10);
      for (const bar of bars) {
        if (bar.date <= (pos.steppedDate ?? entryDay)) continue; // only whole sessions after entry
        trade = stepPosition(st.account, pos.sym, bar, atr);
        if (trade) break;
        pos.steppedDate = bar.date;
      }
      const q = stockQuotes[pos.sym];
      if (!trade && q && mkt.open) {
        const today = mkt.todayET;
        const bar = entryDay < today
          ? { time: now, open: q.open ?? q.price, high: Math.max(q.high ?? q.price, q.price), low: Math.min(q.low ?? q.price, q.price), close: q.price }
          : { time: now, open: q.price, high: q.price, low: q.price, close: q.price };
        trade = stepPosition(st.account, pos.sym, bar, atr);
      }
    }
    if (trade) stopped.push(trade);
  }

  if (!groups.length && placeholders.some((p) => p.status === 'error')) {
    throw new Error(placeholders.find((p) => p.status === 'error').statusText);
  }

  // ── Briefing → Scout → Analyst → paper execution, all sectors at once ──
  step('analyst', 'Agents are reviewing every sector');
  const res = runDesk({
    now, account: st.account, groups, watch: st.watch, livePrices: live, holds,
    // sessionLow: today's low from live stock quotes, for limit (dip) buys — see analyzeDip.
    external: {
      fearGreed: st.external.fearGreed, coinbase: st.external.coinbase,
      liveSession: true,
      sessionLow: mkt.open ? Object.fromEntries(Object.entries(stockQuotes).filter(([, q]) => q?.low > 0).map(([s, q]) => [s, q.low])) : {},
      sessionOpen: mkt.open ? Object.fromEntries(Object.entries(stockQuotes).filter(([, q]) => q?.open > 0).map(([s, q]) => [s, q.open])) : {},
    },
    config: { ...DESK_CONFIG, allowShorts: !!settings.shorts, execute: !!settings.auto, requireLivePrice: true },
  });

  const entries = [];
  const add = (kind, text) => entries.push({ time: now, kind, text });
  const closedAll = [...stopped, ...res.closed];
  for (const t of closedAll) add(t.net > 0 ? 'win' : 'loss', `Closed ${t.dir > 0 ? 'long' : 'short'} ${t.sym} (${labelOf(t.sector ?? 'crypto')}) — ${t.reason} — ${money(t.net)}${t.asset === 'stock' ? '' : ' after fees'}`);
  for (const p of res.opened) add('open', `Opened ${p.dir > 0 ? 'long' : 'short'} ${p.sym} (${labelOf(p.sector)}) with ${money(p.notional)} — stop ${p.stop.toPrecision(5)}`);
  for (const g of res.groups) {
    for (const [sym, w] of Object.entries(g.watch)) if (!st.watch?.[g.id]?.[sym]) add('watch', `Saved ${sym} (${g.label}) for later — waiting for ${w.trigger}`);
    const prev = st.last?.groups?.find((x) => x.id === g.id)?.brief;
    if (prev && g.brief && prev.allowLong !== g.brief.allowLong) add('brief', `${g.label}: buying ${g.brief.allowLong ? 'now allowed' : 'now blocked'}`);
  }

  st.watch = Object.fromEntries(res.groups.map((g) => [g.id, g.watch]));
  const byId = new Map(res.groups.map((g) => [g.id, g]));
  const phById = new Map(placeholders.map((p) => [p.id, p]));
  st.last = {
    time: now,
    notices,
    // Retain only the data used by the decision view, never full chart reads.
    snapshots: Object.fromEntries(res.groups.flatMap(g => Object.entries(g.reads).filter(([,r]) => r).map(([sym,r]) => {
      const d = r.d1;
      return [sym, { points:d.window.slice(-30).map(({time,close})=>({time,close})), time:d.bar.time, rsi:d.rsi,
        ema50:d.ema50, high:d.rangeHigh, stale:holds.syms[sym] ?? (g.kind === 'crypto' ? holds.groups.crypto : null) }];
    }))),
    waiting: res.waiting,
    groups: SECTORS.map((s) => {
      const base = { id: s.id, label: s.label, kind: s.kind, benchmark: s.benchmark };
      if (sectorsOn[s.id] === false) return { ...base, status: 'disabled', statusText: 'Switched off in Portfolio settings.', brief: null, scouts: [], analyses: [] };
      const g = byId.get(s.id);
      if (g) return { ...base, status: 'ok', statusText: '', brief: g.brief, scouts: g.scouts, analyses: g.analyses, radar: g.radar };
      const p = phById.get(s.id);
      return { ...base, status: p?.status ?? 'loading', statusText: p?.statusText ?? 'Waiting for data.', brief: null, scouts: [], analyses: [] };
    }),
  };
  st.log = [...entries, ...st.log].slice(0, LOG_MAX);
  st.review = reviewSignals(st.review, res.groups, live, now, holds);
  st.passed = notePassed(st.passed ?? [], res.groups, st.account, now);
  return { res, live, holds, notices, closed: closedAll, cryptoMarket, marketOpen: mkt.open };
}

// ── Alerts ───────────────────────────────────────────────────────────────────
export function tradeAlerts(opened, closed) {
  return [
    ...opened.map((p) => ({ title: `Paper trade: BUY ${p.sym}`, message: `${labelOf(p.sector)} · ${money(p.notional)} at ${p.entry.toPrecision(6)} · stop ${p.stop.toPrecision(6)}`, event: 'paperTrades', priority: 3, url: pageLink('#/paper'), sequenceId: `paper_${p.id}` })),
    ...closed.map((t) => ({ title: `Paper trade closed: ${t.sym} ${t.net >= 0 ? '+' : '-'}$${Math.abs(t.net).toFixed(2)}`, message: `${labelOf(t.sector ?? 'crypto')} · ${t.reason}`, event: 'paperTrades', priority: 3, url: pageLink('#/paper') })),
  ];
}

// One per symbol per day: the caller remembers the keys it has sent.
export function signalAlerts(groups, now) {
  return groups.flatMap((g) => g.analyses.filter((a) => a.decision !== 'REJECT').map((a) => ({
    key: `${a.sym}|${dayOf(now)}`,
    alert: { title: `Signal: ${a.decision} ${a.sym} (${g.label})`, message: a.note ? `${a.summary} ${a.note}` : a.summary, event: 'signals', priority: 3, url: pageLink('#/desk') },
  })));
}

export const reboundAlert = (r) => ({ title: 'Rebound watch · ' + r.sym,
  message: 'Price recovered from a 24-hour low. Watch only. No order placed.',
  event: 'signals', sequenceId: 'bounce-' + r.key, url: pageLink('#/desk') });

// ── Rebound watch ────────────────────────────────────────────────────────────
// Reads the extra 4-hour charts, then returns a function that adds what it found to a history.
export async function findRebounds({ now, account, cryptoMarket, live, holds, history: known = [], cache = new Map() }) {
  const candidates = Object.entries(cryptoMarket).filter(([sym,m]) =>
    !holds.syms[sym] && !account.positions[sym] && needsBounceScan(m.d1));
  const boundary = Math.floor(now / FOUR) * FOUR;
  const missing = [];
  // Keep checking simulated exits even after a symbol leaves the watchlist.
  const pending = (known ?? []).filter(r=>!r.plan?.exit && r.market!==false &&
    now-r.time<7*24*3600000 && !holds.syms[r.sym] && cryptoMarket[r.sym]);
  const wanted = new Set([...candidates.map(([sym])=>sym), ...pending.map(r=>r.sym)]);
  if (wanted.size && cryptoMarket.BTC) wanted.add('BTC');
  const frames = {};
  await Promise.all([...wanted].map(async sym => {
    const m=cryptoMarket[sym];
    let bars = m.h4 ?? cache.get(sym);
    if (bars?.at(-1)?.time !== boundary-FOUR) {
      bars = closedOnly(await load4h(sym) ?? [], FOUR, now);
      cache.set(sym,bars);
    }
    if (bars.at(-1)?.time !== boundary-FOUR) missing.push(sym);
    frames[sym]=bars;
  }));
  const signals = candidates.map(([sym,m])=>{
    const bars=frames[sym];
    const flag = rebound(m.d1,bars,now);
    if (!flag || live[sym] <= flag.low || Date.now() >= flag.expires) return null;
    return { ...flag, sym, key:sym+'-'+flag.time, points:bars.slice(-24).map(b=>({time:b.time+FOUR,close:b.close})) };
  });
  return (previous) => {
    const history = [...(previous ?? [])];
    const fresh = [];
    const active = [];
    const charts = {};
    for (const {points,...signal} of signals.filter(Boolean)) {
      const i = history.findIndex(x=>x.key===signal.key);
      if (i < 0 && history.some(x=>x.sym===signal.sym && signal.time-x.time < 18*FOUR)) continue;
      if (i<0) history.unshift(signal);
      else history[i]={...history[i],...signal};
      active.push(signal.key);
      charts[signal.sym]=points;
      if (i<0 && now-signal.time<FOUR) fresh.push(signal);
    }
    for (const [i,r] of history.entries()) {
      if (!frames[r.sym] || r.plan?.exit || now-r.time>=7*24*3600000) continue;
      const market=r.market ?? bitcoinBounce(frames.BTC ?? [],r.time);
      const plan=reversalPlan({...r,market},frames[r.sym],now);
      history[i]={...r,market,plan};
    }
    return { rebounds: history.slice(0, 100), active, missing, charts, fresh };
  };
}
