import { act, cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ActionSheetIOS, StyleSheet } from 'react-native';
import type { ReactNode } from 'react';
import { router } from 'expo-router';
import RoomsScreen from '../app/(tabs)/rooms';
import { client, useMe } from '../api/client';
import { queryClient } from '../api/queryClient';
import { useSession } from '../auth/session';
import * as roomsApi from '../rooms/rooms.api';
import * as summaryStorage from '../capture/summaryStorage';
import { deleteRoom, useRoom } from '../rooms/rooms.api';
import { readCaptureSummaries, upsertCaptureSummary } from '../capture/summaryStorage';
import i18n from '../i18n';
jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
jest.mock('../capture/HomeRoomOpenings', () => ({ HomeRoomOpenings: () => null }));
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
jest.mock('../api/serverCapabilities', () => ({ ...jest.requireActual('../api/serverCapabilities'), useServerCapability: () => false })); // P3-8a R3-8: the Rooms tab reads `/health` for the buildings row; no real request here
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), DELETE: jest.fn() }, useMe: jest.fn() }));
jest.mock('expo-router', () => ({ router: { push: jest.fn() }, Redirect: () => null, useFocusEffect: jest.fn((callback: () => void) => jest.requireActual('react').useEffect(callback, [callback])) }));
function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}><SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>{children}</SafeAreaProvider></QueryClientProvider>;
}
const room = { id: 'room', name: 'Captured', source: 'CAPTURE', updatedAt: '2026-10-10' };
const summary = (roomId: string) => ({ roomId, savedAt: 1, hints: [], warnings: [], objects: [] });
const ok = (data: unknown) => ({ data, response: { ok: true, status: 200 } });
beforeEach(async () => {
  await AsyncStorage.clear(); queryClient.clear(); jest.clearAllMocks();
  jest.spyOn(ActionSheetIOS, 'showActionSheetWithOptions').mockImplementation(() => {});
  queryClient.setDefaultOptions({ queries: { retry: false } });
  await i18n.changeLanguage('en');
  useSession.setState({ status: 'authenticated', principal: { id: 'customer', role: 'END_USER', email: 'test@example.com' } });
  (useMe as jest.Mock).mockReturnValue({ data: { role: 'END_USER', onboardingSeenMobile: true, entitlements: {} } });
  (client.GET as jest.Mock).mockImplementation(async (path: string) => ok(path === '/api/v1/rooms' ? [room] : path === '/api/v1/designs' ? [] : room));
  (client.DELETE as jest.Mock).mockResolvedValue(ok(undefined));
});
afterEach(async () => { await cleanup(); queryClient.clear(); jest.restoreAllMocks(); });
it('fetches the single room by id and respects disabled guest queries', async () => {
  const hook = await renderHook(() => useRoom('room'), { wrapper });
  await waitFor(() => expect(hook.result.current.data).toEqual(room));
  expect(client.GET).toHaveBeenCalledWith('/api/v1/rooms/{id}', { params: { path: { id: 'room' } } });
  await hook.unmount();
  (client.GET as jest.Mock).mockClear();
  await renderHook(() => useRoom('guest-room', false), { wrapper });
  expect(client.GET).not.toHaveBeenCalled();
});
it('prunes orphans when My Rooms loads and exposes the capture summary action', async () => {
  await upsertCaptureSummary('customer', summary('room'));
  await upsertCaptureSummary('customer', summary('orphan'));
  const screen = await render(<RoomsScreen />, { wrapper });
  await waitFor(() => expect(screen.getByTestId('room-row-room')).toBeTruthy());
  await waitFor(async () => expect(await readCaptureSummaries('customer')).toEqual([summary('room')]));
  await fireEvent.press(screen.getByRole('button', { name: 'Actions for Captured' }));
  const [options, select] = jest.mocked(ActionSheetIOS.showActionSheetWithOptions).mock.calls.at(-1)!;
  expect(options.options).toContain('Scan summary');
  await act(() => select(options.options.indexOf('Scan summary')));
  expect(router.push).toHaveBeenCalledWith({ pathname: '/rooms/[id]/scan-summary', params: { id: 'room' } });
});
it('does not expose the summary action for manually configured rooms', async () => {
  (client.GET as jest.Mock).mockImplementation(async (path: string) => ok(path === '/api/v1/rooms' ? [{ ...room, source: 'MANUAL' }] : []));
  const screen = await render(<RoomsScreen />, { wrapper });
  await waitFor(() => expect(screen.getByTestId('room-row-room')).toBeTruthy());
  await fireEvent.press(screen.getByRole('button', { name: 'Actions for Captured' }));
  expect(jest.mocked(ActionSheetIOS.showActionSheetWithOptions).mock.calls.at(-1)?.[0].options).not.toContain('Scan summary');
});
it('successful room deletion removes its local summary; failed deletion retains it', async () => {
  await upsertCaptureSummary('customer', summary('room'));
  (client.DELETE as jest.Mock).mockRejectedValueOnce(new Error('offline'));
  await expect(deleteRoom('room')).rejects.toThrow('offline');
  expect(await readCaptureSummaries('customer')).toHaveLength(1);
  await act(async () => { await deleteRoom('room'); });
  expect(await readCaptureSummaries('customer')).toEqual([]);
});


