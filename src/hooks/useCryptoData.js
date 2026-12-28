import { useState, useEffect, useCallback, useRef } from 'react';
import { analyzeCandles } from '../utils/indicators';
import { fetchCandles } from '../utils/binanceApi';

const REFRESH_MS = 60_000; // candles are hourly or longer; refreshing every few seconds only spends Coinbase's rate limit

const EMPTY = { key: null, data: null, candles: null, loading: true, error: null, lastUpdated: null };

export function useCoinData(coinSymbol, timeframe, refreshMs = REFRESH_MS) {
  const [state, setState] = useState(EMPTY);

  // Only the newest request may write its answer: a slow reply for the coin or timeframe just
  // left must never show up under the new one's name.
  const latest = useRef(0);
  const key = `${coinSymbol}|${timeframe}`;

  const fetchData = useCallback(async () => {
    const id = ++latest.current;
    setState((prev) => (prev.key === key ? { ...prev, loading: true, error: null } : { ...EMPTY, key }));
    try {
      const { candles, interval } = await fetchCandles(coinSymbol, timeframe);
      const analysis = analyzeCandles(candles, interval);
      if (id !== latest.current) return;
      setState({ key, data: analysis, candles, loading: false, error: null, lastUpdated: new Date() });
    } catch (err) {
      if (id !== latest.current) return;
      setState((prev) => ({
        ...prev,
        loading: false,
        error: err.message ?? 'Failed to fetch data',
      }));
    }
  }, [key, coinSymbol, timeframe]);

  useEffect(() => {
    fetchData();
    const timer = setInterval(fetchData, refreshMs);
    const requests = latest;
    return () => { clearInterval(timer); requests.current += 1; };
  }, [fetchData, refreshMs]);

  // Until the first answer for this coin and timeframe arrives, show "loading", not the old numbers.
  const { data, candles, loading, error, lastUpdated } = state.key === key ? state : EMPTY;
  return { data, candles, loading, error, lastUpdated, refresh: fetchData };
}
