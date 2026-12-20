import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AccessibilityInfo, StyleSheet } from 'react-native';
import type * as ReactNative from 'react-native';
import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { ApiError, type ThreadDetail, type ThreadSummary } from '@keyif/api-client';
import ThreadScreen from '../app/messages/[id]';
import NewInquiryScreen from '../app/messages/new';
import MessagesScreen from '../app/(tabs)/messages';
import type { LocalMessage } from '../messaging/model';
import { colors } from '../theme';
import { Composer } from '../messaging/Composer';
import { useSession } from '../auth/session';
import i18n from '../i18n';

jest.mock('../vendor/VendorConversationContext', () => ({ VendorConversationContext: () => null, ReopenInquiry: () => null }));

const mockDiscard = jest.fn();
const mockRead = jest.fn();
const mockReply = jest.fn();
const mockOpen = jest.fn();
let mockOpenError: ApiError | null = null;
let mockListFetching = false;
const mockListRefetch = jest.fn();
let mockListError = false;
let mockInquiries: ThreadSummary[] | undefined;
let mockVisible = true;
let mockLocalMessages: LocalMessage[] | undefined;
let mockDetail: ThreadDetail | undefined;
let mockError: ApiError | null = null;
jest.mock('../api/client', () => ({ client: {}, useMe: () => ({ data: mockMe }) }));
jest.mock('../vendor/vendor.api', () => ({ useVendorMe: () => ({ data: mockVendorMe, dataUpdatedAt: 0, isError: mockVendorMeError, isPending: !mockVendorMe && !mockVendorMeError }) }));
let mockVendorMe: { status: string } | undefined = { status: 'APPROVED' };
let mockVendorMeError = false;
let mockReplyError: ApiError | null = null;
let mockMe: { role: string; vendor: { status: string } | null } | undefined = { role: 'END_USER', vendor: null };
jest.mock('../rooms/rooms.api', () => ({ useDesigns: () => ({ data: [{ id: 'saved', name: 'Saved room' }] }) }));
let mockParams: { id: string; product?: string; design?: string } = { id: 'thread', product: 'chair' };
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn() }, useFocusEffect: (callback: () => void) => jest.requireActual('react').useEffect(callback, [callback]), useLocalSearchParams: () => mockParams }));
let mockDisplayOnly = false;
jest.mock('../catalog/queries', () => ({ useProduct: () => ({ data: { id: 'product', name: 'Chair', price: 500, currency: 'TRY', displayOnly: mockDisplayOnly, vendor: { id: 'vendor', companyName: 'Vendor' }, images: [] } }) }));
jest.mock('../messaging/messaging.api', () => ({
  useInquiries: () => ({ data: mockInquiries, isError: mockListError, isRefetching: mockListFetching, refetch: mockListRefetch }),
  useOpenThread: () => ({ mutate: mockOpen, isError: !!mockOpenError, error: mockOpenError }),
  useThread: () => ({ data: mockDetail, messages: mockLocalMessages ?? mockDetail?.messages ?? [], error: mockError, isError: !!mockError, refetch: jest.fn() }),
  useDiscardReply: () => mockDiscard,
  useReply: () => ({ mutate: mockReply, error: mockReplyError, submittedAt: 1 }), useMarkRead: () => ({ mutate: mockRead }),
  useMessagingVisible: () => mockVisible,
}));
const wrap = (children: ReactNode) => <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>{children}</SafeAreaProvider>;
beforeEach(async () => {
  jest.clearAllMocks();
  mockVendorMe = { status: 'APPROVED' };
  mockVendorMeError = false;
  mockReplyError = null;
  mockMe = { role: 'END_USER', vendor: null };
  mockParams = { id: 'thread', product: 'chair' };
  mockDisplayOnly = false;
  await i18n.changeLanguage('en');
  useSession.setState({ status: 'authenticated', principal: { id: 'user', email: 'user@test.local', role: 'END_USER' } });
  mockVisible = true;
  mockLocalMessages = undefined;
  mockError = null;
  mockOpenError = null;
  mockListError = false;
  mockListFetching = false;
  mockListRefetch.mockReset();
  mockInquiries = [];
  mockDetail = { thread: { id: 'thread', designName: null, status: 'OPEN', restricted: false, blockedByUser: false, vendorAvailable: true, product: { id: 'product', slug: 'chair', name: 'Chair', thumbnailUrl: null }, vendor: { id: 'vendor', slug: 'vendor', companyName: 'Vendor' }, user: { id: 'user', name: 'User' }, unreadCount: 1, lastMessage: null, lastMessageAt: '', createdAt: '' },
    messages: [{ id: 'incoming', body: 'Hello', mine: false, senderId: 'vendor', senderName: 'Vendor', sentAt: '2026-10-01T10:15:00', readAt: null, attachedDesign: { id: 'design', name: 'Living room', summary: { total: 500, currency: 'TRY', vendors: [{ vendorId: 'vendor', companyName: 'Vendor', itemCount: 1, subtotal: 500 }] } } }] };
});
it('marks read on opening and each new incoming result, only while visible', async () => {
  const screen = await render(wrap(<ThreadScreen />));
  expect(mockRead).toHaveBeenCalledTimes(1);
  mockDetail = { ...mockDetail!, messages: [...mockDetail!.messages, { ...mockDetail!.messages[0]!, id: 'new', body: 'New reply' }] };
  await screen.rerender(wrap(<ThreadScreen />));
  expect(mockRead).toHaveBeenCalledTimes(2);
  mockVisible = false;
  mockDetail = { ...mockDetail!, messages: [...mockDetail!.messages, { ...mockDetail!.messages[0]!, id: 'background' }] };
  await screen.rerender(wrap(<ThreadScreen />));
  expect(mockRead).toHaveBeenCalledTimes(2);
  mockVisible = true;
  await screen.rerender(wrap(<ThreadScreen />));
  expect(mockRead).toHaveBeenCalledTimes(3);
});
it('renders attributed accessible bubbles, design totals and the product subject link', async () => {
  const screen = await render(wrap(<ThreadScreen />));
  expect(screen.getByLabelText('Vendor, 10:15: Hello')).toBeTruthy();
  expect(screen.getByText('Design · Living room')).toBeTruthy();
  expect(screen.getByText('₺500 · 1 product')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('thread-subject'));
  expect(router.push).toHaveBeenCalledWith({ pathname: '/product/[slug]', params: { slug: 'chair' } });
});
it('replaces the composer for closed threads', async () => {
  mockDetail = { ...mockDetail!, thread: { ...mockDetail!.thread, status: 'CLOSED' } };
  const screen = await render(wrap(<ThreadScreen />));
  expect(screen.getByText('This conversation is closed')).toBeTruthy();
  expect(screen.queryByTestId('message-body')).toBeNull();
});
it('sends a trimmed reply and clears the composer', async () => {
  const screen = await render(wrap(<ThreadScreen />));
  await fireEvent.changeText(screen.getByTestId('message-body'), '  Thank you  ');
  await fireEvent.press(screen.getByTestId('message-send'));
  expect(mockReply).toHaveBeenCalledWith({ body: 'Thank you' });
  await waitFor(() => expect(screen.getByTestId('message-body').props.value).toBe(''));
});
it('limits the multiline composer and shows a counter near 4000 characters', async () => {
  const screen = await render(<Composer body={'a'.repeat(3900)} onChange={jest.fn()} onSend={jest.fn()} />);
  expect(screen.getByText('3900 / 4000 characters')).toBeTruthy();
  expect(screen.getByTestId('message-body').props.maxLength).toBe(4000);
  await screen.rerender(<Composer body="   " onChange={jest.fn()} onSend={jest.fn()} />);
  expect(screen.getByTestId('message-send').props.accessibilityState.disabled).toBe(true);
  expect(StyleSheet.flatten(screen.getByTestId('message-send').props.style).backgroundColor).toBe(colors.ink[100]);
});

