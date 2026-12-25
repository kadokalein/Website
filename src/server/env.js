// Loaded first: gives the shared code the localStorage it expects. The values live in memory and
// are filled from the database at the start of each run (desk.js).
const values = new Map();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (k) => values.get(k) ?? null,
  setItem: (k, v) => { values.set(k, String(v)); },
  removeItem: (k) => { values.delete(k); },
} });

export const env = (name) => globalThis.Deno?.env.get(name) ?? '';
