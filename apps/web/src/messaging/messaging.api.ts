import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { useAuthStore } from '../auth/auth.store';
import type { SampleItem, SampleOutcome } from '../projects/sampleRequests.api';

export interface ThreadSummary {
  id: string;
  status: 'OPEN' | 'CLOSED';
  product: { id: string; slug: string; name: string; thumbnailUrl: string | null } | null;
  vendor: { id: string; slug: string; companyName: string };
  user: { id: string; name: string };
  lastMessage: { body: string; sentAt: string; mine: boolean } | null;
  unreadCount: number;
  lastMessageAt: string;
  createdAt: string;
  /** False while the store is not approved (closed or suspended): it takes no message. Optional for older API builds. */
  vendorAvailable?: boolean;
  /** The customer blocked the store (in the phone app): nobody can write. Optional for older API builds. */
  blockedByUser?: boolean;
  /** The Renoda team restricted the conversation (A28): readable, nobody can write. */
  restricted: boolean;
  /** PRO-V1-6: sent by a verified professional (frozen when the conversation started). */
  professionalRequest: boolean;
  /** PRO-V1-6: opened by a project's bulk quote request. */
  quoteRequest: boolean;
  /** PRO-V1-25: opened by a project's sample request; optional for older API builds. */
  sampleRequest?: boolean;
}

export type ReportReason = 'SPAM' | 'MISLEADING' | 'ABUSIVE' | 'OFF_PLATFORM' | 'PERSONAL_DATA' | 'OTHER';
export const REPORT_REASONS: ReportReason[] = ['SPAM', 'MISLEADING', 'ABUSIVE', 'OFF_PLATFORM', 'PERSONAL_DATA', 'OTHER'];

export interface DesignSnapshot {
  designName: string;
  roomName: string;
  version: number;
  capturedAt: string;
  currency: string;
  total: number;
  vendors: { vendorId: string; vendorSlug: string; companyName: string; itemCount: number; subtotal: number }[];
  lines: { productId: string; name: string; variantName: string | null; unitPrice: number; vendorId: string }[];
}

export interface MessageView {
  id: string;
  body: string;
  senderId: string;
  senderName: string;
  mine: boolean;
  sentAt: string;
  readAt: string | null;
  attachedDesign: { id: string; name: string; summary: DesignSnapshot } | null;
  /** PRO-V1-6: the list a bulk quote request attached; only this vendor's items. */
  quote: QuoteSnapshot | null;
}

export interface QuoteSnapshot {
  kind: 'projectQuote';
  v: 1;
  designName: string;
  capturedAt: string;
  currency: string;
  professional: boolean;
  itemCount: number;
  total: number;
  rooms: {
    name: string;
    items: {
      productId: string;
      kind: 'product' | 'surface';
      name: string;
      variantName: string | null;
      quantity: number;
      unit: 'PIECE' | 'M2' | 'LITRE';
      unitPrice: number;
      total: number;
    }[];
  }[];
  note: string | null;
}

/** PRO-V1-25: what one seller was asked for. The delivery address is never part of it. */
export interface SampleView {
  /** `sku` only for the seller. */
  items: (SampleItem & { sku: string | null })[];
  requestedAt: string;
  expiresAt: string;
  closedAt: string | null;
  /** Null while open. */
  outcome: SampleOutcome | null;
  /** The seller can read the address now. */
  hasAddress: boolean;
}

export interface ThreadDetail {
  thread: ThreadSummary;
  messages: MessageView[];
  sample?: SampleView | null;
}

/**
 * GENEL-24: without a connection a message fails at once, and the composer says so. React Query's default would hold it
 * back in silence and send it whenever the connection returns.
 */
const SEND_NOW = { networkMode: 'always' } as const;

/** Who asks: an answer that comes after another person signed in is not put into the cache. */
export const personNow = () => useAuthStore.getState().principal?.id ?? null;

const POLL_MS = 8000; // SRS 5.11: periodic polling, no sockets

export const useInquiries = (scope: 'user' | 'vendor') =>
  useQuery({
    queryKey: ['inquiries', scope],
    queryFn: () => api<ThreadSummary[]>(scope === 'vendor' ? '/vendor/inquiries' : '/inquiries'),
    refetchInterval: POLL_MS,
  });

export const useThread = (id: string | undefined) =>
  useQuery({ queryKey: ['inquiry', id], queryFn: () => api<ThreadDetail>(`/inquiries/${id}`), enabled: Boolean(id), refetchInterval: POLL_MS });

export function useUnreadCount() {
  const authed = useAuthStore((s) => s.principal !== null);
  return useQuery({
    queryKey: ['inquiries', 'unread'],
    queryFn: () => api<{ unread: number }>('/inquiries/unread-count'),
    enabled: authed,
    refetchInterval: 15_000,
  });
}

export function useOpenThread() {
  const qc = useQueryClient();
  return useMutation({
    ...SEND_NOW,
    mutationFn: (body: { productId?: string; vendorId?: string; body: string; designId?: string }) => api<ThreadDetail>('/inquiries', { method: 'POST', body }),
    onMutate: personNow,
    onSuccess: (detail, _body, person) => {
      if (person !== personNow()) return;
      // GENEL-03: the question may have joined a conversation that is already cached; show it with the new message.
      qc.setQueryData(['inquiry', detail.thread.id], detail);
      void qc.invalidateQueries({ queryKey: ['inquiries'] });
    },
  });
}

export function useReply(threadId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    ...SEND_NOW,
    mutationFn: (body: { body: string; designId?: string }) => api<MessageView>(`/inquiries/${threadId}/messages`, { method: 'POST', body }),
    onMutate: personNow,
    onSuccess: (message, _body, person) => {
      if (person !== personNow()) return;
      // At once, not with the refresh: the composer tells a lost message from this one by what is known here.
      qc.setQueryData<ThreadDetail>(['inquiry', threadId], (old) =>
        old && !old.messages.some((m) => m.id === message.id) ? { ...old, messages: [...old.messages, message] } : old,
      );
      void qc.invalidateQueries({ queryKey: ['inquiry', threadId] });
      void qc.invalidateQueries({ queryKey: ['inquiries'] });
      // The vendor inbox list and context ("awaiting reply", last message) change with every reply.
      void qc.invalidateQueries({ queryKey: ['vendor', 'inbox'] });
    },
  });
}

/** FR-MSG-06: either side reports the conversation to the Renoda team (one open report per person). */
export function useReportThread(threadId: string | undefined) {
  return useMutation({
    mutationFn: (body: { reason: ReportReason; note?: string }) =>
      api<{ id: string; number: number }>(`/inquiries/${threadId}/report`, { method: 'POST', body }),
  });
}

export function useMarkRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (threadId: string) => api<void>(`/inquiries/${threadId}/read`, { method: 'POST', body: {} }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['inquiries'] }),
  });
}
