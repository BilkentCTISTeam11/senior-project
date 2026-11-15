import { cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { ReactNode } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import HomeScreen from '../app/homes/[id]';
import { client, useMe } from '../api/client';
import { queryClient } from '../api/queryClient';
import { useSession } from '../auth/session';
import i18n from '../i18n';
import * as homeCapture from '../capture/homeCapture';

jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), PATCH: jest.fn(), POST: jest.fn(), DELETE: jest.fn() }, useMe: jest.fn() }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() }, Redirect: () => null, useLocalSearchParams: jest.fn(),
  useNavigation: jest.fn(() => ({ addListener: jest.fn(() => jest.fn()), dispatch: jest.fn() })),
  useFocusEffect: jest.fn((callback: () => void) => jest.requireActual('react').useEffect(callback, [callback])),
}));
jest.mock('../capture/homeCapture', () => ({ ...jest.requireActual('../capture/homeCapture'), isHomeCaptureAvailable: jest.fn(() => true) }));
jest.mock('../capture/HomeRoomOpenings', () => ({ HomeRoomOpenings: jest.fn(() => null) }));
jest.mock('../rooms/openRoom', () => ({ openRoom: jest.fn().mockResolvedValue(undefined) }));

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}><SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>{children}</SafeAreaProvider></QueryClientProvider>;
}
const square = [[0, 0], [4, 0], [4, 3], [0, 3]];
const home = {
  id: 'h1', name: 'My flat', customName: null, createdAt: '2026-11-08T10:00:00Z', updatedAt: '2026-11-08T10:00:00Z',
  levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }],
  spaces: [{ id: 's-a', levelId: 'l1', kind: 'ROOM', roomType: null, elevation: 0, rotationY: 0, x: 0, z: 0, placed: true,
    room: { id: 'r-a', name: 'Atelier', invalid: false, floorPolygon: square, openings: [], structures: [], structureOpenings: [], hasCapturedStairs: false } }],
  connections: [],
};

beforeEach(async () => {
  jest.clearAllMocks();
  queryClient.clear();
  await i18n.changeLanguage('tr');
  useSession.setState({ status: 'authenticated', principal: { id: 'owner-1', email: 'o@test.local', role: 'END_USER' } });
  (useMe as jest.Mock).mockReturnValue({ data: { role: 'END_USER', entitlements: {}, consents: [] } });
  (useLocalSearchParams as jest.Mock).mockReturnValue({ id: 'h1' });
  (client.GET as jest.Mock).mockImplementation(async (path: string) => ({ data: path === '/api/v1/homes/{id}' ? home : [], response: { ok: true, status: 200 } }));
  jest.mocked(homeCapture.isHomeCaptureAvailable).mockReturnValue(true);
});
afterEach(cleanup);
afterAll(async () => { await i18n.changeLanguage('en'); });

describe('P3-5a: "Odaya devam / oda ekle" on the home screen', () => {
  it('opens a capture session bound to this home', async () => {
    const screen = await render(<HomeScreen />, { wrapper });
    const button = await screen.findByTestId('home-add-rooms');
    expect(button).toHaveTextContent('Odaya devam / oda ekle');
    expect(button.props.accessibilityHint).toBe(i18n.t('capture.home.resume.startHint'));
    await fireEvent.press(button);
    // The level tab the plan shows (here the only one) travels along as the picker's default.
    expect(router.push).toHaveBeenCalledWith('/rooms/capture?resumeHome=h1&level=l1');
  });
  it('a home with 30 live rooms shows a note instead of the button; 29 still has it', async () => {
    const withRooms = (count: number) => ({ ...home, spaces: Array.from({ length: count }, (_, i) => ({ ...home.spaces[0]!, id: `s-${i}`, room: { ...home.spaces[0]!.room, id: `r-${i}` } })) });
    (client.GET as jest.Mock).mockImplementation(async (path: string) => ({ data: path === '/api/v1/homes/{id}' ? withRooms(30) : [], response: { ok: true, status: 200 } }));
    const full = await render(<HomeScreen />, { wrapper });
    expect(await full.findByTestId('home-add-rooms-full')).toHaveTextContent(i18n.t('capture.home.resume.full', { count: 30 }));
    expect(full.queryByTestId('home-add-rooms')).toBeNull();
    await cleanup();
    queryClient.clear();
    (client.GET as jest.Mock).mockImplementation(async (path: string) => ({ data: path === '/api/v1/homes/{id}' ? withRooms(29) : [], response: { ok: true, status: 200 } }));
    const open = await render(<HomeScreen />, { wrapper });
    expect(await open.findByTestId('home-add-rooms')).toBeTruthy();
    expect(open.queryByTestId('home-add-rooms-full')).toBeNull();
  });
  it('says how many more rooms the home can take next to the button (30 is the cap)', async () => {
    const screen = await render(<HomeScreen />, { wrapper });
    expect(await screen.findByTestId('home-add-rooms-remaining')).toHaveTextContent(i18n.t('capture.home.resume.remaining', { count: 29 }));
    expect(i18n.t('capture.home.resume.remaining', { count: 29 })).toContain('29');
    await cleanup();
    queryClient.clear();
    const withRooms = (count: number) => ({ ...home, spaces: Array.from({ length: count }, (_, i) => ({ ...home.spaces[0]!, id: `s-${i}`, room: { ...home.spaces[0]!.room, id: `r-${i}` } })) });
    (client.GET as jest.Mock).mockImplementation(async (path: string) => ({ data: path === '/api/v1/homes/{id}' ? withRooms(28) : [], response: { ok: true, status: 200 } }));
    const second = await render(<HomeScreen />, { wrapper });
    expect(await second.findByTestId('home-add-rooms-remaining')).toHaveTextContent(i18n.t('capture.home.resume.remaining', { count: 2 }));
    await cleanup();
    queryClient.clear();
    (client.GET as jest.Mock).mockImplementation(async (path: string) => ({ data: path === '/api/v1/homes/{id}' ? withRooms(30) : [], response: { ok: true, status: 200 } }));
    const full = await render(<HomeScreen />, { wrapper });
    await full.findByTestId('home-add-rooms-full');
    expect(full.queryByTestId('home-add-rooms-remaining')).toBeNull();
  });
  it('is hidden where home capture is unavailable', async () => {
    jest.mocked(homeCapture.isHomeCaptureAvailable).mockReturnValue(false);
    const screen = await render(<HomeScreen />, { wrapper });
    await waitFor(() => expect(screen.getByTestId('home-plan-card')).toBeTruthy());
    expect(screen.queryByTestId('home-add-rooms')).toBeNull();
  });
});
