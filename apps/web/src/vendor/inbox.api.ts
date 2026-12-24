import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api/client';
import { useAuthStore } from '../auth/auth.store';
import type { SampleAddress } from '../projects/sampleRequests.api';

export type InboxFilter = 'all' | 'unread' | 'awaiting' | 'closed' | 'routed' | 'priority';
export type InquirySource = 'DESIGN' | 'PRODUCT' | 'STORE' | 'QUOTE';

export interface InboxItem {
  id: string;
  number: number;
  status: 'OPEN' | 'CLOSED';
  routedAt: string | null;
  awaitingReply: boolean;
  priority: boolean;
  source: InquirySource;
  /** PRO-V1-6: the sender was a verified professional when the conversation started. */
  professionalRequest?: boolean;
  /** PRO-V1-25: a sample request; `source` then says STORE, for older clients. */
  sampleRequest?: boolean;
  product: { id: string; slug: string; name: string; thumbnailUrl: string | null } | null;
  /** PRO-V1-1: `verifiedProfessional` is the admin-approved badge (optional: older API builds omit it). */
  customer: { id: string; name: string; verifiedProfessional?: boolean };
  lastMessage: { body: string; sentAt: string; fromCustomer: boolean } | null;
  unreadCount: number;
  createdAt: string;
  lastMessageAt: string;
}

export interface InboxMetrics {
  total: number;
  today: number;
  unread: number;
  awaiting: number;
  priority: number;
  routed: number;
  closed: number;
  /** PRO-V1-6 D9: request meter (new conversations), calendar months in Europe/Istanbul; optional for older API builds. */
  requestsThisMonth?: number;
  requestsThisMonthProfessional?: number;
  requestsLastMonth?: number;
  requestsTotal?: number;
  /** PRO-V1-25: requested samples; absent while the feature is off and there are none. */
  samplesThisMonth?: number;
  samplesThisMonthCancelled?: number;
  samplesLastMonth?: number;
  samplesTotal?: number;
}

export interface InboxOverview {
  items: InboxItem[];
  metrics: InboxMetrics;
  /** Threads matching the filter and search, of which `items` holds the newest `limit`. */
  total: number;
  limit: number;
  hasMore: boolean;
}

export interface ContextVariant {
  name: string;
  sku: string | null;
  stock: number | null;
  leadTimeDays: number | null;
  available: boolean;
  priceDelta: number;
}

export interface InquiryContext {
  thread: {
    id: string;
    number: number;
    status: 'OPEN' | 'CLOSED';
    routedAt: string | null;
    vendorNote: string | null;
    createdAt: string;
    awaitingReply: boolean;
    source: InquirySource;
    professionalRequest?: boolean;
    sampleRequest?: boolean;
  };
  customer: { id: string; name: string; inquiryCount: number; verifiedProfessional?: boolean };
  product: {
    id: string;
    slug: string;
    name: string;
    sku: string | null;
    price: number;
    currency: string;
    status: 'DRAFT' | 'ACTIVE' | 'INACTIVE' | 'DELETED';
    thumbnailUrl: string | null;
    stock: number | null;
    leadTimeDays: number | null;
    variants: ContextVariant[];
  } | null;
  design: {
    name: string;
    roomName: string;
    currency: string;
    total: number;
    capturedAt: string;
    itemCount: number;
    lines: {
      productId: string;
      name: string;
      variantName: string | null;
      unitPrice: number;
      sku: string | null;
      slug: string | null;
      priceDelta: number | null;
      leadTimeDays: number | null;
      anchorType: string | null;
    }[];
  } | null;
}

/** What the lists call a conversation's origin (`vendorInquiries.source`). */
export const sourceOf = (item: Pick<InboxItem, 'source' | 'sampleRequest'>): InquirySource | 'SAMPLE' =>
  item.sampleRequest ? 'SAMPLE' : item.source;

const POLL_MS = 8000;
const inboxKey = ['vendor', 'inbox'] as const;

/** "#TLP-00042" — the human-readable request number. */
export const requestNumber = (n: number): string => `TLP-${String(n).padStart(5, '0')}`;

export const INBOX_PAGE_SIZE = 50;

export function useInboxOverview(filter: InboxFilter, q: string, limit = INBOX_PAGE_SIZE) {
  const params = new URLSearchParams();
  if (filter !== 'all') params.set('filter', filter);
  if (q.trim()) params.set('q', q.trim());
  params.set('limit', String(limit));
  const qs = params.toString();
  return useQuery({
    queryKey: [...inboxKey, 'overview', filter, q.trim(), limit],
    queryFn: () => api<InboxOverview>(`/vendor/inquiries/overview?${qs}`),
    refetchInterval: POLL_MS,
    placeholderData: keepPreviousData,
  });
}

