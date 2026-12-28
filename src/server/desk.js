// The Trading Desk on the server. A database timer calls it every 5 minutes, so trades and alerts
// go on with every page closed and the phone off. It runs the same scan and the same live trader
// as the pages; the files next to this one replace only what a browser would provide.
//
// Real money: live trading starts only when the owner switches it on (desk_server.live_mode).
// Before each order, the record of it is saved to the database and the switch is read again. If
// either fails, the order is not sent.

import { env } from './env.js';
import { db, rpc, cacheGet, cacheSet } from './db.js';
import { setGuard, settled } from './platform.js';
import { setClaimUser } from './claims.js';
import { scanDesk, findRebounds, tradeAlerts, signalAlerts, reboundAlert } from '../desk/scan.js';
import { runLiveCycle } from '../desk/live/liveTrader.js';
import { loadLive, setMode } from '../desk/live/liveStore.js';
import { refreshStockDaily, stockDataStatus } from '../desk/data/stocks.js';
import { usMarketStatus } from '../desk/data/usMarket.js';
import { STOCK_SECTORS } from '../desk/universe.js';
import { notify, saveNotifySettings } from '../lib/notify.js';
import { createCoinbaseClient, describeCoinbaseError } from '../lib/coinbaseApi.js';
import { KEY_STORAGE, parseCoinbaseKeyJson } from '../lib/coinbaseKeys.js';
import { TD_KEY_STORAGE } from '../lib/twelveData.js';

const LEASE_S = 240;             // longer than a run can last (Supabase stops one after 150 s)
const SCAN_MS = 90_000;          // a scan slower than this is recorded as failed
const WORK_MS = 105_000;         // stop loading stock history after this
const LIVE = 'pp_live_auto_v1';
const LEDGER = 'pp_twelvedata_ledger_v1';
const DAILY = 'pp_desk_daily_v1';
const HOUR = 3_600_000;

const put = (key, value) => (value ? localStorage.setItem(key, value) : localStorage.removeItem(key));

function coinbaseKeys() {
  const key = parseCoinbaseKeyJson(env('COINBASE_KEY_JSON'));
  return key?.apiKey && key?.apiSecret ? key : null;
}

async function readPortfolio(user) {
  const [row] = await db(`paper_portfolios?user_id=eq.${user}&select=revision,portfolio`);
  const p = row?.portfolio;
  if (!row) throw new Error('There is no shared paper portfolio yet. Open the site as Admin and choose one.');
  if (p.account?.version !== 1 || !Number.isFinite(p.account.cash) || !Array.isArray(p.account.trades) || typeof p.settings?.auto !== 'boolean') throw new Error('The shared paper portfolio could not be read.');
  return { revision: row.revision, account: p.account, settings: p.settings };
}

// → true only when this run's version is the saved one. The database refuses it if a page saved first.
async function savePortfolio(user, revision, { account, settings }) {
  try {
    const rows = await db(`paper_portfolios?user_id=eq.${user}&revision=eq.${revision}`, { method: 'PATCH', body: { portfolio: { account, settings }, revision: revision + 1 }, prefer: 'return=representation' });
    return rows.length === 1;
  } catch {
    const now = await readPortfolio(user); // the answer may have been lost after it was saved
    return now.revision === revision + 1 && now.account.lastUpdate === account.lastUpdate;
  }
}

async function checkKey(keys) {
  try {
    const p = await createCoinbaseClient(keys.apiKey, keys.apiSecret).getKeyPermissions();
    return { at: Date.now(), set: true, ok: true, view: !!p?.can_view, trade: !!p?.can_trade, transfer: !!p?.can_transfer };
  } catch (e) {
    return { at: Date.now(), set: true, ok: false, error: describeCoinbaseError(e).summary };
  }
}

