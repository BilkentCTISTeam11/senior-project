import { AppState } from 'react-native';
import { ApiError, type InboxContext, type InboxOverview, type ThreadDetail } from '@keyif/api-client';
import { QueryClient, QueryClientProvider, focusManager, notifyManager } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { client } from '../api/client';
import { useSession } from '../auth/session';
import { badgeOf, useInquiryAction, useInquiryContext, useInboxOverview, inboxKey, contextKey, type InquiryAction } from '../vendor/inbox.api';
import { useDiscardReply, useReply, useThread } from '../messaging/messaging.api';
import { transientReplyError, type LocalMessage } from '../messaging/model';
import { vendorMeKey } from '../vendor/status';

jest.mock('expo-router', () => ({ useIsFocused: () => true }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), POST: jest.fn(), PATCH: jest.fn() } }));
const context: InboxContext = { thread: { id: 'thread', number: 42, status: 'OPEN', routedAt: null, vendorNote: null, createdAt: '', awaitingReply: true, source: 'STORE' }, customer: { id: 'customer', name: 'Customer', inquiryCount: 1, verifiedProfessional: false }, product: null, design: null };
const overview: InboxOverview = { items: [{ ...context.thread, customer: { id: 'customer', name: 'Customer', verifiedProfessional: false }, product: null, priority: true, lastMessage: null, unreadCount: 1, lastMessageAt: '' }], metrics: { total: 1, today: 1, closed: 0, routed: 0, unread: 1, priority: 1, awaiting: 1 }, total: 1, limit: 50, hasMore: false };
const detail: ThreadDetail = { thread: { id: 'thread', status: 'OPEN', restricted: false, blockedByUser: false, vendorAvailable: true, product: null, vendor: { id: 'vendor', companyName: 'Store', slug: 'store' }, user: { id: 'customer', name: 'Customer' }, unreadCount: 1, lastMessage: null, lastMessageAt: '', createdAt: '', designName: null }, messages: [] };
const overviewKey = [...inboxKey, 'overview', 'all', '', 50];
let qc: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
// Flush query notifications in the microtask queue handled by the test's awaited act scopes.
beforeAll(() => notifyManager.setScheduler(queueMicrotask));
afterAll(() => notifyManager.setScheduler((callback) => { setTimeout(callback, 0); }));
beforeEach(() => {
  jest.clearAllMocks();
  Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active' });
  focusManager.setFocused(true);
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false, gcTime: Infinity } } });
  useSession.setState({ status: 'authenticated', principal: { id: 'owner', role: 'VENDOR_USER', email: 'owner@test.local' } });
  (client.GET as jest.Mock).mockImplementation((path: string) => Promise.resolve({ data: path.endsWith('context') ? context : path.endsWith('{id}') ? detail : overview, response: { ok: true } }));
  qc.setQueryData(overviewKey, overview);
  qc.setQueryData(['inquiry', 'thread'], detail);
  qc.setQueryData(contextKey('thread'), context);
});
afterEach(async () => { await cleanup(); qc.clear(); focusManager.setFocused(undefined); });
it('uses overview filters, trimmed search, capped limit and focused polling; context never polls', async () => {
  const pending: (() => void)[] = [];
  (client.GET as jest.Mock).mockImplementation((path: string) => new Promise((resolve) => pending.push(() => resolve({ data: path.endsWith('context') ? context : overview, response: { ok: true } }))));
  const { result } = await renderHook(() => ({ overview: useInboxOverview('routed', ' Customer ', 250), context: useInquiryContext('thread') }), { wrapper });
  await act(() => pending.forEach((resolve) => resolve()));
  await waitFor(() => { expect(client.GET).toHaveBeenCalledTimes(2); expect(result.current.overview.isFetching).toBe(false); expect(result.current.context.isFetching).toBe(false); });
  expect(client.GET).toHaveBeenCalledWith('/api/v1/vendor/inquiries/overview', { params: { query: { filter: 'routed', q: 'Customer', limit: 200 } } });
  expect(qc.getQueryCache().find({ queryKey: contextKey('thread') })?.options).toEqual(expect.objectContaining({ refetchInterval: false }));
});
it.each<InquiryAction>([{ kind: 'close' }, { kind: 'reopen' }, { kind: 'route', routed: true }, { kind: 'note', note: 'Private' }, { kind: 'note', note: '' }])('optimistically applies $kind to both caches and rolls back on failure', async (action) => {
  if (action.kind === 'reopen') {
    qc.setQueryData(['inquiry', 'thread'], { ...detail, thread: { ...detail.thread, status: 'CLOSED' } });
    qc.setQueryData(contextKey('thread'), { ...context, thread: { ...context.thread, status: 'CLOSED' } });
    qc.setQueryData(overviewKey, { ...overview, items: overview.items.map((item) => ({ ...item, status: 'CLOSED' })), metrics: { ...overview.metrics, closed: 1 } });
  }
  const extraKeys = [[...inboxKey, 'overview', 'routed', '', 100], [...inboxKey, 'overview', 'all', 'Customer', 50], [...inboxKey, 'overview', 'closed', '', 200]];
  extraKeys.forEach((key, index) => qc.setQueryData(key, index === 2 ? { ...qc.getQueryData<InboxOverview>(overviewKey)!, items: [] } : qc.getQueryData(overviewKey)));
  const originalOverviews = qc.getQueriesData<InboxOverview>({ queryKey: [...inboxKey, 'overview'] });
  const originalContext = qc.getQueryData(contextKey('thread'));
  const originalThread = qc.getQueryData(['inquiry', 'thread']);
  const originalOverview = qc.getQueryData(overviewKey);
  let reject!: (reason: unknown) => void;
  const pending = new Promise((_resolve, rejecter) => { reject = rejecter; });
  (client.POST as jest.Mock).mockReturnValue(pending);
  (client.PATCH as jest.Mock).mockReturnValue(pending);
  const { result } = await renderHook(() => useInquiryAction('thread'), { wrapper });
  await act(() => result.current.mutate(action));
  const field = action.kind === 'note' ? 'vendorNote' : action.kind === 'route' ? 'routedAt' : 'status';
  const expected = action.kind === 'note' ? action.note || null : action.kind === 'route' ? expect.any(String) : action.kind === 'close' ? 'CLOSED' : 'OPEN';
  await waitFor(() => expect(qc.getQueryData<ThreadDetail>(['inquiry', 'thread'])?.thread).toEqual(expect.objectContaining({ [field]: expected })));
  expect(qc.getQueryData<InboxContext>(contextKey('thread'))?.thread).toEqual(expect.objectContaining({ [field]: expected }));
  for (const [key, original] of originalOverviews) {
    const optimistic = qc.getQueryData<InboxOverview>(key)!;
    if (original!.items.length) expect(optimistic.items[0]).toEqual(expect.objectContaining({ [field]: expected }));
    expect(optimistic.metrics.closed).toBe(action.kind === 'close' ? 1 : action.kind === 'reopen' ? 0 : original!.metrics.closed);
    expect(optimistic.metrics.routed).toBe(action.kind === 'route' ? 1 : original!.metrics.routed);
  }
  await act(() => reject(new Error('offline')));
  await waitFor(() => { expect(result.current.isError).toBe(true); expect(result.current.isPending).toBe(false); });
  expect(qc.getQueryData(['inquiry', 'thread'])).toEqual(originalThread);
  expect(qc.getQueryData(overviewKey)).toEqual(originalOverview);
  expect(qc.getQueryData(contextKey('thread'))).toEqual(originalContext);
  originalOverviews.forEach(([key, original]) => expect(qc.getQueryData(key)).toEqual(original));
});
it.each([400, 401, 403, 404, 409, 422, 408, 429, 500, 503, 0])('classifies HTTP %i failed replies', async (status) => {
  (client.POST as jest.Mock).mockResolvedValue({ error: { code: 'TEST_ERROR', message: 'Error' }, response: { ok: false, status } });
  const { result } = await renderHook(() => useReply('thread'), { wrapper });
  await act(() => result.current.mutate({ body: 'Hello' }));
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(qc.getQueryData<LocalMessage[]>(['inquiry-outbox', 'thread'])?.[0]).toMatchObject({ failureCode: 'TEST_ERROR', permanent: ![0, 408, 429, 500, 503].includes(status) });
});
it.each(['THREAD_RESTRICTED', 'VENDOR_UNAVAILABLE', 'VENDOR_READ_ONLY', 'VENDOR_NOT_APPROVED'])('updates caches for %s permanent failure', async (code) => {
  qc.setQueryData(vendorMeKey, { status: 'APPROVED' });
  (client.POST as jest.Mock).mockResolvedValue({ error: { code, message: 'Error' }, response: { ok: false, status: 403 } });
  const invalidate = jest.spyOn(qc, 'invalidateQueries');
  const { result } = await renderHook(() => useReply('thread'), { wrapper });
  await act(() => result.current.mutate({ body: 'Hello' }));
  await waitFor(() => expect(result.current.isError).toBe(true));
  const cached = qc.getQueryData<ThreadDetail>(['inquiry', 'thread'])!;
  if (code === 'THREAD_RESTRICTED') expect(cached.thread.restricted).toBe(true);
  else if (code === 'VENDOR_UNAVAILABLE') expect(cached.thread.vendorAvailable).toBe(false);
  else expect(invalidate).toHaveBeenCalledWith({ queryKey: vendorMeKey });
});
it('retries only transport failures outside HTTP errors', () => {
  expect(transientReplyError(new TypeError('fetch failed'))).toBe(true);
  expect(transientReplyError(new ApiError(0, 'NETWORK_ERROR', 'offline'))).toBe(true);
  expect(transientReplyError(new Error('programming error'))).toBe(false);
});

