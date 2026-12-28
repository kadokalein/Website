import { createContext, useContext } from 'react';

export const WatchlistContext = createContext({
  symbols: [], loading: false, error: null,
  toggle: () => {}, isWatching: () => false, reload: () => {},
});

export function useWatchlist() {
  return useContext(WatchlistContext);
}
