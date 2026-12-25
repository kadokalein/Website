// Pass a directory of SYMBOL4h.json files, each containing ascending
// [UTC milliseconds, open, high, low, close, volume] arrays.
import fs from 'node:fs';
import path from 'node:path';
import { rebound, FOUR } from '../src/desk/engine/rebound.js';
const dir=process.argv[2];
const results=[];
for(const file of fs.readdirSync(dir).filter(f=>/^[A-Z]+4h\.json$/.test(f))) {
  const sym=file.split('4h')[0];
  const bars=JSON.parse(fs.readFileSync(path.join(dir,file))).map(([time,open,high,low,close,volume])=>({time,open,high,low,close,volume}));
  const days=[];
  let next=0;
  for(let i=0;i<bars.length;i++) {
    const b=bars[i], now=b.time+FOUR;
    if (i>=60*6 && i>=next && bars[i+18]?.time===b.time+18*FOUR) {
      const flag=rebound(days,bars.slice(i-9,i+1),now);
      if (flag?.time===now) {
        const entry=bars[i+1].open, exit=bars[i+18].close;
        const net=(exit*0.999*0.991/(entry*1.001*1.009)-1)*100;
        results.push({sym,time:new Date(now).toISOString(),entry,exit,net});
        next=i+18;
      }
    }
    if (now%(6*FOUR)===0 && bars[i-5]?.time===now-6*FOUR) days.push({time:now-6*FOUR,close:b.close});
  }
}
for(const sym of [...new Set(results.map(r=>r.sym)),'All']) {
  const sample=results.filter(r=>sym==='All'||r.sym===sym);
  console.log(sym,sample.length,'alerts,',sample.filter(r=>r.net>0).length,'positive, mean net %',(sample.reduce((n,r)=>n+r.net,0)/sample.length).toFixed(2));
}
console.log(results.filter(r=>r.sym==='DOGE' && r.time.startsWith('2026-12')));
