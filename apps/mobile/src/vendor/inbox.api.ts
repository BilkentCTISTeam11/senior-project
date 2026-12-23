import { unwrap, type InboxContext, type InboxItem, type InboxOverview, type ThreadDetail } from '@keyif/api-client';
import { keepPreviousData, useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { client } from '../api/client';
import { useSession } from '../auth/session';
import { useMessagingVisible } from '../messaging/messaging.api';
import { isClientError } from '../messaging/model';
import { vendorMeKey } from './status';

export type InboxFilter = 'all' | 'unread' | 'awaiting' | 'closed' | 'routed' | 'priority';
export const inboxKey = ['vendor', 'inbox'] as const;
export const contextKey = (id: string) => [...inboxKey, 'context', id] as const;
export const PAGE_SIZE = 50;
export const MAX_LIMIT = 200;
export const requestNumber = (n: number) => `TLP-${String(n).padStart(5, '0')}`;
export function badgeOf(item: Pick<InboxItem, 'status' | 'routedAt' | 'unreadCount' | 'awaitingReply'>) {
  if (item.status === 'CLOSED') return 'CLOSED';
  // Before ROUTED: a new question can join a conversation the vendor already handed over (GENEL-03).
  if (item.unreadCount > 0) return 'NEW';
  if (item.routedAt) return 'ROUTED';
  return item.awaitingReply ? 'AWAITING' : 'ANSWERED';
}
export function useInboxOverview(filter: InboxFilter, q: string, limit = PAGE_SIZE) {
  const visible = useMessagingVisible();
  const acting = useIsMutating({ mutationKey: ['inquiry-action'] }) > 0;
  const enabled = useSession((s) => s.status === 'authenticated' && s.principal?.role === 'VENDOR_USER') && visible && !acting;
  return useQuery({
    queryKey: [...inboxKey, 'overview', filter, q.trim(), Math.min(limit, MAX_LIMIT)],
    queryFn: () => unwrap<InboxOverview>(client.GET('/api/v1/vendor/inquiries/overview', { params: { query: { filter, q: q.trim(), limit: Math.min(limit, MAX_LIMIT) } } })),
    placeholderData: keepPreviousData,
    enabled, staleTime: 0, refetchOnWindowFocus: 'always',
    retry: (count, error) => !isClientError(error) && count < 1,
    refetchInterval: enabled ? (query) => isClientError(query.state.error) ? false : 8000 : false,
    refetchIntervalInBackground: false,
  });
}
export function useInquiryContext(id: string) {
  const vendor = useSession((s) => s.status === 'authenticated' && s.principal?.role === 'VENDOR_USER');
  return useQuery({ queryKey: contextKey(id), queryFn: () => unwrap<InboxContext>(client.GET('/api/v1/vendor/inquiries/{id}/context', { params: { path: { id } } })), enabled: vendor && !!id, staleTime: 0, refetchOnWindowFocus: 'always', refetchInterval: false });
}
export type InquiryAction = { kind: 'close' | 'reopen' } | { kind: 'route'; routed: boolean } | { kind: 'note'; note: string };
export function useInquiryAction(id: string) {
  const qc = useQueryClient();
  const mutationKey = ['inquiry-action', id];
  const busy = useIsMutating({ mutationKey }) > 0;
  const mutation = useMutation({
    mutationKey,
    retry: false,
    mutationFn: (action: InquiryAction) => {
      const params = { path: { id } };
      if (action.kind === 'note') return unwrap(client.PATCH('/api/v1/vendor/inquiries/{id}/note', { params, body: { note: action.note } }));
      if (action.kind === 'route') return unwrap(client.POST('/api/v1/vendor/inquiries/{id}/route', { params, body: { routed: action.routed } }));
      return unwrap(client.POST(action.kind === 'close' ? '/api/v1/vendor/inquiries/{id}/close' : '/api/v1/vendor/inquiries/{id}/reopen', { params }));
    },
    onMutate: async (action) => {
      await Promise.all([qc.cancelQueries({ queryKey: inboxKey }), qc.cancelQueries({ queryKey: ['inquiry', id] })]);
      const thread = qc.getQueryData<ThreadDetail>(['inquiry', id]);
      const context = qc.getQueryData<InboxContext>(contextKey(id));
      const overviews = qc.getQueriesData<InboxOverview>({ queryKey: [...inboxKey, 'overview'] });
      const patch = action.kind === 'note' ? { vendorNote: action.note.trim() || null } : action.kind === 'route' ? { routedAt: action.routed ? new Date().toISOString() : null } : { status: action.kind === 'close' ? 'CLOSED' as const : 'OPEN' as const };
      if (thread) qc.setQueryData(['inquiry', id], { ...thread, thread: { ...thread.thread, ...patch } });
      if (context) qc.setQueryData(contextKey(id), { ...context, thread: { ...context.thread, ...patch } });
      const before = overviews.map(([, data]) => data?.items.find((item) => item.id === id)).find(Boolean) ?? context?.thread;
      const after = before && { ...before, ...patch };
      const delta = {
        closed: before && after ? Number(after.status === 'CLOSED') - Number(before.status === 'CLOSED') : 0,
        routed: before && after ? Number(!!after.routedAt) - Number(!!before.routedAt) : 0,
      };
      qc.setQueriesData<InboxOverview>({ queryKey: [...inboxKey, 'overview'] }, (old) => old && ({ ...old,
        items: old.items.map((item) => item.id === id ? { ...item, ...patch } : item),
        metrics: { ...old.metrics, closed: old.metrics.closed + delta.closed, routed: old.metrics.routed + delta.routed },
      }));
      return { thread, context, overviews, patch, delta };
    },
    onError: (_error, _action, saved) => {
      if (!saved) return;
      const rollback = (current: Record<string, unknown>, original: object) => {
        const fields = { ...current };
        for (const field of Object.keys(saved.patch)) {
          const previous = (original as Record<string, unknown>)[field];
          if (previous === undefined) delete fields[field];
          else fields[field] = previous;
        }
        return fields;
      };
      if (saved.thread) qc.setQueryData<ThreadDetail>(['inquiry', id], (current) => current && ({ ...current, thread: rollback(current.thread, saved.thread!.thread) as ThreadDetail['thread'] }));
      if (saved.context) qc.setQueryData<InboxContext>(contextKey(id), (current) => current && ({ ...current, thread: rollback(current.thread, saved.context!.thread) as InboxContext['thread'] }));
      saved.overviews.forEach(([key, original]) => {
        const before = original?.items.find((item) => item.id === id);

        qc.setQueryData<InboxOverview>(key, (current) => current && ({ ...current,
          items: current.items.map((item) => item.id === id && before ? rollback(item, before) as InboxItem : item),
          metrics: { ...current.metrics,
            closed: current.metrics.closed - saved.delta.closed,
            routed: current.metrics.routed - saved.delta.routed,
          },
        }));
      });
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: contextKey(id) });
      void qc.invalidateQueries({ queryKey: ['inquiry', id] });
      // The last action refreshes shared lists; an earlier completion must not overwrite another thread's optimism.
      if (qc.isMutating({ mutationKey: ['inquiry-action'] }) === 1) {
        void qc.invalidateQueries({ queryKey: [...inboxKey, 'overview'] });
        void qc.invalidateQueries({ queryKey: ['inquiries'] });
      }
      void qc.invalidateQueries({ queryKey: vendorMeKey });
    },
  });
  return { ...mutation, isPending: mutation.isPending || busy };
}
export function useReadAll() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: () => unwrap(client.POST('/api/v1/vendor/inquiries/read-all')), onSuccess: () => {
    void qc.invalidateQueries({ queryKey: inboxKey });
    void qc.invalidateQueries({ queryKey: ['inquiry'] });
    void qc.invalidateQueries({ queryKey: ['inquiries'] });
  } });
}
