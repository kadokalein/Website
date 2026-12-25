// Live page: the desk on the server, which trades and sends alerts with every page closed.
import { useState, useSyncExternalStore } from 'react';
import { useAuth } from '../../hooks/useAuth';
import { ADMIN_EMAIL } from '../../lib/supabase';
import { loadNotifySettings } from '../../lib/notify';
import { alertsForServer, onServer, serverHealthy, serverRow, updateServer } from '../serverDesk';
import { LIVE_RULES } from '../live/liveTrader';
import { Badge, Card, SectionLabel, CoinChip, BTN } from './atoms';
import { fmtUsd, fmtPrice, timeAgo } from './format';

const LIVE_TEXT = [
  'This places REAL orders on Coinbase with your money, day and night, without asking and without any page being open.',
  `One trade can use up to ${LIVE_RULES.maxPositionPct}% of your Coinbase balance. There is no limit on open positions, so your whole balance can be invested at once. No new buys after a ${LIVE_RULES.dailyLossPct}% loss in a day. Losses can be larger than planned when prices jump.`,
  'It checks every 5 minutes. Crypto gets a stop-loss order on Coinbase. Stocks cannot have one, so the server sells them at a check during market hours.',
  'Past results do not guarantee future results. Switch on real trades?',
].join('\n\n');

export default function ServerPanel() {
  const { user } = useAuth();
  const row = useSyncExternalStore(onServer, serverRow, serverRow);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  if (user?.email !== ADMIN_EMAIL || !row) return null;

  const s = row.status ?? {};
  const cb = s.coinbase;
  const live = row.live_mode === 'auto';
  const positions = Object.values(s.live?.positions ?? {});
  const here = loadNotifySettings().ntfy.alertTopic;
  const alertsHere = !!row.notify?.ntfy?.enabled && row.notify.ntfy.alertTopic === here;
  const canTrade = row.enabled && serverHealthy() && cb?.ok && cb.trade;
  const change = async (patch) => { setBusy(true); setError(await updateServer(patch)); setBusy(false); };

  function toggleServer() {
    if (row.enabled && positions.length && !window.confirm(`The server holds ${positions.length} real position${positions.length === 1 ? '' : 's'}. If you switch it off, nothing manages ${positions.length === 1 ? 'it' : 'them'}. Switch it off anyway?`)) return;
    change({ enabled: !row.enabled, ...(row.enabled ? { live_mode: 'off' } : {}) });
  }
  function toggleLive() {
    if (live) {
      if (positions.length && !window.confirm(`Switching real trades off does not sell. The server stops managing ${positions.map((p) => p.sym).join(', ')}, so watch or sell on Coinbase yourself. Switch off?`)) return;
      change({ live_mode: 'off' });
    } else if (canTrade && window.confirm(LIVE_TEXT)) change({ live_mode: 'auto' });
  }

  return (
    <Card className="p-4 space-y-4">
      <div className="flex items-center gap-2 flex-wrap">
        <div className="text-sm font-semibold text-white">Always-on server</div>
        <Badge tone={!row.enabled ? 'grey' : live ? 'red' : 'green'}>{!row.enabled ? 'OFF' : live ? 'LIVE — REAL MONEY' : 'PAPER ONLY'}</Badge>
        <button type="button" className={`${BTN} ml-auto`} disabled={busy} onClick={toggleServer}>{row.enabled ? 'Switch off' : 'Switch on'}</button>
      </div>
      <p className="text-xs text-[#8b949e] leading-relaxed">Runs the Trading Desk every 5 minutes and sends alerts, even with the app closed and your phone off.</p>
      {error && <p role="alert" className="text-xs text-red-400">{error}</p>}

      <dl className="text-xs text-[#8b949e] space-y-1.5">
        <div>Last check: <span className={s.ok === false ? 'text-red-400' : 'text-white'}>{row.last_run_at ? timeAgo(Date.parse(row.last_run_at)) : 'not yet'}{s.note ? ` — ${s.note}` : ''}</span></div>
        {s.runs?.week > 0 && <div>Past 7 days: <span className="text-white">{s.runs.week_ok} of {s.runs.week} checks worked</span></div>}
        <div>Coinbase key: <span className="text-white">{!cb?.set ? 'not added' : !cb.ok ? cb.error : cb.trade ? 'works, can trade' : 'works, but has no Trade permission'}</span></div>
        {cb?.transfer && <div className="text-yellow-300">This key can also move money out of Coinbase. Use a key without the Transfer permission.</div>}
        <div>Stock data: <span className="text-white">{!s.stocks?.set ? 'no Twelve Data key added, so crypto only' : s.stocks.error ?? `${s.stocks.loaded} of ${s.stocks.total} charts ready`}</span></div>
        <div className="flex flex-wrap items-center gap-2">Phone alerts: <span className="text-white">{alertsHere ? 'sent to this device’s alert channel' : row.notify?.ntfy?.enabled ? 'sent to another device’s alert channel' : 'not set up'}</span>
          <button type="button" className={BTN} disabled={busy} onClick={() => change({ notify: alertsForServer() })}>{alertsHere ? 'Update alert choices' : 'Use this device’s alerts'}</button></div>
        {s.phoneError && <div className="text-red-400">{s.phoneError}</div>}
      </dl>

      <div className="rounded-lg border border-[#30363d] bg-[#1c2128] p-3 space-y-2">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-sm text-white">Real trades</span>
          <button type="button" className={`${BTN} ml-auto`} disabled={busy || (!live && !canTrade)} onClick={toggleLive}>{live ? 'Switch off real trades' : 'Switch on real trades'}</button>
        </div>
        <p className="text-xs text-[#8b949e]">{live ? 'The server places the buys. Your other devices leave them to it.'
          : canTrade ? 'Ready. Only trades the desk opens after you switch this on are bought.'
            : 'Available once the server is on, its last check worked, and it has a Coinbase key that can trade.'}</p>
        {s.live?.account && live && <p className="text-xs text-[#8b949e]">Coinbase balance: <span className="font-mono text-white">{fmtUsd(s.live.account.equity)}</span></p>}
        {positions.map((p) => (
          <div key={p.sym} className="flex flex-wrap items-center gap-2 text-xs">
            <CoinChip sym={p.sym} size="sm" /><span className="text-white font-semibold">{p.sym}</span>
            <span className="font-mono text-[#8b949e]">{Number(Number(p.qty).toFixed(5))} @ {fmtPrice(p.entryPrice)} · stop {fmtPrice(p.stop)}</span>
            {p.status !== 'open' && <Badge tone="blue">{p.status}</Badge>}
          </div>
        ))}
      </div>

      {(s.live?.log?.length > 0 || s.log?.length > 0) && <div>
        <SectionLabel className="mb-1.5">Server activity</SectionLabel>
        <ul className="space-y-1 max-h-56 overflow-y-auto text-xs">
          {[...(s.live?.log ?? []), ...(s.log ?? [])].sort((a, b) => b.time - a.time).slice(0, 20).map((l, i) => (
            <li key={`${l.time}-${i}`} className="flex gap-2"><span className={`flex-1 break-words ${l.kind === 'error' ? 'text-red-400' : 'text-[#c9d1d9]'}`}>{l.text}</span><span className="text-[#8b949e] whitespace-nowrap">{timeAgo(l.time)}</span></li>
          ))}
        </ul>
      </div>}
    </Card>
  );
}
