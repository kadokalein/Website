import fs from 'node:fs';
import path from 'node:path';
import { rebound, FOUR } from '../src/desk/engine/rebound.js';
import { bitcoinBounce, reversalPlan } from '../src/desk/engine/reversalPlan.js';
const dir=process.argv[2]??'scripts/rebound-data';
const series={};
for (const file of fs.readdirSync(dir).filter(f=>/^[A-Z]+4h\.json$/.test(f))) {
  const bars=JSON.parse(fs.readFileSync(path.join(dir,file))).map(([time,open,high,low,close,volume])=>({time,open,high,low,close,volume}));
  series[file.split('4h')[0]]=bars;
}
const btc=new Map(series.BTC.map((b,i)=>[b.time,i]));
const mean=a=>a.reduce((n,x)=>n+x,0)/a.length;
const med=a=>{const v=a.slice().sort((a,b)=>a-b);return (v[Math.floor(v.length/2)]+v[Math.floor((v.length-1)/2)])/2};
const pct=(x,y)=>(x/y-1)*100;
const net=(x,y,f=.009,s=.001)=>pct(x*(1-f)*(1-s),y*(1+f)*(1+s));
const events=[];
for (const [sym,bars] of Object.entries(series)) {
  const days=[];
  let next=0;
  for(let i=0;i<bars.length;i++) {
    const b=bars[i], now=b.time+FOUR;
    if (i>=360 && i>=next && bars[i+18]?.time===b.time+18*FOUR) {
      const flag=rebound(days,bars.slice(i-9,i+1),now);
      if (flag?.time===now) {
        const entry=bars[i+1].open, exit=bars[i+18].close;
        const prev=bars.slice(i-6,i), before=bars.slice(i-18,i), after=bars.slice(i+1,i+19);
        const k=btc.get(b.time), B=series.BTC;
        if(!(k>=42) || B[k-42].time!==b.time-42*FOUR) continue;
        const features={
          rsi:flag.rsi,week:pct(days.at(-1).close,days.at(-8).close),
          day:pct(b.close,bars[i-6].close),three:pct(b.close,bars[i-18].close),
          volume:b.volume/mean(prev.map(c=>c.volume)),
          depth:pct(b.low,Math.min(...prev.map(c=>c.low))),
          size:pct(b.high,b.low),body:pct(b.close,b.open),lift:pct(b.close,b.low),
          wick:(b.open-b.low)/(b.high-b.low), closeRank:(b.close-b.low)/(b.high-b.low),
          vol72:mean(before.map(c=>pct(c.high,c.low))),
          btc4:pct(B[k].close,B[k].open),btc24:pct(B[k].close,B[k-6].close),btc72:pct(B[k].close,B[k-18].close),
          btcWeek:pct(B[k].close,B[k-42].close),
          relative:pct(b.close,bars[i-6].close)-pct(B[k].close,B[k-6].close),
          follow:+(after[0].close>b.high), retest:+(after[0].low<=b.low), first:pct(after[0].close,entry),
          peak:pct(Math.max(...after.map(c=>c.high)),entry),trough:pct(Math.min(...after.map(c=>c.low)),entry)
        };
        events.push({flag:{...flag,market:bitcoinBounce(B.slice(k-18,k+1),now)},sym,now,b,after,entry,exit,net:net(exit,entry),features});
        next=i+18;
      }
    }
    if (now%(6*FOUR)===0 && bars[i-5]?.time===now-6*FOUR) days.push({time:now-6*FOUR,close:b.close});
  }
}
events.sort((a,b)=>a.now-b.now);
const wins=events.filter(e=>e.net>0),loss=events.filter(e=>e.net<=0);
console.log('N, winners, unique timestamps, days',events.length,wins.length,new Set(events.map(e=>e.now)).size,new Set(events.map(e=>Math.floor(e.now/(FOUR*6)))).size);
for(const key of Object.keys(events[0].features)){
 const a=wins.map(e=>e.features[key]),b=loss.map(e=>e.features[key]);
 console.log(key,...[med(a),med(b),mean(a),mean(b)].map(x=>x.toFixed(3)));
}
if(process.argv.includes('--dates'))for(const e of events) console.log(new Date(e.now).toISOString().slice(0,13),e.sym,...[e.net,e.features.btc24,e.features.volume,e.features.lift,e.features.week,e.features.relative].map(n=>n.toFixed(1)));

