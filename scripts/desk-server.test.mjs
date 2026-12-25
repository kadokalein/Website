// Tests of the server desk with a stand-in database, market and Coinbase. No real request is made.
//   npm run build:server && node --test scripts/desk-server.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';

const H = 3_600_000, USER = '00000000-0000-4000-8000-000000000001';
const pk = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
const settings = { SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'x.y.z', COINBASE_KEY_JSON: JSON.stringify({ id: 'test-key', privateKey: pk }), TWELVE_DATA_KEY: '' };
globalThis.Deno = { env: { get: (k) => settings[k] } };

const world = {};
function reset() {
  Object.assign(world, {
    row: { enabled: true, live_mode: 'off', notify: { ntfy: { enabled: true, alertTopic: `pp-a-${'a'.repeat(22)}`, replyTopic: `pp-r-${'b'.repeat(22)}` }, events: { paperTrades: true, liveTrades: true, signals: false } } },
    state: {}, lease: null, status: null, cache: {}, claims: {}, ends: [],
    portfolio: { revision: 1, portfolio: { account: { version: 1, startBalance: 5000, cash: 5000, positions: {}, trades: [], days: [], signals: {}, createdAt: Date.now() - 9e8, lastUpdate: Date.now() - 1000 }, settings: { auto: true, shorts: false, sectors: {} } } },
    cash: 1000, coins: {}, orders: [], posts: [], alerts: [], hook: null,
  });
}
const json = (v, status = 200) => new Response(v === undefined ? '' : JSON.stringify(v), { status });

function database(url, body, method) {
  const path = url.pathname.replace('/rest/v1/', '');
  if (path === 'rpc/desk_server_token_ok') return json(body.token === 'good');
  if (path === 'rpc/desk_server_begin') {
    if (!world.row.enabled || world.lease) return json(null);
    world.lease = body.run;
    return json({ user_id: USER, live_mode: world.row.live_mode, notify: world.row.notify, state: structuredClone(world.state) });
  }
  if (path === 'rpc/desk_server_save') {
    if (world.saveFails) return json({ message: 'down' }, 500);
    if (world.lease !== body.run) return json('lost');
    world.state = body.new_state;
    return json(world.row.enabled ? world.row.live_mode : 'off');
  }
  if (path === 'rpc/desk_server_end') {
    world.lease = null; world.ends.push(body);
    if (!world.crash) world.state = body.new_state;
    world.status = body.new_status;
    if (body.stop_live) world.row.live_mode = 'off';
    return json(true);
  }
  if (path === 'rpc/desk_server_runs_summary') return json({ week: 1, week_ok: 1 });
  if (path === 'desk_server_cache') {
    if (method === 'POST') { world.cache[body.key] = body.value; return json(); }
    const v = world.cache[url.searchParams.get('key').slice(3)];
    return json(v ? [{ value: v }] : []);
  }
  if (path === 'paper_portfolios') {
    if (method === 'GET') return json([structuredClone(world.portfolio)]);
    if (Number(url.searchParams.get('revision').slice(3)) !== world.portfolio.revision) return json([]);
    world.portfolio = structuredClone(body);
    return json([body]);
  }
  if (path === 'live_trade_claims') {
    const id = method === 'POST' ? body.trade_id : url.searchParams.get('trade_id').slice(3);
    if (method === 'GET') return json(world.claims[id] ? [{ device_id: world.claims[id] }] : []);
    assert.equal(body.user_id, USER);
    if (world.claims[id]) return json({ code: '23505', message: 'duplicate' }, 409);
    world.claims[id] = body.device_id;
    return json();
  }
  throw new Error(`database: ${method} ${path}`);
}

