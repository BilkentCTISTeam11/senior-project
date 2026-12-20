import { ApiError, unwrap, type InquiryUnread, type MessageView, type OpenThreadInput, type ThreadDetail, type ThreadSummary } from '@keyif/api-client';
import { focusManager, useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useIsFocused } from 'expo-router';
import { useSyncExternalStore } from 'react';
import { client } from '../api/client';
import { vendorMeKey } from '../vendor/status';
import { useSession } from '../auth/session';
import { isClientError, pollingEnabled, reconcileOutbox, transientReplyError, type LocalMessage } from './model';

const subscribe = (notify: () => void) => focusManager.subscribe(notify);
export const useAppActive = () => useSyncExternalStore(subscribe, () => focusManager.isFocused(), () => true);
export function useMessagingVisible() {
  const focused = useIsFocused();
  const active = useAppActive();
  return focused && active;
}
const threadKey = (id?: string) => ['inquiry', id] as const;
const outboxKey = (id?: string) => ['inquiry-outbox', id] as const;

export function useInquiries() {
  const signedIn = useSession((s) => s.status === 'authenticated');
  const visible = useMessagingVisible();
  const enabled = pollingEnabled(signedIn, visible, true);
  return useQuery({
    queryKey: ['inquiries', 'list', 'user'],
    queryFn: async () => {
      return unwrap<ThreadSummary[]>(client.GET('/api/v1/inquiries'));
    },
    enabled, staleTime: 0, refetchOnWindowFocus: 'always',
    retry: (count, error) => !isClientError(error) && count < 1,
    refetchInterval: enabled ? (query) => isClientError(query.state.error) ? false : 8000 : false, refetchIntervalInBackground: false,
  });
}

export function useThread(id?: string) {
  const qc = useQueryClient();
  const acting = useIsMutating({ mutationKey: ['inquiry-action', id] }) > 0;
  const signedIn = useSession((s) => s.status === 'authenticated');
  const visible = useMessagingVisible();
  const enabled = pollingEnabled(signedIn, visible, !!id) && !acting;
  const query = useQuery({
    queryKey: threadKey(id),
    queryFn: async () => {
      const detail = await unwrap<ThreadDetail>(client.GET('/api/v1/inquiries/{id}', { params: { path: { id: id! } } }));
      qc.setQueryData<LocalMessage[]>(outboxKey(id), (old) => old && reconcileOutbox(old, detail.messages));
      return detail;
    },
    enabled, staleTime: 0, refetchOnWindowFocus: 'always',
    refetchInterval: enabled ? (query) => isClientError(query.state.error) ? false : 8000 : false, refetchIntervalInBackground: false,
  });
  // Keep local replies outside the polled server snapshot so an in-flight GET cannot erase them.
  const outbox = useQuery<LocalMessage[]>({ queryKey: outboxKey(id), queryFn: () => [], enabled: false, initialData: [] });
  const messages: LocalMessage[] = [...(query.data?.messages ?? []), ...outbox.data];
  return { ...query, messages };
}

export function useUnreadCount(allowed = true) {
  const signedIn = useSession((s) => s.status === 'authenticated');
  const active = useAppActive();
  return useQuery({
    queryKey: ['inquiries', 'unread'],
    queryFn: () => unwrap<InquiryUnread>(client.GET('/api/v1/inquiries/unread-count')),
    enabled: signedIn && active && allowed, staleTime: 0, refetchOnWindowFocus: 'always',
    refetchInterval: signedIn && active && allowed ? 15000 : false, refetchIntervalInBackground: false,
  });
}

export function useOpenThread() {
  const qc = useQueryClient();
  return useMutation({
    networkMode: 'always',
    mutationFn: (body: OpenThreadInput) => unwrap<ThreadDetail>(client.POST('/api/v1/inquiries', { body })),
    onSuccess: (detail) => {
      qc.setQueryData(threadKey(detail.thread.id), detail);
      void qc.invalidateQueries({ queryKey: ['inquiries'] });
      void qc.invalidateQueries({ queryKey: ['vendor', 'inbox'] });
    },
  });
}

