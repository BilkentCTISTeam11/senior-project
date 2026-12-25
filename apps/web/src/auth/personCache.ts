import { type QueryClient } from '@tanstack/react-query';
import { useAuthStore } from './auth.store';

/**
 * GENEL-22: the keys of cached answers (`['me']`, `['rooms']`) do not say whose they are, so the cache goes with the person: on every way out,
 * and when somebody else follows. A renewed token and a guest who signs in leave it alone.
 */
export const dropCacheWithPerson = (qc: QueryClient) =>
  useAuthStore.subscribe(({ principal }, { principal: before }) => {
    if (!before || before.id === principal?.id) return;
    const cache = qc.getQueryCache();
    for (const query of cache.getAll()) {
      // Not `qc.clear()`: a page on screen would not be told, and show the old answer or "loading" for ever.
      if (query.getObserversCount()) query.reset();
      else cache.remove(query);
    }
    qc.getMutationCache().clear();
    // Only after React has taken the pages of the person away: those must not ask without a token.
    setTimeout(() => {
      void qc.refetchQueries({
        type: 'active',
        predicate: ({ state }) => state.status === 'pending' && state.fetchStatus === 'idle',
      });
    });
  });
