import { type QueryClient } from '@tanstack/react-query';
import { useAuthStore } from './auth.store';

/**
 * GENEL-22: the keys of cached answers (`['me']`, `['rooms']`) do not say whose they are, so the cache goes with the person: on every way out,
 * and when somebody else follows. A renewed token and a guest who signs in leave it alone.
 */
export const dropCacheWithPerson = (qc: QueryClient) =>
  useAuthStore.subscribe(({ principal }, { principal: before }) => {
    if (before && before.id !== principal?.id) qc.clear();
  });
