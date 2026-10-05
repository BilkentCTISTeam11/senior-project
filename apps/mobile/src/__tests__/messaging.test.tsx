import { type Me, type ThreadDetail, type ThreadSummary } from '@keyif/api-client';
import { QueryClient, QueryClientProvider, focusManager, useQuery } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react-native';
import { AppState } from 'react-native';
import type { ReactNode } from 'react';
import { useIsFocused } from 'expo-router';
import { client } from '../api/client';
import { useSession } from '../auth/session';
import i18n from '../i18n';
import { inboxAccess } from '../messaging/designs';
import { notificationsFor } from '../account/model';
import { badgeLabel, designSummary, excerpt, existingThread, groupByDay, reconcileOutbox, relativeTime } from '../messaging/model';
import { useInquiries, useInquirySubject, useMarkRead, useReply, useThread, useUnreadCount } from '../messaging/messaging.api';

jest.mock('expo-router', () => ({ useIsFocused: jest.fn(() => true) }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), POST: jest.fn() } }));
const thread: ThreadSummary = { id: 'thread', status: 'OPEN', product: { id: 'product', name: 'Chair', slug: 'chair', thumbnailUrl: null },
  vendor: { id: 'vendor', slug: 'vendor', companyName: 'Vendor' }, user: { id: 'user', name: 'User' }, unreadCount: 0,
  lastMessage: { body: 'Hello', mine: true, sentAt: '2026-10-01T10:00:00Z' }, lastMessageAt: '2026-10-01T10:00:00Z', createdAt: '2026-10-01T10:00:00Z' };
const detail: ThreadDetail = { thread, messages: [] };
const message = { id: 'server-message', body: 'Hello', mine: true, senderId: 'user', senderName: 'User', sentAt: '2026-10-01T10:00:00Z', readAt: null, attachedDesign: null };
let qc: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
beforeEach(() => {
  jest.clearAllMocks();
  Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active' });
  focusManager.setFocused(true);
  (useIsFocused as jest.Mock).mockReturnValue(true);
  useSession.setState({ status: 'authenticated', principal: { id: 'user', role: 'END_USER', email: 'user@test.local' } });
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false, gcTime: Infinity } } });
  (client.GET as jest.Mock).mockImplementation((path: string) => Promise.resolve({ data: path.endsWith('unread-count') ? { unread: 2 } : path.endsWith('{id}') ? detail : [thread], response: { ok: true } }));
});
afterEach(async () => { await cleanup(); qc.clear(); focusManager.setFocused(undefined); });