let nextReply = 0;
export function useReply(threadId?: string) {
  const qc = useQueryClient();
  return useMutation({
    retry: false,
    networkMode: 'always', // offline: fail now so the bubble shows "failed, retry" instead of waiting paused
    mutationFn: ({ body, designId }: { body: string; localId?: string; designId?: string; design?: { id: string; name: string } }) => unwrap<MessageView>(client.POST('/api/v1/inquiries/{id}/messages', {
      params: { path: { id: threadId! } }, body: { body, ...(designId ? { designId } : {}) },
    })),
    onMutate: async ({ body, localId, designId, design }) => {
      await qc.cancelQueries({ queryKey: threadKey(threadId) });
      const id = localId ?? `local-${Date.now()}-${++nextReply}`;
      const principal = useSession.getState().principal;
      const message: LocalMessage = { id, body, senderId: principal?.id ?? '', senderName: '', mine: true,
        sentAt: new Date().toISOString(), readAt: null, attachedDesign: null, designId, localDesign: design, delivery: 'sending' };
      qc.setQueryData<LocalMessage[]>(outboxKey(threadId), (old = []) =>
        localId ? old.map((item) => item.id === id ? { ...item, delivery: 'sending', failureCode: undefined, permanent: undefined } : item) : [...old, message]);
      return { id };
    },
    onSuccess: (message, _variables, context) => {
      qc.setQueryData<ThreadDetail>(threadKey(threadId), (old) => old && ({ ...old,
        messages: old.messages.some((item) => item.id === message.id) ? old.messages : [...old.messages, message],
      }));
      qc.setQueryData<LocalMessage[]>(outboxKey(threadId), (old = []) => old.filter((item) => item.id !== context.id));
      void qc.invalidateQueries({ queryKey: threadKey(threadId) });
      void qc.invalidateQueries({ queryKey: ['inquiries'] });
      void qc.invalidateQueries({ queryKey: ['vendor', 'inbox'] });
    },
    onError: (error, _variables, context) => {
      qc.setQueryData<LocalMessage[]>(outboxKey(threadId), (old = []) => old.map((item) =>
        item.id === context?.id ? { ...item, delivery: 'failed', failureCode: error instanceof ApiError ? error.code : undefined, permanent: !transientReplyError(error) } : item));
      if (error instanceof ApiError && ['VENDOR_READ_ONLY', 'VENDOR_NOT_APPROVED'].includes(error.code)) void qc.invalidateQueries({ queryKey: vendorMeKey });
      if (error instanceof ApiError && error.code === 'THREAD_RESTRICTED') {
        qc.setQueryData<ThreadDetail>(threadKey(threadId), (old) => old && ({ ...old, thread: { ...old.thread, restricted: true } }));
      }
      if (error instanceof ApiError && error.code === 'VENDOR_UNAVAILABLE') {
        qc.setQueryData<ThreadDetail>(threadKey(threadId), (old) => old && ({ ...old, thread: { ...old.thread, vendorAvailable: false } }));
      }
      if (error instanceof ApiError && error.code === 'THREAD_CLOSED') {
        qc.setQueryData<ThreadDetail>(threadKey(threadId), (old) => old && ({ ...old, thread: { ...old.thread, status: 'CLOSED' } }));
      }
    },
  });
}

export function useMarkRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => unwrap<void>(client.POST('/api/v1/inquiries/{id}/read', { params: { path: { id } } })),
    onSuccess: (_result, id) => {
      const readAt = new Date().toISOString();
      qc.setQueryData<ThreadDetail>(threadKey(id), (old) => old && ({ ...old, thread: { ...old.thread, unreadCount: 0 },
        messages: old.messages.map((message) => (useSession.getState().principal?.role === 'VENDOR_USER' ? message.senderId === old.thread.user.id : !message.mine) && !message.readAt ? { ...message, readAt } : message),
      }));
      void qc.invalidateQueries({ queryKey: ['inquiries'] });
      void qc.invalidateQueries({ queryKey: ['vendor', 'inbox'] });
    },
  });
}

export function useDiscardReply(threadId: string) {
  const qc = useQueryClient();
  return (localId: string) => qc.setQueryData<LocalMessage[]>(outboxKey(threadId), (old = []) => old.filter((message) => message.id !== localId));
}

/** TF-11: the reasons the API takes for "Raporla" (MessageReportReason). */
export const REPORT_REASONS = ['SPAM', 'MISLEADING', 'ABUSIVE', 'OFF_PLATFORM', 'PERSONAL_DATA', 'OTHER'] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

/** TF-11 (App Review 1.2): report the conversation to the Renoda team; a second open report answers 409 REPORT_OPEN. */
export function useReportThread(threadId: string) {
  return useMutation({
    mutationFn: (input: { reason: ReportReason; note?: string }) =>
      unwrap<{ id: string; number: number; status: string; createdAt: string }>(client.POST('/api/v1/inquiries/{id}/report', { params: { path: { id: threadId } }, body: input })),
  });
}

/** TF-11: the customer blocks (true) or unblocks (false) the store in this conversation. */
export function useSetBlocked(threadId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (blocked: boolean) => unwrap<{ blocked: boolean }>(blocked
      ? client.POST('/api/v1/inquiries/{id}/block', { params: { path: { id: threadId } } })
      : client.POST('/api/v1/inquiries/{id}/unblock', { params: { path: { id: threadId } } })),
    onSuccess: ({ blocked }) => {
      qc.setQueryData<ThreadDetail>(threadKey(threadId), (old) => old && ({ ...old, thread: { ...old.thread, blockedByUser: blocked } }));
      void qc.invalidateQueries({ queryKey: ['inquiries'] });
    },
  });
}
