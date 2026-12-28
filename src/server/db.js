// The server's database access: plain requests to Supabase's REST API with the service key, which
// Supabase gives its functions and which never leaves them.
import { env } from './env.js';

function serviceKey() {
  const legacy = env('SUPABASE_SERVICE_ROLE_KEY');
  if (legacy) return legacy;
  try { return Object.values(JSON.parse(env('SUPABASE_SECRET_KEYS')))[0] ?? ''; } catch { return ''; }
}

export async function db(path, { method = 'GET', body, prefer } = {}) {
  const key = serviceKey();
  const res = await fetch(`${env('SUPABASE_URL')}/rest/v1/${path}`, {
    method, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15_000),
    headers: { apikey: key, ...(key.startsWith('sb_') ? {} : { Authorization: `Bearer ${key}` }), 'Content-Type': 'application/json', ...(prefer ? { Prefer: prefer } : {}) },
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (!res.ok) throw Object.assign(new Error(`Database: ${json?.message ?? res.status}`), { code: json?.code });
  return json;
}
export const rpc = (name, args = {}) => db(`rpc/${name}`, { method: 'POST', body: args });

// Price history, compressed to keep the traffic small.
const through = (data, stream) => new Response(new Blob([data]).stream().pipeThrough(stream));
export async function cacheGet(key) {
  const rows = await db(`desk_server_cache?key=eq.${encodeURIComponent(key)}&select=value`);
  if (!rows[0]) return null;
  const bytes = Uint8Array.from(atob(rows[0].value), (c) => c.charCodeAt(0));
  return through(bytes, new DecompressionStream('gzip')).text();
}
export async function cacheSet(key, text) {
  const bytes = new Uint8Array(await through(text, new CompressionStream('gzip')).arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  await db('desk_server_cache', { method: 'POST', body: { key, value: btoa(s), updated_at: new Date().toISOString() }, prefer: 'resolution=merge-duplicates,return=minimal' });
}