// Every exit is priced on a later bar. Stops take priority over targets.
// Fixed horizon is the original signal's 72h deadline for every comparison.
function simulate(e,filter,rule){
 const {b,after,features:f}=e;
 if(filter==='confirm-flush' && ['2R','3R'].includes(rule)){
   const plan=reversalPlan(e.flag,after,e.now+18*FOUR,parseInt(rule));
   if(!plan.exit)return null;
   return {...e,...plan,stress:net(plan.exit,plan.entry,.012,.002)};
 }
 const wait=filter.includes('confirm')?1:0;
 if (wait && (!f.follow || f.retest)) return null;
 if (filter.includes('flush') && !(f.btc72<=-5 && f.btc4>0)) return null;
 if (filter.includes('body') && !(f.body>=1)) return null;
 const entry=after[wait].open;
 let stop=b.low,exit=e.exit,reason='time',held=18-wait;
 if(rule!=='hold'){
   if(entry<=stop) return null;
   const target=entry+(entry-stop)*({'2R':2,'3R':3}[rule]??Infinity);
   for(let j=wait;j<18;j++){
     const bar=after[j];
     if(bar.low<=stop) {exit=Math.min(stop,bar.open);reason='stop';held=j+1-wait;break;}
     if(bar.high>=target){exit=target;reason='target';held=j+1-wait;break;}
     if(rule==='trail' && bar.high>=entry+2*(entry-b.low))stop=Math.max(stop,bar.high-1.5*(entry-b.low));
   }
 }
 return {...e,entry,exit,reason,held,net:net(exit,entry),stress:net(exit,entry,.012,.002)};
}
function stats(sample){
 const returns=sample.map(e=>e.net);
 const pos=returns.filter(x=>x>0);
 const pf=pos.length===returns.length?Infinity:pos.reduce((a,b)=>a+b,0)/-returns.filter(x=>x<0).reduce((a,b)=>a+b,0);
 const times=[...new Set(sample.map(e=>e.now))];
 const groups=times.map(t=>mean(sample.filter(e=>e.now===t).map(e=>e.net)));
 return [sample.length,pos.length,times.length,...[mean(returns),med(returns),pf,mean(groups),mean(sample.map(e=>e.stress)),Math.min(...returns)].map(x=>x.toFixed(2))].join(' ');
}
console.log('filter exit N wins timestamps mean median PF equalTimestamp stressed worst');
for(const filter of ['base','confirm','body','flush','confirm-body','confirm-flush']){
 for(const rule of ['hold','stop','2R','3R','trail']){
   const sample=events.map(e=>simulate(e,filter,rule)).filter(Boolean);
   console.log(filter,rule,stats(sample));
 }
}

const primary=events.map(e=>simulate(e,'confirm-flush','2R')).filter(Boolean);
for(const y of new Set(events.map(e=>new Date(e.now).getUTCFullYear()))) {
 const sample=primary.filter(e=>new Date(e.now).getUTCFullYear()===y);
 if(sample.length)console.log(y,stats(sample));
}
console.log('Primary trades');
const equalGroups=[...new Set(primary.map(e=>e.now))].map(t=>mean(primary.filter(e=>e.now===t).map(e=>e.net)));
console.log('Equal timestamps',equalGroups.map(x=>x.toFixed(2)));
for(const e of primary)console.log(new Date(e.now).toISOString().slice(0,13),e.sym,e.reason,e.net.toFixed(2));
// Resample entire UTC weeks, preserving co-movement across assets.
const weeks=new Map();
for(const e of primary){
 const bucket=Math.floor((e.now+3*24*3600000)/(42*FOUR));
 if(!weeks.has(bucket))weeks.set(bucket,[]);
 weeks.get(bucket).push(e.net);
}
const samples=[...weeks.values()];
if(samples.length){
 let seed=13579;
 const rand=()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)/4294967296);
 const means=Array.from({length:5000},()=>mean(samples.flatMap(()=>samples[Math.floor(rand()*samples.length)]))).sort((a,b)=>a-b);
 console.log('weeks and descriptive 95% resampled interval',samples.length,means[125],means[4874]);
}
const out=process.argv[3];
if(out && !out.startsWith('-')){
 const fields=['sym','alertUTC','baselineNetPct',...Object.keys(events[0].features),'entryUTC','openUSD','stopUSD','targetUSD','exitUSD','exitReason','refinedNetPct'];
 const rows=events.map(e=>{
   const t=primary.find(p=>p.now===e.now&&p.sym===e.sym);
   return [e.sym,new Date(e.now).toISOString(),e.net,...Object.values(e.features),...t?[new Date(t.now+FOUR).toISOString(),t.entry,t.b.low,t.target,t.exit,t.reason,t.net]:Array(7).fill('')];
 });
 fs.writeFileSync(out,[fields,...rows].map(r=>r.join(',')).join('\n')+'\n');
}
