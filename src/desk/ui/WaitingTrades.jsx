// "Waiting to trade": a card for every trade the desk has lined up but not placed. A card opens
// the chart and the full work-up; its green button places the trade now, at the current price.
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useDesk } from '../DeskProvider';
import { equity } from '../engine/account';
import { authorizedSize } from '../engine/budget';
import { usMarketStatus } from '../data/usMarket';
import { loadLive, onLive } from '../live/liveStore';
import DeskChart from './DeskChart';
import { Checklist } from './AnalystReports';
import { CoinChip } from './atoms';
import { fmtUsd, fmtPrice, fmtPct, coinMeta, timeAgo } from './format';

const shareText = (n) => (n >= 100 ? n.toFixed(1) : n >= 1 ? n.toFixed(2) : n.toPrecision(3));
const unit = (o, n) => (o.asset === 'stock' ? (shareText(n) === '1.00' ? 'share' : 'shares') : o.sym);
const STATUS = { price: 'Waiting for a dip', close: 'Waiting for a breakout', ready: 'Approved, on hold' };

function numbers(order, { account, prices, config }) {
  const price = prices[order.sym] ?? order.price ?? order.lastClose;
  const usd = authorizedSize({ equity: equity(account, prices), cash: account.cash, shares: order.shares, price, rules: config.risk });
  const stop = order.plan.stopFixed ? order.plan.stop : price - order.dir * order.plan.stopDist;
  return { price, live: prices[order.sym] != null || order.price != null, usd, shares: usd / price, stop, away: (order.trigger / price - 1) * 100 };
}

function Authorize({ order, n, busy, onAuthorize }) {
  const market = order.asset === 'stock' ? usMarketStatus() : null;
  const why = market && !market.open ? market.label : n.usd < 10 ? 'Not enough cash for this trade' : null;
  return <div>
    <button type="button" className="td-authorize" disabled={!!why || busy != null} onClick={() => onAuthorize(order)}
      aria-label={`Authorize ${order.sym} now at the current price`}>
      {busy === order.key ? 'Placing…' : 'Authorize'}
    </button>
    {why && <small className="td-why">{why}</small>}
  </div>;
}

function OrderCard({ order, n, busy, onOpen, onAuthorize, result }) {
  const name = coinMeta(order.sym).name;
  return <article className="td-order">
    <button type="button" className="td-order-open" onClick={onOpen} aria-label={`Open the ${order.sym} chart and details`}>
      <span className="td-order-top"><CoinChip sym={order.sym}/><span><b>{order.sym}</b><small>{name !== order.sym ? name : order.sectorLabel}</small></span><span className="td-order-go" aria-hidden="true">›</span></span>
      <span className="td-tag">{STATUS[order.status]}</span>
      <span className="td-order-prices">
        <span><small>{n.live ? 'Now' : 'Last close'}</small><b>{fmtPrice(n.price)}</b></span>
        <span><small>{order.status === 'ready' ? 'Planned' : order.status === 'close' ? 'Needs a close above' : 'Waiting for'}</small><b>{fmtPrice(order.trigger)}</b></span>
      </span>
      <small>{order.status === 'ready' ? `On hold: ${order.waitingFor}` : `${Math.abs(n.away).toFixed(1)}% ${n.away >= 0 ? 'above' : 'below'} the ${n.live ? 'current' : 'last'} price`}</small>
      <span className="td-order-size">{shareText(n.shares)} {unit(order, n.shares)} <small>≈ {fmtUsd(n.usd)}</small></span>
    </button>
    <Authorize order={order} n={n} busy={busy} onAuthorize={onAuthorize}/>
    {result && <p role="alert" className="td-result bad">{result}</p>}
  </article>;
}