it.each([[404, 'NOT_FOUND'], [400, 'VALIDATION_ERROR']] as const)('shows a missing conversation without retry for HTTP %i', async (status, code) => {
  mockDetail = undefined;
  mockError = new ApiError(status, code, 'Error');
  const screen = await render(wrap(<ThreadScreen />));
  expect(screen.getByText('Conversation not found.')).toBeTruthy();
  expect(screen.queryByText(i18n.t('common.retry'))).toBeNull();
  expect(screen.queryByTestId('message-body')).toBeNull();
  expect(mockRead).not.toHaveBeenCalled();
});

it('shows the load failure banner only before the first successful result', async () => {
  mockError = new ApiError(500, 'INTERNAL_ERROR', 'Error');
  const screen = await render(wrap(<ThreadScreen />));
  expect(screen.queryByText('Could not load this conversation.')).toBeNull();
  expect(screen.getByLabelText('Vendor, 10:15: Hello')).toBeTruthy();
  mockDetail = undefined;
  await screen.rerender(wrap(<ThreadScreen />));
  expect(screen.getByText('Could not load this conversation.')).toBeTruthy();
  expect(screen.getByText(i18n.t('common.retry'))).toBeTruthy();
});

it('does not mark read again when cached read timestamps change or the next poll returns the same incoming messages', async () => {
  const screen = await render(wrap(<ThreadScreen />));
  expect(mockRead).toHaveBeenCalledTimes(1);
  const original = mockDetail!;
  mockDetail = { ...original, messages: original.messages.map((message) => ({ ...message, readAt: '2026-10-01T10:16:00Z' })) };
  await screen.rerender(wrap(<ThreadScreen />));
  expect(mockRead).toHaveBeenCalledTimes(1);
  mockDetail = { ...mockDetail, messages: [...mockDetail.messages] };
  await screen.rerender(wrap(<ThreadScreen />));
  expect(mockRead).toHaveBeenCalledTimes(1);
  // A GET started before /read may still return the old unread snapshot.
  mockDetail = original;
  await screen.rerender(wrap(<ThreadScreen />));
  expect(mockRead).toHaveBeenCalledTimes(1);
});

