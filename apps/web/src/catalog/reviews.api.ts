import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { useAuthStore } from '../auth/auth.store';

/** A product review, or a store rating with its three sub-scores. */
export type ReviewKind = 'product' | 'store';

export interface PublicReview {
  id: string;
  rating: number;
  body: string;
  createdAt: string;
  editedAt: string | null;
  author: string;
  communication?: number | null;
  accuracy?: number | null;
  responseSpeed?: number | null;
  reply: { body: string; publishedAt: string | null } | null;
}

export interface OwnReview {
  id: string;
  rating: number;
  body: string;
  status: 'PUBLISHED' | 'HIDDEN' | 'REMOVED';
  createdAt: string;
  editedAt: string | null;
}

export interface ReviewInput {
  rating: number;
  body: string;
}

/** `ref` is the product id or the store slug, the way the API addresses each. */
const base = (kind: ReviewKind, ref: string) =>
  kind === 'product' ? `/products/${ref}/reviews` : `/vendors/${ref}/reviews`;
const key = (kind: ReviewKind, ref: string) => ['reviews', kind, ref] as const;

export const usePublicReviews = (kind: ReviewKind, ref: string) =>
  useQuery({
    queryKey: [...key(kind, ref), 'list'],
    queryFn: () => api<PublicReview[]>(base(kind, ref), { anonymous: true }),
  });

/** Only customers write reviews, so only they ask for their own. */
export const useOwnReview = (kind: ReviewKind, ref: string) => {
  const customer = useAuthStore((s) => s.principal?.role === 'END_USER');
  return useQuery({
    queryKey: [...key(kind, ref), 'mine'],
    queryFn: () =>
      api<{ review: OwnReview | null }>(`${base(kind, ref)}/mine`).then((r) => r.review),
    enabled: customer,
  });
};

/**
 * Writing, editing or deleting moves the average shown on the product or store page, so those reload too.
 */
export function useSaveReview(kind: ReviewKind, ref: string) {
  const qc = useQueryClient();
  const settled = () => {
    void qc.invalidateQueries({ queryKey: key(kind, ref) });
    void qc.invalidateQueries({ queryKey: [kind === 'product' ? 'product' : 'vendor'] });
  };
  const save = useMutation({
    mutationFn: ({ input, existing }: { input: ReviewInput; existing: boolean }) =>
      existing
        ? api<OwnReview>(`${base(kind, ref)}/mine`, { method: 'PATCH', body: input })
        : api<OwnReview>(base(kind, ref), { method: 'POST', body: input }),
    onSuccess: settled,
  });
  const remove = useMutation({
    mutationFn: () => api<void>(`${base(kind, ref)}/mine`, { method: 'DELETE' }),
    onSuccess: settled,
  });
  return { save, remove };
}

export const useReportReview = (kind: ReviewKind) =>
  useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      api<{ id: string }>(`/reviews/${kind}/${id}/report`, { method: 'POST', body: { reason } }),
  });