function Details({ order, n, busy, realMoney, onAuthorize, onClose, result }) {
  const ref = useRef(null);
  useEffect(() => { const d = ref.current; d.showModal(); return () => d.close(); }, []);
  const i = order.indicators ?? {};
  const facts = [
    [n.live ? 'Current price' : 'Last close', fmtPrice(n.price)],
    [order.status === 'close' ? 'Breakout line' : 'Desk’s price', fmtPrice(order.trigger)],
    ['Size if authorized', `${shareText(n.shares)} ${unit(order, n.shares)} · ${fmtUsd(n.usd)}`],
    ['Stop if authorized', `${fmtPrice(n.stop)} (${fmtPct((n.stop / n.price - 1) * 100)})`],
    ['Loss at the stop', `about ${fmtUsd(Math.abs(n.price - n.stop) * n.shares)} before costs`],
    ['Sector', order.sectorLabel],
    ['Daily RSI (14)', i.rsi?.toFixed(0) ?? '—'],
    ['Volume', i.volRatio != null ? `${i.volRatio.toFixed(1)}× normal` : '—'],
    ['30-day change', fmtPct(i.ret30)],
    ['Daily range', i.atrPct != null ? `${i.atrPct.toFixed(1)}%` : '—'],
    ['50-day average', fmtPrice(i.ema50)],
    ...(order.since ? [['On the list', `since ${timeAgo(order.since)}`]] : []),
  ];
  return <dialog ref={ref} className="td-dialog" aria-labelledby="waiting-title" onClose={onClose} onClick={(e) => { if (e.target === ref.current) onClose(); }}>
    <div className="td-dialog-body">
      <div className="td-line"><h2 id="waiting-title">{coinMeta(order.sym).name} {coinMeta(order.sym).name !== order.sym && <small>{order.sym}</small>}</h2>
        <button type="button" className="td-close" onClick={onClose} aria-label="Close">✕</button></div>
      <p><b>{order.setup}.</b> {order.reason}{order.reason && !/[.!?]$/.test(order.reason) ? '.' : ''} The desk is waiting for {order.waitingFor}{order.status === 'ready' ? '' : ` at ${fmtPrice(order.trigger)}`}.</p>
      <DeskChart sym={order.sym} plan={order.plan} height={320}/>
      <dl className="td-facts">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {order.plan.exitRule && <p>{order.plan.exitRule}.</p>}
      <div className="td-checks">
        <Checklist title="Must pass" hint="Failed price checks are what the desk is waiting for" items={order.must}/>
        <Checklist title="Supporting chart work" hint="informs, does not veto" items={order.scored}/>
      </div>
      <div className="td-dialog-foot">
        <p>{order.status === 'ready' ? 'Authorizing places this trade now at the current price.' : 'Authorizing buys now, before the desk’s own rule is met. The backtests only cover trades that waited for it.'}{realMoney && <b> Real money is on: this also buys it on Coinbase.</b>}</p>
        <Authorize order={order} n={n} busy={busy} onAuthorize={onAuthorize}/>
      </div>
      {result && <p role="alert" className="td-result bad">{result}</p>}
    </div>
  </dialog>;
}

export default function WaitingTrades() {
  const { state, status, prices, actions, config } = useDesk();
  const [open, setOpen] = useState(null);
  const [busy, setBusy] = useState(null);
  const [failed, setFailed] = useState({});   // key → why it was not placed
  const [placed, setPlaced] = useState(null);
  const [live, setLive] = useState(loadLive);
  useEffect(() => onLive(setLive), []);

  const orders = (state.last?.waiting ?? []).filter((o) => !state.account.positions[o.sym]);
  const ctx = { account: state.account, prices, config };
  const current = orders.find((o) => o.key === open);

  async function authorize(order) {
    setBusy(order.key); setPlaced(null); setFailed({});
    try {
      const res = await actions.authorize(order.key);
      if (res.ok) { setPlaced(res.message); setOpen(null); } else setFailed({ [order.key]: res.message });
    } catch {
      setFailed({ [order.key]: 'Something went wrong. Check your Portfolio before trying again.' });
    } finally { setBusy(null); }
  }

  return <section className="td-box td-waiting" aria-labelledby="waiting-heading">
    <div className="td-line"><h2 id="waiting-heading">Waiting to trade{orders.length > 0 && <small> {orders.length}</small>}</h2>
      {live.mode !== 'off' && <span className="td-tag td-real">Real money is on</span>}</div>
    <p>Trades the desk has lined up. Authorize one to buy it now at the current price instead of waiting.{' '}
      {live.mode !== 'off' ? 'This also buys it with real money on Coinbase, sized to your Coinbase balance.' : <>It trades your paper account, and real money too on any device where <Link to="/live">Auto Trade</Link> is on.</>}</p>
    {placed && <p role="status" className="td-result">{placed} <Link to="/paper">See it in your portfolio</Link></p>}
    {orders.length ? <div className="td-orders">{orders.map((o) => <OrderCard key={o.key} order={o} n={numbers(o, ctx)} busy={busy}
      result={open ? null : failed[o.key]} onOpen={() => setOpen(o.key)} onAuthorize={authorize}/>)}</div>
      : <p className="td-none">{status.error ? 'The last scan failed, so there is nothing to show.' : state.last?.waiting ? 'Nothing is waiting right now. Setups appear here when a price gets close to the desk’s entry.' : 'Waiting trades appear after the next scan.'}</p>}
    {current && <Details key={current.key} order={current} n={numbers(current, ctx)} busy={busy} realMoney={live.mode !== 'off'} result={failed[current.key]} onAuthorize={authorize} onClose={() => setOpen(null)}/>}
  </section>;
}