it('groups messages by local calendar day and keeps order', () => {
  const groups = groupByDay([message, { ...message, id: 'second', sentAt: '2026-10-01T12:00:00Z' }, { ...message, id: 'third', sentAt: '2026-10-02T12:00:00Z' }]);
  expect(groups.map((g) => g.messages.map((m) => m.id))).toEqual([['server-message', 'second'], ['third']]);
});
it('prefixes only my excerpt and caps badges', () => {
  expect(excerpt(thread, 'You')).toBe('You: Hello');
  expect(excerpt({ ...thread, lastMessage: { ...thread.lastMessage!, mine: false } }, 'You')).toBe('Hello');
  expect(excerpt({ ...thread, lastMessage: null }, 'You')).toBe('');
  expect([0, 1, 9, 10].map(badgeLabel)).toEqual([undefined, '1', '9', '9+']);
});
it('matches both vendor and product before offering an existing thread, ignoring closed threads', () => {
  expect(existingThread([thread], 'product', 'vendor')).toBe(thread);
  expect(existingThread([thread], 'other', 'vendor')).toBeUndefined();
  expect(existingThread([thread], 'product', 'other')).toBeUndefined();
  expect(existingThread([{ ...thread, status: 'CLOSED' }], 'product', 'vendor')).toBeUndefined();
  expect(existingThread([{ ...thread, status: 'CLOSED' }, thread], 'product', 'vendor')).toBe(thread);
});
it('derives an unread notification only for signed-in accounts and positive counts', () => {
  const me = { role: 'END_USER', emailVerified: true, entitlements: { rooms: { used: 0, limit: 1 } } } as Me;
  expect(notificationsFor(me, 2)).toEqual([{ key: 'messages', destination: '/messages', count: 2 }]);
  expect(notificationsFor(me, 0)).toEqual([]);
  expect(notificationsFor(undefined, 2)).toEqual([]);
});
it('reads historical design snapshots defensively', () => {
  expect(designSummary(null)).toBeNull();
  expect(designSummary({ total: 200, currency: 'TRY', vendors: [{}, {}] })).toEqual({ total: 200, currency: 'TRY', vendorCount: 2 });
});
it('preserves optimistic sending bubbles across polling, then replaces them on success', async () => {
  let finish!: (value: unknown) => void;
  (client.POST as jest.Mock).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  qc.setQueryData(['inquiry', 'thread'], detail);
  const { result } = await renderHook(() => ({ thread: useThread('thread'), reply: useReply('thread') }), { wrapper });
  await act(() => result.current.reply.mutate({ body: 'Hello' }));
  await waitFor(() => expect(result.current.thread.messages[0]?.delivery).toBe('sending'));
  await act(() => qc.setQueryData(['inquiry', 'thread'], { ...detail }));
  expect(result.current.thread.messages[0]?.body).toBe('Hello');
  // The next server fetch must include the acknowledged message.
  (client.GET as jest.Mock).mockResolvedValue({ data: { ...detail, messages: [message] }, response: { ok: true } });
  await act(() => finish({ data: message, response: { ok: true } }));
  await waitFor(() => expect(result.current.thread.messages).toEqual([message]));
  expect(qc.getQueryData(['inquiry-outbox', 'thread'])).toEqual([]);
});
it('keeps failed replies and retries the same bubble without appending a duplicate', async () => {
  (client.POST as jest.Mock).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ data: message, response: { ok: true } });
  const { result } = await renderHook(() => ({ thread: useThread('thread'), reply: useReply('thread') }), { wrapper });
  await act(() => result.current.reply.mutate({ body: 'Hello' }));
  await waitFor(() => expect(result.current.thread.messages[0]?.delivery).toBe('failed'));
  const localId = result.current.thread.messages[0]!.id;
  (client.GET as jest.Mock).mockResolvedValue({ data: { ...detail, messages: [message] }, response: { ok: true } });
  await act(() => result.current.reply.mutate({ body: 'Hello', localId }));
  await waitFor(() => expect(result.current.thread.messages).toEqual([message]));
  expect(client.POST).toHaveBeenCalledTimes(2);
});
it('closes the composer contract when the server rejects a reply to a closed thread', async () => {
  (client.POST as jest.Mock).mockResolvedValue({ error: { code: 'THREAD_CLOSED', message: 'Closed' }, response: { ok: false, status: 403 } });
  qc.setQueryData(['inquiry', 'thread'], detail);
  const { result } = await renderHook(() => useReply('thread'), { wrapper });
  await act(() => result.current.mutate({ body: 'Hello' }));
  await waitFor(() => expect(qc.getQueryData<ThreadDetail>(['inquiry', 'thread'])?.thread.status).toBe('CLOSED'));
});
it('enables 8-second polling only while the screen is focused and app is active', async () => {
  const { rerender } = await renderHook(() => { useInquiries(); useThread('thread'); }, { wrapper });
  await waitFor(() => expect(client.GET).toHaveBeenCalledTimes(2));
  const options = () => qc.getQueryCache().find({ queryKey: ['inquiries', 'list', 'user'] })!.options as { enabled: boolean; refetchInterval: number | false };
  expect(options().enabled).toBe(true);
  expect((options().refetchInterval as unknown as (query: unknown) => number)({ state: { error: null } })).toBe(8000);
  (useIsFocused as jest.Mock).mockReturnValue(false);
  await rerender({});
  expect(options()).toMatchObject({ enabled: false, refetchInterval: false });
  expect(qc.getQueryCache().find({ queryKey: ['inquiry', 'thread'] })!.options).toMatchObject({ enabled: false, refetchInterval: false });
  (useIsFocused as jest.Mock).mockReturnValue(true);
  await rerender({});
  await act(() => focusManager.setFocused(false));
  expect(options()).toMatchObject({ enabled: false, refetchInterval: false });
});
it('sets 15-second unread polling and stops it for background apps and guests', async () => {
  await renderHook(() => useUnreadCount(), { wrapper });
  await waitFor(() => expect(client.GET).toHaveBeenCalledTimes(1));
  const options = () => qc.getQueryCache().find({ queryKey: ['inquiries', 'unread'] })!.options;
  expect(options()).toMatchObject({ enabled: true, refetchInterval: 15000 });
  await act(() => focusManager.setFocused(false));
  expect(options()).toMatchObject({ enabled: false, refetchInterval: false });
  await act(() => useSession.setState({ status: 'guest' }));
  await act(() => focusManager.setFocused(true));
  expect(options()).toMatchObject({ enabled: false, refetchInterval: false });
  expect(client.GET).toHaveBeenCalledTimes(1);
});

it('formats relative times in both languages without requiring Intl.RelativeTimeFormat', () => {
  const sentAt = '2026-10-01T10:00:00Z';
  const at = Date.parse(sentAt);
  const en = i18n.getFixedT('en');
  const tr = i18n.getFixedT('tr');
  expect(relativeTime(sentAt, en, at + 10000)).toBe('Just now');
  expect(relativeTime(sentAt, en, at + 60000)).toBe('1 minute ago');
  expect(relativeTime(sentAt, en, at + 120000)).toBe('2 minutes ago');
  expect(relativeTime(sentAt, en, at + 7200000)).toBe('2 hours ago');
  expect(relativeTime(sentAt, tr, at + 60000)).toBe('1 dakika önce');
  expect(relativeTime(sentAt, tr, at + 172800000)).toBe('2 gün önce');
});