/** The inbox list with "load more": asking for more grows the page; changing the filter or search starts over. */
export function useInboxList(filter: InboxFilter, q: string) {
  const key = `${filter}|${q.trim()}`;
  const [grown, setGrown] = useState<{ key: string; limit: number }>({
    key,
    limit: INBOX_PAGE_SIZE,
  });
  const limit = grown.key === key ? grown.limit : INBOX_PAGE_SIZE;
  const overview = useInboxOverview(filter, q, limit);
  const loadMore = () => setGrown({ key, limit: limit + INBOX_PAGE_SIZE });
  return { overview, loadMore };
}

export const useInquiryContext = (id: string | undefined) =>
  useQuery({
    queryKey: [...inboxKey, 'context', id],
    queryFn: () => api<InquiryContext>(`/vendor/inquiries/${id}/context`),
    enabled: Boolean(id),
    refetchInterval: POLL_MS,
  });

/** Every change refreshes the list, the context and the thread itself. */
function useInboxMutation<TVars>(
  request: (vars: TVars) => Promise<unknown>,
  threadId?: (vars: TVars) => string | undefined,
) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: request,
    onSuccess: (_data, vars) => {
      void client.invalidateQueries({ queryKey: inboxKey });
      void client.invalidateQueries({ queryKey: ['inquiries'] });
      const id = threadId?.(vars);
      if (id) void client.invalidateQueries({ queryKey: ['inquiry', id] });
    },
  });
}

export const useCloseInquiry = () =>
  useInboxMutation(
    (id: string) => api(`/vendor/inquiries/${id}/close`, { method: 'POST', body: {} }),
    (id) => id,
  );
export const useReopenInquiry = () =>
  useInboxMutation(
    (id: string) => api(`/vendor/inquiries/${id}/reopen`, { method: 'POST', body: {} }),
    (id) => id,
  );
export const useRouteInquiry = () =>
  useInboxMutation(
    ({ id, routed }: { id: string; routed: boolean }) =>
      api(`/vendor/inquiries/${id}/route`, { method: 'POST', body: { routed } }),
    (vars) => vars.id,
  );
export const useInquiryNote = () =>
  useInboxMutation(
    ({ id, note }: { id: string; note: string }) =>
      api(`/vendor/inquiries/${id}/note`, { method: 'PATCH', body: { note } }),
    (vars) => vars.id,
  );
/** PRO-V1-25: ends the seller's part of a sample request; its address is deleted. */
export function useCloseSample() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, outcome }: { id: string; outcome: 'SENT' | 'DECLINED' }) =>
      api(`/vendor/inquiries/${id}/sample/close`, { method: 'POST', body: { outcome } }),
    // Also after a refusal: the customer may have cancelled meanwhile.
    onSettled: (_data, _error, { id }) => {
      void client.invalidateQueries({ queryKey: inboxKey });
      void client.invalidateQueries({ queryKey: ['inquiries'] });
      void client.invalidateQueries({ queryKey: ['inquiry', id] });
    },
  });
}

/** PRO-V1-25: the delivery address, asked for on demand and dropped as soon as nothing shows it. */
export function useSampleAddress(threadId: string) {
  const principal = useAuthStore((s) => s.principal);
  return useQuery({
    queryKey: ['sample-address', threadId],
    queryFn: () =>
      api<SampleAddress & { phone: string | null }>(`/vendor/inquiries/${threadId}/sample/address`, {
        cache: 'no-store',
        principalScope: { id: principal?.id ?? '', vendorId: principal?.vendorId },
      }),
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
}

export const useReadAll = () =>
  useInboxMutation(() =>
    api<{ marked: number }>('/vendor/inquiries/read-all', { method: 'POST', body: {} }),
  );

/** The badge shown for a request in lists: what needs the vendor's attention first. */
export type InquiryBadge = 'CLOSED' | 'ROUTED' | 'AWAITING' | 'NEW' | 'ANSWERED';
export function badgeOf(
  item: Pick<InboxItem, 'status' | 'routedAt' | 'awaitingReply' | 'unreadCount'>,
): InquiryBadge {
  if (item.status === 'CLOSED') return 'CLOSED';
  // Before ROUTED: a new question can join a conversation the vendor already handed over (GENEL-03).
  if (item.unreadCount > 0) return 'NEW';
  if (item.routedAt) return 'ROUTED';
  if (item.awaitingReply) return 'AWAITING';
  return 'ANSWERED';
}
