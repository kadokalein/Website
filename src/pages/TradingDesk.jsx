import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Area, AreaChart, ResponsiveContainer, Tooltip, ReferenceDot, YAxis, XAxis } from 'recharts';
import AppNav from '../components/AppNav';
import { useDesk } from '../desk/DeskProvider';
import { timeAgo, fmtPct, fmtPrice, coinMeta } from '../desk/ui/format';
import BriefingPanel from '../desk/ui/BriefingPanel';
import ScoutBoard from '../desk/ui/ScoutBoard';
import AnalystReports from '../desk/ui/AnalystReports';
import RadarPanel from '../desk/ui/RadarPanel';
import DeskGuide from '../desk/ui/DeskGuide';
import DeskChart from '../desk/ui/DeskChart';
import WaitingTrades from '../desk/ui/WaitingTrades';
import example from '../desk/ui/dogeReplay.json';
import { FOUR } from '../desk/engine/rebound';
import './TradingDesk.css';

const tabs=['Overview','Research','History','DOGE replay'];
const reports={'Market briefing':BriefingPanel,'All scans':ScoutBoard,'Entry checks':AnalystReports,'Radar':RadarPanel,'Strategy':DeskGuide};
const stamp=t=>new Date(t).toLocaleString('en-US',{timeZone:'UTC',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})+' UTC';
const quote=p=>p>0 && p<1 ? '$'+p.toFixed(6).replace(/0+$/,'') : fmtPrice(p);

function Trace({points, marker, daily=false}) {
  if(!points?.length) return null;
  const date=t=>new Date(t).toLocaleDateString('en-US',{timeZone:'UTC',month:'short',day:'numeric'});
  const mark=points.find(p=>p.time===marker);
  return <div className="td-trace">
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={points} margin={{top:12,bottom:0,left:24,right:24}}>
        <defs><linearGradient id="deskWash" x1="0" y1="0" x2="0" y2="1"><stop stopColor="#58e1c5" stopOpacity=".28"/><stop offset="1" stopColor="#58e1c5" stopOpacity="0"/></linearGradient></defs>
        <YAxis hide domain={['auto','auto']}/>
        <XAxis dataKey="time" axisLine={false} tickLine={false} tick={{fill:'#95aac1',fontSize:11}} tickFormatter={date} interval={0} ticks={[points[0].time,points.at(-1).time]}/>
        <Tooltip formatter={v=>[quote(v),'Close']} labelFormatter={daily?date:stamp} contentStyle={{background:'#0b1521',border:'1px solid #304354',borderRadius:10,fontSize:12}}/>
        <Area dataKey="close" stroke="#5ce3c5" fill="url(#deskWash)" strokeWidth={2.3} animationDuration={430} isAnimationActive={!window.matchMedia('(prefers-reduced-motion: reduce)').matches}/>
        {mark && <ReferenceDot x={mark.time} y={mark.close} r={5} fill="#ffbc67" stroke="#101b27" strokeWidth={2}/>}
      </AreaChart>
    </ResponsiveContainer>
  </div>;
}

const steps=[
  ['The selloff','Dec 15 · Daily close','DOGE lost 9% over the week. Daily RSI was 28.9. Bitcoin was below its 200-day average, so the desk was waiting for a breakout.',Date.UTC(2026,11,16)],
  ['A rebound worth watching','Dec 16 · 20:00 UTC','Buyers defended $0.04255 twice. The four-hour candle closed near its high at $0.04359. This is the first watch alert. A new low would cancel it.',Date.UTC(2026,11,16,20)],
  ['Buyers followed through','Dec 17 · 00:00 UTC','DOGE closed at $0.04402, above the alert candle’s $0.04368 high. The recovery strengthened. The daily breakout rules still blocked a buy.',Date.UTC(2026,11,17)],
  ['Three days later','Dec 19 · 20:00 UTC','A hypothetical entry at the next open of $0.04357 and exit at $0.04981 returned 12.1% after modeled costs. This exit was unknown at the alert.',Date.UTC(2026,11,19,20)]
];
function Replay(){
  const [step,setStep]=useState(1);
  const [title,when,body,end]=steps[step];
  const points=example.map(([time,,,,close])=>({time:time+FOUR,close})).filter(p=>p.time<=end);
  return <section className="td-box td-replay">
    <div className="td-line"><span className="td-tag">Historical replay · December 2026</span><span> DOGE / USD</span></div>
    <div className="td-steps">{['Selloff','Watch','Follow-through','Outcome'].map((s,i)=><button key={s} aria-pressed={step===i} onClick={()=>setStep(i)}>{s}</button>)}</div>
    <div className="td-split"><div aria-live="polite"><small>{when}</small><h2>{title}</h2><p>{body}</p>
      <button className="td-action" onClick={()=>setStep((step+1)%4)}>{step===3?'Start again ↺':'Next step →'}</button></div>
      <div><div className="td-line"><b>{quote(points.at(-1).close)}</b><small>4h closes · Coinbase</small></div>
        <Trace key={step} points={points} marker={steps[1][3]}/></div>
    </div>
    {step===3 && <p>With the stricter simulation, entry came after confirmation at $0.04402. The target at $0.04696 returned 4.57% net. No order was sent.</p>}
    <p className="td-foot">Original watch rule. Across nine coins, 25 of 82 alerts had positive 72-hour returns after estimated costs. The average was −2.47%. The test includes this example.</p>
  </section>;
}

