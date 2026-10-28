import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type * as React from 'react';
import { ApiError } from '@keyif/api-client';
import { colors } from '../theme';
import { router } from 'expo-router';
import { DesignInquiry } from '../messaging/DesignInquiry';
import { toast } from '../ui/Toast';
import i18n from '../i18n';

const mockOpen = jest.fn();
const vendors: { vendorId: string; companyName: string; itemCount: number; subtotal: number; acceptsInquiries?: boolean }[] = [
  { vendorId: 'a', companyName: 'Store A', itemCount: 1, subtotal: 100 },
  { vendorId: 'b', companyName: 'Store B', itemCount: 2, subtotal: 200 },
];
let mockVendors = vendors;
jest.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: { id: 'design', name: 'My design', roomId: 'room', cost: { total: 300, currency: 'TRY', vendors: mockVendors } } }) }));
let mockBlur: (() => void) | undefined;
jest.mock('expo-router', () => ({
  router: { replace: jest.fn(), back: jest.fn() },
  useFocusEffect: (callback: () => (() => void)) => jest.requireActual<typeof React>('react').useEffect(() => {
    mockBlur = callback();
    return mockBlur;
  }, [callback]),
}));
jest.mock('../api/client', () => ({ client: {} }));
jest.mock('../rooms/rooms.api', () => ({ useRooms: () => ({ data: [{ id: 'room', name: 'Living room' }] }) }));
jest.mock('../messaging/messaging.api', () => ({ useOpenThread: () => ({ mutateAsync: mockOpen }) }));
jest.mock('../ui/Toast', () => ({ toast: { show: jest.fn() } }));
const screen = () => <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}><DesignInquiry id="design" /></SafeAreaProvider>;
beforeEach(async () => { jest.clearAllMocks(); mockVendors = vendors; mockOpen.mockReset(); await i18n.changeLanguage('en'); });
it('preselects vendors, shows room and totals, and sends only the remaining selection', async () => {
  mockOpen.mockResolvedValue({ thread: { id: 'thread-b' } });
  const view = await render(screen());
  expect(view.getByText('Living room')).toBeTruthy();
  expect(view.getByTestId('select-vendor-a').props.accessibilityState.checked).toBe(true);
  expect(view.getByTestId('message-body').props.value).toContain('My design');
  await fireEvent.press(view.getByTestId('select-vendor-a'));
  await fireEvent.press(view.getByTestId('message-send'));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith({ pathname: '/messages/[id]', params: { id: 'thread-b' } }));
  expect(mockOpen).toHaveBeenCalledTimes(1);
  expect(mockOpen).toHaveBeenCalledWith(expect.objectContaining({ vendorId: 'b', designId: 'design' }));
});
it('disables sending with no selected vendors', async () => {
  const view = await render(screen());
  await fireEvent.press(view.getByTestId('select-vendor-a'));
  await fireEvent.press(view.getByTestId('select-vendor-b'));
  expect(view.getByTestId('message-send').props.accessibilityState.disabled).toBe(true);
});
it('lists failed vendors and retries them, then returns to Messages with a count toast', async () => {
  mockOpen.mockResolvedValueOnce({ thread: { id: 'one' } }).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ thread: { id: 'two' } });
  const view = await render(screen());
  await fireEvent.changeText(view.getByTestId('message-body'), 'Quote please');
  await fireEvent.press(view.getByTestId('message-send'));
  await waitFor(() => expect(view.getByText('Could not send to Store B. Retry below.')).toBeTruthy());
  expect(view.getByText('Sent to Store A')).toBeTruthy();
  expect(view.getByRole('alert').props.style.color).toBe(colors.danger);
  expect(router.replace).not.toHaveBeenCalled();
  await fireEvent.press(view.getByText('Retry failed vendors'));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/messages'));
  expect(mockOpen.mock.calls.map(([input]) => input.vendorId)).toEqual(['a', 'b', 'b']);
  expect(toast.show).toHaveBeenCalledWith('Sent to 2 vendors');
});
it('skips vendors that do not accept messages up front, says so, and sends only to the others (F15)', async () => {
  mockVendors = [{ ...vendors[0]!, acceptsInquiries: false }, vendors[1]!];
  mockOpen.mockResolvedValue({ thread: { id: 'thread-b' } });
  const view = await render(screen());
  expect(view.getByTestId('select-vendor-a').props.accessibilityState.checked).toBe(false);
  expect(view.getByTestId('select-vendor-a').props.accessibilityState.disabled).toBe(true);
  expect(view.getByTestId('select-vendor-b').props.accessibilityState.checked).toBe(true);
  expect(view.getByTestId('vendor-skipped-a')).toBeTruthy();
  expect(view.getByTestId('vendors-skipped').props.children).toBe(i18n.t('messages.vendorsSkipped', { names: 'Store A' }));
  await fireEvent.press(view.getByTestId('message-send'));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith({ pathname: '/messages/[id]', params: { id: 'thread-b' } }));
  expect(mockOpen.mock.calls.map(([input]) => input.vendorId)).toEqual(['b']);
  expect(toast.show).toHaveBeenCalledWith(i18n.t('messages.vendorsSkipped', { names: 'Store A' }));
});
it('treats a mid-loop 409 INQUIRY_DISABLED as skipped, continues, and does not offer a retry for it (F15)', async () => {
  mockOpen.mockResolvedValueOnce({ thread: { id: 'thread-a' } }).mockRejectedValueOnce(new ApiError(409, 'INQUIRY_DISABLED', 'off'));
  const view = await render(screen());
  await fireEvent.press(view.getByTestId('message-send'));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith({ pathname: '/messages/[id]', params: { id: 'thread-a' } }));
  expect(mockOpen.mock.calls.map(([input]) => input.vendorId)).toEqual(['a', 'b']);
  expect(toast.show).toHaveBeenCalledWith(i18n.t('messages.vendorsSkipped', { names: 'Store B' }));
});
it('explains designs with no vendor products', async () => {
  mockVendors = [];
  const view = await render(screen());
  expect(view.getByText('This design has no vendor products. Add products to ask their vendors.')).toBeTruthy();
  expect(view.queryByTestId('message-send')).toBeNull();
});

