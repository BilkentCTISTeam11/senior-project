import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ActionSheetIOS } from 'react-native';
import type { ReactNode } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import RoomsScreen from '../app/(tabs)/rooms';
import { SavedRoomOpenings } from '../capture/SavedRoomOpenings';
import HomeScreen from '../app/homes/[id]';
import { refreshRooms } from '../rooms/rooms.api';
import { client, useMe } from '../api/client';
import { queryClient } from '../api/queryClient';
import { useSession } from '../auth/session';
import { HomeRoomOpenings } from '../capture/HomeRoomOpenings';
import { doorLinkCount, groupRoomsByHome, levelsWithSpaces, polygonArea } from '../capture/savedHomes';
import { toast } from '../ui';
import i18n from '../i18n';

jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
jest.mock('../api/serverCapabilities', () => ({ ...jest.requireActual('../api/serverCapabilities'), useServerCapability: () => false })); // P3-8a R3-8: the Rooms tab reads `/health` for the buildings row; no real request here
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), PATCH: jest.fn(), DELETE: jest.fn() }, useMe: jest.fn() }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() }, Redirect: () => null, useLocalSearchParams: jest.fn(),
  useNavigation: jest.fn(() => ({ addListener: jest.fn(() => jest.fn()), dispatch: jest.fn() })),
  useFocusEffect: jest.fn((callback: () => void) => jest.requireActual('react').useEffect(callback, [callback])),
}));
jest.mock('../capture/HomeRoomOpenings', () => ({ HomeRoomOpenings: jest.fn(() => null) }));
jest.mock('../rooms/openRoom', () => ({ openRoom: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../ui/Toast', () => ({ ...jest.requireActual('../ui/Toast'), toast: { show: jest.fn() } }));

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}><SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>{children}</SafeAreaProvider></QueryClientProvider>;
}
const ok = (data: unknown) => ({ data, response: { ok: true, status: 200 } });
const roomOf = (id: string, name: string, homeId: string | null, spaceId: string | null, source = 'CAPTURE') => ({ id, name, homeId, spaceId, source, updatedAt: '2026-10-10' });
const rooms = [
  roomOf('r-b', 'Bedroom', 'h1', 's-b'), roomOf('r-a', 'Atelier', 'h1', 's-a'), roomOf('r-solo', 'Solo', 'h2', 's-solo'),
  roomOf('r-manual', 'Manual', null, null, 'CONFIGURATOR_RECT'),
];
const summaries = [
  { id: 'h1', name: 'My flat', levelCount: 2, spaceCount: 2, primaryRoomId: 'r-a', updatedAt: '2026-11-08T10:00:00Z' },
  { id: 'h2', name: 'Solo home', levelCount: 1, spaceCount: 1, primaryRoomId: 'r-solo', updatedAt: '2026-11-09T10:00:00Z' },
];
const square = [[0, 0], [4, 0], [4, 3], [0, 3]];
const home = {
  id: 'h1', name: 'My flat', customName: null, createdAt: '2026-11-08T10:00:00Z', updatedAt: '2026-11-08T10:00:00Z',
  levels: [{ id: 'l2', name: 'Upstairs', elevation: 3, sortOrder: 1 }, { id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }],
  spaces: [
    { id: 's-a', placed: true, levelId: 'l1', kind: 'ROOM', roomType: 'LIVING', elevation: 0, rotationY: 0, x: 0, z: 0, room: { id: 'r-a', name: 'Atelier', invalid: false, ceilingHeight: 2.6, floorPolygon: square, openings: [], structures: [], structureOpenings: [] } },
    { id: 's-b', placed: false, levelId: 'l2', kind: 'ROOM', roomType: null, elevation: 0, rotationY: 0, x: 0, z: 0, room: { id: 'r-b', name: 'Bedroom', invalid: true, ceilingHeight: 2.6, floorPolygon: [], openings: [], structures: [], structureOpenings: [] } },
  ],
  connections: [
    { id: 'c1', kind: 'DOOR', openingAId: 'oa', openingBId: 'ob', params: null, source: 'CAPTURE', spaceAId: 's-a', spaceBId: 's-b', stale: false },
    { id: 'c2', kind: 'DOOR', openingAId: null, openingBId: null, params: null, source: 'CAPTURE', spaceAId: 's-a', spaceBId: null, stale: true },
  ],
};
function mockGet(options: { homes?: unknown; rooms?: unknown } = {}) {
  (client.GET as jest.Mock).mockImplementation(async (path: string) => {
    if (path === '/api/v1/rooms') return ok(options.rooms ?? rooms);
    if (path === '/api/v1/designs') return ok([]);
    if (path === '/api/v1/homes') { if (options.homes === 'fail') throw new Error('offline'); return ok(options.homes ?? summaries); }
    if (path === '/api/v1/homes/{id}') return ok(home);
    return ok([]);
  });
}
beforeEach(async () => {
  await AsyncStorage.clear(); queryClient.clear(); jest.clearAllMocks();
  jest.spyOn(ActionSheetIOS, 'showActionSheetWithOptions').mockImplementation(() => {});
  queryClient.setDefaultOptions({ queries: { retry: false } });
  await i18n.changeLanguage('en');
  useSession.setState({ status: 'authenticated', principal: { id: 'customer', role: 'END_USER', email: 't@example.com' } });
  (useMe as jest.Mock).mockReturnValue({ data: { role: 'END_USER', onboardingSeenMobile: true, entitlements: {} } });
  (client.PATCH as jest.Mock).mockResolvedValue(ok({}));
  (useLocalSearchParams as jest.Mock).mockReturnValue({ id: 'h1' });
  mockGet();
});
afterEach(async () => { await cleanup(); queryClient.clear(); jest.restoreAllMocks(); });

async function chooseAction(label: string) {
  const [options, select] = jest.mocked(ActionSheetIOS.showActionSheetWithOptions).mock.calls.at(-1)!;
  expect(options.options).toContain(label);
  await act(() => select(options.options.indexOf(label)));
}

describe('grouping helpers', () => {
  it('makes a multi-space home a section and keeps one-space homes in the plain list', () => {
    const groups = groupRoomsByHome(rooms as never, summaries as never);
    expect(groups.sections.map((s) => [s.home.id, s.rooms.map((r) => r.name)])).toEqual([['h1', ['Atelier', 'Bedroom']]]);
    expect(groups.plain.map((r) => r.id)).toEqual(['r-solo', 'r-manual']);
  });
  it('is all plain without a homes list, and orders sections by latest update', () => {
    expect(groupRoomsByHome(rooms as never, undefined)).toEqual({ sections: [], plain: rooms });
    const two = [...summaries, { ...summaries[0]!, id: 'h3', updatedAt: '2026-11-09T12:00:00Z' }] as never;
    const grouped = groupRoomsByHome([...rooms, roomOf('r-c', 'C', 'h3', 's-c')] as never, two);
    expect(grouped.sections.map((s) => s.home.id)).toEqual(['h3', 'h1']);
  });
  it('computes area, door links and level order', () => {
    expect(polygonArea(square)).toBe(12);
    expect(doorLinkCount(home.connections, 's-a')).toBe(1);
    expect(levelsWithSpaces(home as never).map((l) => l.level.id)).toEqual(['l1', 'l2']);
  });
});

describe('My Rooms by home', () => {
  it('renders a section per multi-space home and the plain list for the rest', async () => {
    const screen = await render(<RoomsScreen />, { wrapper });
    await waitFor(() => expect(screen.getByTestId('home-section-h1')).toBeTruthy());
    expect(screen.queryByTestId('home-section-h2')).toBeNull();
    expect(screen.getByText('2 rooms · 2 floors')).toBeTruthy();
    expect(screen.getByText('Other rooms')).toBeTruthy();
    expect(screen.getByRole('header', { name: 'My flat' })).toBeTruthy();
    expect(screen.getByTestId('room-row-r-solo')).toBeTruthy();
    expect(screen.getByTestId('room-row-r-manual')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: /Open home My flat/ }));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/homes/[id]', params: { id: 'h1' } });
  });
  it('falls back to the flat list, without an error banner, when GET /homes fails', async () => {
    mockGet({ homes: 'fail' });
    const screen = await render(<RoomsScreen />, { wrapper });
    await waitFor(() => expect(screen.getByTestId('room-row-r-a')).toBeTruthy());
    expect(screen.queryByTestId('home-section-h1')).toBeNull();
    expect(screen.getAllByTestId(/^room-row-/)).toHaveLength(4);
    expect(screen.queryByText('The rooms could not be loaded.')).toBeNull();
  });
  it('opens the sheet from the tab with placed rooms and no neighbour hints', async () => {
    const screen = await render(<RoomsScreen />, { wrapper });
    await waitFor(() => expect(screen.getByTestId('room-row-r-a')).toBeTruthy());
    await fireEvent.press(screen.getByRole('button', { name: 'Actions for Atelier' }));
    await chooseAction('Openings and walls');
    await waitFor(() => expect(HomeRoomOpenings).toHaveBeenCalled());
    const props = jest.mocked(HomeRoomOpenings).mock.calls.at(-1)![0];
    expect(props).toMatchObject({ homeId: 'h1', roomId: 'r-a', roomName: 'Atelier', spaceId: 's-a', connectedIds: ['oa'], disabled: false });
    expect(props.placedSpaceIds).toBeInstanceOf(Set);
    expect(props.placedSpaceIds).toEqual(new Set(['s-a']));
    expect(props.hideNeighbourHints).toBe(true);
  });
  it('hides the action for non-capture rooms and rooms without a space', async () => {
    mockGet({ rooms: [roomOf('r-x', 'NoSpace', 'h1', null), roomOf('r-m', 'Manual', 'h1', 's-m', 'CONFIGURATOR_RECT')] });
    const screen = await render(<RoomsScreen />, { wrapper });
    await waitFor(() => expect(screen.getByTestId('room-row-r-x')).toBeTruthy());
    for (const name of ['NoSpace', 'Manual']) {
      await fireEvent.press(screen.getByRole('button', { name: `Actions for ${name}` }));
      expect(jest.mocked(ActionSheetIOS.showActionSheetWithOptions).mock.calls.at(-1)![0].options).not.toContain('Openings and walls');
    }
  });
  it('a sheet without spaceId is read-only', async () => {
    await render(<SavedRoomOpenings homeId="h1" roomId="r-a" roomName="Atelier" onClose={() => {}} />, { wrapper });
    await waitFor(() => expect(HomeRoomOpenings).toHaveBeenCalled());
    expect(jest.mocked(HomeRoomOpenings).mock.calls.at(-1)![0]).toMatchObject({ disabled: true, connectedIds: [] });
  });
});