function decision(state,status,flags){
  const groups=state.last?.groups ?? [];
  const all=groups.flatMap(g=>g.analyses??[]);
  const fills=all.filter(a=>a.sizeUsd);
  const approved=all.filter(a=>a.decision!=='REJECT');
  const held=Object.keys(state.account.positions);
  const crypto=groups.find(g=>g.id==='crypto');
  if(status.error) return ['Scan interrupted','The last scan failed. Previous results may be stale. See data status below.'];
  if(!state.last) return ['Reading the market',status.detail || 'Waiting for the first scan to finish.'];
  if(!groups.some(g=>g.scouts?.length)) return ['No fresh scan','Check your data sources and enabled sectors.'];
  if(fills.length) return ['Paper trade opened',fills.map(a=>a.sym).join(', ')+' passed the entry checks. See the exit plan in Research.'];
  if(approved.length) return ['Signal on hold',approved[0].sym+' · '+(approved[0].note ?? 'Waiting for execution checks.')];
  if(flags.length) return ['Rebound on watch',(flags.length===1?flags[0].sym+' recovered':flags.length+' assets recovered')+' from a recent low. These alerts do not open positions.'];
  if(held.length) return ['Managing positions','Monitoring '+held.join(', ')+'. No new entry qualified this scan.'];
  if(all.some(a=>a.waiting)) return ['Waiting for a pullback','A stock setup is waiting for its limit price.'];
  if(crypto?.brief?.regime?.distAnchorPct<0 && !crypto.brief.allowLong) return ['Waiting for a breakout','Bitcoin is below its '+crypto.brief.regime.anchorLabel+'. Crypto breakout buys are paused. Rebound alerts run separately.'];
  return ['No new entry','No setup cleared every entry check. Select an asset below to see what is missing.'];
}

function explanation(s,g,d,a,flag){
  if(d?.stale) return ['Data on hold',d.stale];
  if(s.held) return ['Position open','The desk is monitoring the exit plan. See Entry checks in Research.'];
  if(a) return [a.sizeUsd?'Opened on paper':a.waiting?'Waiting for price':a.decision==='REJECT'?'Entry declined':'Approved',a.note ?? a.summary];
  if(flag?.plan) return ['Rebound watch',flag.plan.state+'. '+(flag.market===false
    ? 'Bitcoin did not bounce after a three-day drop of at least 5%.'
    : 'See History for the simulated entry and exit checks.')];
  if(flag) return [flag.confirmed?'Follow-through observed':'Rebound watch',flag.confirmed ?
    'A four-hour candle closed above '+quote(flag.high)+'. The breakout strategy still has separate entry checks.' :
    'Watch for a four-hour close above '+quote(flag.high)+'. A retest of '+quote(flag.low)+' cancels this alert.'];
  if(s.verdict==='WATCH') return ['On watch',s.reason+'. Waiting for '+s.trigger+'.'];
  if(g.kind==='crypto' && d){
    if(!g.brief?.allowLong && g.brief?.regime?.distAnchorPct<0) return ['Trend filter blocked','Bitcoin must recover above its '+g.brief.regime.anchorLabel+'. '+s.sym+' also needs a daily close above both its prior 20-day high and its 50-day average.'];
    if(!g.brief?.allowLong) return ['Market filter blocked','Check the market briefing for the current restriction.'];
    return ['Waiting for a breakout','The daily close must clear '+quote(Math.max(d.ema50,d.high))+' to pass the trend and range checks. The desk then checks fees and entry price.'];
  }
  return ['Waiting',s.reason];
}

