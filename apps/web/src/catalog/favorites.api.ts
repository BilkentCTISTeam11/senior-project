import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { useAuthStore } from '../auth/auth.store';
import type { ProductCard } from './catalog.api';

/** Just the ids, so any card/grid can cheaply mark whether it's saved. */
export const useFavoriteIds = () => {
  const authed = useAuthStore((s) => s.principal !== null);
  return useQuery({
    queryKey: ['favorites', 'ids'],
    queryFn: () => api<string[]>('/favorites/ids'),
    enabled: authed,
    staleTime: 30_000,
  });
};

export const useFavorites = () => {
  const authed = useAuthStore((s) => s.principal !== null);
  return useQuery({
    queryKey: ['favorites', 'list'],
    queryFn: () => api<ProductCard[]>('/favorites'),
    enabled: authed,
  });
};

type ToggleFavoriteVars = { productId: string; favorited: boolean };
type ToggleFavoriteContext = { previous?: string[] };

export function useToggleFavorite() {
  const qc = useQueryClient();
  return useMutation<void, Error, ToggleFavoriteVars, ToggleFavoriteContext>({
    mutationFn: async ({ productId, favorited }) => {
      if (favorited) {
        await api<void>(`/favorites/${productId}`, { method: 'DELETE' });
      } else {
        await api<{ favorited: true }>(`/favorites/${productId}`, { method: 'POST', body: {} });
      }
    },
    onMutate: async ({ productId, favorited }) => {
      await qc.cancelQueries({ queryKey: ['favorites', 'ids'] });
      const previous = qc.getQueryData<string[]>(['favorites', 'ids']);
      qc.setQueryData<string[]>(['favorites', 'ids'], (ids = []) =>
        favorited ? ids.filter((id) => id !== productId) : [...ids, productId],
      );
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) qc.setQueryData(['favorites', 'ids'], context.previous);
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ['favorites'] }),
  });
}
