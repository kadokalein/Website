import { useState } from 'react';
import { Link } from 'react-router-dom';
import { COINS } from '../constants';
import { useCryptoScanner } from '../hooks/useCryptoScanner';
import { useCoinData } from '../hooks/useCryptoData';
import { computeRunScore } from '../utils/scoring';
import { fmtPrice, fmtPct } from '../desk/ui/format';
import AppNav from '../components/AppNav';
import WatchButton from '../components/WatchButton';
import TimeframeToggle from '../components/TimeframeToggle';
import { Market, Allocation } from '../components/Overview';

function Snapshot({coin,timeframe,select}) {
  const {symbol,name,color}=coin;
  const {candles,data,error,refresh}=useCoinData(symbol,timeframe);
  const values=candles?.slice(-30).map(c=>c.close) ?? [];
  const low=Math.min(...values), range=Math.max(...values)-low;
  const change=(values.at(-1)/values[0]-1)*100;
  const signal=data && computeRunScore(data);
  const points=values.map((v,i)=>[i*112/(values.length-1),36-(v-low)/(range||1)*32].join(',')).join(' ');
  return <article className="panel snapshot">
    <div className="flex items-center gap-3">
      <span className="token" style={{color, backgroundColor:color+'20'}}>{symbol.slice(0,3)}</span>
      <Link className="flex-1 hover:underline" to={'/coin/'+symbol}>{name} <span className="muted">{symbol}</span></Link>
      <WatchButton symbol={symbol}/>
    </div>
    {error && <button className="text-amber-300 text-xs mt-4" onClick={refresh}>Refresh failed · Retry</button>}
    {data ? <>
      <button className="w-full flex items-center justify-between my-5 text-left gap-2" onClick={select} aria-label={'Show '+symbol+' on main chart'}>
        <div><div className="text-2xl font-medium tracking-tight">{fmtPrice(values.at(-1))}</div>
          <span className={change<0?'text-rose-300 text-xs':'accent text-xs'}>{fmtPct(change,2)} · 30 bars</span></div>
        <svg viewBox="0 0 112 40" className="w-[35%]" aria-hidden="true"><polyline className="trace" points={points} fill="none" stroke={change<0?'#fb879c':'#45dfc2'} strokeWidth="2" strokeLinejoin="round"/></svg>
      </button>
      <div className="border-t border-slate-700/60 pt-3 flex justify-between muted">
        <span>{({'BUY TRIGGERED':'Trigger met',WATCH:'Watch','NO SIGNAL':'No signal','LOW QUALITY':'Weak setup'})[signal.signal]} · {signal.score}/100</span>
        <Link className="accent" to={'/coin/'+symbol}>Analysis ↗</Link>
      </div></> : !error && <div className="placeholder"/>}
  </article>;
}

export default function Dashboard() {
  const [tf,setTf]=useState('4H');
  const [core,setCore]=useState(false);
  const [focus,setFocus]=useState('BTC');
  const {topCoins, scanning, scanned, total, refresh, fetchErrors, lastUpdated}=useCryptoScanner(tf,6);
  const failed=!scanning && !topCoins.length && scanned>0;
  const coins=core || failed ? COINS : topCoins;
  return <div className="min-h-screen">
    <AppNav/>
    <main className="mx-auto max-w-7xl px-4 sm:px-6 py-7 space-y-6">
      <div className="flex flex-wrap justify-between items-center gap-3">
        <h1>Market overview</h1><TimeframeToggle value={tf} onChange={setTf}/>
      </div>
      <div className="overview">
        <Market key={focus+tf} symbol={focus} timeframe={tf}/><Allocation/>
      </div>
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div><h2 className="text-xl font-semibold">Crypto scanner</h2>
          <p className="muted mt-1">{scanning ? 'Scanning '+scanned+' of '+total : failed ? 'Scan unavailable · showing core assets' : (scanned-fetchErrors)+' assets ranked · '+(lastUpdated?.toLocaleTimeString() ?? 'starting')}{fetchErrors>0 && ' · '+fetchErrors+' unavailable'}</p>
        </div>
        <div className="flex gap-3 items-center">
          <div className="segment"><button aria-pressed={!core} onClick={()=>setCore(false)}>Top setups</button><button aria-pressed={core} onClick={()=>setCore(true)}>Core 5</button></div>
          <button className="accent text-sm disabled:opacity-50" disabled={scanning} onClick={refresh}>↻ Rescan</button>
        </div>
      </div>
      {scanning && <div className="meter"><div style={{width:scanned/total*100+'%'}}/></div>}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {coins.length ? coins.map(coin=><Snapshot key={coin.symbol+tf} coin={coin} timeframe={tf} select={()=>{setFocus(coin.symbol);window.scrollTo({top:0});}}/>)
          : [1,2,3].map(i=><div className="panel placeholder" key={i}/>)}
      </div>
      <details className="muted"><summary>How rankings work</summary>
        <p className="mt-3">Volume contributes 35 points, MACD 25, RSI 20, Bollinger Bands 10 and ATR 10. Select a price to compare its chart above. Scanner scores can change during a candle. The desk runs separate daily checks before opening trades.</p>
      </details>
    </main>
  </div>;
}
