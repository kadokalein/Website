// Runs the Trading Desk for as long as any page of the site is open, and shares
// its state with every page. All state lives in this browser (localStorage).
//
// One run ("tick") every few minutes covers crypto and every enabled stock sector; the scan
// itself is in scan.js, which the server uses too (src/server). While the server is running, this
// page leaves live stock prices and, if the server trades live, live buys to it.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { DESK_SYMBOLS } from '../constants';
import { loadPrices, loadChartCandles } from './data/market';
import { marketHealth, onMarketHealth } from '../lib/coinbaseMarket';
import { getStockQuotes, loadStockChart, stockDataStatus, onStockDataStatus } from './data/stocks';
import { usMarketStatus } from './data/usMarket';
import { saveTdKey, clearTdKey, tdCheckKey, explainTdError } from '../lib/twelveData';
import { notify } from '../lib/notify';
import { pageLink } from '../lib/platform';
import { runLiveCycle } from './live/liveTrader';
import { loadLive } from './live/liveStore';
import { liveEvents } from './live/follow';
import { authorizeEntry } from './engine/waiting';
import { DESK_CONFIG } from './pipeline';
import { stockSymbols } from './universe';
import { newAccount, closePosition, summarize } from './engine/account';
import { scanDesk, findRebounds, tradeAlerts, signalAlerts, reboundAlert, money } from './scan';
import { portfolioSync } from './portfolioSync';
import { serverHealthy, serverTradesLive, watchServer } from './serverDesk';
import { useAuth } from '../hooks/useAuth';
import { ADMIN_EMAIL, supabase } from '../lib/supabase';

const STORAGE_KEY = 'pp_desk_v1';
const TICK_MS = 5 * 60_000;       // re-check prices, stops and signals
const SYNC_MS = 15_000;           // look for changes saved by another device
const LOG_MAX = 150;
const STOCK_SET = new Set(stockSymbols());
const signalled = new Set(); // signal alerts already sent this session (one per symbol per day)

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
    await runLiveCycle({ account: stateRef.current.account, prices: quotes, stockMarketOpen: usMarketStatus().open, buy: !serverTradesLive() });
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

  // Is the server running the desk? Known before the first scan.
  const [serverKnown, setServerKnown] = useState(!uid);
  useEffect(() => (uid ? watchServer(uid, () => setServerKnown(true)) : undefined), [uid]);

  const ready = !uid || (serverKnown && !!sync.time && ['synced', 'conflict', 'saving'].includes(sync.phase));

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
    const step = (phase, detail, progress = null) => setStatus((s) => ({ ...s, running: true, phase, detail, progress, error: null }));
    try {
      const { res, live, holds, notices, closed: closedAll, cryptoMarket, marketOpen } = await scanDesk({
        now, st, settings, forceBriefing, step, followStocks: Object.values(loadLive().positions).filter((p) => p.asset === 'stock').map((p) => p.sym),
        // The server spends the shared Twelve Data allowance on live stock prices when it is running.
        stockQuotes: !serverHealthy(),
      });

      if (accountEpoch.current !== epoch) { // the user reset or traded mid-run — discard this pass and go again
        rerun.current = true;
        setStatus((s) => ({ ...s, running: false, phase: 'idle', detail: '', progress: null }));
        return;
      }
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
        if (uid) runLiveCycle({ now, account, prices: live, stockMarketOpen: marketOpen, buy: !serverTradesLive() }).catch(() => {});
        return;
      }
      setPrices((p) => ({ ...p, ...live }));
      setStatus((s) => ({ ...s, running: false, phase: 'idle', detail: '', progress: null, error: null, notice: notices.join(' ') || null, lastRun: now, nextRun: now + TICK_MS }));

      // ── Alerts and live trading (after the paper account is saved) ─────────
      for (const a of tradeAlerts(res.opened, closedAll)) notify(a);
      for (const { key, alert } of signalAlerts(res.groups, now)) {
        if (signalled.has(key)) continue;
        signalled.add(key);
        notify({ ...alert, phone: !serverHealthy() }); // the server sends the phone's copy
      }
      if (uid) runLiveCycle({
        now, account: st.account, prices: live, stockMarketOpen: marketOpen, buy: !serverTradesLive(),
      }).catch(() => {});

      // Run after dispatching normal orders. Extra 4h reads never enter the
      // approval pipeline or supply an execution price.
      if (!holds.groups.crypto && !holds.all) {
        const found = await findRebounds({ now, account: st.account, cryptoMarket, live, holds, history: st.rebounds, cache: bounceCache.current });
        const current = stateRef.current;
        if (current.last?.time !== now || accountEpoch.current !== epoch || current.settings.sectors?.crypto === false) return;
        const { rebounds, active, missing, charts, fresh } = found(current.rebounds);
        commit({ ...current, rebounds, last: { ...current.last, active, missing, charts } });
        for (const r of fresh) notify({ ...reboundAlert(r), phone: !serverHealthy() });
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
    ? <main style={{ maxWidth: 510, margin: 'auto', padding: 'max(60px, env(safe-area-inset-top)) 24px', color: 'white', textAlign: 'center' }}>
      <p className="text-sm text-blue-400">Promethea · Admin</p>
      <h1 className="my-4">Paper portfolio</h1>
      {sync.phase === 'empty' ? <>
        <p>Choose the starting portfolio once. Other devices will load it when you sign in. Live positions and API keys stay on this device.</p>
        <p className="my-5">This device · ${local.equity.toFixed(2)} equity · {local.totalPnl >= 0 ? '+' : ''}{money(local.totalPnl)} · {local.days.length} recorded days · {Object.keys(importable.account.positions).length} open · {importable.account.trades.length} closed</p>
        <p className="my-4 text-gray-300">Looking for a different history? Sign in on the original browser first. Your other local copies will stay there.</p>
        {(local.trades > 0 || Object.keys(importable.account.positions).length > 0) && <button className="rounded-lg bg-blue-600 px-4 py-3" onClick={() => startShared(true)}>Use this device’s portfolio</button>}
        <button className="block mx-auto my-5 text-blue-300" onClick={() => syncRef.current.refresh()}>Check for a portfolio from another device</button>
        <button className="text-sm text-gray-400" onClick={() => { if (confirm('Start a new shared $5,000 paper account instead of importing previous trades?')) startShared(false); }}>Start fresh with $5,000</button>
      </> : ['offline', 'unsaved'].includes(sync.phase)
        ? <button onClick={() => syncRef.current.refresh()}>Couldn’t sync. Tap to retry.</button>
        : <p>Connecting to your account…</p>}
      <button className="block mx-auto mt-8 text-sm" onClick={() => supabase.auth.signOut({ scope: 'local' })}>Sign out</button>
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
