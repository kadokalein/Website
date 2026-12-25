// Keeps the admin's paper portfolio in Supabase (table paper_portfolios), so the website and
// the iPhone app share one account. Every save names the revision it started from; the database
// refuses a save that is not exactly one ahead, so when two devices scan at the same time the
// first one wins and the other throws its scan away instead of booking the same trade twice.
// Only the paper account and its settings are stored: never API keys.

function shareable({ account, settings }) {
  const { version, startBalance, cash, positions, trades, days, signals, createdAt, lastUpdate } = account;
  return {
    account: { version, startBalance, cash, positions, trades, days, signals, createdAt, lastUpdate },
    settings: { auto: !!settings.auto, shorts: !!settings.shorts, sectors: settings.sectors ?? {} },
  };
}

function valid({ account, settings } = {}) {
  return account?.version === 1 && Number.isFinite(account.cash) && Number.isFinite(account.startBalance)
    && Array.isArray(account.trades) && account.positions && account.days && typeof settings?.auto === 'boolean';
}

// onData({ account, settings }) runs when another device saved something newer.
// onPhase(phase, updatedAt): 'synced' | 'empty' | 'offline' | 'saving' | 'conflict' | 'unsaved'
export function portfolioSync(client, userId, onData, onPhase) {
  let revision = 0, request = 0, saving = false, disposed = false, current = false;
  const table = () => client.from('paper_portfolios');
  const isCurrent = () => !disposed && !saving && current;

  const refresh = async () => {
    if (saving || disposed) return;
    const mine = ++request;
    try {
      let query = table().select('revision,portfolio,updated_at').eq('user_id', userId);
      if (revision) query = query.gt('revision', revision);
      const { data, error } = await query.abortSignal(AbortSignal.timeout(12_000)).maybeSingle();
      if (disposed || mine !== request) return;
      if (error) throw error;
      if (data) {
        if (!valid(data.portfolio)) throw new Error('Invalid portfolio');
        revision = data.revision;
        onData(shareable(data.portfolio));
      }
      current = !!revision;
      onPhase(current ? 'synced' : 'empty', data?.updated_at);
    } catch {
      if (disposed || mine !== request) return;
      current = false;
      onPhase('offline');
    }
  };

  return {
    refresh,
    // → true only when the database confirmed the save.
    save: async (state, create = false) => {
      if (disposed || saving || (create ? revision !== 0 : !current)) return false;
      const portfolio = shareable(state);
      if (!valid(portfolio)) return false;
      saving = true;
      request++;
      onPhase('saving');
      try {
        const { data, error } = await (create
          ? table().insert({ user_id: userId, portfolio })
          : table().update({ portfolio, revision: revision + 1 }).eq('user_id', userId).eq('revision', revision)
        ).select('revision,updated_at').abortSignal(AbortSignal.timeout(12_000)).maybeSingle();
        if (disposed) return false;
        if (error || !data) {
          if (!error || error.code === '23505') {
            saving = false;
            await refresh();
            if (!disposed && current) onPhase('conflict');
            return false;
          }
          throw error;
        }
        revision = data.revision;
        current = true;
        onPhase('synced', data.updated_at);
        return true;
      } catch {
        current = false;
        if (!disposed) onPhase('unsaved');
        return false;
      } finally {
        saving = false;
      }
    },
    current: isCurrent,
    dispose() { disposed = true; request++; },
  };
}
