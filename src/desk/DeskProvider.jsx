import { bitcoinBounce, reversalPlan } from './engine/reversalPlan.js';
import { needsBounceScan, rebound, FOUR } from './engine/rebound.js';
import { reviewSignals } from './engine/review.js';
// Runs the Trading Desk for as long as any page of the site is open, and shares
// its state with every page. All state lives in this browser (localStorage).
//
// One run ("tick") every few minutes covers crypto and every enabled stock sector:
// crypto data comes from Coinbase, stock data from the owner's free Twelve Data key
// (refreshed in the background within its limits), and all sectors go through the
// same Briefing → Scout → Analyst pipeline against one paper account.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { DESK_SYMBOLS } from '../constants';
import { loadDaily, loadPrices, load4h, loadChartCandles, TF } from './data/market';
import { explainMarketError, marketHealth, onMarketHealth } from '../lib/coinbaseMarket';
import { fetchHeadlines, fetchMarketHeadlines, sectorHeadlines, fetchFearGreed } from './data/news';
import { fetchCoinbaseBalance } from './data/balance';
import { getStockDaily, refreshStockDaily, getStockQuotes, loadStockChart, stockDataStatus, onStockDataStatus } from './data/stocks';
import { usMarketStatus } from './data/usMarket';
import { loadTdKey, saveTdKey, clearTdKey, tdCheckKey, explainTdError } from '../lib/twelveData';
import { notify } from '../lib/notify';
import { pageLink } from '../lib/platform';
import { runLiveCycle } from './live/liveTrader';
import { loadLive } from './live/liveStore';
import { liveEvents } from './live/follow';
import { authorizeEntry } from './engine/waiting';
import { closedOnly, readChart } from './chart/read';
import { atrSeries, last } from './chart/ta';
import { rsScore, dipCandidateRsi } from './agents/stocks';
import { runDesk, DESK_CONFIG } from './pipeline';
import { SECTORS, STOCK_SECTORS, MARKET_BENCHMARK, EXTRA_GAUGES, stockSymbols } from './universe';
import { newAccount, stepPosition, closePosition, summarize, STOCK_FEES } from './engine/account';
import { portfolioSync } from './portfolioSync';
import { useAuth } from '../hooks/useAuth';
import { ADMIN_EMAIL, supabase } from '../lib/supabase';

const STORAGE_KEY = 'pp_desk_v1';
const TICK_MS = 5 * 60_000;       // re-check prices, stops and signals
const SYNC_MS = 15_000;           // look for changes saved by another device
const BRIEFING_MS = 60 * 60_000;  // re-read news, Fear & Greed and the balance
const LOG_MAX = 150;
const STOCK_MIN_BARS = 200;       // the stock rules need a 200-day average
const MAX_STOCK_QUOTES = 6;       // live stock prices per run (Twelve Data free plan budget)
const STOCK_SET = new Set(stockSymbols());
const signalled = new Set(); // signal alerts already sent this session (one per symbol per day)
let dipRotation = 0;          // which dip candidates get this run's spare live quotes

const DeskContext = createContext(null);

function freshState(now) {
  return {
    version: 2,
    account: newAccount(5000, now),
    watch: {},
    settings: { auto: true, shorts: false, sectors: {} },
    external: { headlines: [], sources: [], marketHeadlines: [], marketSources: [], fearGreed: null, coinbase: null, fetchedAt: 0 },
    last: null,
    log: [],
    passed: [],
  };
}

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

// v1 was crypto-only: its saved-for-later list and last run belong to the crypto sector.
function migrate(s) {
  if (s?.version === 2 && s.account) return s;
  if (s?.version === 1 && s.account) {
    return { ...s, version: 2, watch: { crypto: s.watch ?? {} }, settings: { ...s.settings, sectors: {} }, last: null,
      external: { marketHeadlines: [], marketSources: [], ...s.external } };
  }
  return null;
}

function loadState(storageKey = STORAGE_KEY) {
  try {
    const s = migrate(JSON.parse(localStorage.getItem(storageKey) ?? 'null'));
    if (s) return s;
  } catch { /* corrupted — start fresh */ }
  return freshState(Date.now());
}

function persist(s, storageKey) {
  try { localStorage.setItem(storageKey, JSON.stringify(s)); } catch { /* quota / private mode */ }
}