function coinbase(url, body, method) {
  const path = url.pathname.replace('/api/v3/brokerage', '');
  if (path === '/market/products') return json({ products: url.searchParams.getAll('product_ids').map((product_id) => ({ product_id, price: '100' })) });
  if (path.startsWith('/market/products/')) {
    const step = { ONE_HOUR: H, FOUR_HOUR: 4 * H, ONE_DAY: 24 * H }[url.searchParams.get('granularity')] / 1000;
    const out = [];
    for (let t = Math.floor(url.searchParams.get('end') / step) * step; t >= url.searchParams.get('start'); t -= step) out.push({ start: String(t), open: '100', high: '101', low: '99', close: String(100 + Math.sin(t) / 5), volume: '10' });
    return json({ candles: out });
  }
  if (path === '/key_permissions') return json({ can_view: true, can_trade: true, can_transfer: false });
  if (path === '/accounts') return json({ accounts: [{ currency: 'USD', available_balance: { value: String(world.cash) } }, ...Object.entries(world.coins).map(([currency, v]) => ({ currency, available_balance: { value: String(v) } }))] });
  if (path === '/portfolios') return json({ portfolios: [{ type: 'DEFAULT', uuid: 'p' }] });
  if (path === '/portfolios/p') return json({ breakdown: { portfolio_balances: { total_balance: { value: '1000', currency: 'USD' } } } });
  if (path.startsWith('/products/')) return json({ product_type: 'SPOT', status: 'online', base_increment: '0.0001', price_increment: '0.01', quote_min_size: '1' });
  if (path === '/orders/historical/batch') return json({ orders: world.orders });
  if (path.startsWith('/orders/historical/')) return json({ order: world.orders.find((o) => o.order_id === path.split('/').pop()) });
  assert.equal(method, 'POST');
  world.posts.push({ path, ...body });
  if (path === '/orders/batch_cancel') return json({ results: [] });
  const c = body.order_configuration, sym = body.product_id.replace('-USD', '');
  const order = { order_id: `o${world.orders.length}`, client_order_id: body.client_order_id, side: body.side, status: 'OPEN', total_fees: '0' };
  if (c.market_market_ioc) {
    const qty = body.side === 'BUY' ? c.market_market_ioc.quote_size / 100 : Number(c.market_market_ioc.base_size);
    Object.assign(order, { status: 'FILLED', filled_size: String(qty), average_filled_price: '100', filled_value: String(qty * 100) });
    const way = body.side === 'BUY' ? 1 : -1;
    world.coins[sym] = (world.coins[sym] ?? 0) + way * qty; world.cash -= way * qty * 100;
  }
  world.orders.push(order);
  if (world.dropAnswer === body.side) throw new TypeError('connection lost');
  return json({ success: true, success_response: { order_id: order.order_id } });
}

globalThis.fetch = async (input, { method = 'GET', body } = {}) => {
  const url = new URL(input), data = body ? JSON.parse(body) : undefined;
  if (url.hostname === 'db.test') return database(url, data, method);
  if (url.hostname === 'api.coinbase.com') { world.hook?.(url, data, method); return coinbase(url, data, method); }
  if (url.hostname === 'ntfy.sh') { world.alerts.push(data); return json({ time: 1 }); }
  return json({}, 503); // news and sentiment: unavailable
};
const { runDeskServer, handle } = await import('../supabase/functions/desk-server/bundle.js');

const paper = (id, sym = 'SOL') => { world.portfolio.portfolio.account.positions[sym] = { id, sym, dir: 1, asset: 'crypto', sector: 'crypto', qty: 5, entry: 100, stop: 90, initialStop: 90, notional: 500, entryTime: Date.now(), signalBar: Date.now(), lastPrice: 100, high: 100, low: 100, fees: 0, meta: {} }; world.portfolio.revision++; };
const buys = () => world.posts.filter((p) => p.side === 'BUY');
const sells = () => world.posts.filter((p) => p.side === 'SELL' && p.order_configuration.market_market_ioc);
async function liveOn() { reset(); world.row.live_mode = 'auto'; assert.equal(await runDeskServer(), 'ok'); await new Promise((r) => setTimeout(r, 5)); }

