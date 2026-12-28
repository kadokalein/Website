// The server's version of src/desk/live/claims.js: same table, same rule (first one to claim buys).
import { db } from './db.js';
let user = null;
export const setClaimUser = (id) => { user = id; };
export async function claimTrade(tradeId) {
  const id = String(tradeId);
  try {
    await db('live_trade_claims', { method: 'POST', body: { user_id: user, trade_id: id, device_id: 'server' }, prefer: 'return=minimal' });
    return 'mine';
  } catch (e) {
    if (e.code !== '23505') return 'unknown';
    try {
      const rows = await db(`live_trade_claims?user_id=eq.${user}&trade_id=eq.${encodeURIComponent(id)}&select=device_id`);
      return rows[0] ? (rows[0].device_id === 'server' ? 'mine' : 'taken') : 'unknown';
    } catch { return 'unknown'; }
  }
}
