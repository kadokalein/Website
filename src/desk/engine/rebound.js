// Observation only. This module has no access to order routing or account sizing.
import { rsiSeries } from '../chart/ta.js';

export const FOUR = 14400000;
const DAY = 6 * FOUR;

export function washedOut(rsi, weekly) {
  return Number.isFinite(rsi) && rsi <= 35 && Number.isFinite(weekly) && weekly <= -5;
}

// Include yesterday's eligibility so a watch can complete after UTC midnight.
export function needsBounceScan(days) {
  const rs = rsiSeries(days,14);
  return [-1,-2].some(i => washedOut(rs.at(i), (days.at(i)?.close / days.at(i-7)?.close - 1)*100));
}

// Use the daily context available when the 4h candle OPENED. Never use the
// daily close that contains the reversal candle itself, even at midnight.
export function rebound(days, bars, now) {
  const end = Math.floor(now/FOUR)*FOUR;
  const closed = bars?.filter(b => b.time+FOUR <= end).slice(-10);
  if (!closed?.length || closed.at(-1).time !== end-FOUR) return null;
  const rs = rsiSeries(days,14);
  for (let i=closed.length-1; i>=Math.max(6,closed.length-4); i--) {
    const b=closed[i], prior=closed.slice(i-6,i);
    const j=days.findLastIndex(d=>d.time+DAY<=b.time);
    if (j<14 || days[j].time+DAY !== Math.floor(b.time/DAY)*DAY ||
      !washedOut(rs[j],(days[j].close/days[j-7].close-1)*100)) continue;
    if (days.slice(j-14,j+1).some((d,k)=>d.time!==days[j].time-(14-k)*DAY || !(d.close>0))) continue;
    if (!closed.slice(i-6).every((c,k)=>c.time===b.time+(k-6)*FOUR && c.volume>0 &&
      c.low>0 && c.low<=Math.min(c.open,c.close) && c.high>=Math.max(c.open,c.close))) continue;
    const floor=Math.min(...prior.map(c=>c.low));
    const avg=prior.reduce((sum,c)=>sum+c.volume,0)/prior.length;
    if (b.low>floor || b.close<=b.open || b.close<=prior.at(-1).close ||
      b.close-b.low < 0.67*(b.high-b.low) || b.volume<0.7*avg) continue;
    const later=closed.slice(i+1);
    if (later.some(c=>c.low<=b.low)) continue;
    const follow=later.find(c=>c.close>b.high);
    if (!follow && later.length===3) continue;
    return { time:b.time+FOUR, low:b.low, high:b.high, price:b.close, rsi:rs[j],
      confirmed:follow ? follow.time+FOUR : null, expires:b.time+5*FOUR };
  }
  return null;
}
