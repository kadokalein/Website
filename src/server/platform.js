// The server's version of src/lib/platform.js. Like the iPhone app, it sends its requests itself,
// so no local proxy is needed.
export const IS_SERVER = true;
export const IS_NATIVE = true;
export const IS_IOS_APP = false;
export const PUBLIC_SITE = 'https://pprograms.com/';
export const APP_SCHEME = 'prometheaprograms';
export const pageLink = (hash = '#/desk') => `${PUBLIC_SITE}${String(hash).startsWith('#') ? hash : `#${hash}`}`;

// Every order and cancellation passes here: guard(url, body) → a reason not to send it, or null.
let guard = async () => 'the server is not ready';
export const setGuard = (fn) => { guard = fn; };

const busy = new Set();
export async function settled(ms) {
  const end = Date.now() + ms;
  while (busy.size && Date.now() < end) await Promise.race([Promise.allSettled([...busy]), new Promise((r) => setTimeout(r, end - Date.now()))]);
}

export function nativeRequest(url, options) {
  const p = send(url, options);
  busy.add(p);
  p.catch(() => {}).finally(() => busy.delete(p));
  return p;
}

async function send(url, { method = 'GET', headers = {}, body, timeoutMs = 30_000 } = {}) {
  if (method !== 'GET' && new URL(url).hostname === 'api.coinbase.com') {
    const why = await guard(url, body);
    // Shaped like a refusal from Coinbase, so the trader knows for certain nothing was placed.
    if (why) return { ok: false, status: 409, text: JSON.stringify({ message: `Not sent: ${why}` }), headers: {} };
  }
  const res = await fetch(url, { method, headers, body: body || undefined, signal: AbortSignal.timeout(timeoutMs) });
  return { ok: res.ok, status: res.status, text: await res.text(), headers: Object.fromEntries(res.headers) };
}
