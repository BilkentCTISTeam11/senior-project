import type { ThreadDetail } from '@keyif/api-client';
import { QueryClient, QueryClientProvider, notifyManager } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { client } from '../api/client';
import i18n from '../i18n';
import { ThreadSafetyButton } from '../messaging/ThreadSafety';
import { recoveredReplyFailure, permanentReplyFailure } from '../messaging/model';

/** TF-11 (App Review 1.2): report for both sides, block and unblock for the customer. */
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), POST: jest.fn() } }));
const detail: ThreadDetail = { thread: { id: 'thread', status: 'OPEN', restricted: false, blockedByUser: false, vendorAvailable: true, product: null, vendor: { id: 'vendor', companyName: 'Store', slug: 'store' }, user: { id: 'customer', name: 'Customer' }, unreadCount: 0, lastMessage: null, lastMessageAt: '', createdAt: '', designName: null }, messages: [] };
let qc: QueryClient;
const wrap = (node: ReactNode) => <QueryClientProvider client={qc}>{node}</QueryClientProvider>;
beforeAll(async () => { notifyManager.setScheduler(queueMicrotask); await i18n.changeLanguage('en'); });
afterAll(() => notifyManager.setScheduler((callback) => { setTimeout(callback, 0); }));
beforeEach(() => {
  jest.clearAllMocks();
  qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  qc.setQueryData(['inquiry', 'thread'], detail);
});
afterEach(async () => { await cleanup(); qc.clear(); });

it('sends a report with the chosen reason and note', async () => {
  (client.POST as jest.Mock).mockResolvedValue({ data: { id: 'r', number: 7, status: 'OPEN', createdAt: '' }, response: { ok: true } });
  const screen = await render(wrap(<ThreadSafetyButton threadId="thread" customer={false} blocked={false} />));
  await fireEvent.press(screen.getByTestId('thread-safety'));
  expect(screen.queryByTestId('block-toggle')).toBeNull();
  await fireEvent.press(screen.getByTestId('report-reason-ABUSIVE'));
  await fireEvent.changeText(screen.getByTestId('report-note'), '  rude  ');
  await act(async () => { fireEvent.press(screen.getByTestId('report-send')); });
  await waitFor(() => expect(client.POST).toHaveBeenCalledWith('/api/v1/inquiries/{id}/report', { params: { path: { id: 'thread' } }, body: { reason: 'ABUSIVE', note: 'rude' } }));
});

it('lets the customer block, and marks the cached thread blocked', async () => {
  (client.POST as jest.Mock).mockResolvedValue({ data: { blocked: true }, response: { ok: true } });
  const screen = await render(wrap(<ThreadSafetyButton threadId="thread" customer blocked={false} />));
  await fireEvent.press(screen.getByTestId('thread-safety'));
  expect(screen.getByText(i18n.t('messages.block.block'))).toBeTruthy();
  await act(async () => { fireEvent.press(screen.getByTestId('block-toggle')); });
  await waitFor(() => expect(client.POST).toHaveBeenCalledWith('/api/v1/inquiries/{id}/block', { params: { path: { id: 'thread' } } }));
  await waitFor(() => expect(qc.getQueryData<ThreadDetail>(['inquiry', 'thread'])?.thread.blockedByUser).toBe(true));
});

it('offers unblock when already blocked', async () => {
  (client.POST as jest.Mock).mockResolvedValue({ data: { blocked: false }, response: { ok: true } });
  const screen = await render(wrap(<ThreadSafetyButton threadId="thread" customer blocked />));
  await fireEvent.press(screen.getByTestId('thread-safety'));
  await act(async () => { fireEvent.press(screen.getByTestId('block-toggle')); });
  await waitFor(() => expect(client.POST).toHaveBeenCalledWith('/api/v1/inquiries/{id}/unblock', { params: { path: { id: 'thread' } } }));
});

it('treats THREAD_BLOCKED as permanent until the thread is unblocked', () => {
  const failed = { id: 'local', body: 'hi', failureCode: 'THREAD_BLOCKED' } as never;
  expect(permanentReplyFailure(failed)).toBe(true);
  expect(recoveredReplyFailure(failed, { ...detail.thread, blockedByUser: true }, true)).toBe(false);
  expect(recoveredReplyFailure(failed, detail.thread, true)).toBe(true);
});
