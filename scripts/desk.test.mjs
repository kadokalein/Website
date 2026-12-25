import test from 'node:test';
import assert from 'node:assert/strict';
import { budget, authorizedSize, LIMITS, liveBudget, confirmedTrend, independent } from '../src/desk/engine/budget.js';
import { newAccount, entryBlock, openRiskUsd } from '../src/desk/engine/account.js';
import { reviewSignals } from '../src/desk/engine/review.js';
import { executeApprovals } from '../src/desk/pipeline.js';
import { reclaim } from '../src/desk/agents/scout.js';

const day=86400000;
const base={equity:10000,cash:10000,invested:0,openRisk:0,entry:100,stop:99,costs:0.001,rules:LIMITS};
const trend={trend:'up',volRatio:1.5,ibs:0.8,ret30:5,bar:{time:day,low:94,close:100},prevClose:98,rangeHigh:105,atr:6,ema20:96};
const brief={allowLong:true,breadth:0.6};
test('one trade is capped at 20% of the portfolio and by the cash',()=>{
  assert.equal(budget(base),2000);
  assert.equal(budget({...base,invested:8800,openRisk:900}),2000); // no cap on total invested or total stop risk
  assert.equal(budget({...base,cash:100}),98);
  assert.equal(budget({...base,entry:NaN}),0);
  assert.equal(budget({...base,invested:8800,rules:{...LIMITS,maxInvestedPct:85}}),0); // still settable for backtests
});
test('fees and wide stops shrink orders',()=>{
  assert.ok(budget({...base,stop:80,costs:0.02}) < 525);
});
test('live buys follow the same cap, wait for pending orders and refuse shorts',()=>{
  const acct={verified:true,equity:10000,cash:9000};
  const p={stop:99,asset:'stock',dir:1,meta:{confirmed:true}};
  const size=(a,o,x)=>liveBudget(a,o,x,100);
  assert.equal(size(acct,[],p),2000);
  assert.equal(size({...acct,cash:500},[],p),490);
  assert.equal(size(acct,Array(9).fill({status:'open',sector:'ai'}),p),2000);
  assert.equal(size(acct,[{status:'pending'}],p),0);
  assert.equal(size({...acct,verified:false},[],p),0);
  assert.equal(size(acct,[],{...p,dir:-1}),0);
  assert.equal(size(acct,[],{...p,stop:101}),0);
});
test('no boost without trend confirmation or in extreme greed',()=>{
  assert.ok(confirmedTrend(trend,brief,{dir:1}));
  assert.ok(!confirmedTrend({...trend,volRatio:1},brief,{dir:1}));
  assert.ok(!confirmedTrend(trend,{...brief,fearGreed:{value:80}},{dir:1}));
  assert.ok(reclaim(trend,brief));
  assert.ok(!reclaim(trend,{...brief,allowLong:false}));
});
test('no limit on trades per day or per sector; cash runs out first, day halt persists',()=>{
  const account=newAccount(10000);
  const analyses=['A','B','C','D','E','F','G'].map(sym=>({sym,dir:1,decision:'BUY',plan:{entry:100,stop:97}}));
  const reads=Object.fromEntries(analyses.map(a=>[a.sym,{d1:trend}]));
  const result={group:{id:'crypto',kind:'crypto',market:{}},analyses,reads,brief};
  const opened=executeApprovals({now:day,account,results:[result]});
  assert.ok(opened.length>=5);
  assert.ok(opened.every(p=>p.sector==='crypto' && p.notional<=2000));
  assert.ok(account.cash>=0);
  const fresh=newAccount(1000);
  entryBlock(fresh,day,{});
  fresh.cash=970;
  assert.match(entryBlock(fresh,day,{}),/Daily loss/);
  fresh.cash=1000;
  assert.match(entryBlock(fresh,day,{}),/Daily loss/);
  assert.equal(entryBlock(fresh,day*2,{}),null);
});
test('correlation needs synchronized, nonconstant daily returns',()=>{
  const bars=Array.from({length:31},(_,i)=>({time:i*day,close:100+Math.sin(i)}));
  assert.equal(independent(bars,bars),false);
  assert.equal(independent(bars,bars.slice(1)),false);
  assert.equal(independent(bars,bars.map(b=>({...b,close:200-b.close}))),true);
  assert.equal(independent(bars,bars.map(b=>({...b,close:100}))),false);
});
test('skipped signals recorded once and resolved only after seven later bars',()=>{
  const window=[];
  const g={id:'crypto',scouts:[{sym:'X',setup:'reclaim'}],analyses:[],reads:{X:{d1:{window,bar:trend.bar}}}};
  const review=history=>reviewSignals(history,[g],{X:100},2*day,{});
  const rows=review([]);
  for(let i=1;i<=8;i++) window.push({time:i*day,close:125});
  assert.equal(review(rows)[0].change,null);
  window.push({time:9*day,close:150});
  const measured=review(rows);
  assert.equal(measured.length,1);
  assert.equal(measured[0].change,50);
});

