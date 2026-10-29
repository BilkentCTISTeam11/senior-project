import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, isApiError } from '../api/client';
import { type ReasonCode } from './api';

export interface ReviewSnippet {
  id: string;
  rating: number;
  body: string;
  status: 'PUBLISHED' | 'HIDDEN' | 'REMOVED';
  product?: { id: string; name: string };
  vendor?: { id: string; companyName: string };
}

export type ReportSource = 'VENDOR' | 'USER';

export interface ReportRow {
  id: string;
  reason: string;
  status: 'OPEN' | 'UPHELD' | 'DISMISSED';
  /** A store reported a review of itself, or a customer reported someone else's. */
  source: ReportSource;
  createdAt: string;
  vendorId: string;
  productReview: ReviewSnippet | null;
  storeReview: ReviewSnippet | null;
}

export interface ReplyRow {
  id: string;
  body: string;
  status: 'PENDING' | 'PUBLISHED' | 'REJECTED';
  createdAt: string;
  vendorId: string;
  productReview: ReviewSnippet | null;
  storeReview: ReviewSnippet | null;
}

export interface ReviewInContext {
  kind: 'product' | 'store';
  id: string;
  rating: number;
  body: string;
  status: 'PUBLISHED' | 'HIDDEN' | 'REMOVED';
  createdAt: string;
  author: { id: string; name: string };
  subject: { id: string; name: string; slug: string };
  reply: { id: string; body: string; status: string } | null;
  eligibility: { placed: boolean; inquired: boolean };
}

export interface ReportDetail extends Omit<ReportRow, 'productReview' | 'storeReview'> {
  vendor: { id: string; companyName: string } | null;
  /** The customer who filed it; null for a store's report. */
  reporter: { id: string; name: string } | null;
  review: ReviewInContext | null;
  reports: { id: string; reason: string; status: string; source: ReportSource; createdAt: string }[];
}

export interface ReplyDetail extends Omit<ReplyRow, 'productReview' | 'storeReview'> {
  vendor: { id: string; companyName: string } | null;
  review: ReviewInContext | null;
  previousRejections: number;
  moderationNote: string | null;
}

export interface ModerationCounts {
  openReports: number;
  highPriority: number;
  productReports: number;
  storeReports: number;
  pendingReplies: number;
  resolvedToday: number;
  priorityHours: number;
}

const key = ['admin', 'moderation'] as const;

export const useModerationCounts = () =>
  useQuery({ queryKey: [...key, 'counts'], queryFn: () => api<ModerationCounts>('/admin/reviews/counts') });

export const useReportDetail = (id: string | undefined) =>
  useQuery({ queryKey: [...key, 'report', id], queryFn: () => api<ReportDetail>(`/admin/reviews/reports/${id}`), enabled: Boolean(id) });

export const useReplyDetail = (id: string | undefined) =>
  useQuery({ queryKey: [...key, 'reply', id], queryFn: () => api<ReplyDetail>(`/admin/reviews/replies/${id}`), enabled: Boolean(id) });

function useModerationMutation<T>(fn: (vars: T) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => void qc.invalidateQueries({ queryKey: key }),
    onError: (error) => {
      if (isApiError(error) && error.statusCode === 409) void qc.invalidateQueries({ queryKey: key });
    },
  });
}

export type ReportAction = 'uphold' | 'dismiss';

export const useReportDecision = () =>
  useModerationMutation(({ id, action, reasonCode, note }: { id: string; action: ReportAction; reasonCode?: ReasonCode; note?: string }) =>
    api(`/admin/reviews/reports/${id}/${action}`, { method: 'POST', body: { reasonCode, note: note || undefined } }),
  );

export const useReviewVisibility = () =>
  useModerationMutation(
    ({ kind, id, action, reasonCode, note }: { kind: 'product' | 'store'; id: string; action: 'hide' | 'restore' | 'remove'; reasonCode?: ReasonCode; note: string }) =>
      api(`/admin/reviews/${kind}/${id}/${action}`, { method: 'POST', body: { reasonCode, note } }),
  );

export const useReplyDecision = () =>
  useModerationMutation(({ id, action, reasonCode, note }: { id: string; action: 'approve' | 'reject'; reasonCode?: ReasonCode; note?: string }) =>
    api(`/admin/reviews/replies/${id}/${action}`, { method: 'POST', body: { reasonCode, note: note || undefined } }),
  );

/** The review a report or reply is about, whichever kind it is. */
export const reviewOf = (row: { productReview: ReviewSnippet | null; storeReview: ReviewSnippet | null }) =>
  row.productReview
    ? { kind: 'product' as const, review: row.productReview, subject: row.productReview.product?.name ?? '' }
    : { kind: 'store' as const, review: row.storeReview!, subject: row.storeReview?.vendor?.companyName ?? '' };