function Explorer({groups,flags,selected,pick,filter,setFilter}){
  const {state}=useDesk();
  const [chart,showChart]=useState(false);
  const rows=groups.flatMap(g=>(g.scouts??[]).map(s=>{
    const a=g.analyses?.find(x=>x.sym===s.sym), flag=flags.find(r=>r.sym===s.sym);
    const score=a?.sizeUsd?6:flag?5:s.held?4:a?3:s.verdict==='WATCH'?2:0;
    return {s,g,a,flag,score,d:state.last.snapshots?.[s.sym]};
  })).sort((x,y)=>y.score-x.score);
  const matches=rows.filter(({s})=>(s.sym+' '+coinMeta(s.sym).name).toLowerCase().includes(filter.trim().toLowerCase()));
  const row=matches.find(x=>x.s.sym===selected)??matches[0];
  const {s,g,d,a,flag}=row??{};
  const [label,why]=row?explanation(s,g,d,a,flag):[];
  const intraday=flag && state.last?.charts?.[s.sym];
  const points=intraday ?? d?.points;
  return <section className="td-box td-explorer">
    <div className="td-list">
      <h2>Asset review</h2>
      <input type="search" aria-label="Find an asset" placeholder="Search symbols or names" value={filter} onChange={e=>{setFilter(e.target.value);showChart(false);}}/>
      <div className="td-scroll">{matches.map(x=><button key={x.g.id+x.s.sym} aria-pressed={x===row} onClick={()=>{pick(x.s.sym);showChart(false);}}>
        <b>{x.s.sym}</b><span>{x.a?.sizeUsd?'Opened':x.flag?'Rebound':x.s.held?'Holding':x.a?'Reviewed':x.s.verdict==='WATCH'?'Watch':'Waiting'}</span><span>›</span>
      </button>)}</div>
    </div>
    {row?<div className="td-focus" key={s.sym}>
      <div className="td-line"><h2>{coinMeta(s.sym).name} <small> {s.sym}</small></h2><span className="td-tag">{label}</span></div>
      <p>{why}</p>
      {points?.length>0 && <><div className="td-line"><b>{quote(points.at(-1).close)}</b><small>{intraday?'4h close · '+stamp(points.at(-1).time):points.length+' daily closes · '+new Date(d.time).toISOString().slice(0,10)}</small></div>
      <Trace points={points} daily={!intraday} marker={flag?.time}/></>}
      <details><summary>What the indicators mean</summary>
        {d && <p>Daily RSI (14) is {d.rsi?.toFixed(1)??'unavailable'}. {g.kind==='crypto'?'RSI affects ranking. It cannot veto a breakout by itself. Shorter timeframes can disagree.':''}</p>}
        {g.kind==='crypto' && d && <p>Prior 20-day high {quote(d.high)} · 50-day exponential average {quote(d.ema50)}. A rebound watch requires a weak week, low daily RSI and a strong four-hour recovery from a 24-hour low.</p>}
        {flag && <p>Watch triggered {stamp(flag.time)} at {quote(flag.price)}. {g.brief?.regime?.distAnchorPct<0?'Bitcoin is below its long-term average, so the desk has paused breakout buys.':''}</p>}
        {!flag && <p>{s.reason}</p>}
      </details>
      <button className="td-link" onClick={()=>showChart(!chart)}>{chart?'Hide technical chart':'Open technical chart ↗'}</button>
      {chart && <DeskChart sym={s.sym} plan={a?.plan} position={state.account.positions[s.sym]}/>}
    </div>:<div className="td-empty">{rows.length?'No match in the current scan.':'Assets appear after the first successful scan.'}</div>}
  </section>;
}

function Plan({plan}){
  return <div className="td-plan">
    <b>{plan.state}</b>
    {plan.entry && <p>Entry {quote(plan.entry)} · Stop {quote(plan.stop)} · Target {quote(plan.target)}<br/>
      {plan.exit ? <>Exit {quote(plan.exit)} · Net {fmtPct(plan.net,2)}</> : <>Time limit {stamp(plan.deadline)}</>}
    </p>}
  </div>;
}

