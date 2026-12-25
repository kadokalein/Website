import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../hooks/useAuth';
import { WatchlistContext } from './watchlist';

const lsKey = uid => `pp_watchlist_${uid}`;

function readLocal(uid) {
  try {
    const list = JSON.parse(localStorage.getItem(lsKey(uid)) ?? '[]');
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

const NONE = { uid: null, symbols: [], error: null };

export function WatchlistProvider({ children }) {
  const { user } = useAuth();
  const uid = user?.id ?? null; // the user object is replaced on every token refresh; the id is not
  const [state, setState] = useState(NONE);
  const [attempt, setAttempt] = useState(0);
  const saving = useRef(new Set()); // coins with a save in progress

  // Load when the signed-in account changes
  useEffect(() => {
    if (!uid) return;
    let current = true;
    const load = supabase
      ? supabase.from('watchlist').select('symbol').eq('user_id', uid).order('added_at', { ascending: false })
        .then(({ data, error }) => { if (error) throw error; return data.map(r => r.symbol); })
      : Promise.resolve(readLocal(uid));
    load.then(
      symbols => { if (current) setState({ uid, symbols, error: null }); },
      () => { if (current) setState(s => ({ uid, symbols: s.uid === uid ? s.symbols : [], error: 'Your watchlist could not be loaded.' })); },
    );
    return () => { current = false; };
  }, [uid, attempt]);

  const { symbols, error } = uid && state.uid === uid ? state : NONE;
  const loading = Boolean(uid) && state.uid !== uid;

  const toggle = useCallback(async symbol => {
    // Not before the saved list has loaded, and one save per coin at a time.
    if (!uid || loading || saving.current.has(symbol)) return;
    saving.current.add(symbol);
    const adding = !symbols.includes(symbol);
    const apply = (on, message = null) => setState(s => {
      if (s.uid !== uid) return s;
      const rest = s.symbols.filter(x => x !== symbol);
      return { ...s, symbols: on ? [symbol, ...rest] : rest, error: message };
    });
    apply(adding);
    try {
      if (!supabase) {
        const rest = readLocal(uid).filter(x => x !== symbol);
        localStorage.setItem(lsKey(uid), JSON.stringify(adding ? [symbol, ...rest] : rest));
      } else {
        const table = supabase.from('watchlist');
        const { error: failed } = adding
          ? await table.insert({ user_id: uid, symbol })
          : await table.delete().eq('user_id', uid).eq('symbol', symbol);
        if (failed && failed.code !== '23505') throw failed; // 23505: already saved
      }
    } catch {
      apply(!adding, `${symbol} could not be ${adding ? 'added to' : 'removed from'} your watchlist.`); // undo: it was not saved
    } finally {
      saving.current.delete(symbol);
    }
  }, [uid, loading, symbols]);

  const isWatching = useCallback(symbol => symbols.includes(symbol), [symbols]);
  const reload = useCallback(() => setAttempt(n => n + 1), []);

  return (
    <WatchlistContext.Provider value={{ symbols, loading, error, toggle, isWatching, reload }}>
      {children}
    </WatchlistContext.Provider>
  );
}