it('keeps the new inquiry composer available when the conversation list fails', async () => {
  mockListError = true;
  mockInquiries = undefined;
  const screen = await render(wrap(<NewInquiryScreen />));
  expect(screen.getByTestId('message-body')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('message-send'));
  expect(mockOpen).toHaveBeenCalledWith({ productId: 'product', body: 'Hello, I would like to learn more about Chair. Could you help me?' }, expect.any(Object));
});

it.each([
  [404, 'NOT_FOUND', 'This product or vendor is no longer available for inquiries.'],
  [429, 'RATE_LIMITED', 'Too many messages. Please wait a minute and try again.'],
  [409, 'PRODUCT_DISPLAY_ONLY', 'This is a display product and not for sale, so no question or quote request can be sent.'],
  [409, 'VENDOR_DISPLAY_ONLY', 'This vendor only shows display products and does not take messages or quote requests.'],
] as const)('maps inquiry creation HTTP %i to a specific translated message', async (status, code, label) => {
  mockOpenError = new ApiError(status, code, 'Error');
  const screen = await render(wrap(<NewInquiryScreen />));
  expect(screen.getByText(label)).toBeTruthy();
});

it('S5: a display product (deep link) shows the not-for-sale notice instead of the composer', async () => {
  mockDisplayOnly = true;
  const screen = await render(wrap(<NewInquiryScreen />));
  expect(screen.getByTestId('display-only-notice')).toBeTruthy();
  expect(screen.getByText('This is a display product and not for sale, so no question or quote request can be sent.')).toBeTruthy();
  expect(screen.queryByTestId('message-body')).toBeNull();
  expect(screen.queryByTestId('message-send')).toBeNull();
});

it('includes the relative time in the conversation row accessibility label', async () => {
  mockInquiries = [{ ...mockDetail!.thread, lastMessageAt: new Date(Date.now() - 120000).toISOString() }];
  const screen = await render(wrap(<MessagesScreen />));
  expect(screen.getByTestId('inquiry-thread').props.accessibilityLabel).toContain('2 minutes ago');
});

