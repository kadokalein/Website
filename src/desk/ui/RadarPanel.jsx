// Opportunity radar: what each sector's charts say is cheap or strong right now, even on days
// the desk does not trade — and a record of the bargains it passed on and what they did next.
import { useMemo, useState } from 'react';
import { useDesk } from '../DeskProvider';
import { Badge, Card, SectionLabel, CoinChip } from './atoms';
import { fmtPrice, fmtPct } from './format';
import SectorTabs from './SectorTabs';
import { groupTone, rememberTab, recallTab } from './tabs';

const DAY = 86_400_000;

function ScoreBar({ value, tone }) {
  const v = Math.max(0, Math.min(100, value ?? 0));
  return (
    <div className="w-16 h-1.5 rounded bg-[#21262d] overflow-hidden flex-shrink-0" title={`${v}/100`}>
      <div className={`h-full ${tone}`} style={{ width: `${v}%` }} />
    </div>
  );
}

function Row({ row, score, tone }) {
  return (
    <li className="flex items-start gap-2 py-1.5 border-b border-[#21262d] last:border-0">
      <CoinChip sym={row.sym} size="sm" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold text-white">{row.sym}</span>
          <span className="text-[11px] font-mono text-[#8b949e]">{fmtPrice(row.price)}</span>
          <span className="ml-auto flex items-center gap-1.5"><ScoreBar value={score} tone={tone} /><span className="text-[10px] font-mono text-[#8b949e] w-6 text-right">{score}</span></span>
        </div>
        <p className="text-[11px] text-[#8b949e] leading-snug mt-0.5">{row.why}</p>
      </div>
    </li>
  );
}

// What happened to the bargains the desk did not buy: price change since each was flagged.
// `now` is the time of the desk's latest run, so ages are measured against the latest prices.
function PassedTracker({ passed, priceOf, sector, now }) {
  const rows = passed.filter((p) => !sector || p.sector === sector);
  const withMove = rows.map((p) => {
    const px = priceOf(p.sym);
    return { ...p, now: px, move: px != null ? (px / p.price - 1) * 100 : null, age: Math.floor((now - p.time) / DAY) };
  });
  const matured = withMove.filter((p) => p.age >= 5 && p.move != null);
  const avg = matured.length ? matured.reduce((s, p) => s + p.move, 0) / matured.length : null;
  const up = matured.filter((p) => p.move > 0).length;
  const recent = withMove.slice(0, 8);
  return (
    <div>
      <SectionLabel className="mb-1">Bargains the desk passed on — what happened next</SectionLabel>
      {matured.length > 0 ? (
        <p className="text-[11px] text-[#c9d1d9] mb-2">
          Of {matured.length} flagged 5+ days ago, <span className="font-semibold text-white">{up}</span> are higher now and {matured.length - up} lower;
          average change <span className={avg >= 0 ? 'text-green-400' : 'text-red-400'}>{fmtPct(avg)}</span> before any fees. If that stays negative, the desk was right to wait.
        </p>
      ) : (
        <p className="text-[11px] text-[#8b949e] mb-2">Each day the top possible bargains the desk did not buy are noted here with their price, so you can check later whether waiting was right. Results appear after 5 days.</p>
      )}
      {recent.length > 0 && (
        <ul className="text-[11px] space-y-1">
          {recent.map((p) => (
            <li key={`${p.day}-${p.sector}-${p.sym}`} className="flex items-center gap-2">
              <span className="font-mono text-[#484f58] w-20 flex-shrink-0">{p.day}</span>
              <span className="font-semibold text-white w-12">{p.sym}</span>
              <span className="font-mono text-[#8b949e]">{fmtPrice(p.price)} → {p.now != null ? fmtPrice(p.now) : '—'}</span>
              {p.move != null && <span className={`font-mono ml-auto ${p.move >= 0 ? 'text-green-400' : 'text-red-400'}`}>{fmtPct(p.move)}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function RadarPanel() {
  const { state, prices } = useDesk();
  const last = state.last;
  const { ready, radarPrice } = useMemo(() => {
    const list = (last?.groups ?? []).filter((g) => g.status !== 'disabled' && g.radar);
    const m = {};
    // Latest price of every asset scanned (not just today's top rows), so a bargain that has
    // since recovered — and dropped off the list — still counts in "what happened next".
    for (const g of last?.groups ?? []) for (const sc of g.scouts ?? []) if (sc.price > 0) m[sc.sym] = sc.price;
    for (const g of list) for (const r of [...(g.radar.bargains ?? []), ...(g.radar.leaders ?? [])]) m[r.sym] ??= r.price;
    return { ready: list, radarPrice: m };
  }, [last]);
  const [tab, setTab] = useState(() => recallTab('radar'));
  const active = ready.find((g) => g.id === tab) ?? ready[0];
  const priceOf = (sym) => prices[sym] ?? radarPrice[sym] ?? null;

  return (
    <Card className="p-4 sm:p-5 space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <div className="text-base font-semibold text-white">Opportunity radar</div>
        <Badge tone="blue">Analysis only</Badge>
      </div>
      <p className="text-xs text-[#8b949e] leading-relaxed">
        Every run, each sector&apos;s charts are measured for how far below normal they are (regression line, RSI, price vs the 200-day average, distance from support) and how strong they are against their market.
        This shows what the desk is watching. It is not a buy list: in backtests on 2025–2026, buying these dips in a falling market lost money after fees, which is why the desk waits for a setup that has held up.
      </p>
      {ready.length === 0 ? (
        <p className="text-xs text-[#484f58]">Appears after the desk&apos;s next run.</p>
      ) : (
        <>
          <SectorTabs groups={ready} active={active.id} onChange={(id) => { setTab(id); rememberTab('radar', id); }}
            tone={Object.fromEntries(ready.map((g) => [g.id, groupTone(g)]))} label="Radar sectors" />
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <SectionLabel className="mb-1">Most stretched below normal</SectionLabel>
              <ul>{active.radar.bargains.map((r) => <Row key={r.sym} row={r} score={r.bargain} tone="bg-[#58a6ff]" />)}</ul>
            </div>
            <div>
              <SectionLabel className="mb-1">Strongest vs {active.radar.benchmark ?? 'its market'}</SectionLabel>
              {active.radar.leaders.some((r) => r.leader > 0)
                ? <ul>{active.radar.leaders.filter((r) => r.leader > 0).map((r) => <Row key={r.sym} row={r} score={r.leader} tone="bg-green-500" />)}</ul>
                : <p className="text-[11px] text-[#8b949e]">{active.radar.leaders.length ? `Nothing in this sector is beating ${active.radar.benchmark ?? 'its market'} over the last 20–60 days.` : 'Not enough history to compare yet.'}</p>}
            </div>
          </div>
          <PassedTracker passed={state.passed ?? []} priceOf={priceOf} sector={active.id} now={last?.time ?? 0} />
        </>
      )}
    </Card>
  );
}
