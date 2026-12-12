import type { InboxContext, InboxOverview } from '@keyif/api-client';
import { within } from '@testing-library/react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { ReactNode } from 'react';
import { VendorInbox } from '../vendor/VendorInbox';
import { VendorConversationContext } from '../vendor/VendorConversationContext';
import { useInboxOverview } from '../vendor/inbox.api';
import i18n from '../i18n';

let mockFetching = false;
let mockStatus = 'APPROVED';
let mockData: InboxOverview;
const mockMutate = jest.fn();
const mockReadAll = jest.fn();
const mockRefetch = jest.fn();
let mockContext: InboxContext;
jest.mock('../api/client', () => ({ client: {} }));
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('../vendor/vendor.api', () => ({ useVendorMe: () => ({ data: { status: mockStatus }, isRefetching: false, refetch: mockRefetch }) }));
jest.mock('../vendor/inbox.api', () => ({ ...jest.requireActual('../vendor/inbox.api'), useInboxOverview: jest.fn(() => ({ data: mockData, isRefetching: mockFetching, isFetching: mockFetching, refetch: mockRefetch })), useReadAll: () => ({ mutate: mockReadAll, reset: jest.fn() }), useInquiryContext: () => ({ data: mockContext, refetch: mockRefetch }), useInquiryAction: () => ({ mutate: mockMutate }) }));
const wrap = (children: ReactNode) => <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>{children}</SafeAreaProvider>;
beforeEach(async () => {
  jest.clearAllMocks();
  await i18n.changeLanguage('en');
  mockStatus = 'APPROVED';
  mockFetching = false;
  mockContext = { thread: { id: 'first', number: 42, source: 'STORE', status: 'OPEN', routedAt: null, vendorNote: 'Private note', createdAt: '', awaitingReply: true }, customer: { id: 'user', name: 'Customer', inquiryCount: 1, verifiedProfessional: false }, product: null, design: null };
  mockData = { items: [{ ...mockContext.thread, customer: mockContext.customer, product: null, unreadCount: 0, lastMessageAt: new Date().toISOString(), lastMessage: { body: 'First from server', fromCustomer: true, sentAt: '' }, priority: false }, { ...mockContext.thread, id: 'second', customer: mockContext.customer, product: null, unreadCount: 2, lastMessageAt: new Date().toISOString(), lastMessage: null, priority: false }], metrics: { total: 201, today: 1, unread: 1, awaiting: 2, routed: 0, closed: 0, priority: 0 }, total: 201, limit: 50, hasMore: true };
});
it('keeps server order, shows filter thread counts and caps load more at 200', async () => {
  const screen = await render(wrap(<VendorInbox />));
  expect(screen.getAllByRole('button').filter((row) => row.props.testID?.startsWith('inquiry-')).map((row) => row.props.testID)).toEqual(['inquiry-first', 'inquiry-second']);
  expect(screen.getByText('Unread (1)')).toBeTruthy();
  for (let i = 0; i < 3; i++) await fireEvent.press(screen.getByTestId('inbox-load-more'));
  expect(useInboxOverview).toHaveBeenLastCalledWith('all', '', 200);
  expect(screen.queryByTestId('inbox-load-more')).toBeNull();
  expect(screen.getByText('Refine your search to see older conversations')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('inbox-filter-unread'));
  expect(useInboxOverview).toHaveBeenLastCalledWith('unread', '', 50);
});
it('debounces search and resets pagination', async () => {
  jest.useFakeTimers();
  const screen = await render(wrap(<VendorInbox />));
  await fireEvent.press(screen.getByTestId('inbox-load-more'));
  await fireEvent.changeText(screen.getByTestId('inbox-search'), ' Chair ');
  expect(useInboxOverview).toHaveBeenLastCalledWith('all', '', 100);
  await act(() => jest.advanceTimersByTime(300));
  expect(useInboxOverview).toHaveBeenLastCalledWith('all', 'Chair', 50);
  await screen.unmount(); jest.useRealTimers();
});
it('requires confirmation to mark all read', async () => {
  const screen = await render(wrap(<VendorInbox />));
  await fireEvent.press(screen.getByTestId('inbox-read-all'));
  expect(mockReadAll).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId('inbox-confirm-read-all'));
  expect(mockReadAll).toHaveBeenCalledTimes(1);
});
it.each(['PENDING', 'REJECTED', 'SUSPENDED'])('gates writes for %s and keeps reads', async (status) => {
  mockStatus = status;
  const screen = await render(wrap(<VendorInbox />));
  expect(screen.queryByTestId('inbox-read-all')).toBeNull();
  expect(screen.getByTestId('inquiry-first')).toBeTruthy();
  expect(!!screen.queryByTestId('inbox-read-only')).toBe(status !== 'PENDING');
});
it.each(['PENDING', 'APPROVED'])('shows the %s empty state', async (status) => {
  mockStatus = status; mockData.items = []; mockData.metrics.total = 0; mockData.hasMore = false;
  const screen = await render(wrap(<VendorInbox />));
  expect(screen.getByText(i18n.t(status === 'PENDING' ? 'messages.vendorPendingEmpty' : 'vendorInbox.empty'))).toBeTruthy();
});
it('shows private notes to read-only vendors without edit actions', async () => {
  const screen = await render(wrap(<VendorConversationContext id="first" approved={false} status="OPEN" />));
  await fireEvent.press(screen.getByTestId('thread-context-toggle'));
  expect(screen.getByTestId('thread-private-note').props.children).toBe('Private note');
  expect(screen.queryByTestId('thread-actions')).toBeNull();
});
it('opens actions and submits close, route and a blank note to clear it', async () => {
  const screen = await render(wrap(<VendorConversationContext id="first" approved status="OPEN" />));
  await fireEvent.press(screen.getByTestId('thread-actions'));
  await fireEvent.press(screen.getByTestId('thread-close-reopen'));
  expect(mockMutate).toHaveBeenCalledWith({ kind: 'close' });
  await fireEvent.press(screen.getByTestId('thread-route'));
  expect(mockMutate).toHaveBeenCalledWith({ kind: 'route', routed: true });
  await fireEvent.press(screen.getByTestId('thread-note-edit'));
  expect(screen.getByTestId('thread-note-input').props.maxLength).toBe(2000);
  await fireEvent.changeText(screen.getByTestId('thread-note-input'), '');
  await fireEvent.press(screen.getByTestId('thread-note-save'));
  expect(mockMutate).toHaveBeenCalledWith({ kind: 'note', note: '' }, expect.any(Object));
});