it('visually emphasizes unread conversation rows without changing read rows', async () => {
  const unread = { ...mockDetail!.thread, id: 'unread', unreadCount: 2, lastMessageAt: new Date().toISOString() };
  const read = { ...mockDetail!.thread, id: 'read', unreadCount: 0, lastMessageAt: new Date().toISOString() };
  mockInquiries = [unread, read];
  const screen = await render(wrap(<MessagesScreen />));
  expect(screen.getByTestId('inquiry-unread-accent-unread').props.style).toEqual(expect.objectContaining({ width: 4, backgroundColor: colors.emerald[600] }));
  expect(screen.queryByTestId('inquiry-unread-accent-read')).toBeNull();
  expect(screen.getByTestId('inquiry-party-unread').props.style.fontWeight).toBe('700');
  expect(screen.getByTestId('inquiry-subject-unread').props.style.fontWeight).toBe('600');
  expect(screen.getByTestId('inquiry-excerpt-unread').props.style.fontWeight).toBe('600');
  expect(screen.getByTestId('inquiry-time-unread').props.style.color).toBe(colors.emerald[700]);
  expect(screen.getByTestId('inquiry-read').props.style.backgroundColor).toBe(colors.white);
});

it('keeps one new-messages divider above the unread snapshot after messages are marked read', async () => {
  const screen = await render(wrap(<ThreadScreen />));
  await waitFor(() => expect(screen.getByTestId('new-messages-divider')).toBeTruthy());
  expect(screen.getByLabelText('New messages, 1')).toBeTruthy();
  mockDetail = { ...mockDetail!, messages: mockDetail!.messages.map((message) => ({ ...message, readAt: '2026-10-01T10:16:00Z' })) };
  await screen.rerender(wrap(<ThreadScreen />));
  expect(screen.getAllByTestId('new-messages-divider')).toHaveLength(1);
  mockDetail = { ...mockDetail!, messages: [...mockDetail!.messages, { ...mockDetail!.messages[0]!, id: 'polling', body: 'Another reply', readAt: null }] };
  await screen.rerender(wrap(<ThreadScreen />));
  await waitFor(() => expect(screen.getByLabelText('New messages, 2')).toBeTruthy());
  expect(screen.getAllByTestId('new-messages-divider')).toHaveLength(1);
});

it('selects, removes and sends a design attachment with the next reply only', async () => {
  const screen = await render(wrap(<ThreadScreen />));
  await fireEvent.press(screen.getByTestId('attach-design'));
  await fireEvent.press(screen.getByTestId('attach-design-saved'));
  expect(screen.getByTestId('attached-design-chip')).toBeTruthy();
  await fireEvent.press(screen.getByText('Remove attachment'));
  expect(screen.queryByTestId('attached-design-chip')).toBeNull();
  await fireEvent.press(screen.getByTestId('attach-design'));
  await fireEvent.press(screen.getByTestId('attach-design-saved'));
  await fireEvent.changeText(screen.getByTestId('message-body'), 'With design');
  await fireEvent.press(screen.getByTestId('message-send'));
  expect(mockReply).toHaveBeenCalledWith({ body: 'With design', designId: 'saved', design: { id: 'saved', name: 'Saved room' } });
  expect(screen.queryByTestId('attached-design-chip')).toBeNull();
});

it('keeps the shared list customer-only even when stale account data has a vendor role', async () => {
  mockMe = { role: 'VENDOR_USER', vendor: { status: 'PENDING' } };
  mockInquiries = [mockDetail!.thread];
  const screen = await render(wrap(<MessagesScreen />));
  expect(screen.getByTestId('inquiry-party-thread').props.children).toBe('Vendor');
});
 it('shows customer name in vendor threads and hides design attachment controls', async () => {
  mockMe = { role: 'VENDOR_USER', vendor: { status: 'APPROVED' } };
  useSession.setState({ principal: { id: 'owner', email: 'owner@test.local', role: 'VENDOR_USER' } });
  const screen = await render(wrap(<ThreadScreen />));
  expect(screen.getByText('User')).toBeTruthy();
  expect(screen.queryByTestId('attach-design')).toBeNull();
 });

it('preserves a guest design inquiry through sign-in', async () => {
  useSession.setState({ status: 'guest' });
  mockParams = { id: 'thread', design: '0192f0a1-7c3e-7000-8000-000000000000' };
  const screen = await render(wrap(<NewInquiryScreen />));
  await fireEvent.press(screen.getByText('Sign in'));
  expect(router.push).toHaveBeenCalledWith({ pathname: '/auth/login', params: { returnTo: '/messages/new?design=0192f0a1-7c3e-7000-8000-000000000000' } });
});

