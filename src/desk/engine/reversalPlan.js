// Research-only replay. Inputs are closed 4h candles. No account or order access.
import { FOUR } from './rebound.js';

export function bitcoinBounce(btc,time) {
  const i=btc.findIndex(b=>b.time===time-FOUR);
  if(i<18 || btc[i-18].time!==time-19*FOUR) return null;
  const b=btc[i];
  if(!(b.close>0 && b.open>0 && btc[i-18].close>0)) return null;
  return b.close <= 0.95*btc[i-18].close && b.close>b.open;
}

export function reversalPlan(flag, bars, now, factor=2) {
  if (flag.market==null) return {state:'Missing Bitcoin history'};
  if (!flag.market) return {state:'Bitcoin filter failed'};
  if (now < flag.time+FOUR) return {state:'Awaiting next close'};
  const after=bars.filter(b=>b.time>=flag.time && b.time+FOUR<=now).slice(0,18);
  if (!after.length || !after.every((b,i)=>b.time===flag.time+i*FOUR &&
    b.low>0 && b.low<=Math.min(b.open,b.close) && b.high>=Math.max(b.open,b.close))) return {state:'Missing candles'};
  if (after[0].low<=flag.low || after[0].close<=flag.high) return {state:'No confirmation'};
  if (!after[1]) return {state:'Confirmed · awaiting entry bar'};
  const entry=after[1].open, stop=flag.low;
  if(entry<=stop) return {state:'Gap below stop'};
  const target=entry+factor*(entry-stop);
  const plan={entry,stop,target,entered:flag.time+FOUR,deadline:flag.time+18*FOUR};
  for(let j=1;j<after.length;j++){
    const b=after[j];
    // No intrabar ordering is known. Charge the loss when both levels touch.
    const reason=b.low<=stop?'stop':b.high>=target?'target':j===17?'time':null;
    if(!reason)continue;
    const exit=reason==='stop'?Math.min(stop,b.open):reason==='target'?target:b.close;
    return {...plan,exit,reason,state:'Simulated '+reason+' exit',held:j,
      net:100*(exit*0.999*0.991/(entry*1.001*1.009)-1)};
  }
  return {...plan,state:'Simulated position'};
}