describe('home screen', () => {
  it('renders levels in order with rooms, area, door links, and no actions for an invalid room', async () => {
    const screen = await render(<HomeScreen />, { wrapper });
    await waitFor(() => expect(screen.getByTestId('home-level-l1')).toBeTruthy());
    expect(screen.getByRole('header', { name: 'Ground' })).toBeTruthy();
    expect(screen.getByRole('header', { name: 'Upstairs' })).toBeTruthy();
    expect(screen.getByText('Living room · 12.0 m² (net area from scan) · 1 door links')).toBeTruthy();
    expect(screen.getByText("This room can't be opened")).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Bedroom/ })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: /Atelier/ }));
    const labels = jest.mocked(ActionSheetIOS.showActionSheetWithOptions).mock.calls.at(-1)![0].options;
    expect(labels).toEqual(['Openings and walls', 'Open in editor', 'Rename', 'Cancel']);
    await chooseAction('Openings and walls');
    await waitFor(() => expect(HomeRoomOpenings).toHaveBeenCalled());
    expect(jest.mocked(HomeRoomOpenings).mock.calls.at(-1)![0]).toMatchObject({ roomId: 'r-a', spaceId: 's-a', disabled: false });
  });
  it('shows an error with retry when the home cannot be loaded', async () => {
    (client.GET as jest.Mock).mockRejectedValue(new Error('offline'));
    const screen = await render(<HomeScreen />, { wrapper });
    await waitFor(() => expect(screen.getByText('The home could not be loaded.')).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
  it('renames a level, and the home with baseUpdatedAt', async () => {
    const screen = await render(<HomeScreen />, { wrapper });
    await waitFor(() => expect(screen.getByTestId('home-level-l1')).toBeTruthy());
    await fireEvent.press(screen.getByRole('button', { name: 'Rename floor Ground' }));
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Entry');
    await fireEvent.press(screen.getByText('Save'));
    await waitFor(() => expect(client.PATCH).toHaveBeenCalledWith('/api/v1/homes/{id}/levels/{levelId}', expect.objectContaining({ body: { name: 'Entry', baseUpdatedAt: home.updatedAt } })));
    await fireEvent.press(screen.getByRole('button', { name: 'Rename home' }));
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Flat 2');
    await fireEvent.press(screen.getByText('Save'));
    await waitFor(() => expect(client.PATCH).toHaveBeenCalledWith('/api/v1/homes/{id}', { params: { path: { id: 'h1' } }, body: { name: 'Flat 2', baseUpdatedAt: home.updatedAt } }));
  });
  it('a 409 on rename reloads the home and asks to try again', async () => {
    const screen = await render(<HomeScreen />, { wrapper });
    await waitFor(() => expect(screen.getByTestId('home-level-l1')).toBeTruthy());
    (client.PATCH as jest.Mock).mockResolvedValueOnce({ error: { statusCode: 409, code: 'HOME_CHANGED', message: 'changed' }, response: { ok: false, status: 409 } });
    jest.spyOn(queryClient, 'invalidateQueries');
    await fireEvent.press(screen.getByRole('button', { name: 'Rename home' }));
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Flat 2');
    await fireEvent.press(screen.getByText('Save'));
    await waitFor(() => expect(toast.show).toHaveBeenCalledWith(i18n.t('homes.changed')));
    expect(screen.queryByLabelText('Name')).toBeNull();
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['homes', 'h1'] });
  });
});