it.each(['invalid', '', '../design'])('rejects invalid design deep links (%s) before a query or guest gate', async (design) => {
  mockParams = { id: 'thread', design };
  const screen = await render(wrap(<NewInquiryScreen />));
  expect(screen.getByText('Design not found.')).toBeTruthy();
  expect(screen.queryByTestId('message-body')).toBeNull();
  expect(mockOpen).not.toHaveBeenCalled();
});

it.each(['sending', 'failed'] as const)('labels the attached design in %s outbox bubbles', async (delivery) => {
  mockLocalMessages = [{ ...mockDetail!.messages[0]!, mine: true, attachedDesign: null, delivery, designId: 'saved', localDesign: { id: 'saved', name: 'My attached design' } }];
  const screen = await render(wrap(<ThreadScreen />));
  expect(screen.getByText('Attached design: My attached design')).toBeTruthy();
});
it('uses the session role for the thread header while account data loads', async () => {
  mockMe = undefined;
  const screen = await render(wrap(<ThreadScreen />));
  expect(screen.getByRole('header', { name: 'Vendor' })).toBeTruthy();
});

it.each([
  [null, 'Living room', 'Design: Living room'],
  [null, null, 'General inquiry'],
  [{ id: 'product', slug: 'chair', name: 'Chair', thumbnailUrl: null }, 'Living room', 'Chair'],
] as const)('uses the list designName for the row subject with product %j and design %s', async (product, designName, subject) => {
  mockInquiries = [{ ...mockDetail!.thread, product, designName }];
  const screen = await render(wrap(<MessagesScreen />));
  expect(screen.getByTestId('inquiry-thread').props.accessibilityLabel).toContain(subject);
  expect(screen.getByTestId('inquiry-placeholder-thread').props.style).toEqual(expect.objectContaining({ width: 52, height: 52 }));
  expect(screen.getByText(subject)).toBeTruthy();
});


it('announces a send failure, exposes live text, focuses retry and includes its visible label', async () => {
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  const focus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => {});
  const frames: FrameRequestCallback[] = [];
  const raf = jest.spyOn(global, 'requestAnimationFrame').mockImplementation((callback) => { frames.push(callback); return frames.length; });
  const handle = jest.spyOn(jest.requireActual<typeof ReactNative>('react-native'), 'findNodeHandle').mockReturnValue(42);
  const screen = await render(wrap(<ThreadScreen />));
  mockLocalMessages = [{ ...mockDetail!.messages[0]!, mine: true, body: 'Quote please', delivery: 'failed', attachedDesign: null }];
  await screen.rerender(wrap(<ThreadScreen />));
  const label = i18n.t('messages.failed');
  expect(screen.getByRole('alert').props.accessibilityLiveRegion).toBe('polite');
  expect(announce).toHaveBeenCalledWith(label);
  await act(() => { frames[frames.length - 1]!(0); });
  expect(focus).toHaveBeenCalledWith(42);
  const retry = screen.getByTestId('retry-incoming');
  expect(retry.props.accessibilityLabel).toBe(`${label}: Quote please`);
  await fireEvent.press(retry);
  expect(mockReply).toHaveBeenCalledWith({ body: 'Quote please', localId: 'incoming' });
  announce.mockRestore(); focus.mockRestore(); handle.mockRestore(); raf.mockRestore();
});

it('announces incoming count increases without announcing initial loads, own replies or background updates', async () => {
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  const screen = await render(wrap(<ThreadScreen />));
  await waitFor(() => expect(announce).toHaveBeenCalledWith('New messages, 1'));
  announce.mockClear();
  mockDetail = { ...mockDetail!, messages: [...mockDetail!.messages, { ...mockDetail!.messages[0]!, id: 'own', mine: true }] };
  await screen.rerender(wrap(<ThreadScreen />));
  expect(announce).not.toHaveBeenCalled();
  mockDetail = { ...mockDetail!, messages: [...mockDetail!.messages, { ...mockDetail!.messages[0]!, id: 'new' }] };
  await screen.rerender(wrap(<ThreadScreen />));
  expect(announce).toHaveBeenCalledWith('New message from Vendor');
  await screen.rerender(wrap(<ThreadScreen />));
  expect(announce).toHaveBeenCalledTimes(1);
  mockVisible = false;
  mockDetail = { ...mockDetail!, messages: [...mockDetail!.messages, { ...mockDetail!.messages[0]!, id: 'background' }] };
  await screen.rerender(wrap(<ThreadScreen />));
  mockVisible = true;
  await screen.rerender(wrap(<ThreadScreen />));
  expect(announce).toHaveBeenCalledTimes(1);
  announce.mockRestore();
});