function History({state}){
  const [type,choose]=useState('Rebounds');
  const rows=type==='Rebounds'?(state.rebounds??[]):type==='Skipped'?(state.review??[]):state.log??[];
  return <section className="td-box"><div className="td-steps">{['Rebounds','Skipped','Activity'].map(t=><button key={t} aria-pressed={type===t} onClick={()=>choose(t)}>{t}</button>)}</div>
    {type==='Skipped' && <p>First quote to the seventh later daily close, before costs. Observations may overlap.</p>}
    {type==='Rebounds' && <p>Simulation only. Bitcoin must close up on the alert bar while still down at least 5% over three days. The next four-hour candle must close above the alert high without touching its low. Entry uses the following open. Exit at the low, twice the initial risk above entry, or 72 hours after the alert. Results update on closed candles and include estimated costs.</p>}
    {type==='Rebounds' && <details className="td-validation">
      <summary>How the revised rules tested · simulation only</summary>
      <p>Mean return per trade after 0.9% fees and 0.1% slippage per side. Several coins can signal at once.</p>
      <table><thead><tr><th>Sample</th><th>Wins</th><th>Mean</th></tr></thead>
        <tbody><tr><td>2026 · design</td><td>10 / 10</td><td>+4.60%</td></tr>
        <tr><td>2022–25 · tuning</td><td>12 / 23</td><td>+1.76%</td></tr>
        <tr><td>2018–21 · held out</td><td>2 / 10</td><td>−3.49%</td></tr></tbody></table>
      <p>These signals failed the independent historical test. They never submit orders.</p>
    </details>}
    {!rows.length && <p>No records yet.</p>}
    <div className="td-log">{rows.map((r,i)=><article key={r.key??i}>
      <small>{stamp(r.time)}</small><div><b>{r.sym}</b> {r.text ?? r.reason ?? (r.plan?'Rebound watch':r.confirmed?'Follow-through at '+stamp(r.confirmed):'Rebound observed')}
        {r.price && <span> · {quote(r.price)} {r.change!=null && fmtPct(r.change)}</span>}{r.plan && <Plan plan={r.plan}/>}</div>
    </article>)}</div>
  </section>;
}

export default function TradingDesk(){
  const {state,status,actions}=useDesk();
  const [tab,setTab]=useState('Overview');
  const [selected,pick]=useState('');
  const [filter,setFilter]=useState('');
  const [report,select]=useState('Market briefing');
  const Report=reports[report];
  const auto=state.settings.auto;
  const groups=state.last?.groups??[];
  const flags=status.error?[]:(state.rebounds??[]).filter(r=>state.last?.active?.includes(r.key) && r.expires>state.last.time);
  const [title,body]=decision(state,status,flags);
  const notices=[status.error,status.notice,status.stocks?.error,state.last?.missing?.length?'Missing four-hour data for '+state.last.missing.join(', '):null].filter(Boolean);
  return <div className="min-h-screen">
    <AppNav badge={{text:'PAPER',tone:'blue'}}/>
    <main className="td">
      <div className="td-line td-head"><div><h1>Trading Desk</h1>
        <small role="status">{status.running?'Scanning…':state.last?'Updated '+timeAgo(state.last.time):'Waiting for data'} · Paper trading {auto?'on':'paused'}</small></div>
        <div className="td-buttons"><button disabled={status.running || status.leader===false} onClick={()=>actions.runNow()}>↻  Run scan</button>
          <button onClick={()=>actions.setAuto(!auto)}>{auto?'Pause entries':'Resume entries'}</button></div>
      </div>
      <div className="td-tabs">{tabs.map(t=><button key={t} aria-pressed={tab===t} onClick={()=>setTab(t)}>{t}</button>)}</div>
      {notices.length>0 && <details className="td-warning"><summary>Data status · {status.error?'Scan failed':'Some data unavailable'}</summary>{notices.map((n,i)=><p key={i}>{n}</p>)}</details>}
      <div key={tab} className="td-body">
      {tab==='Overview' && <>
        <section className="td-box td-hero">
          <div><div className="td-kicker"><i/> Latest decision</div><h2>{title}</h2><p>{body}</p>
            <button className="td-link" onClick={()=>{select('Entry checks');setTab('Research');}}>Review entry checks →</button>
          </div>
          <aside><h3>Rebound alerts</h3>
            {flags.length?<div className="td-pills">{flags.map(f=><button key={f.key} onClick={()=>{setFilter('');pick(f.sym);}}>{f.sym}{f.plan?.entry?' ✓':''}</button>)}</div>:
              <p>{status.error?'Scan unavailable.':state.last?.active?'No active alerts.':state.settings.sectors?.crypto===false?'Crypto scans are off.':'Waiting for fresh four-hour data.'}</p>}
            <button className="td-link" onClick={()=>setTab('DOGE replay')}>Replay December 16 →</button>
          </aside>
        </section>
        <WaitingTrades/>
        <Explorer groups={groups} flags={flags} selected={selected} pick={pick} filter={filter} setFilter={setFilter}/>
      </>}
      {tab==='Research' && <><div className="td-steps">{Object.keys(reports).map(t=><button key={t} aria-pressed={report===t} onClick={()=>select(t)}>{t}</button>)}</div><Report/></>}
      {tab==='History' && <History state={state}/>}
      {tab==='DOGE replay' && <Replay/>}
      </div>
      <footer><Link to="/paper">Paper portfolio ↗</Link><Link to="/paper?settings=notifications">Alert settings ↗</Link>
        <Link to="/paper?settings=stocks">{status.stocks?.keySet?'Stock data':'Connect stocks'} ↗</Link>
        <Link to="/live">Live order status ↗</Link></footer>
    </main>
  </div>;
}
