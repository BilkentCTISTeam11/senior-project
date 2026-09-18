import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { useAuthStore } from '../auth/auth.store';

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
}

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
}

export interface ThreadDetail {
  thread: ThreadSummary;
  messages: MessageView[];
}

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
    mutationFn: (body: { productId?: string; vendorId?: string; body: string; designId?: string }) => api<ThreadDetail>('/inquiries', { method: 'POST', body }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['inquiries'] }),
  });
}

export function useReply(threadId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { body: string; designId?: string }) => api<MessageView>(`/inquiries/${threadId}/messages`, { method: 'POST', body }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['inquiry', threadId] });
      void qc.invalidateQueries({ queryKey: ['inquiries'] });
    },
  });
}

export function useMarkRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (threadId: string) => api<void>(`/inquiries/${threadId}/read`, { method: 'POST', body: {} }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['inquiries'] }),
  });
}