it('replaces the customer composer when vendorAvailable is false', async () => {
  mockDetail = { ...mockDetail!, thread: { ...mockDetail!.thread, vendorAvailable: false } };
  const screen = await render(wrap(<ThreadScreen />));
  expect(screen.getByText('This store is not taking messages right now')).toBeTruthy();
  expect(screen.queryByTestId('message-body')).toBeNull();
});
it.each(['PENDING', 'REJECTED', 'SUSPENDED'])('replaces the %s vendor composer using fresh vendor/me status', async (status) => {
  mockMe = { role: 'VENDOR_USER', vendor: { status: 'APPROVED' } };
  useSession.setState({ principal: { id: 'owner', email: 'owner@test.local', role: 'VENDOR_USER' } });
  mockVendorMe = { status };
  const screen = await render(wrap(<ThreadScreen />));
  expect(screen.getByText('Your account is read-only; you can read conversations but not reply')).toBeTruthy();
  expect(screen.queryByTestId('message-body')).toBeNull();
});
it.each(['VENDOR_READ_ONLY', 'VENDOR_NOT_APPROVED', 'VENDOR_UNAVAILABLE'])('hides the composer and prevents failed-send retry for %s', async (code) => {
  if (code === 'VENDOR_READ_ONLY' || code === 'VENDOR_NOT_APPROVED') {
    mockMe = { role: 'VENDOR_USER', vendor: { status: 'APPROVED' } };
    useSession.setState({ principal: { id: 'owner', email: 'owner@test.local', role: 'VENDOR_USER' } });
  }
  mockReplyError = new ApiError(403, code, 'Read only');
  mockLocalMessages = [{ ...mockDetail!.messages[0]!, id: 'failed-status', mine: true, attachedDesign: null, delivery: 'failed' }];
  jest.useFakeTimers();
  const screen = await render(wrap(<ThreadScreen />));
  expect(screen.queryByTestId('message-body')).toBeNull();
  expect(screen.getByTestId('retry-failed-status').props.accessibilityState.disabled).toBe(true);
  await act(() => jest.advanceTimersByTime(11000));
  expect(mockReply).not.toHaveBeenCalled();
  await screen.unmount();
  jest.useRealTimers();
});

it.each(['VENDOR_READ_ONLY', 'VENDOR_UNAVAILABLE'])('never automatically resends a %s failure after reinstatement', async (failureCode) => {
  mockLocalMessages = [{ ...mockDetail!.messages[0]!, id: 'failed-status', mine: true, attachedDesign: null, delivery: 'failed', failureCode }];
  jest.useFakeTimers();
  const screen = await render(wrap(<ThreadScreen />));
  expect(screen.getByTestId('message-body')).toBeTruthy();
  await act(() => jest.advanceTimersByTime(11000));
  expect(mockReply).not.toHaveBeenCalled();
  if (failureCode === 'VENDOR_READ_ONLY') {
    await act(() => useSession.setState({ principal: { id: 'owner', email: 'owner@test.local', role: 'VENDOR_USER' } }));
    await screen.rerender(wrap(<ThreadScreen />));
  }
  expect(screen.getByTestId('retry-failed-status')).toBeTruthy();
  expect(screen.getByText(i18n.t('messages.retryAvailable'))).toBeTruthy();
  await screen.unmount(); jest.useRealTimers();
});