import { readFileSync } from 'node:fs';
import { FOUR, needsBounceScan, rebound } from '../src/desk/engine/rebound.js';
const fixture = file => JSON.parse(readFileSync(new URL(file,import.meta.url)));
const days = fixture('./doge-daily.fixture.json').map(([time,close])=>({time,close}));
const bars = fixture('../src/desk/ui/dogeReplay.json').map(([time,open,high,low,close,volume])=>({time,open,high,low,close,volume}));
const alertTime=Date.UTC(2026,11,16,20);
test('DOGE recovery is observable only after the Dec 16 candle closes',()=>{
  assert.ok(needsBounceScan(days));
  assert.equal(rebound(days,bars,alertTime-1),null);
  const r=rebound(days,bars,alertTime);
  assert.equal(r.time,alertTime);
  assert.equal(r.price,0.04359);
  assert.equal(r.confirmed,null);
  assert.equal(rebound(days,bars,alertTime+FOUR).confirmed,alertTime+FOUR);
  assert.deepEqual(rebound(days,bars.filter(b=>b.time<alertTime),alertTime),r);
});
test('no rebound on missing data, stale inputs, weak volume or retest',()=>{
  assert.equal(rebound(days,bars.filter(b=>b.time!==alertTime-2*FOUR),alertTime),null);
  assert.equal(rebound(days.slice(0,-1),bars,alertTime),null);
  assert.equal(rebound(days,bars.map(b=>b.time===alertTime-FOUR?{...b,volume:1}:b),alertTime),null);
  assert.equal(rebound(days,bars.map(b=>b.time===alertTime?{...b,low:0.042,close:0.043}:b),alertTime+FOUR),null);
});

import { bitcoinBounce, reversalPlan } from '../src/desk/engine/reversalPlan.js';
const signal={time:alertTime,market:true,low:0.04255,high:0.04368};
test('Bitcoin filter needs synchronized data, a 72h drop and a green candle',()=>{
 const data=Array.from({length:19},(_,i)=>({time:alertTime+(i-19)*FOUR,open:93,close:i===18?94:100}));
 assert.equal(bitcoinBounce(data,alertTime),true);
 assert.equal(bitcoinBounce(data.slice(1),alertTime),null);
 data[18].close=96;
 assert.equal(bitcoinBounce(data,alertTime),false);
 data[18].close=92;
 assert.equal(bitcoinBounce(data,alertTime),false);
});
test('DOGE simulation waits for confirmation, prices next open and models both costs',()=>{
 assert.equal(reversalPlan(signal,bars,alertTime).entry,undefined);
 assert.equal(reversalPlan(signal,bars,alertTime+FOUR).entry,undefined);
 const plan=reversalPlan(signal,bars,alertTime+18*FOUR);
 assert.equal(plan.entry,0.04402);
 assert.equal(plan.reason,'target');
 assert.equal(plan.exit.toFixed(5),'0.04696');
 assert.equal(plan.net.toFixed(2),'4.57');
 assert.equal(reversalPlan({...signal,market:false},bars,alertTime+18*FOUR).entry,undefined);
});
test('retest cancels, ambiguous candle stops first, gaps and deadline respected',()=>{
 const b=Array.from({length:18},(_,i)=>({time:alertTime+i*FOUR,open:100,close:101,low:98,high:103}));
 const f={...signal,low:95,high:100};
 const run=()=>reversalPlan(f,b,alertTime+18*FOUR);
 assert.equal(run().reason,'time');
 b[1].high=111;b[1].low=94;
 assert.equal(run().exit,95);
 b[1].open=91;b[1].low=90;
 assert.equal(run().entry,undefined);
 b[1].low=99;b[1].high=103;b[1].open=100;
 b[2].low=89;b[2].open=90;
 assert.equal(run().exit,90);
 b[0].low=95;
 assert.equal(run().state,'No confirmation');
});

import { authorizeEntry, waitingTrades } from '../src/desk/engine/waiting.js';
import { liveEvents, FOLLOW_MS } from '../src/desk/live/follow.js';
import { equity, STOCK_FEES } from '../src/desk/engine/account.js';
const order=(over={})=>({key:'ai:NVDA:1',sym:'NVDA',sector:'ai',sectorLabel:'AI',asset:'stock',dir:1,setup:'Dip in uptrend',status:'price',
  trigger:95,signalBar:day,shares:5,fees:STOCK_FEES,confirmed:false,riskMult:1,checklist:'2/3',reason:'x',
  plan:{entry:95,stop:88,stopDist:7,stopFixed:true,trailAtr:null,breakevenR:null,target:null,exitPlan:{type:'mean',ref:'sma5'},exitLevel:99},...over});