export async function runDeskServer() {
  const started = Date.now();
  const run = crypto.randomUUID();
  const job = await rpc('desk_server_begin', { run, seconds: LEASE_S });
  if (!job) return 'off or already running';

  const state = job.state ?? {};
  const desk = { watch: {}, external: {}, log: [], passed: [], rebounds: [], ...state.desk };
  const sent = state.sent ?? {};
  const keys = coinbaseKeys();
  let key = keys ? state.key : { set: false };
  // Stocks can only trade in market hours. Outside them an hourly look is enough, and it keeps the
  // price history's traffic within Supabase's free allowance.
  let stocks = state.stocks ?? { at: 0 };
  const skipStocks = !usMarketStatus(started).open && stocks.ready && started - stocks.at < HOUR;
  let ok, note, phoneError = null;

  put(LIVE, JSON.stringify(state.live ?? {}));
  put(LEDGER, state.ledger);
  put(KEY_STORAGE, keys && JSON.stringify(keys));
  put(TD_KEY_STORAGE, env('TWELVE_DATA_KEY').trim());
  saveNotifySettings({ browser: false, ntfy: { enabled: false, alertTopic: null, replyTopic: null }, ...job.notify });
  setClaimUser(job.user_id);
  const alert = async (a) => { const r = await notify(a); if (r.error) phoneError = r.error; };
  const snapshot = () => ({ desk, sent, key, fails: state.fails ?? 0, stocks, live: loadLive(), ledger: localStorage.getItem(LEDGER) });

  setGuard(async (url, body) => {
    let mode;
    try { mode = await rpc('desk_server_save', { run, new_state: snapshot() }); } catch { return 'the record of this order could not be saved'; }
    if (mode === 'lost') return 'this check took too long, the next one takes over';
    if (JSON.parse(body || '{}').side === 'BUY' && mode !== 'auto') return 'live trading was switched off';
    return null;
  });

  const wanted = job.live_mode;
  if (loadLive().mode !== wanted) setMode(wanted, 'you');
  let timer;
  const tooLong = new Promise((_, no) => { timer = setTimeout(() => no(new Error('Reading the markets took too long. The next check tries again.')), SCAN_MS); });
  tooLong.catch(() => {});
  try {
    if (keys && (!key?.ok || started - (key.at ?? 0) > HOUR)) key = await Promise.race([tooLong, checkKey(keys)]);
    const before = await cacheGet(DAILY).catch(() => null);
    put(DAILY, before);

    const { revision, account, settings } = await readPortfolio(job.user_id);
    const st = { ...structuredClone(desk), account, settings };
    // Live prices and the chart download share Twelve Data's few requests a minute, so the download
    // waits until trading is done. Started together, it would keep the scan waiting past Supabase's limit.
    let download = null;
    const scan = await Promise.race([tooLong, scanDesk({ now: started, st, loadStocks: (...args) => { download = args; }, settings: skipStocks ? { ...settings, sectors: { ...settings.sectors, ...Object.fromEntries(STOCK_SECTORS.map((x) => [x.id, false])) } } : settings, followStocks: Object.values(loadLive().positions).filter((p) => p.asset === 'stock').map((p) => p.sym) })]);
    clearTimeout(timer);
    const saved = await savePortfolio(job.user_id, revision, st);

    // The research is good either way; the trades count only if they were saved.
    Object.assign(desk, { watch: { ...desk.watch, ...st.watch }, external: st.external, last: { groups: st.last.groups.map(({ id, brief }) => ({ id, brief: brief && { allowLong: brief.allowLong } })) } });
    if (saved) {
      desk.log = st.log.slice(0, 40);
      for (const a of tradeAlerts(scan.res.opened, scan.closed)) alert(a);
    }
    const once = (id, a) => { if (!sent[id]) { sent[id] = started; alert(a); } };
    for (const { key: id, alert: a } of signalAlerts(scan.res.groups, started)) once(id, a);
    for (const [id, at] of Object.entries(sent)) if (started - at > 8 * 24 * HOUR) delete sent[id];

    // Real trades before anything that can wait.
    if (wanted === 'auto') {
      const follow = saved ? st.account : (await readPortfolio(job.user_id)).account;
      await runLiveCycle({ now: started, account: follow, prices: scan.live, stockMarketOpen: scan.marketOpen });
    }
    ok = wanted !== 'auto' || loadLive().lastCycle?.ok !== false;
    note = [saved ? '' : 'Another device saved the portfolio first; its trades stand.', wanted === 'auto' ? loadLive().lastCycle?.text : '', ...scan.notices].filter(Boolean).join(' ');

    if (!scan.holds.groups.crypto && scan.cryptoMarket.BTC) {
      const found = await findRebounds({ now: started, account: st.account, cryptoMarket: scan.cryptoMarket, live: scan.live, holds: scan.holds, history: desk.rebounds });
      const { rebounds, fresh } = found(desk.rebounds);
      desk.rebounds = rebounds;
      for (const r of fresh) once(`rebound|${r.key}`, reboundAlert(r));
    }
    const after = localStorage.getItem(DAILY);
    if (after && after !== before) await cacheSet(DAILY, after);
    // Stock history arrives a few symbols a minute and is saved as it does.
    if (download) await Promise.race([refreshStockDaily(...download).catch(() => {}), new Promise((r) => setTimeout(r, Math.max(0, WORK_MS - (Date.now() - started))))]);
  } catch (e) {
    ok = false;
    note = String(e?.message ?? e);
  }
  clearTimeout(timer);
  state.fails = ok ? 0 : (state.fails ?? 0) + 1;
  if (state.fails === 3) alert({ title: 'Trading server problem', message: `The last 3 checks failed: ${note}`, priority: 5, url: '#/live' });
  await settled(10_000);

  const live = loadLive();
  if (!skipStocks) {
    const d = stockDataStatus();
    stocks = { at: started, ready: d.keySet && d.total > 0 && d.pending.length === 0 && !d.refreshing, set: d.keySet, loaded: d.loaded, total: d.total, error: d.error };
  }
  const end = {
    run, new_state: snapshot(), was_ok: ok, took: Date.now() - started, run_note: note,
    stop_live: wanted === 'auto' && live.mode === 'off', // the safety stop after failed orders
    new_status: {
      note, ok, phoneError, coinbase: key, stocks,
      runs: await rpc('desk_server_runs_summary').catch(() => null), log: desk.log.slice(0, 10),
      live: { positions: live.positions, log: live.log.slice(0, 20), lastCycle: live.lastCycle, account: live.account },
    },
  };
  for (let i = 0; ; i++) {
    try { await rpc('desk_server_end', end); break; } catch (e) { if (i === 2) throw e; await new Promise((r) => setTimeout(r, 1000)); }
  }
  return ok ? 'ok' : `problem: ${note}`;
}

export async function handle(req) {
  const token = req.headers.get('x-desk-token') ?? '';
  if (req.method !== 'POST' || !token || !(await rpc('desk_server_token_ok', { token }).catch(() => false))) return new Response('Not allowed', { status: 401 });
  const work = runDeskServer().then((r) => console.log(`desk: ${r}`), (e) => console.error(`desk failed: ${e?.message ?? e}`));
  if (globalThis.EdgeRuntime?.waitUntil) globalThis.EdgeRuntime.waitUntil(work); else await work;
  return new Response('Started', { status: 202 });
}
