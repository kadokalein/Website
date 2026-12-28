// The server's version of src/lib/idb.js: the saved stock history lives in the database.
import { cacheGet, cacheSet } from './db.js';
export async function idbGet(key) { try { return JSON.parse(await cacheGet(key)); } catch { return null; } }
export async function idbSet(key, value) { try { await cacheSet(key, JSON.stringify(value)); } catch { /* downloaded again next time */ } }
export async function idbDel() { /* not used here */ }