test('the web address does nothing without the password', async () => {
  reset();
  assert.equal((await handle(new Request('https://x.test', { method: 'POST', headers: { 'x-desk-token': 'bad' } }))).status, 401);
  assert.equal((await handle(new Request('https://x.test', { method: 'POST' }))).status, 401);
  assert.equal(world.ends.length, 0);
});
test('paper mode scans, saves the portfolio and never sends an order', async () => {
  reset(); paper('p1');
  assert.equal(await runDeskServer(), 'ok');
  assert.equal(world.portfolio.revision, 3);
  assert.deepEqual(world.status.coinbase.trade, true);
  assert.equal(world.posts.length, 0);
  assert.ok(!JSON.stringify([world.state, world.status, world.cache]).includes('PRIVATE KEY'));
});
test('switching live on does not buy trades that were already open', async () => {
  reset(); paper('old'); await new Promise((r) => setTimeout(r, 5)); world.row.live_mode = 'auto';
  await runDeskServer();
  assert.equal(buys().length, 0);
});
test('a new trade is bought once, with a stop order, then sold when the desk closes it', async () => {
  await liveOn(); paper('p2');
  await runDeskServer(); await runDeskServer();
  assert.equal(buys().length, 1);
  assert.ok(Number(buys()[0].order_configuration.market_market_ioc.quote_size) <= 200, 'within 20%');
  assert.equal(world.posts.filter((p) => p.order_configuration?.stop_limit_stop_limit_gtc).length, 1);
  assert.equal(world.claims.p2, 'server');
  assert.ok(world.alerts.some((a) => /Live trade placed/.test(a.title)));
  const acc = world.portfolio.portfolio.account;
  delete acc.positions.SOL; acc.trades.push({ id: 'p2', sym: 'SOL', reason: 'Trailing channel exit', exitTime: Date.now() }); world.portfolio.revision++;
  await runDeskServer(); await runDeskServer();
  assert.equal(sells().length, 1);
  assert.deepEqual(world.state.live.positions, {});
});
test('a trade another device claimed is not bought', async () => {
  await liveOn(); paper('p3'); world.claims.p3 = 'phone';
  await runDeskServer();
  assert.equal(buys().length, 0);
});
test('no order is sent when its record cannot be saved', async () => {
  await liveOn(); paper('p4'); world.saveFails = true;
  await runDeskServer(); world.saveFails = false;
  assert.equal(world.posts.length, 0);
});
test('switching live off during a check stops the buy', async () => {
  await liveOn(); paper('p5');
  world.hook = (url) => { if (url.pathname.endsWith('/products/SOL-USD')) world.row.live_mode = 'off'; };
  await runDeskServer();
  assert.equal(buys().length, 0);
});
test('a lost answer or a crash after a buy never buys twice', async () => {
  await liveOn(); paper('p6'); world.dropAnswer = 'BUY'; world.crash = true;
  await runDeskServer();
  assert.equal(world.state.live.positions.SOL.status, 'pending'); // saved before the order went out
  world.dropAnswer = null; world.crash = false;
  await runDeskServer(); await runDeskServer();
  assert.equal(buys().length, 1);
  assert.equal(world.state.live.positions.SOL.status, 'open');
  assert.ok(world.state.live.positions.SOL.stopOrderId);
});
test('a lost answer after a sell never sells coins the owner holds separately', async () => {
  await liveOn(); paper('p7'); await runDeskServer(); world.coins.SOL += 50;
  const acc = world.portfolio.portfolio.account;
  delete acc.positions.SOL; acc.trades.push({ id: 'p7', sym: 'SOL', reason: 'Stop', exitTime: Date.now() }); world.portfolio.revision++;
  world.dropAnswer = 'SELL'; await runDeskServer(); world.dropAnswer = null;
  await runDeskServer(); await runDeskServer();
  assert.equal(sells().length, 1);
  assert.deepEqual(world.state.live.positions, {});
});
test('three failed orders in a row switch live trading off', async () => {
  await liveOn();
  for (const [i, sym] of ['SOL', 'ETH', 'XRP'].entries()) { world.hook = (u, b, m) => { if (m === 'POST') throw Object.assign(new Error('x')); }; paper(`f${i}`, sym); }
  world.hook = null; const real = globalThis.fetch;
  globalThis.fetch = async (u, o = {}) => (o.method === 'POST' && String(u).endsWith('/orders') ? json({ success: false, error_response: { message: 'no' } }) : real(u, o));
  await runDeskServer(); globalThis.fetch = real;
  assert.equal(world.row.live_mode, 'off');
});