it('keeps a reply and unrelated row updates when a route action fails', async () => {
  let reject!: (reason: unknown) => void;
  (client.POST as jest.Mock).mockReturnValue(new Promise((_resolve, rejecter) => { reject = rejecter; }));
  const { result } = await renderHook(() => useInquiryAction('thread'), { wrapper });
  await act(() => result.current.mutate({ kind: 'route', routed: true }));
  await waitFor(() => expect(qc.getQueryData<InboxContext>(contextKey('thread'))?.thread.routedAt).toEqual(expect.any(String)));
  const reply = { id: 'new-reply', body: 'Concurrent reply', mine: true, senderId: 'owner', senderName: 'Owner', sentAt: new Date().toISOString(), readAt: null, attachedDesign: null };
  await act(() => {
    qc.setQueryData<ThreadDetail>(['inquiry', 'thread'], (current) => ({ ...current!, messages: [reply], thread: { ...current!.thread, unreadCount: 0 } }));
    qc.setQueryData<InboxOverview>(overviewKey, (current) => ({ ...current!, items: current!.items.map((item) => ({ ...item, lastMessage: { body: reply.body, sentAt: reply.sentAt, fromCustomer: false } })) }));
  });
  await act(() => reject(new Error('offline')));
  await waitFor(() => { expect(result.current.isError).toBe(true); expect(result.current.isPending).toBe(false); });
  expect(qc.getQueryData<ThreadDetail>(['inquiry', 'thread'])?.messages).toEqual([reply]);
  expect(qc.getQueryData<ThreadDetail>(['inquiry', 'thread'])?.thread.unreadCount).toBe(0);
  expect(qc.getQueryData<InboxOverview>(overviewKey)?.items[0]?.lastMessage?.body).toBe(reply.body);
  expect(qc.getQueryData<InboxContext>(contextKey('thread'))?.thread.routedAt).toBeNull();
});
it('does not roll back an overlapping action on a different thread or its metric change', async () => {
  const second = { ...overview.items[0]!, id: 'second' };
  qc.setQueryData(overviewKey, { ...overview, items: [...overview.items, second], metrics: { ...overview.metrics, total: 2 } });
  qc.setQueryData(['inquiry', 'second'], { ...detail, thread: { ...detail.thread, id: 'second' } });
  let rejectFirst!: (reason: unknown) => void;
  let resolveSecond!: (result: unknown) => void;
  (client.POST as jest.Mock).mockImplementation((_path, options) => new Promise((resolve, reject) => { if (options.params.path.id === 'thread') rejectFirst = reject; else resolveSecond = resolve; }));
  const { result } = await renderHook(() => ({ first: useInquiryAction('thread'), second: useInquiryAction('second') }), { wrapper });
  await act(() => result.current.first.mutate({ kind: 'route', routed: true }));
  await act(() => result.current.second.mutate({ kind: 'close' }));
  await waitFor(() => expect(qc.getQueryData<InboxOverview>(overviewKey)?.metrics).toMatchObject({ closed: 1, routed: 1 }));
  await act(() => resolveSecond({ data: { id: 'second', status: 'CLOSED' }, response: { ok: true } }));
  await waitFor(() => expect(result.current.second.isSuccess).toBe(true));
  await act(() => rejectFirst(new Error('offline')));
  await waitFor(() => { expect(result.current.first.isError).toBe(true); expect(result.current.first.isPending).toBe(false); });
  expect(qc.getQueryData<InboxOverview>(overviewKey)?.items[1]?.status).toBe('CLOSED');
  expect(qc.getQueryData<InboxOverview>(overviewKey)?.metrics).toMatchObject({ closed: 1, routed: 0 });
  expect(qc.getQueryData<ThreadDetail>(['inquiry', 'second'])?.thread.status).toBe('CLOSED');
});
it('pauses polling only for the thread with an in-flight action', async () => {
  let reject!: (reason: unknown) => void;
  (client.POST as jest.Mock).mockReturnValue(new Promise((_resolve, rejecter) => { reject = rejecter; }));
  const { result } = await renderHook(() => ({ action: useInquiryAction('thread'), thread: useThread('thread'), other: useThread('other') }), { wrapper });
  await waitFor(() => expect(result.current.thread.data).toEqual(detail));
  await act(() => result.current.action.mutate({ kind: 'close' }));
  await waitFor(() => expect(qc.getQueryCache().find({ queryKey: ['inquiry', 'thread'] })?.options).toMatchObject({ enabled: false, refetchInterval: false }));
  expect(qc.getQueryCache().find({ queryKey: ['inquiry', 'other'] })?.options).toMatchObject({ enabled: true });
  await act(() => reject(new Error('offline')));
  await waitFor(() => { expect(result.current.action.isPending).toBe(false); expect(qc.getQueryCache().find({ queryKey: ['inquiry', 'thread'] })?.options).toMatchObject({ enabled: true }); });
});
it('retains overview rows and metrics as placeholder data until a larger page finishes', async () => {
  let resolve!: (result: unknown) => void;
  const { result, rerender } = await renderHook(({ limit }: { limit: number }) => useInboxOverview('all', '', limit), { wrapper, initialProps: { limit: 50 } });
  await waitFor(() => expect(result.current.data).toEqual(overview));
  (client.GET as jest.Mock).mockReturnValue(new Promise((resolver) => { resolve = resolver; }));
  await rerender({ limit: 100 });
  expect(result.current.isPlaceholderData).toBe(true);
  expect(result.current.data?.items).toEqual(overview.items);
  expect(result.current.data?.metrics).toEqual(overview.metrics);
  expect(result.current.isPending).toBe(false);
  await act(() => resolve({ data: { ...overview, limit: 100 }, response: { ok: true } }));
  await waitFor(() => expect(result.current.isPlaceholderData).toBe(false));
});
it('discards only the selected outbox reply', async () => {
  const local = { id: 'discard', body: 'Rejected', mine: true, senderId: 'owner', senderName: '', sentAt: '', readAt: null, attachedDesign: null, delivery: 'failed', permanent: true };
  qc.setQueryData(['inquiry-outbox', 'thread'], [local, { ...local, id: 'keep' }]);
  const { result } = await renderHook(() => useDiscardReply('thread'), { wrapper });
  await act(() => result.current('discard'));
  expect(qc.getQueryData<LocalMessage[]>(['inquiry-outbox', 'thread'])?.map((message) => message.id)).toEqual(['keep']);
});

it('GENEL-03: an unread question shows as new in a conversation the vendor already handed over; a read one stays routed', () => {
  const item = { status: 'OPEN', routedAt: '2026-12-01T10:00:00Z', awaitingReply: true, unreadCount: 1 } as const;
  expect(badgeOf(item)).toBe('NEW');
  expect(badgeOf({ ...item, unreadCount: 0 })).toBe('ROUTED');
  expect(badgeOf({ ...item, status: 'CLOSED' })).toBe('CLOSED');
});
