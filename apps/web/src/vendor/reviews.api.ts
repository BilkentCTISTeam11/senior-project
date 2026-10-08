import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';

export type ReviewFilter = 'all' | 'awaiting' | 'five' | 'low' | 'reported';
export type ReplyStatus = 'PENDING' | 'PUBLISHED' | 'REJECTED';

export interface ReplyView {
  id: string;
  status: ReplyStatus;
  body: string;
  moderationNote: string | null;
  createdAt: string;
  decidedAt: string | null;
}

export interface Distribution {
  stars: number;
  count: number;
  percent: number;
}

export interface ReviewItem {
  id: string;
  rating: number;
  body: string;
  createdAt: string;
  status: 'PUBLISHED' | 'HIDDEN';
  product: {
    id: string;
    name: string;
    slug: string;
    sku: string | null;
    thumbnailUrl: string | null;
  };
  customer: { id: string; name: string };
  placedInDesign: boolean;
  reply: ReplyView | null;
  reported: boolean;
  awaitingReply: boolean;
  priority: boolean;
}

export interface ReviewsOverview {
  items: ReviewItem[];
  metrics: {
    average: number | null;
    averageDelta: number | null;
    total: number;
    new30: number;
    awaiting: number;
    priority: number;
    reported: number;
    responseRate: number | null;
    questions: { total: number; unanswered: number; urgent: number };
  };
  distribution: Distribution[];
  topProducts: { id: string; name: string; count: number; average: number }[];
}

export interface ReviewDetail {
  review: ReviewItem;
  product: {
    id: string;
    name: string;
    slug: string;
    sku: string | null;
    thumbnailUrl: string | null;
    status: string;
    average: number;
    reviewCount: number;
  };
  customer: { name: string; reviewCount: number; average: number };
  previousId: string | null;
  nextId: string | null;
}

export interface StoreReviewItem {
  id: string;
  rating: number;
  communication: number | null;
  accuracy: number | null;
  responseSpeed: number | null;
  body: string;
  createdAt: string;
  customer: { id: string; name: string };
  placedInDesign: boolean;
  reply: ReplyView | null;
  reported: boolean;
  awaitingReply: boolean;
}

export interface StoreOverview {
  average: number | null;
  total: number;
  distribution: Distribution[];
  subScores: {
    communication: number | null;
    accuracy: number | null;
    responseSpeed: number | null;
  };
  items: StoreReviewItem[];
  awaiting: number;
}

export interface QuestionItem {
  id: string;
  body: string;
  createdAt: string;
  urgent: boolean;
  product: { id: string; name: string };
  customer: { name: string };
  answer: { body: string; createdAt: string } | null;
}

export interface QuestionsResponse {
  items: QuestionItem[];
  counts: { total: number; unanswered: number; urgent: number };
}

export interface ReviewAnalytics {
  range: { from: string; to: string; days: number };
  metrics: {
    average: number | null;
    averageDelta: number | null;
    responseRate: number | null;
    responseRateDelta: number | null;
    responseHours: number | null;
    responseHoursDelta: number | null;
    positiveShare: number | null;
    positiveShareDelta: number | null;
    total: number;
  };
  trend: { weekStart: string; average: number | null; count: number }[];
  themes: { key: string; positive: number; negative: number }[];
  productRatings: { id: string; name: string; count: number; average: number }[];
}

const POLL_MS = 15000;
const reviewsKey = ['vendor', 'reviews'] as const;

export function useReviewsOverview(filter: ReviewFilter, productId: string, q: string) {
  const params = new URLSearchParams();
  if (filter !== 'all') params.set('filter', filter);
  if (productId) params.set('productId', productId);
  if (q.trim()) params.set('q', q.trim());
  const qs = params.toString();
  return useQuery({
    queryKey: [...reviewsKey, 'overview', filter, productId, q.trim()],
    queryFn: () => api<ReviewsOverview>(`/vendor/reviews/overview${qs ? `?${qs}` : ''}`),
    refetchInterval: POLL_MS,
  });
}

export const useReviewDetail = (id: string | undefined) =>
  useQuery({
    queryKey: [...reviewsKey, 'detail', id],
    queryFn: () => api<ReviewDetail>(`/vendor/reviews/${id}`),
    enabled: Boolean(id),
  });

export const useReviewAnalytics = (days: number, productId: string) =>
  useQuery({
    queryKey: [...reviewsKey, 'analytics', days, productId],
    queryFn: () =>
      api<ReviewAnalytics>(
        `/vendor/reviews/analytics?days=${days}${productId ? `&productId=${productId}` : ''}`,
      ),
  });

export const useStoreOverview = (filter: 'all' | 'awaiting' | 'reported') =>
  useQuery({
    queryKey: [...reviewsKey, 'store', filter],
    queryFn: () =>
      api<StoreOverview>(
        `/vendor/store-reviews/overview${filter === 'all' ? '' : `?filter=${filter}`}`,
      ),
    refetchInterval: POLL_MS,
  });

export const useQuestions = (filter: 'all' | 'unanswered') =>
  useQuery({
    queryKey: [...reviewsKey, 'questions', filter],
    queryFn: () => api<QuestionsResponse>(`/vendor/questions?filter=${filter}`),
    refetchInterval: POLL_MS,
  });

function useReviewMutation<TVars>(request: (vars: TVars) => Promise<unknown>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: request,
    onSuccess: () => void client.invalidateQueries({ queryKey: reviewsKey }),
  });
}

export const useReplyToReview = () =>
  useReviewMutation(({ id, body, store }: { id: string; body: string; store?: boolean }) =>
    api<ReplyView>(`/vendor/${store ? 'store-reviews' : 'reviews'}/${id}/reply`, {
      method: 'POST',
      body: { body },
    }),
  );

export const useReportReview = () =>
  useReviewMutation(({ id, reason, store }: { id: string; reason: string; store?: boolean }) =>
    api(`/vendor/${store ? 'store-reviews' : 'reviews'}/${id}/report`, {
      method: 'POST',
      body: { reason },
    }),
  );

export const useAnswerQuestion = () =>
  useReviewMutation(({ id, body }: { id: string; body: string }) =>
    api(`/vendor/questions/${id}/answer`, { method: 'POST', body: { body } }),
  );

export const REPLY_MAX = 500;