it.each([400, 401, 403, 404, 429, 499, 500])('stops thread polling after HTTP %i only for client errors', async (status) => {
  (client.GET as jest.Mock).mockResolvedValue({ error: { code: status === 404 ? 'NOT_FOUND' : 'ERROR', message: 'Error' }, response: { ok: false, status } });
  const { result } = await renderHook(() => useThread('thread'), { wrapper });
  await waitFor(() => expect(result.current.isError).toBe(true));
  const query = qc.getQueryCache().find({ queryKey: ['inquiry', 'thread'] })!;
  const options = query.options as { refetchInterval: (query: unknown) => number | false };
  expect(options.refetchInterval(query)).toBe(status < 500 ? false : 8000);
});

it.each(['sending', 'failed'] as const)('reconciles a %s lost-response reply on the next thread poll', async (delivery) => {
  const { result } = await renderHook(() => useThread('thread'), { wrapper });
  await waitFor(() => expect(result.current.data).toEqual(detail));
  const local = { ...message, id: 'local', sentAt: '2026-10-01T10:00:05Z', delivery };
  await act(() => qc.setQueryData(['inquiry-outbox', 'thread'], [local]));
  await waitFor(() => expect(result.current.messages).toEqual([local]));
  (client.GET as jest.Mock).mockResolvedValue({ data: { ...detail, messages: [message] }, response: { ok: true } });
  await act(() => result.current.refetch());
  await waitFor(() => expect(result.current.messages).toEqual([message]));
  expect(qc.getQueryData(['inquiry-outbox', 'thread'])).toEqual([]);
});

it('does not reconcile replies against another sender, body or a message older than the five-second allowance', () => {
  const local = { ...message, id: 'local', delivery: 'failed' as const, sentAt: '2026-10-01T10:00:05.001Z' };
  expect(reconcileOutbox([local], [message])).toEqual([local]);
  expect(reconcileOutbox([message], [{ ...message, mine: false }])).toEqual([message]);
  expect(reconcileOutbox([message], [{ ...message, body: 'Different' }])).toEqual([message]);
  expect(reconcileOutbox([message], [{ ...message, sentAt: '2026-10-01T10:00:01Z' }])).toEqual([]);
});

it('pins outbox replies after server messages even when device time is behind server time', async () => {
  const server = { ...message, body: 'Server', sentAt: '2026-10-02T10:00:00Z' };
  const local = { ...message, id: 'local', delivery: 'sending' as const };
  (client.GET as jest.Mock).mockResolvedValue({ data: { ...detail, messages: [server] }, response: { ok: true } });
  qc.setQueryData(['inquiry-outbox', 'thread'], [local]);
  const { result } = await renderHook(() => useThread('thread'), { wrapper });
  await waitFor(() => expect(result.current.messages).toEqual([server, local]));
});

it('updates cached incoming read timestamps only after a successful read', async () => {
  const incoming = { ...message, id: 'incoming', mine: false };
  const alreadyRead = { ...incoming, id: 'read', readAt: '2026-10-01T10:01:00Z' };
  const cached = { ...detail, thread: { ...thread, unreadCount: 1 }, messages: [incoming, alreadyRead, message] };
  qc.setQueryData(['inquiry', 'thread'], cached);
  (client.POST as jest.Mock).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ response: { ok: true, status: 204 } });
  const { result } = await renderHook(() => useMarkRead(), { wrapper });
  await act(() => result.current.mutate('thread'));
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(qc.getQueryData(['inquiry', 'thread'])).toEqual(cached);
  const before = Date.now();
  await act(() => result.current.mutate('thread'));
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  const updated = qc.getQueryData<ThreadDetail>(['inquiry', 'thread'])!;
  expect(updated.thread.unreadCount).toBe(0);
  expect(Date.parse(updated.messages[0]!.readAt!)).toBeGreaterThanOrEqual(before);
  expect(updated.messages[1]).toEqual(alreadyRead);
  expect(updated.messages[2]).toEqual(message);
});

