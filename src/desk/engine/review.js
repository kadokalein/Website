// First observed fresh quote per symbol and signal day. Measure a fixed horizon
// independently of later trades. Ignore any bar already in progress at observation.
export function reviewSignals(history = [], groups, prices, now, holds) {
  const rows = history.map(row => ({...row}));
  const seen = new Set(rows.map(r=>r.key));
  for (const g of groups) {
    if (holds.all || holds.groups?.[g.id]) continue;
    for (const row of rows) {
      if (row.group !== g.id || row.change != null || holds.syms?.[row.sym]) continue;
      const future = g.reads[row.sym]?.d1.window.filter(b => b.time > row.time);
      if (future?.length >= 7 && future[0].time - row.time < 7 * 86400000) {
        row.change = (future[6].close / row.price - 1) * 100;
      }
    }
    for (const s of g.scouts) {
      if (s.held || holds.syms?.[s.sym] || !(prices[s.sym] > 0)) continue;
      const a = g.analyses.find(x=>x.sym===s.sym);
      if (a?.sizeUsd || a?.waiting || a?.dir < 0 || (!a && s.setup !== 'reclaim')) continue;
      const key = [g.id,s.sym,g.reads[s.sym].d1.bar.time].join('/');
      if (seen.has(key)) continue;
      seen.add(key);
      rows.unshift({key, group:g.id, sym:s.sym, time:now, price:prices[s.sym],
        reason:a?.note ?? a?.summary ?? s.reason, change:null});
    }
  }
  return rows.slice(0,300);
}