it.each(['loading', 'error'])('keeps the vendor composer when vendor/me is %s without data', async (state) => {
  useSession.setState({ principal: { id: 'owner', email: 'owner@test.local', role: 'VENDOR_USER' } });
  mockVendorMe = undefined; mockVendorMeError = state === 'error';
  mockMe = undefined;
  mockDetail!.thread.vendorAvailable = false; // A missing status must not infer customer-side unavailability.
  const screen = await render(wrap(<ThreadScreen />));
  expect(screen.getByTestId('message-body')).toBeTruthy();
  expect(screen.queryByTestId('vendor-read-only')).toBeNull();
  expect(screen.queryByTestId('store-unavailable')).toBeNull();
});
it('uses the session vendor role to exclude teammate messages from the unread divider while users/me loads', async () => {
  useSession.setState({ principal: { id: 'owner', email: 'owner@test.local', role: 'VENDOR_USER' } });
  mockMe = undefined;
  const customer = { ...mockDetail!.messages[0]!, senderId: 'user', senderName: 'User', body: 'Customer' };
  const teammate = { ...customer, id: 'teammate', senderId: 'member', senderName: 'Member', body: 'Teammate' };
  mockDetail = { ...mockDetail!, messages: [customer, teammate] };
  const screen = await render(wrap(<ThreadScreen />));
  expect(screen.getByTestId('new-messages-divider').props.accessibilityLabel).toBe('New messages, 1');
  mockRead.mockClear();
  mockDetail = { ...mockDetail, messages: [...mockDetail.messages, { ...teammate, id: 'teammate-again' }] };
  await screen.rerender(wrap(<ThreadScreen />));
  expect(mockRead).not.toHaveBeenCalled();
});

it('fills a canned reply without sending it for an approved vendor', async () => {
  useSession.setState({ principal: { id: 'owner', email: 'owner@test.local', role: 'VENDOR_USER' } });
  const screen = await render(wrap(<ThreadScreen />));
  await fireEvent.press(screen.getByTestId('quick-reply-stock'));
  expect(screen.getByTestId('message-body').props.value).toBe(i18n.t('vendorInbox.quick.stockText'));
  expect(mockReply).not.toHaveBeenCalled();
});
it.each([400, 403, 404, 409, 422])('never schedules a retry for permanent HTTP %i failure', async (status) => {
  mockLocalMessages = [{ ...mockDetail!.messages[0]!, id: 'permanent', mine: true, attachedDesign: null, delivery: 'failed', failureCode: `HTTP_${status}`, permanent: true }];
  jest.useFakeTimers();
  const screen = await render(wrap(<ThreadScreen />));
  expect(screen.queryByTestId('retry-permanent')).toBeNull();
  expect(screen.getByText('This message was rejected and cannot be resent.')).toBeTruthy();
  await act(() => jest.advanceTimersByTime(30000));
  expect(mockReply).not.toHaveBeenCalled();
  await screen.unmount(); jest.useRealTimers();
});

it.each(['NETWORK_ERROR', 'HTTP_408', 'HTTP_429', 'HTTP_503'])('retries a transient %s failure after ten seconds', async (failureCode) => {
  mockLocalMessages = [{ ...mockDetail!.messages[0]!, id: 'transient', mine: true, attachedDesign: null, delivery: 'failed', failureCode, permanent: false }];
  jest.useFakeTimers();
  const screen = await render(wrap(<ThreadScreen />));
  await act(() => jest.advanceTimersByTime(9999));
  expect(mockReply).not.toHaveBeenCalled();
  await act(() => jest.advanceTimersByTime(1));
  expect(mockReply).toHaveBeenCalledWith({ body: 'Hello', localId: 'transient' });
  await screen.unmount(); jest.useRealTimers();
});

