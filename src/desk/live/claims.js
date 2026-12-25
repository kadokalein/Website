// One live order per desk trade, however many devices are open.
//
// The website and the iPhone app read the same paper portfolio, so both can see the same new
// trade. Before a live buy is sent, the device writes the trade's id to Supabase, where
// (user, trade) is a primary key: only one device can be first, and only that one buys. If the
// answer is not a clear yes, no order goes out. Nothing else is stored: no keys, amounts or balances.

import { supabase } from '../../lib/supabase';

const DEVICE_KEY = 'pp_device_id';
let memoryId = null;

export function deviceId() {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) { id = crypto.randomUUID(); localStorage.setItem(DEVICE_KEY, id); }
    return id;
  } catch {
    return (memoryId ??= crypto.randomUUID());
  }
}

// → 'mine' (this device may place it), 'taken' (another device has it), 'unknown' (could not ask)
export async function claimTrade(tradeId, client = supabase, device = deviceId()) {
  if (!client) return 'unknown';
  const table = () => client.from('live_trade_claims');
  try {
    const { error } = await table().insert({ trade_id: String(tradeId), device_id: device }).abortSignal(AbortSignal.timeout(10_000));
    if (!error) return 'mine';
    if (error.code !== '23505') return 'unknown';
    // Already claimed. It is still ours if an earlier answer got lost on the way back.
    const { data, error: readError } = await table().select('device_id').eq('trade_id', String(tradeId)).abortSignal(AbortSignal.timeout(10_000)).maybeSingle();
    if (readError || !data) return 'unknown';
    return data.device_id === device ? 'mine' : 'taken';
  } catch {
    return 'unknown';
  }
}
