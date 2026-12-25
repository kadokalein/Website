// What live trading has to do to follow the paper account. It compares the two instead of
// listening for "this scan opened X", because with a shared portfolio another device may have
// run the scan that opened or closed the trade.

export const FOLLOW_MS = 10 * 60_000; // a paper trade older than this is not bought late

// → { opened: [paper positions to buy], closed: [paper trades whose live copy must be sold] }
export function liveEvents(account, live, now = Date.now()) {
  const opened = Object.values(account?.positions ?? {}).filter((p) =>
    !live.handled[String(p.id)] && !live.positions[p.sym]
    && now - p.entryTime < FOLLOW_MS && p.entryTime >= (live.enabledAt ?? 0));
  const closed = [];
  for (const pos of Object.values(live.positions ?? {})) {
    if (pos.status === 'closing' || pos.closeWhenFilled) continue; // already being sold
    const t = (account?.trades ?? []).find((x) => x.sym === pos.sym
      && (pos.paperId ? x.id === pos.paperId : x.exitTime > pos.entryTime));
    // Closing the paper copy by hand does not sell the real one; the Live page has its own button.
    if (t && t.reason !== 'Closed by hand') closed.push(t);
  }
  return { opened, closed };
}
