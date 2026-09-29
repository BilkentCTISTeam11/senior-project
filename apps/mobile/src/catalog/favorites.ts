import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { unwrap } from '@keyif/api-client';
import { client } from '../api/client';
import { useSession } from '../auth/session';

export const favoriteIdsKey = ['favorites', 'ids'] as const;

export function useFavoriteIds() {
  const authenticated = useSession((state) => state.status === 'authenticated');
  return useQuery({
    queryKey: favoriteIdsKey,
    queryFn: () => unwrap<string[]>(client.GET('/api/v1/favorites/ids')),
    enabled: authenticated,
    staleTime: 30_000,
  });
}

export function useToggleFavorite() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ productId, favorited }: { productId: string; favorited: boolean }) =>
      favorited
        ? unwrap(client.DELETE('/api/v1/favorites/{productId}', { params: { path: { productId } } }))
        : unwrap(client.POST('/api/v1/favorites/{productId}', { params: { path: { productId } } })),
    onMutate: async ({ productId, favorited }) => {
      await queryClient.cancelQueries({ queryKey: favoriteIdsKey });
      const previous = queryClient.getQueryData<string[]>(favoriteIdsKey);
      queryClient.setQueryData<string[]>(favoriteIdsKey, (ids = []) =>
        favorited ? ids.filter((id) => id !== productId) : [...new Set([...ids, productId])]);
      return { previous };
    },
    onError: (_error, _variables, context) => {
      queryClient.setQueryData(favoriteIdsKey, context?.previous);
    },
    onSettled: () => { void queryClient.invalidateQueries({ queryKey: ['favorites'] }); },
  });
}
