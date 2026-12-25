import test from 'node:test';
import assert from 'node:assert/strict';
import { budget, EXPANDED, STANDARD, liveBudget, confirmedTrend, independent } from '../src/desk/engine/budget.js';
import { newAccount, entryBlock, openRiskUsd } from '../src/desk/engine/account.js';
import { reviewSignals } from '../src/desk/engine/review.js';
import { executeApprovals } from '../src/desk/pipeline.js';
import { reclaim } from '../src/desk/agents/scout.js';

const day=86400000;
const base={equity:10000,cash:10000,invested:0,openRisk:0,entry:100,stop:99,costs:0.001,rules:EXPANDED};
const trend={trend:'up',volRatio:1.5,ibs:0.8,ret30:5,bar:{time:day,low:94,close:100},prevClose:98,rangeHigh:105,atr:6,ema20:96};
const brief={allowLong:true,breadth:0.6};
test('entry caps and remaining portfolio capacity',()=>{
  assert.equal(budget(base),3000);
  assert.equal(budget({...base,rules:STANDARD}),2500);
  assert.equal(budget({...base,invested:8400}),100);
  assert.equal(budget({...base,invested:8800}),0);
  assert.equal(budget({...base,cash:100}),98);
  assert.equal(budget({...base,entry:NaN}),0);
});
test('fees, wide stops and existing risk shrink orders',()=>{
  assert.ok(budget({...base,stop:80,costs:0.02}) < 525);
  assert.ok(budget({...base,openRisk:299}) <= 91);
  assert.equal(budget({...base,openRisk:300}),0);
});
test('live buy checks include non-bot exposure, pending orders and paper shorts',()=>{
  const acct={verified:true,equity:10000,cash:1800};
  const p={stop:99,asset:'stock',dir:1,meta:{confirmed:true}};
  const size=(a,o,x)=>liveBudget(a,o,{},x,100,EXPANDED);
  assert.equal(size(acct,[],p),300);
  assert.equal(size(acct,[{status:'pending'}],p),0);
  assert.equal(size({...acct,verified:false},[],p),0);
  assert.equal(size(acct,[],{...p,dir:-1}),0);
  assert.equal(size(acct,[],{...p,stop:101}),0);
  assert.equal(size(acct,[{status:'open',qty:30,entryPrice:100,stop:88}],p),0);
});
test('no boost without trend confirmation or in extreme greed',()=>{
  assert.ok(confirmedTrend(trend,brief,{dir:1}));
  assert.ok(!confirmedTrend({...trend,volRatio:1},brief,{dir:1}));
  assert.ok(!confirmedTrend(trend,{...brief,fearGreed:{value:80}},{dir:1}));
  assert.ok(reclaim(trend,brief));
  assert.ok(!reclaim(trend,{...brief,allowLong:false}));
});
test('two same-cycle orders recompute limits, third blocked and day halt persists',()=>{
  const account=newAccount(10000);
  const analyses=['A','B','C'].map(sym=>({sym,dir:1,decision:'BUY',plan:{entry:100,stop:90}}));
  const reads=Object.fromEntries(analyses.map(a=>[a.sym,{d1:trend}]));
  const result={group:{id:'crypto',kind:'crypto',market:{}},analyses,reads,brief};
  const opened=executeApprovals({now:day,account,results:[result]});
  assert.equal(opened.length,2);
  assert.ok(opened[1].notional < opened[0].notional);
  assert.ok(openRiskUsd(account)<300);
  assert.match(analyses[2].note,/sector/);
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
