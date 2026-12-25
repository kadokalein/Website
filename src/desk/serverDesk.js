// What this page knows about the server that runs the desk around the clock (src/server).
// The admin's row in desk_server holds the switches (written here) and the status (written by
// the server). It never holds the Coinbase or Twelve Data keys: those are server secrets.

import { supabase } from '../lib/supabase';
import { ensureTopics, loadNotifySettings } from '../lib/notify';

const POLL_MS = 60_000;
const HEALTHY_MS = 15 * 60_000; // it checks every 5 minutes

let row = null;
let uid = null;
const listeners = new Set();
const emit = () => { for (const fn of listeners) fn(row); };

export const serverRow = () => row;
export const onServer = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
export const serverHealthy = () => !!row?.enabled && Date.now() - Date.parse(row.last_ok_at ?? 0) < HEALTHY_MS;
// Also while it is late: buying here instead would leave a trade only this page looks after.
export const serverTradesLive = () => !!row?.enabled && row.live_mode === 'auto';

export async function refreshServer() {
  if (!supabase || !uid) return;
  const mine = uid;
  try {
    const { data, error } = await supabase.from('desk_server')
      .select('enabled,live_mode,notify,status,last_run_at,last_ok_at').eq('user_id', mine)
      .abortSignal(AbortSignal.timeout(10_000)).maybeSingle();
    if (error || mine !== uid) return;
    row = data;
    emit();
  } catch { /* keep the last answer */ }
}

// Keep the row up to date while the admin is signed in. onFirst runs after the first attempt.
export function watchServer(userId, onFirst) {
  uid = userId;
  refreshServer().finally(onFirst);
  const timer = setInterval(refreshServer, POLL_MS);
  return () => { clearInterval(timer); uid = null; row = null; emit(); };
}

// patch: { enabled?, live_mode?, notify? } → error text or null
export async function updateServer(patch) {
  const { data, error } = await supabase.from('desk_server').update(patch).eq('user_id', uid)
    .select('enabled,live_mode,notify,status,last_run_at,last_ok_at').maybeSingle();
  if (error || !data) return 'The change was not saved. Check your connection and try again.';
  row = data;
  emit();
  return null;
}

// The alert channel and choices of this device, for the server to use.
export function alertsForServer() {
  const topics = ensureTopics();
  return { ntfy: { enabled: true, ...topics }, events: loadNotifySettings().events };
}
