import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ReactNode } from 'react';
import { router } from 'expo-router';
import RoomsScreen from '../app/(tabs)/rooms';
import { client, useMe } from '../api/client';
import { queryClient } from '../api/queryClient';
import { useSession } from '../auth/session';
import { BuildingsEntry } from '../buildings/BuildingsEntry';
import i18n from '../i18n';

/** P3-8a Rev 3 R3-8 (Q2): the "Binalarım" row at the top of the Rooms tab, only for a user who has a building. */
let mockCapable = true;
jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
jest.mock('../capture/HomeRoomOpenings', () => ({ HomeRoomOpenings: () => null }));
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
jest.mock('../api/serverCapabilities', () => ({ ...jest.requireActual('../api/serverCapabilities'), useServerCapability: jest.fn((key: string) => mockCapable && key === 'building-massing@1') }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), DELETE: jest.fn() }, useMe: jest.fn() }));
jest.mock('expo-router', () => ({ router: { push: jest.fn() }, Redirect: () => null, useFocusEffect: jest.fn((callback: () => void) => jest.requireActual('react').useEffect(callback, [callback])) }));
function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}><SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>{children}</SafeAreaProvider></QueryClientProvider>;
}
const ok = (data: unknown) => ({ data, response: { ok: true, status: 200 } });
const summary = (id: string, name = `Bina ${id}`) => ({ id, name, blockName: null, kind: 'RESIDENTIAL', northAngle: null, levelCount: 3, unitCount: 7, createdAt: 'x', updatedAt: 'x' });
let buildings: unknown = [];
/** testIDs and accessibility labels in tree order (the rendered tree itself has circular context props). */
function marks(node: unknown): string[] {
  const list = Array.isArray(node) ? node : [node];
  return list.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const { props, children } = item as { props?: { testID?: string; accessibilityLabel?: string }; children?: unknown };
    return [props?.testID, props?.accessibilityLabel, ...marks(children)].filter((x): x is string => typeof x === 'string');
  });
}
const buildingCalls = () => (client.GET as jest.Mock).mock.calls.filter(([path]) => path === '/api/v1/buildings');
beforeEach(async () => {
  await AsyncStorage.clear(); queryClient.clear(); jest.clearAllMocks(); mockCapable = true; buildings = [];
  queryClient.setDefaultOptions({ queries: { retry: false } });
  await i18n.changeLanguage('en');
  useSession.setState({ status: 'authenticated', principal: { id: 'customer', role: 'END_USER', email: 'test@example.com' } });
  (useMe as jest.Mock).mockReturnValue({ data: { role: 'END_USER', onboardingSeenMobile: true, entitlements: { buildingQuota: 0 } } });
  (client.GET as jest.Mock).mockImplementation(async (path: string) => {
    if (path === '/api/v1/buildings') { if (buildings instanceof Error) throw buildings; return ok(buildings); }
    return ok(path === '/api/v1/rooms' || path === '/api/v1/designs' || path === '/api/v1/homes' ? [] : {});
  });
});
afterEach(async () => { await cleanup(); queryClient.clear(); jest.restoreAllMocks(); });