it.each(['isFetching', 'isError'] as const)('does not prune stale room data while %s, then passes the successful fetch timestamp', async (guard) => {
  const result = { data: [room], dataUpdatedAt: 123_456, isPending: false, isFetching: false, isError: false, [guard]: true };
  const rooms = jest.spyOn(roomsApi, 'useRooms').mockReturnValue(result as unknown as ReturnType<typeof roomsApi.useRooms>);
  const prune = jest.spyOn(summaryStorage, 'pruneCaptureSummaries').mockResolvedValue(undefined);
  const screen = await render(<RoomsScreen />, { wrapper });
  expect(prune).not.toHaveBeenCalled();
  rooms.mockReturnValue({ ...result, [guard]: false } as unknown as ReturnType<typeof roomsApi.useRooms>);
  await screen.rerender(<RoomsScreen />);
  await waitFor(() => expect(prune).toHaveBeenCalledWith('customer', ['room'], 123_456));
});


it.each(['en', 'tr'])('the separate 44pt check badge opens summary while the row opens its latest design (%s)', async (locale) => {
  await i18n.changeLanguage(locale);
  (client.GET as jest.Mock).mockImplementation(async (path: string) => ok(path === '/api/v1/rooms'
    ? [{ ...room, captureStatus: 'NEEDS_USER' }]
    : path === '/api/v1/designs' ? [{ id: 'design', roomId: 'room', name: 'Saved', updatedAt: '2026-10-18' }] : room));
  const screen = await render(<RoomsScreen />, { wrapper });
  await waitFor(() => expect(screen.getByTestId('room-check-badge-room')).toBeTruthy());
  const badge = screen.getByTestId('room-check-badge-room');
  expect(StyleSheet.flatten(badge.props.style).minHeight).toBe(44);
  expect(badge.props.accessibilityLabel).toBe(i18n.t('roomCheck.badgeNamed', { name: 'Captured' }));
  await fireEvent.press(badge);
  expect(router.push).toHaveBeenLastCalledWith({ pathname: '/rooms/[id]/scan-summary', params: { id: 'room' } });
  await fireEvent.press(screen.getByRole('button', { name: `${i18n.t('rooms.openNamed', { name: 'Captured' })} · ${i18n.t('roomCheck.badge')}` }));
  await waitFor(() => expect(router.push).toHaveBeenLastCalledWith({ pathname: '/editor/[designId]', params: { designId: 'design' } }));
});

it.each([
  ['CAPTURE', 'VALIDATED'], ['CAPTURE', 'PENDING'], ['CAPTURE', null], ['CONFIGURATOR_RECT', 'NEEDS_USER'],
])('has no check badge for %s / %s', async (source, captureStatus) => {
  (client.GET as jest.Mock).mockImplementation(async (path: string) => ok(path === '/api/v1/rooms' ? [{ ...room, source, captureStatus }] : []));
  const screen = await render(<RoomsScreen />, { wrapper });
  await waitFor(() => expect(screen.getByTestId('room-row-room')).toBeTruthy());
  expect(screen.queryByTestId('room-check-badge-room')).toBeNull();
});