it.each(['PENDING', 'REJECTED', 'SUSPENDED'])('hides canned replies for a %s vendor', async (status) => {
  useSession.setState({ principal: { id: 'owner', email: 'owner@test.local', role: 'VENDOR_USER' } });
  mockVendorMe = { status };
  const screen = await render(wrap(<ThreadScreen />));
  expect(screen.queryAllByTestId(/^quick-reply-/)).toHaveLength(0);
});
it('hides canned replies in a closed approved-vendor thread', async () => {
  useSession.setState({ principal: { id: 'owner', email: 'owner@test.local', role: 'VENDOR_USER' } });
  mockDetail!.thread.status = 'CLOSED';
  const screen = await render(wrap(<ThreadScreen />));
  expect(screen.queryAllByTestId(/^quick-reply-/)).toHaveLength(0);
});
it.each(['THREAD_CLOSED', 'THREAD_RESTRICTED', 'VENDOR_UNAVAILABLE', 'VENDOR_READ_ONLY', 'VENDOR_NOT_APPROVED'])('keeps %s failures permanent by code alone, supports selection/discard, and restores manual retry after recovery', async (failureCode) => {
  if (failureCode === 'THREAD_CLOSED') mockDetail!.thread.status = 'CLOSED';
  if (failureCode === 'THREAD_RESTRICTED') mockDetail!.thread.restricted = true;
  if (failureCode === 'VENDOR_UNAVAILABLE') mockDetail!.thread.vendorAvailable = false;
  if (failureCode.startsWith('VENDOR_') && failureCode !== 'VENDOR_UNAVAILABLE') {
    useSession.setState({ principal: { id: 'owner', email: 'owner@test.local', role: 'VENDOR_USER' } });
    mockVendorMe = { status: 'SUSPENDED' };
  }
  mockLocalMessages = [{ ...mockDetail!.messages[0]!, id: 'permanent-code', mine: true, body: 'Copy this reply', attachedDesign: null, delivery: 'failed', failureCode }];
  jest.useFakeTimers();
  const screen = await render(wrap(<ThreadScreen />));
  expect(screen.queryByTestId('retry-permanent-code')).toBeNull();
  expect(screen.getByTestId('message-text-permanent-code').props.selectable).toBe(true);
  expect(screen.queryByTestId('copy-permanent-code')).toBeNull();
  await fireEvent.press(screen.getByTestId('discard-permanent-code'));
  expect(mockDiscard).toHaveBeenCalledWith('permanent-code');
  mockDetail = { ...mockDetail!, thread: { ...mockDetail!.thread, status: 'OPEN', restricted: false, vendorAvailable: true } };
  mockVendorMe = { status: 'APPROVED' };
  await screen.rerender(wrap(<ThreadScreen />));
  expect(screen.getByTestId('retry-permanent-code')).toBeTruthy();
  await act(() => jest.advanceTimersByTime(11000));
  expect(mockReply).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId('retry-permanent-code'));
  expect(mockReply).toHaveBeenCalledWith({ body: 'Copy this reply', localId: 'permanent-code' });
  await screen.unmount(); jest.useRealTimers();
});

it('shows the customer list refresh control only for manual refresh, never polling', async () => {
  mockInquiries = [mockDetail!.thread]; mockListFetching = true;
  let settle!: () => void;
  mockListRefetch.mockReturnValue(new Promise<void>((resolve) => { settle = resolve; }));
  const screen = await render(wrap(<MessagesScreen />));
  expect(screen.getByTestId('customer-inquiry-list').props.refreshing).toBe(false);
  await fireEvent(screen.getByTestId('customer-inquiry-list'), 'refresh');
  expect(screen.getByTestId('customer-inquiry-list').props.refreshing).toBe(true);
  await act(() => settle());
  expect(screen.getByTestId('customer-inquiry-list').props.refreshing).toBe(false);
});
it('TF-11: a blocked thread shows the notice instead of the composer, with the report/block button in the header', async () => {
  mockDetail = { ...mockDetail!, thread: { ...mockDetail!.thread, blockedByUser: true } };
  const screen = await render(wrap(<ThreadScreen />));
  expect(screen.getByTestId('thread-blocked')).toBeTruthy();
  expect(screen.getByText(i18n.t('messages.block.notice'))).toBeTruthy();
  expect(screen.queryByTestId('message-body')).toBeNull();
  expect(screen.getByTestId('thread-safety')).toBeTruthy();
  useSession.setState({ status: 'authenticated', principal: { id: 'staff', email: 'staff@test.local', role: 'VENDOR_USER' } });
  await screen.rerender(wrap(<ThreadScreen />));
  expect(screen.getByText(i18n.t('messages.block.vendorNotice'))).toBeTruthy();
  expect(screen.queryByTestId('message-body')).toBeNull();
});