describe('BuildingsEntry', () => {
  it('is hidden for a user with no building (one request, no row)', async () => {
    const screen = await render(<BuildingsEntry enabled />, { wrapper });
    await waitFor(() => expect(buildingCalls()).toHaveLength(1));
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId('buildings-entry')).toBeNull();
    expect(screen.queryByText('My buildings')).toBeNull();
  });
  it('is shown with one building, with its count, and opens the list', async () => {
    buildings = [summary('b1')];
    const screen = await render(<BuildingsEntry enabled />, { wrapper });
    await waitFor(() => expect(screen.getByTestId('buildings-entry')).toBeTruthy());
    expect(screen.getByText('My buildings')).toBeTruthy();
    expect(screen.getByText('1 building')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'My buildings, 1 building' })).toBeTruthy();
    await fireEvent.press(screen.getByTestId('buildings-entry'));
    expect(router.push).toHaveBeenCalledWith('/buildings');
  });
  it('counts several buildings (plural) in the Turkish copy as well', async () => {
    buildings = [summary('b1'), summary('b2')];
    const screen = await render(<BuildingsEntry enabled />, { wrapper });
    await waitFor(() => expect(screen.getByText('2 buildings')).toBeTruthy());
    await act(async () => { await i18n.changeLanguage('tr'); });
    expect(screen.getByText('Binalarım')).toBeTruthy();
    expect(screen.getByText('2 bina')).toBeTruthy();
  });
  it('without the server capability nothing is requested and nothing is shown, even when buildings would exist', async () => {
    mockCapable = false;
    buildings = [summary('b1')];
    const screen = await render(<BuildingsEntry enabled />, { wrapper });
    await act(async () => { await Promise.resolve(); });
    expect(buildingCalls()).toHaveLength(0);
    expect(screen.queryByTestId('buildings-entry')).toBeNull();
  });
  it('signed out (enabled=false) asks nothing', async () => {
    buildings = [summary('b1')];
    const screen = await render(<BuildingsEntry enabled={false} />, { wrapper });
    await act(async () => { await Promise.resolve(); });
    expect(buildingCalls()).toHaveLength(0);
    expect(screen.queryByTestId('buildings-entry')).toBeNull();
  });
  it('a failing read leaves no row and is NOT retried or repeated by re-renders (no request storm)', async () => {
    queryClient.setDefaultOptions({ queries: { retry: 3, retryDelay: 1 } }); // the hook itself must opt out of retries
    buildings = new Error('offline');
    const screen = await render(<BuildingsEntry enabled />, { wrapper });
    await waitFor(() => expect(buildingCalls()).toHaveLength(1));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    for (let i = 0; i < 3; i += 1) await screen.rerender(<BuildingsEntry enabled />);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(buildingCalls()).toHaveLength(1);
    expect(screen.queryByTestId('buildings-entry')).toBeNull();
  });
  it('a response that is not a list shows no row', async () => {
    buildings = { error: 'old api' };
    const screen = await render(<BuildingsEntry enabled />, { wrapper });
    await waitFor(() => expect(buildingCalls()).toHaveLength(1));
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId('buildings-entry')).toBeNull();
  });
  it('is fetched once per minute at most: a second mount inside the minute reads the cache; the list is cut down (no deed, bbNo or schedule)', async () => {
    buildings = [summary('b1')];
    const setItem = jest.spyOn(AsyncStorage, 'setItem');
    const first = await render(<BuildingsEntry enabled />, { wrapper });
    await waitFor(() => expect(first.getByTestId('buildings-entry')).toBeTruthy());
    await first.unmount();
    const second = await render(<BuildingsEntry enabled />, { wrapper });
    await waitFor(() => expect(second.getByTestId('buildings-entry')).toBeTruthy());
    expect(buildingCalls()).toHaveLength(1);
    expect(JSON.stringify(queryClient.getQueryData(['buildings', 'list']))).not.toMatch(/northAngle|createdAt|updatedAt|kind/);
    expect(setItem).not.toHaveBeenCalled(); // memory only: nothing about buildings is persisted
  });
});

describe('Rooms tab', () => {
  it('shows the row above "New room" for a user with a building, even on the free plan (buildingQuota 0), and requests the list once', async () => {
    buildings = [summary('b1')];
    const screen = await render(<RoomsScreen />, { wrapper });
    await waitFor(() => expect(screen.getByTestId('buildings-entry')).toBeTruthy());
    await waitFor(() => expect(screen.getByLabelText('New room')).toBeTruthy());
    expect(buildingCalls()).toHaveLength(1);
    expect(router.push).not.toHaveBeenCalledWith(expect.objectContaining({ pathname: '/plans' }));
    // order: the row is before the new-room card in the tree
    const order = marks(screen.toJSON());
    expect(order.indexOf('buildings-entry')).toBeGreaterThan(-1);
    expect(order.indexOf('buildings-entry')).toBeLessThan(order.indexOf('New room'));
  });
  it('shows no row and makes one request when the user has no building', async () => {
    const screen = await render(<RoomsScreen />, { wrapper });
    await waitFor(() => expect(screen.getByLabelText('New room')).toBeTruthy());
    expect(screen.queryByTestId('buildings-entry')).toBeNull();
    expect(buildingCalls()).toHaveLength(1);
  });
  it('without the capability the tab never asks for buildings', async () => {
    mockCapable = false;
    buildings = [summary('b1')];
    const screen = await render(<RoomsScreen />, { wrapper });
    await waitFor(() => expect(screen.getByLabelText('New room')).toBeTruthy());
    expect(screen.queryByTestId('buildings-entry')).toBeNull();
    expect(buildingCalls()).toHaveLength(0);
  });
});
