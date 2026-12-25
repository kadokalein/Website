import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Area, AreaChart, ResponsiveContainer, XAxis, YAxis, Tooltip, CartesianGrid } from 'recharts';
import { useDesk } from '../desk/DeskProvider';
import { openRiskUsd } from '../desk/engine/account';
import { fmtPrice, fmtUsd, fmtPct } from '../desk/ui/format';
import { useCoinData } from '../hooks/useCryptoData';

function History({ rows, label }) {
  const intraday = rows.at(-1).time - rows[0].time < 2 * 86400000;
  const date = t => intraday ? new Date(t).toLocaleTimeString('en-US',{hour:'numeric'}) : new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  return <div className="h-48 mt-4" aria-label={label}>
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={rows} margin={{ top: 10, right: 6, bottom: 0, left: 6 }}>
        <defs><linearGradient id="priceWash" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#45dfc2" stopOpacity={0.31}/><stop offset="100%" stopColor="#45dfc2" stopOpacity={0}/>
        </linearGradient></defs>
        <CartesianGrid vertical={false} stroke="#293645" strokeDasharray="3 5"/>
        <XAxis dataKey="time" tickFormatter={date} minTickGap={48} tickMargin={9} tick={{fill:'#95a5b8',fontSize:11}} axisLine={false} tickLine={false} />
        <YAxis orientation="right" domain={['auto','auto']} width={75} tickFormatter={v => v >= 1000 ? fmtUsd(v,0) : fmtPrice(v)} tick={{fill:'#95a5b8',fontSize:11}} axisLine={false} tickLine={false}/>
        <Tooltip labelFormatter={t => new Date(t).toLocaleString()} formatter={v => [fmtPrice(v),label]} contentStyle={{background:'#101b27',border:'1px solid #37495c',borderRadius:12,fontSize:12}}/>
        <Area type="linear" dataKey="close" stroke="#45dfc2" strokeWidth={2.1} fill="url(#priceWash)" animationDuration={550} isAnimationActive={!window.matchMedia('(prefers-reduced-motion: reduce)').matches}/>
      </AreaChart>
    </ResponsiveContainer>
  </div>;
}

export function Allocation({ portfolio = false }) {
  const { state, summary, config, prices } = useDesk();
  const { account } = state;
  const invested = Object.values(account.positions).reduce((sum,p) => sum + p.qty * (prices[p.sym] ?? p.lastPrice ?? p.entry),0);
  const pct = n => summary.equity > 0 ? n * 100 / summary.equity : 0;
  return <section className="panel flex flex-col justify-between gap-5">
    <div className="flex items-center justify-between"><h2 className="eyebrow">Paper portfolio</h2>{portfolio ? <span className="muted">{Object.keys(account.positions).length} open</span> : <Link className="accent text-sm" to="/paper">Details ↗</Link>}</div>
    <div><strong className="figure">{fmtUsd(summary.equity)}</strong>
      <div className="muted mt-1">{fmtPct(summary.totalPct,2)} since inception</div></div>
    {[[ 'Invested', pct(invested), config.risk.maxInvestedPct ],['Estimated stop risk', pct(openRiskUsd(account)), config.risk.maxOpenRiskPct ]].map(([title,value,max]) =>
      <div key={title}><div className="flex justify-between gap-3 text-sm"><span>{title}</span><span>{value.toFixed(2)}% <span className="muted">/ {max}%</span></span></div>
        <div className="meter"><div style={{width:Math.min(100,value/max*100)+'%'}}/></div>
      </div>)}
    <Link to="/desk" className="desk-link">Review trading decisions <span>→</span></Link>
  </section>;
}

export function EquityHistory() {
  const { state } = useDesk();
  const rows = Object.entries(state.account.days).sort(([a],[b])=>a.localeCompare(b)).map(([day,d])=>({time:Date.parse(day),close:d.endEquity}));
  return <section className="panel"><h2 className="eyebrow">Daily equity · USD</h2>
    {rows.length > 1 ? <History rows={rows} label="Account"/> : <p className="muted mt-5">Your equity curve appears after two days of scans.</p>}
  </section>;
}

export function Market({ symbol, timeframe }) {
  const { candles, error, refresh } = useCoinData(symbol,timeframe);
  const [length,setLength] = useState(60);
  const rows = candles?.slice(-length) ?? [];
  const price = rows.at(-1)?.close;
  const change = price ? (price/rows[0].close-1)*100 : null;
  return <section className="panel min-w-0">
    <div className="flex items-center justify-between flex-wrap gap-2">
      <h2 className="eyebrow">{symbol} / USD · {timeframe}</h2>
      <div className="segment">{[30,60,120].map(n=><button key={n} aria-pressed={length===n} onClick={()=>setLength(n)}>{n} bars</button>)}</div>
    </div>
    <div className="mt-3 flex items-baseline gap-3 flex-wrap"><Link to={'/coin/'+symbol} className="figure">{fmtPrice(price)}</Link>
      {price && <span className={change<0?'text-rose-300':'accent'}>{fmtPct(change,2)}</span>}</div>
    {error && <button className="text-amber-300 text-sm" onClick={refresh}>Quote unavailable · Retry</button>}
    {rows.length ? <History rows={rows} label={symbol}/> : <div className="h-48 grid place-items-center muted">{error?'Waiting for fresh data':'Loading Coinbase candles…'}</div>}
  </section>;
}