const money = (v) => `${v < 0 ? '-' : ''}$${Math.abs(v).toFixed(2)}`;
// Link for notifications: the page on this site, or an app link in the iPhone app.
const siteUrl = (hash) => pageLink(hash);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One current price, fetched now. → { price } or { error } in words for the owner.
async function currentPrice(sym, asset) {
  if (asset !== 'stock') {
    const price = (await loadPrices([sym]))[sym];
    return price > 0 ? { price } : { error: `Coinbase did not give a current price for ${sym}. Try again in a moment.` };
  }
  const mkt = usMarketStatus();
  if (!mkt.open) return { error: `${mkt.label}. Stocks can be bought once it opens.` };
  const { quotes } = await getStockQuotes([sym], { maxAge: 30_000 }).catch(() => ({ quotes: {} }));
  const q = quotes?.[sym];
  if (!(q?.price > 0) || q.time == null || q.time < mkt.openedAt) return { error: `No current price for ${sym} from Twelve Data right now (the free plan allows 8 a minute). Try again in a minute.` };
  return { price: q.price };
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

// The admin's desk is shared between devices through Supabase; everyone else's stays in their
// browser. Signing in or out remounts the desk with the right account.
export function DeskProvider({ children }) {
  const { user, loading } = useAuth();
  if (loading) return <div role="status" className="p-6">Opening Promethea…</div>;
  return (
    <DeskRunner key={user?.id ?? 'guest'} uid={user?.email?.toLowerCase() === ADMIN_EMAIL ? user.id : null} identity={user?.id}>
      {children}
    </DeskRunner>
  );
}

// uid: the admin's user id (shared portfolio), or null (this browser only).
function DeskRunner({ children, uid, identity }) {
  const storageKey = identity ? `${STORAGE_KEY}:${identity}` : `${STORAGE_KEY}:guest`;
  const [state, setState] = useState(() => loadState(storageKey));
  const [sync, setSync] = useState({ phase: uid ? 'loading' : 'local' });
  const syncRef = useRef(null);
  const mounted = useRef(true);
  const [importable] = useState(() => (uid ? loadState() : null)); // the account this browser had before sync
  const [status, setStatus] = useState({ running: false, phase: 'idle', detail: '', progress: null, error: null, notice: null, lastRun: null, nextRun: null, leader: true, stocks: stockDataStatus() });
  const [health, setHealth] = useState(marketHealth);
  const [prices, setPrices] = useState({});
  const stateRef = useRef(state);
  const busy = useRef(false);
  const bounceCache = useRef(new Map());
  const accountEpoch = useRef(0);   // bumped when the user changes the account mid-run
  const rerun = useRef(false);
  const leading = useRef(false);    // this tab is the one in this browser that runs the desk
  const authorizing = useRef(false);

  const commit = useCallback((next) => {
    stateRef.current = next;
    setState(next);
    persist(next, storageKey);
  }, [storageKey]);

  // Live trading follows the shared paper account. Used when it changed outside this tab's own
  // scan: another device opened or closed a trade, or the owner authorized one.
  const followLive = useCallback(async () => {
    if (!uid || loadLive().mode === 'off') return;
    const { opened, closed } = liveEvents(stateRef.current.account, loadLive());
    if (!opened.length && !closed.length) return;
    const quotes = {};
    for (const p of opened) {
      const { price } = await currentPrice(p.sym, p.asset);
      if (price) quotes[p.sym] = price;
    }
    await runLiveCycle({ account: stateRef.current.account, prices: quotes, stockMarketOpen: usMarketStatus().open });
  }, [uid]);

  useEffect(() => {
    mounted.current = true;
    const leave = () => { mounted.current = false; accountEpoch.current++; };
    if (!uid) return leave;
    const s = portfolioSync(supabase, uid, (shared) => {
      accountEpoch.current++;
      setPrices({});
      commit({ ...stateRef.current, ...shared });
      if (leading.current) followLive().catch(() => {});
    }, (phase, time) => setSync((x) => ({ phase, time: time ?? x.time })));
    syncRef.current = s;
    const refresh = () => { if (document.visibilityState !== 'hidden') s.refresh(); };
    s.refresh();
    const timer = setInterval(refresh, SYNC_MS);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('online', refresh);
    return () => {
      leave();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('online', refresh);
      s.dispose();
    };
  }, [uid, commit, followLive]);

  const ready = !uid || (!!sync.time && ['synced', 'conflict', 'saving'].includes(sync.phase));

  // Save to the shared portfolio first (admin), then here. → false if it was not saved.
  const save = useCallback(async (next, create = false) => {
    if (!mounted.current || (uid && !(await syncRef.current?.save(next, create))) || !mounted.current) return false;
    commit(next);
    return true;
  }, [uid, commit]);

  const startShared = async (useImported) => {
    const s = freshState(Date.now());
    if (useImported) { s.account = importable.account; s.settings = importable.settings; }
    await save(s, true);
  };

  const tick = useCallback(async ({ forceBriefing = false } = {}) => {
    if (!mounted.current || busy.current || (uid && !syncRef.current?.current())) return;
    busy.current = true;
    const epoch = accountEpoch.current;
    const now = Date.now();
    const st = structuredClone(stateRef.current);
    const settings = stateRef.current.settings ?? {};
    const sectorsOn = settings.sectors ?? {};
    const step = (phase, detail, progress = null) => setStatus((s) => ({ ...s, running: true, phase, detail, progress, error: null }));
    try {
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
      const dayOf = (t) => new Date(t).toISOString().slice(0, 10);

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
          let liveStock = [];
          try { liveStock = Object.values(loadLive()?.positions ?? {}).filter((p) => p.asset === 'stock').map((p) => p.sym); } catch { /* no live store yet */ }
          const priority = [MARKET_BENCHMARK, ...EXTRA_GAUGES, ...enabledStock.map((s) => s.benchmark), ...heldStock, ...liveStock];
          refreshStockDaily(list, { priority }).catch(() => {}); // background; this run uses what is already stored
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
          if (mkt.open && quoteSyms.length) {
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

      const labelOf = (id) => SECTORS.find((s) => s.id === id)?.label ?? id;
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

      if (accountEpoch.current !== epoch) { // the user reset or traded mid-run — discard this pass and go again
        rerun.current = true;
        setStatus((s) => ({ ...s, running: false, phase: 'idle', detail: '', progress: null }));
        return;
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
      st.settings = stateRef.current.settings;
      if (!(await save(st)) || !mounted.current) {
        if (!mounted.current) return;
        // Another device saved first (or the save failed): its trades stand and this scan's are
        // dropped. The research is still good, so keep showing it.
        const { account } = stateRef.current;
        for (const g of st.last.groups) for (const x of g.analyses) {
          if (x.sizeUsd && !account.positions[x.sym]) { x.sizeUsd = null; x.note = 'Not taken on this scan. Checked again on the next one.'; }
        }
        commit({ ...stateRef.current, last: st.last, watch: st.watch, external: st.external });
        setPrices((p) => ({ ...p, ...live }));
        setStatus((s) => ({ ...s, running: false, phase: 'idle', detail: '', progress: null, lastRun: now, nextRun: now + TICK_MS,
          notice: syncRef.current?.current() ? 'Another device updated the portfolio first. Its trades are shown here.' : 'The portfolio could not be saved, so no trades were made on this scan.' }));
        // This device still has to look after the real positions it holds.
        if (uid) runLiveCycle({ now, account, prices: live, stockMarketOpen: mkt.open }).catch(() => {});
        return;
      }
      setPrices((p) => ({ ...p, ...live }));
      setStatus((s) => ({ ...s, running: false, phase: 'idle', detail: '', progress: null, error: null, notice: notices.join(' ') || null, lastRun: now, nextRun: now + TICK_MS }));

      // ── Alerts and live trading (after the paper account is saved) ─────────
      for (const p of res.opened) {
        notify({ title: `Paper trade: BUY ${p.sym}`, message: `${labelOf(p.sector)} · ${money(p.notional)} at ${p.entry.toPrecision(6)} · stop ${p.stop.toPrecision(6)}`, event: 'paperTrades', priority: 3, url: siteUrl('#/paper'), sequenceId: `paper_${p.id}` });
      }
      for (const t of closedAll) {
        notify({ title: `Paper trade closed: ${t.sym} ${t.net >= 0 ? '+' : '-'}$${Math.abs(t.net).toFixed(2)}`, message: `${labelOf(t.sector ?? 'crypto')} · ${t.reason}`, event: 'paperTrades', priority: 3, url: siteUrl('#/paper') });
      }
      for (const g of res.groups) for (const a of g.analyses) {
        const key = `${a.sym}|${dayOf(now)}`;
        if (a.decision === 'REJECT' || signalled.has(key)) continue;
        signalled.add(key);
        notify({ title: `Signal: ${a.decision} ${a.sym} (${g.label})`, message: a.note ? `${a.summary} ${a.note}` : a.summary, event: 'signals', priority: 3, url: siteUrl('#/desk') });
      }
      if (uid) runLiveCycle({
        now, account: st.account, prices: live, stockMarketOpen: mkt.open,
      }).catch(() => {});

      // Run after dispatching normal orders. Extra 4h reads never enter the
      // approval pipeline or supply an execution price.
      if (!holds.groups.crypto && !holds.all) {
        const candidates = Object.entries(cryptoMarket).filter(([sym,m]) =>
          !holds.syms[sym] && !st.account.positions[sym] && needsBounceScan(m.d1));
        const boundary = Math.floor(now / FOUR) * FOUR;
        const missing = [];
        // Keep checking simulated exits even after a symbol leaves the watchlist.
        const pending = (st.rebounds ?? []).filter(r=>!r.plan?.exit && r.market!==false &&
          now-r.time<7*24*3600000 && !holds.syms[r.sym] && cryptoMarket[r.sym]);
        const wanted = new Set([...candidates.map(([sym])=>sym), ...pending.map(r=>r.sym)]);
        if (wanted.size && cryptoMarket.BTC) wanted.add('BTC');
        const frames = {};
        await Promise.all([...wanted].map(async sym => {
          const m=cryptoMarket[sym];
          let bars = m.h4 ?? bounceCache.current.get(sym);
          if (bars?.at(-1)?.time !== boundary-FOUR) {
            bars = closedOnly(await load4h(sym) ?? [], FOUR, now);
            bounceCache.current.set(sym,bars);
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
        const current = stateRef.current;
        if (current.last?.time !== now || accountEpoch.current !== epoch || current.settings.sectors?.crypto === false) return;
        const history = [...(current.rebounds ?? [])];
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
        commit({ ...current, rebounds:history.slice(0,100), last:{ ...current.last, active, missing, charts } });
        for (const r of fresh) notify({ title:'Rebound watch · '+r.sym,
          message:'Price recovered from a 24-hour low. Watch only. No order placed.',
          event:'signals', sequenceId:'bounce-'+r.key, url:siteUrl('#/desk') });
      }
    } catch (e) {
      setStatus((s) => ({ ...s, running: false, phase: 'idle', detail: '', progress: null, error: String(e?.message ?? e), notice: null, nextRun: Date.now() + TICK_MS }));
    } finally {
      busy.current = false;
      if (rerun.current) { rerun.current = false; setTimeout(() => tickRef.current?.(), 50); }
    }
  }, [commit, uid, save]);
  const tickRef = useRef(tick);
  useEffect(() => { tickRef.current = tick; }, [tick]);

  useEffect(() => onMarketHealth(setHealth), []);
  useEffect(() => onStockDataStatus((stocks) => setStatus((s) => ({ ...s, stocks }))), []);

  // Run on load, every few minutes, and when the tab wakes up after a long sleep.
  // Only one tab runs the desk at a time (the others just show its results),
  // so opening several tabs does not multiply the requests sent out.
  useEffect(() => {
    if (!ready) return undefined;
    let stopped = false, timer = null, release = null;
    const lead = () => {
      leading.current = true;
      setStatus((s) => ({ ...s, leader: true }));
      tick();
      timer = setInterval(tick, TICK_MS);
    };
    if (navigator.locks?.request) {
      setStatus((s) => ({ ...s, leader: false }));
      navigator.locks.request(`pp-desk-runner:${storageKey}`, () => {
        if (stopped) return undefined;
        lead();
        return new Promise((resolve) => { release = resolve; });
      }).catch(() => { if (!stopped && !leading.current) lead(); });
    } else {
      lead();
    }
    const onVisible = () => {
      if (leading.current && document.visibilityState === 'visible' && Date.now() - (stateRef.current.last?.time ?? 0) > TICK_MS) tick();
    };
    // Another tab of this site saved newer state — adopt it rather than fight over it.
    const onStorage = (e) => {
      if (e.key !== storageKey || !e.newValue) return;
      if (uid) { syncRef.current?.refresh(); return; }
      try {
        const s = migrate(JSON.parse(e.newValue));
        if (!s) return;
        if (JSON.stringify(s.account) !== JSON.stringify(stateRef.current.account)) accountEpoch.current++;
        stateRef.current = s;
        setState(s);
      } catch { /* ignore */ }
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('storage', onStorage);
    return () => {
      stopped = true;
      leading.current = false;
      clearInterval(timer);
      release?.();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('storage', onStorage);
    };
  }, [tick, ready, uid, storageKey]);

  const setSetting = useCallback((key, value) => {
    accountEpoch.current++;
    save({ ...stateRef.current, settings: { ...stateRef.current.settings, [key]: value } });
  }, [save]);

  const actions = useMemo(() => ({
    runNow: () => tick({ forceBriefing: true }),
    setAuto: (v) => setSetting('auto', !!v),
    setShorts: (v) => setSetting('shorts', !!v),
    setSector: (id, enabled) => setSetting('sectors', { ...(stateRef.current.settings.sectors ?? {}), [id]: !!enabled }),
    setTwelveDataKey: async (key) => {
      const k = String(key ?? '').trim();
      if (!k) return { ok: false, error: 'Paste your Twelve Data API key first.' };
      const check = await tdCheckKey(k);
      if (!check.ok) return { ok: false, error: explainTdError(check.error) };
      saveTdKey(k);
      setStatus((s) => ({ ...s, stocks: stockDataStatus() }));
      tick();
      return { ok: true };
    },
    clearTwelveDataKey: () => { clearTdKey(); setStatus((s) => ({ ...s, stocks: stockDataStatus() })); },
    reset: async () => {
      accountEpoch.current++;
      if (await save(freshState(Date.now()))) { setPrices({}); tick({ forceBriefing: true }); }
    },
    closePosition: (sym) => {
      const st = structuredClone(stateRef.current);
      const pos = st.account.positions[sym];
      if (!pos) return;
      const now = Date.now();
      const t = closePosition(st.account, sym, prices[sym] ?? pos.lastPrice, 'Closed by hand', now);
      st.log = [{ time: now, kind: t.net > 0 ? 'win' : 'loss', text: `Closed ${t.dir > 0 ? 'long' : 'short'} ${sym} by hand — ${money(t.net)}` }, ...st.log].slice(0, LOG_MAX);
      accountEpoch.current++;
      save(st);
    },
    // Place a waiting trade now, at the current price. → { ok, message }
    authorize: async (key) => {
      if (authorizing.current) return { ok: false, message: 'Another trade is still being placed.' };
      const order = stateRef.current.last?.waiting?.find((o) => o.key === key);
      if (!order) return { ok: false, message: 'This setup has changed since the last scan. Check the list again.' };
      if (Date.now() - stateRef.current.last.time > 3 * TICK_MS) return { ok: false, message: 'This list is from an older scan. Press Run scan, then authorize it.' };
      authorizing.current = true;
      try {
        const { price, error } = await currentPrice(order.sym, order.asset);
        if (error) return { ok: false, message: error };
        let pos = null;
        // Saving can lose to a scan here or on another device; then take the newer account and try again.
        for (let attempt = 0; attempt < 5; attempt++) {
          // An earlier try may have been saved even though its answer got lost.
          if (pos && stateRef.current.account.positions[order.sym]?.id === pos.id) break;
          const st = structuredClone(stateRef.current);
          const now = Date.now();
          const res = authorizeEntry({ account: st.account, order, price, now, prices });
          if (res.error) return { ok: false, message: res.error };
          pos = res.pos;
          const shares = Number(pos.qty.toPrecision(5));
          st.log = [{ time: now, kind: 'open', text: `You authorized ${pos.dir > 0 ? 'buying' : 'shorting'} ${shares} ${order.sym} (${order.sectorLabel}) at ${price.toPrecision(6)} — ${money(pos.notional)}, stop ${pos.stop.toPrecision(5)}` }, ...st.log].slice(0, LOG_MAX);
          if (st.last) st.last.waiting = st.last.waiting.filter((o) => o.sym !== order.sym);
          accountEpoch.current++;
          if (await save(st)) break;
          if (attempt === 4) return { ok: false, message: 'The trade could not be confirmed as saved. Check your Portfolio before trying again.' };
          await sleep(900);
          if (!syncRef.current?.current()) await syncRef.current?.refresh();
        }
        setPrices((p) => ({ ...p, [order.sym]: price }));
        notify({ title: `Paper trade: ${pos.dir > 0 ? 'BUY' : 'SHORT'} ${order.sym}`, message: `Authorized by you · ${money(pos.notional)} at ${pos.entry.toPrecision(6)} · stop ${pos.stop.toPrecision(6)}`, event: 'paperTrades', priority: 3, url: siteUrl('#/paper'), sequenceId: `paper_${pos.id}` });
        // Live trading, if it is on here. In another tab or device it picks the trade up from the shared account.
        if (leading.current) followLive().catch(() => {});
        return { ok: true, message: `${pos.dir > 0 ? 'Bought' : 'Shorted'} ${Number(pos.qty.toPrecision(5))} ${order.sym} on paper at ${price.toPrecision(6)} (${money(pos.notional)}).` };
      } finally {
        authorizing.current = false;
      }
    },
    // Candles for a chart: { d1, h4 } with the forming bar included.
    loadChart: (sym) => (STOCK_SET.has(sym) && !DESK_SYMBOLS.includes(sym) ? loadStockChart(sym) : loadChartCandles(sym)),
  }), [tick, setSetting, save, prices, followLive]);

  const summary = useMemo(() => summarize(state.account, prices), [state.account, prices]);
  const value = useMemo(() => ({ state, status, health, prices, summary, actions, sync, config: DESK_CONFIG }), [state, status, health, prices, summary, actions, sync]);
  const local = useMemo(() => importable && summarize(importable.account), [importable]);
  const connecting = uid && !sync.time && sync.phase !== 'synced';
  return <DeskContext.Provider value={value}>{connecting
    ? <main style={{ maxWidth: 510, margin: 'auto', padding: 'max(60px, env(safe-area-inset-top)) 24px', color: 'white' }}>
      <p className="text-sm text-blue-400">Promethea · Admin</p>
      <h1 className="my-4">Paper portfolio</h1>
      {sync.phase === 'empty' ? <>
        <p>Choose the starting portfolio once. Other devices will load it when you sign in. Live positions and API keys stay on this device.</p>
        <p className="my-5">This device · ${local.equity.toFixed(2)} equity · {local.totalPnl >= 0 ? '+' : ''}{money(local.totalPnl)} · {local.days.length} recorded days · {Object.keys(importable.account.positions).length} open · {importable.account.trades.length} closed</p>
        <p className="my-4 text-gray-300">Looking for a different history? Sign in on the original browser first. Your other local copies will stay there.</p>
        {(local.trades > 0 || Object.keys(importable.account.positions).length > 0) && <button className="rounded-lg bg-blue-600 px-4 py-3" onClick={() => startShared(true)}>Use this device’s portfolio</button>}
        <button className="block my-5 text-blue-300" onClick={() => syncRef.current.refresh()}>Check for a portfolio from another device</button>
        <button className="text-sm text-gray-400" onClick={() => { if (confirm('Start a new shared $5,000 paper account instead of importing previous trades?')) startShared(false); }}>Start fresh with $5,000</button>
      </> : ['offline', 'unsaved'].includes(sync.phase)
        ? <button onClick={() => syncRef.current.refresh()}>Couldn’t sync. Tap to retry.</button>
        : <p>Connecting to your account…</p>}
      <button className="block mt-8 text-sm" onClick={() => supabase.auth.signOut({ scope: 'local' })}>Sign out</button>
    </main>
    : <>
      {uid && ['offline', 'unsaved', 'conflict'].includes(sync.phase) && <div role="alert" className="bg-amber-950 text-amber-100 p-3 text-sm">{sync.phase === 'conflict' ? 'Another device saved first. Showing its portfolio. Retry any manual change.' : 'Portfolio sync unavailable. Changes were not confirmed. Scans paused until reconnection.'}</div>}
      {children}
    </>}</DeskContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useDesk() {
  const ctx = useContext(DeskContext);
  if (!ctx) throw new Error('useDesk must be used inside <DeskProvider>');
  return ctx;
}