it.each(['en', 'tr'])('renders all six translated filter labels in %s', async (language) => {
  await i18n.changeLanguage(language);
  const screen = await render(wrap(<VendorInbox />));
  for (const key of ['all', 'unread', 'awaiting', 'closed', 'routed', 'priority']) {
    const chip = screen.getByTestId(`inbox-filter-${key}`);
    expect(within(chip).getByText(/./).props.children).not.toContain('vendorInbox.');
    expect(within(chip).getByText(/./).props.children).toContain(i18n.t(`vendorInbox.filter.${key}`));
  }
});
it('keeps rows and counts mounted while loading more and reserves the refresh control for manual refresh', async () => {
  let settle!: () => void;
  mockRefetch.mockImplementation(() => new Promise<void>((resolve) => { settle = resolve; }));
  const screen = await render(wrap(<VendorInbox />));
  const list = screen.getByTestId('vendor-inbox-list');
  await fireEvent.press(screen.getByTestId('inbox-load-more'));
  mockFetching = true;
  await screen.rerender(wrap(<VendorInbox />));
  expect(screen.getByTestId('vendor-inbox-list')).toBe(list);
  expect(screen.getByTestId('inquiry-first')).toBeTruthy();
  expect(screen.getByText('All (201)')).toBeTruthy();
  expect(screen.getByTestId('inbox-fetching')).toBeTruthy();
  expect(screen.getByTestId('vendor-inbox-list').props.refreshing).toBe(false);
  // Each refetch is tracked separately by the same deferred promise.
  const pending = new Promise<void>((resolve) => { settle = resolve; });
  mockRefetch.mockReturnValue(pending);
  await fireEvent(screen.getByTestId('vendor-inbox-list'), 'refresh');
  expect(screen.getByTestId('vendor-inbox-list').props.refreshing).toBe(true);
  await act(() => settle());
  expect(screen.getByTestId('vendor-inbox-list').props.refreshing).toBe(false);
});
it('offers Reopen when the polled thread closes while context remains OPEN', async () => {
  const screen = await render(wrap(<VendorConversationContext id="first" approved status="OPEN" />));
  await fireEvent.press(screen.getByTestId('thread-actions'));
  expect(screen.getByText('Close')).toBeTruthy();
  await screen.rerender(wrap(<VendorConversationContext id="first" approved status="CLOSED" />));
  expect(screen.getByText('Reopen')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('thread-close-reopen'));
  expect(mockMutate).toHaveBeenCalledWith({ kind: 'reopen' });
});
