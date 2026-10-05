import { ApiError, unwrap, type InquiryUnread, type MessageView, type OpenThreadInput, type ThreadDetail, type ThreadSummary } from '@keyif/api-client';
import { focusManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useIsFocused } from 'expo-router';
import { useSyncExternalStore } from 'react';
import { client } from '../api/client';
import { useSession } from '../auth/session';
import { isClientError, pollingEnabled, reconcileOutbox, type LocalMessage } from './model';

const subscribe = (notify: () => void) => focusManager.subscribe(notify);
export const useAppActive = () => useSyncExternalStore(subscribe, () => focusManager.isFocused(), () => true);
export function useMessagingVisible() {
  const focused = useIsFocused();
  const active = useAppActive();
  return focused && active;
}
const threadKey = (id?: string) => ['inquiry', id] as const;
const outboxKey = (id?: string) => ['inquiry-outbox', id] as const;

export function useInquiries(scope: 'user' | 'vendor' = 'user', allowed = true) {
  const qc = useQueryClient();
  const signedIn = useSession((s) => s.status === 'authenticated');
  const visible = useMessagingVisible();
  const enabled = pollingEnabled(signedIn, visible, allowed);
  return useQuery({
    queryKey: ['inquiries', 'list', scope],
    queryFn: async () => {
      try {
        return await unwrap<ThreadSummary[]>(client.GET(scope === 'vendor' ? '/api/v1/vendor/inquiries' : '/api/v1/inquiries'));
      } catch (error) {
        if (scope === 'vendor' && error instanceof ApiError && error.statusCode === 403) {
          await qc.invalidateQueries({ queryKey: ['me'] });
        }
        throw error;
      }
    },
    enabled, staleTime: 0, refetchOnWindowFocus: 'always',
    retry: (count, error) => !isClientError(error) && count < 1,
    refetchInterval: enabled ? (query) => isClientError(query.state.error) ? false : 8000 : false, refetchIntervalInBackground: false,
  });
}

// Resolve outside the list query so slow attachments never delay rendering the inbox.
export function useInquirySubject(id: string, enabled: boolean, lastMessageAt: string) {
  const visible = useMessagingVisible();
  return useQuery({
    queryKey: ['inquiry-subject', id],
    queryFn: async () => {
      const detail = await unwrap<ThreadDetail>(client.GET('/api/v1/inquiries/{id}', { params: { path: { id } } }));
      return { name: detail.messages.find((m) => m.attachedDesign)?.attachedDesign?.name ?? null, lastMessageAt };
    },
    enabled: enabled && visible, retry: false, gcTime: Infinity,
    staleTime: (query) => query.state.data?.name ? Infinity : 0,
    // A general thread may acquire its first design in a later reply.
    refetchInterval: (query) => query.state.data?.name || isClientError(query.state.error) ? false : 8000,
  });
}

export function useThread(id?: string) {
  const qc = useQueryClient();
  const signedIn = useSession((s) => s.status === 'authenticated');
  const visible = useMessagingVisible();
  const enabled = pollingEnabled(signedIn, visible, !!id);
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

export function useUnreadCount() {
  const signedIn = useSession((s) => s.status === 'authenticated');
  const active = useAppActive();
  return useQuery({
    queryKey: ['inquiries', 'unread'],
    queryFn: () => unwrap<InquiryUnread>(client.GET('/api/v1/inquiries/unread-count')),
    enabled: signedIn && active, staleTime: 0, refetchOnWindowFocus: 'always',
    refetchInterval: signedIn && active ? 15000 : false, refetchIntervalInBackground: false,
  });
}

export function useOpenThread() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: OpenThreadInput) => unwrap<ThreadDetail>(client.POST('/api/v1/inquiries', { body })),
    onSuccess: (detail) => {
      qc.setQueryData(threadKey(detail.thread.id), detail);
      void qc.invalidateQueries({ queryKey: ['inquiries'] });
    },
  });
}

let nextReply = 0;
export function useReply(threadId?: string) {
  const qc = useQueryClient();
  return useMutation({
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
        localId ? old.map((item) => item.id === id ? { ...item, delivery: 'sending' } : item) : [...old, message]);
      return { id };
    },
    onSuccess: (message, _variables, context) => {
      qc.setQueryData<ThreadDetail>(threadKey(threadId), (old) => old && ({ ...old,
        messages: old.messages.some((item) => item.id === message.id) ? old.messages : [...old.messages, message],
      }));
      qc.setQueryData<LocalMessage[]>(outboxKey(threadId), (old = []) => old.filter((item) => item.id !== context.id));
      void qc.invalidateQueries({ queryKey: threadKey(threadId) });
      void qc.invalidateQueries({ queryKey: ['inquiries'] });
    },
    onError: (error, _variables, context) => {
      qc.setQueryData<LocalMessage[]>(outboxKey(threadId), (old = []) => old.map((item) =>
        item.id === context?.id ? { ...item, delivery: 'failed' } : item));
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
        messages: old.messages.map((message) => !message.mine && !message.readAt ? { ...message, readAt } : message),
      }));
      void qc.invalidateQueries({ queryKey: ['inquiries'] });
    },
  });
}