test('authorize buys the planned shares at the current price, once',()=>{
  const account=newAccount(5000);
  const {pos}=authorizeEntry({account,order:order(),price:100,now:2*day});
  assert.ok(Math.abs(pos.qty-5)<0.001);
  assert.ok(pos.entry>=100 && pos.entry<100.1);
  assert.equal(pos.stop,88);
  assert.equal(account.signals.NVDA,day);            // the desk will not buy this signal again
  assert.ok(Math.abs(equity(account,{NVDA:pos.entry})-5000)<0.01);
  assert.match(authorizeEntry({account,order:order(),price:100,now:2*day}).error,/already an open/);
});
test('authorize keeps the 20% cap, the cash, the stop and the daily loss halt',()=>{
  const account=newAccount(5000);
  assert.equal(authorizeEntry({account,order:order({shares:50}),price:100,now:2*day}).pos.notional,1000);
  assert.equal(authorizedSize({equity:5000,cash:300,shares:50,price:100}),294);
  assert.match(authorizeEntry({account:newAccount(5000),order:order(),price:87,now:2*day}).error,/past the plan's stop/);
  assert.match(authorizeEntry({account:newAccount(5000),order:order(),price:null,now:2*day}).error,/No current price/);
  const breakout=order({plan:{...order().plan,stopFixed:false}});
  assert.equal(authorizeEntry({account:newAccount(5000),order:breakout,price:100,now:2*day}).pos.stop,93);
  const down=newAccount(5000); entryBlock(down,2*day,{}); down.cash=4850;
  const cash=down.cash;
  assert.match(authorizeEntry({account:down,order:order(),price:100,now:2*day}).error,/Daily loss/);
  assert.equal(down.cash,cash);
});
test('waiting list: only setups that are missing nothing but the price',()=>{
  const account=newAccount(5000);
  const check=(name,pass)=>({name,pass});
  const dip=(sym,must)=>({sym,dir:1,decision:'REJECT',must,scored:[],plan:{entry:95,stop:88,exitPlan:{type:'mean'}}});
  const reads=Object.fromEntries(['A','B','C','D','E'].map(s=>[s,{d1:{...trend,bar:{time:day,close:100}}}]));
  const r={group:{id:'ai',label:'AI',kind:'stock'},reads,brief,
    scouts:['A','B','C'].map(sym=>({sym,level:95,reason:'r'})),
    analyses:[dip('A',[check('Uptrend intact',true),check('Price came down to the limit',false)]),
      dip('B',[check('Not collapsing',false),check('Price came down to the limit',false)]),
      {...dip('C',[]),decision:'BUY',note:'Approved but not taken: the US stock market is closed'}],
    watch:{D:{sym:'D',dir:1,level:101,setup:'breakout'},E:{sym:'E',dir:1,level:102,setup:'breakout'}}};
  const list=()=>waitingTrades({results:[r],account,sizeOf:()=>({sizeUsd:475,fees:STOCK_FEES}),
    analyzeAt:(_,c,price)=>({...dip(c.sym,[check('Closed through the line',false),check('Not overextended',c.sym!=='E')]),plan:{entry:price,stop:90}})});
  assert.deepEqual(list().map(o=>[o.sym,o.status]),[['C','ready'],['D','close'],['A','price']]);
  assert.equal(list()[2].shares,5);
  assert.equal(list()[0].waitingFor,'the US stock market is closed');
  account.signals={A:day};
  assert.ok(!list().some(o=>o.sym==='A'));
});
test('live trading follows trades another device opened or closed, never late or twice',()=>{
  const now=10*day, p={id:'X-1',sym:'X',entryTime:now-60000};
  const live=(o={})=>({handled:{},positions:{},enabledAt:0,...o});
  const acct=(o={})=>({positions:{X:p},trades:[],...o});
  assert.equal(liveEvents(acct(),live(),now).opened.length,1);
  assert.equal(liveEvents(acct(),live({handled:{'X-1':1}}),now).opened.length,0);
  assert.equal(liveEvents(acct(),live({enabledAt:now-1000}),now).opened.length,0);
  assert.equal(liveEvents(acct(),live(),now+FOLLOW_MS).opened.length,0);
  const held={X:{sym:'X',paperId:'X-1',status:'open',entryTime:now-60000}};
  const sold=(o={})=>({id:'X-1',sym:'X',exitTime:now,reason:'Stop loss',...o});
  assert.equal(liveEvents(acct({positions:{},trades:[sold()]}),live({positions:held}),now).closed.length,1);
  assert.equal(liveEvents(acct({positions:{},trades:[sold({id:'X-0'})]}),live({positions:held}),now).closed.length,0);
  assert.equal(liveEvents(acct({positions:{},trades:[sold({reason:'Closed by hand'})]}),live({positions:held}),now).closed.length,0);
  assert.equal(liveEvents(acct({positions:{},trades:[]}),live({positions:held}),now).closed.length,0); // account reset
});