describe('review fixes', () => {
  it('holds the list while GET /homes is pending, then falls back to the flat list after 3 s', async () => {
    jest.useFakeTimers();
    try {
      (client.GET as jest.Mock).mockImplementation(async (path: string) => {
        if (path === '/api/v1/homes') return new Promise(() => {});
        return ok(path === '/api/v1/rooms' ? rooms : []);
      });
      const screen = await render(<RoomsScreen />, { wrapper });
      await act(async () => { await jest.advanceTimersByTimeAsync(1000); });
      expect(screen.queryByTestId('room-row-r-a')).toBeNull();
      await act(async () => { await jest.advanceTimersByTimeAsync(2500); });
      expect(screen.getByTestId('room-row-r-a')).toBeTruthy();
      expect(screen.queryByTestId('home-section-h1')).toBeNull();
    } finally { jest.useRealTimers(); }
  });
  it('refreshRooms invalidates exactly the homes list, not the home detail', async () => {
    const spy = jest.spyOn(queryClient, 'invalidateQueries');
    await refreshRooms();
    expect(spy).toHaveBeenCalledWith({ queryKey: ['homes', 'list'], exact: true });
    expect(spy).not.toHaveBeenCalledWith({ queryKey: ['homes'] });
  });
  it('shows a loading sheet while the home loads', async () => {
    (client.GET as jest.Mock).mockImplementation(() => new Promise(() => {}));
    const screen = await render(<SavedRoomOpenings homeId="h1" roomId="r-a" roomName="Atelier" spaceId="s-a" onClose={() => {}} />, { wrapper });
    expect(screen.getByTestId('saved-room-openings-loading')).toBeTruthy();
    expect(HomeRoomOpenings).not.toHaveBeenCalled();
  });
});