it.each([1, 2])('does not navigate, toast or send further vendors after unmount (%i selected)', async (count) => {
  mockVendors = vendors.slice(0, count);
  let resolve!: (value: unknown) => void;
  mockOpen.mockReturnValue(new Promise((done) => { resolve = done; }));
  const view = await render(screen());
  await fireEvent.press(view.getByTestId('message-send'));
  await view.unmount();
  await act(async () => { resolve({ thread: { id: 'first' } }); });
  expect(mockOpen).toHaveBeenCalledTimes(1);
  expect(router.replace).not.toHaveBeenCalled();
  expect(toast.show).not.toHaveBeenCalled();
});
it('stops the vendor loop when the screen loses focus', async () => {
  let resolve!: (value: unknown) => void;
  mockOpen.mockReturnValue(new Promise((done) => { resolve = done; }));
  const view = await render(screen());
  await fireEvent.press(view.getByTestId('message-send'));
  await act(() => { mockBlur?.(); });
  await act(async () => { resolve({ thread: { id: 'first' } }); });
  expect(mockOpen).toHaveBeenCalledTimes(1);
  expect(router.replace).not.toHaveBeenCalled();
  expect(toast.show).not.toHaveBeenCalled();
});
it.each([1, 2])('Done opens the successful destination despite failures (%i successes)', async (count) => {
  mockVendors = [...vendors, { vendorId: 'c', companyName: 'Store C', itemCount: 1, subtotal: 50 }];
  mockOpen.mockImplementation(({ vendorId }) => vendorId === 'a' || (count === 2 && vendorId === 'b')
    ? Promise.resolve({ thread: { id: `thread-${vendorId}` } }) : Promise.reject(new Error('offline')));
  const view = await render(screen());
  await fireEvent.press(view.getByTestId('message-send'));
  await waitFor(() => expect(view.getByText('Could not send to Store C. Retry below.')).toBeTruthy());
  await fireEvent.press(view.getByTestId('select-vendor-c'));
  expect(view.getByTestId('select-vendor-c').props.accessibilityState.checked).toBe(false);
  await fireEvent.press(view.getByTestId('inquiry-done'));
  expect(router.replace).toHaveBeenCalledWith(count === 1 ? { pathname: '/messages/[id]', params: { id: 'thread-a' } } : '/messages');
  if (count === 2) expect(toast.show).toHaveBeenCalledWith('Sent to 2 vendors');
});
it.each([400, 403, 404])('labels permanent HTTP %i failures and offers no retry', async (status) => {
  mockOpen.mockResolvedValueOnce({ thread: { id: 'first' } }).mockRejectedValueOnce(new ApiError(status, 'NOT_FOUND', 'Unavailable'));
  const view = await render(screen());
  await fireEvent.press(view.getByTestId('message-send'));
  await waitFor(() => expect(view.getByText(/Cannot send to Store B/)).toBeTruthy());
  expect(view.queryByText('Retry failed vendors')).toBeNull();
  expect(view.getByTestId('inquiry-done')).toBeTruthy();
});

it('counts only successful vendors in retry progress', async () => {
  let resolve!: (value: unknown) => void;
  mockOpen.mockResolvedValueOnce({ thread: { id: 'first' } }).mockRejectedValueOnce(new Error('offline'))
    .mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  const view = await render(screen());
  await fireEvent.press(view.getByTestId('message-send'));
  await waitFor(() => expect(view.getByText('Retry failed vendors')).toBeTruthy());
  await fireEvent.press(view.getByText('Retry failed vendors'));
  expect(view.getByText(/Sent to 1 of 2 vendors/)).toBeTruthy();
  await act(async () => { resolve({ thread: { id: 'second' } }); });
});


it('keeps one progress live region mounted while its text changes between vendors', async () => {
  const pending: ((value: unknown) => void)[] = [];
  mockOpen.mockImplementation(() => new Promise((resolve) => pending.push(resolve)));
  const view = await render(screen());
  const region = view.getByTestId('inquiry-progress');
  expect(region.props.accessibilityLiveRegion).toBe('polite');
  await fireEvent.press(view.getByTestId('message-send'));
  expect(view.getByTestId('inquiry-progress')).toBe(region);
  expect(view.getByText(/Sending to Store A/)).toBeTruthy();
  await act(async () => { pending[0]!({ thread: { id: 'a' } }); });
  expect(view.getByTestId('inquiry-progress')).toBe(region);
  expect(view.getByText(/Sending to Store B/)).toBeTruthy();
  expect(view.getAllByTestId('inquiry-progress')).toHaveLength(1);
  await act(async () => { pending[1]!({ thread: { id: 'b' } }); });
});