it('never requests a gated vendor inbox', async () => {
  await renderHook(() => useInquiries('vendor', false), { wrapper });
  expect(client.GET).not.toHaveBeenCalled();
});
it('polls the approved store inbox endpoint', async () => {
  const { result } = await renderHook(() => useInquiries('vendor', true), { wrapper });
  await waitFor(() => expect(result.current.data).toBeTruthy());
  expect(client.GET).toHaveBeenCalledWith('/api/v1/vendor/inquiries');
});
it('retains the attached design id when retrying an optimistic failed reply', async () => {
  (client.POST as jest.Mock).mockRejectedValue(new Error('offline'));
  const { result } = await renderHook(() => ({ thread: useThread('thread'), reply: useReply('thread') }), { wrapper });
  await act(() => result.current.reply.mutate({ body: 'With design', designId: 'design', design: { id: 'design', name: 'Living room' } }));
  await waitFor(() => expect(result.current.thread.messages[0]?.delivery).toBe('failed'));
  const failed = result.current.thread.messages[0]!;
  expect(failed.designId).toBe('design');
  expect(failed.localDesign).toEqual({ id: 'design', name: 'Living room' });
  await act(() => result.current.reply.mutate({ body: failed.body, localId: failed.id, designId: failed.designId }));
  await waitFor(() => expect(client.POST).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(result.current.thread.messages[0]?.delivery).toBe('failed'));
  expect(client.POST).toHaveBeenLastCalledWith('/api/v1/inquiries/{id}/messages', { params: { path: { id: 'thread' } }, body: { body: 'With design', designId: 'design' } });
});

it('caches a found design name outside inbox invalidations', async () => {
  const designThread = { ...thread, product: null };
  (client.GET as jest.Mock).mockImplementation((path) => Promise.resolve({ data: path.endsWith('{id}')
    ? { thread: designThread, messages: [{ ...message, attachedDesign: { id: 'design', name: 'Snapshot name', summary: null } }] }
    : [designThread], response: { ok: true } }));
  const { result, rerender } = await renderHook(() => ({ list: useInquiries('vendor'), subject: useInquirySubject('thread', true, thread.lastMessageAt) }), { wrapper });
  await waitFor(() => expect(result.current.subject.data?.name).toBe('Snapshot name'));
  await act(async () => { await qc.invalidateQueries({ queryKey: ['inquiries'] }); });
  await rerender({});
  expect(qc.getQueryData(['inquiry-subject', 'thread'])).toMatchObject({ name: 'Snapshot name' });
  expect((client.GET as jest.Mock).mock.calls.filter(([path]) => path === '/api/v1/inquiries/{id}')).toHaveLength(1);
});
it('renders the inbox while a design subject lookup remains pending', async () => {
  (client.GET as jest.Mock).mockImplementation((path) => path.endsWith('{id}') ? new Promise(() => {}) : Promise.resolve({ data: [{ ...thread, product: null }], response: { ok: true } }));
  const { result } = await renderHook(() => ({ list: useInquiries('vendor'), subject: useInquirySubject('thread', true, thread.lastMessageAt) }), { wrapper });
  await waitFor(() => expect(result.current.list.isSuccess).toBe(true));
  expect(result.current.list.data).toHaveLength(1);
  expect(result.current.subject.isPending).toBe(true);
});
it.each([400, 403, 404])('stops vendor polling and automatic retry on HTTP %i', async (status) => {
  (client.GET as jest.Mock).mockResolvedValue({ error: { code: 'NOT_FOUND', message: 'Unavailable' }, response: { ok: false, status } });
  const { result } = await renderHook(() => useInquiries('vendor'), { wrapper });
  await waitFor(() => expect(result.current.isError).toBe(true));
  const query = qc.getQueryCache().find({ queryKey: ['inquiries', 'list', 'vendor'] })!;
  const interval = (query.options as { refetchInterval?: unknown }).refetchInterval as (query: unknown) => number | false;
  expect(interval(query)).toBe(false);
  expect(client.GET).toHaveBeenCalledTimes(1);
});
it('refreshes me on vendor 403 and switches to the waiting state', async () => {
  qc.setQueryData(['me'], { role: 'VENDOR_USER', vendor: { status: 'APPROVED' } });
  (client.GET as jest.Mock).mockImplementation((path) => path === '/api/v1/users/me'
    ? Promise.resolve({ data: { role: 'VENDOR_USER', vendor: { status: 'PENDING' } }, response: { ok: true } })
    : Promise.resolve({ error: { code: 'FORBIDDEN', message: 'Approval revoked' }, response: { ok: false, status: 403 } }));
  const { result } = await renderHook(() => {
    const me = useQuery({ queryKey: ['me'], staleTime: Infinity, queryFn: async () => (await client.GET('/api/v1/users/me')).data as Me });
    const access = inboxAccess(me.data);
    const list = useInquiries(access === 'vendor' ? 'vendor' : 'user', access === 'vendor' || access === 'user');
    return { access, list };
  }, { wrapper });
  await waitFor(() => expect(result.current.access).toBe('waiting'));
  expect(client.GET).toHaveBeenCalledWith('/api/v1/users/me');
  expect((client.GET as jest.Mock).mock.calls.filter(([path]) => path === '/api/v1/vendor/inquiries')).toHaveLength(1);
});
