import { cleanup, fireEvent, render } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ReactNode } from 'react';
import { defaultStairParams } from '@keyif/scene-engine';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
import { StairEditor } from '../capture/StairEditor';
import type { HomeDetail } from '../capture/homeCapture.api';
import i18n from '../i18n';

/** P3-6l: "Taramadaki merdivene oturt" (phone editor). Synthetic boxes only. */
jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), PATCH: jest.fn(), POST: jest.fn(), DELETE: jest.fn() }, useMe: jest.fn() }));
jest.mock('../ui/Toast', () => ({ ...jest.requireActual('../ui/Toast'), toast: { show: jest.fn() } }));
jest.mock('../rooms/pinnedPlan', () => ({ usePinnedPlan: () => ({ pinned: true, showPanel: true, maxWidth: 400 }) }));
jest.mock('../rooms/HomeFloorPlan', () => ({ HomeFloorPlan: () => null }));
jest.mock('../panel/PanelWebView', () => ({ PanelWebView: () => null }));
// Counts the scan computations of the editor (the engine function itself still runs).
let mockScanCalls = 0;
jest.mock('@keyif/scene-engine', () => {
  const actual = jest.requireActual('@keyif/scene-engine');
  return { ...actual, stairScanPreview: (...args: unknown[]) => { mockScanCalls += 1; return actual.stairScanPreview(...args); } };
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}><SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>{children}</SafeAreaProvider></QueryClientProvider>;
}
const ok = (data: unknown) => ({ data, response: { ok: true, status: 200 } });
const square = (n = 6) => [[0, 0], [n, 0], [n, n], [0, n]];
const space = (id: string, levelId: string, name: string, extra: Record<string, unknown> = {}, roomExtra: Record<string, unknown> = {}) => ({
  id, levelId, kind: 'ROOM', roomType: null, elevation: 0, rotationY: 0, x: 0, z: 0, placed: true,
  room: { id: `r-${id}`, name, invalid: false, ceilingHeight: 2.6, floorPolygon: square(), openings: [], structures: [], structureOpenings: [], ...roomExtra }, ...extra,
});
const levels = [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'First', elevation: 2.8, sortOrder: 1 }];
const homeOf = (over: Record<string, unknown> = {}) => ({
  id: 'h1', name: 'Flat', customName: null, createdAt: '2026-11-08T10:00:00Z', updatedAt: '2026-11-08T10:00:00Z',
  levels, spaces: [space('s-a', 'l1', 'Hall', { kind: 'STAIR_HALL' }), space('s-b', 'l2', 'Bedroom')], connections: [], ...over,
}) as unknown as HomeDetail;
const open = (home: HomeDetail, connectionId: string | null = null, onClose = jest.fn()) => render(<StairEditor home={home} connectionId={connectionId} onClose={onClose} />, { wrapper });
type Screen = Awaited<ReturnType<typeof open>>;
const press = (screen: Screen, id: string) => fireEvent.press(screen.getByTestId(id));

beforeEach(async () => {
  await AsyncStorage.clear(); queryClient.clear(); jest.clearAllMocks();
  (client.PATCH as jest.Mock).mockResolvedValue(ok({}));
  (client.POST as jest.Mock).mockResolvedValue(ok({}));
  (client.GET as jest.Mock).mockResolvedValue(ok([]));
  await i18n.changeLanguage('tr');
});
afterEach(async () => { await cleanup(); queryClient.clear(); jest.restoreAllMocks(); });

const HALF_PI = Math.PI / 2;
const box = (width: number, depth: number, height: number, x: number, y: number, z: number, rotationY = 0) => ({
  category: 'structure.stairs', width, depth, height, position: { x, y, z }, rotationY,
});
// An L: up along +z, then along +x; 16 risers over the 2.8 m of the level above, going 0.21 m (the scan refuses a tread under 0.20 m).
const L_BOXES = [box(1, 2, 1.4, 0.6, 0, 1), box(1, 2, 1.4, 2.1, 1.4, 2, -HALF_PI)];
// The same L with 1.6 m flights: the going would be 0.157 m, so nothing is suggested.
const L_STEEP = [box(1, 1.6, 1.4, 0.6, 0, 0.8), box(1, 1.6, 1.4, 1.9, 1.4, 1.6, -HALF_PI)];
const FOUR = [box(1, 1.6, 0.8, 0.6, 0, 0.8), box(1, 1.6, 0.8, 1.9, 0.8, 1.6, -HALF_PI), box(1, 1.6, 0.8, 3, 1.6, 0.8), box(1, 1.6, 0.8, 4.3, 2.4, 1.6, -HALF_PI)];
const scannedHome = (objects: unknown[] | undefined) => homeOf({
  spaces: [
    space('s-a', 'l1', 'Hall', { kind: 'STAIR_HALL' }, { floorPolygon: [[0, 0], [3.2, 0], [3.2, 2.5], [0, 2.5]], ...(objects ? { hasCapturedStairs: true, stairObjects: objects } : {}) }),
    space('s-b', 'l2', 'Bedroom'),
  ],
});

describe('Taramadaki merdivene oturt', () => {
  it('is shown only when the lower room has flight boxes', async () => {
    expect((await open(scannedHome(L_BOXES))).getByTestId('stair-scan-apply')).toBeTruthy();
    await cleanup();
    expect((await open(scannedHome(undefined))).queryByTestId('stair-scan')).toBeNull();
    await cleanup();
    expect((await open(scannedHome([box(1, 1, 0.2, 1, 0, 1)]))).queryByTestId('stair-scan')).toBeNull();
  });

  it('replaces the draft (L, 16 risers), shows the checked-line, and one undo brings the old draft back; the next edit clears the line', async () => {
    const screen = await open(scannedHome(L_BOXES));
    expect(screen.queryByTestId('stair-scan-applied')).toBeNull();
    const before = screen.getByTestId('stair-riserCount-value').props.accessibilityValue.text;
    await press(screen, 'stair-scan-apply');
    expect(screen.getByTestId('stair-scan-applied')).toBeTruthy();
    expect(screen.getAllByText('Taramadan önerildi, kontrol edin').length).toBeGreaterThan(0);
    expect(screen.getByTestId('stair-turn-LEFT').props.accessibilityState.checked).toBe(true);
    expect(screen.getByTestId('stair-riserCount-value').props.accessibilityValue.text).toBe('16');
    expect(screen.queryByTestId('stair-scan-mismatch')).toBeNull(); // the boxes add up to the 2.8 m
    await press(screen, 'stair-undo');
    expect(screen.queryByTestId('stair-scan-applied')).toBeNull();
    expect(screen.getByTestId('stair-riserCount-value').props.accessibilityValue.text).toBe(before);
    await press(screen, 'stair-scan-apply');
    await press(screen, 'stair-nudge-down');
    expect(screen.queryByTestId('stair-scan-applied')).toBeNull();
  });

  it('shows the rise mismatch over 10 cm after the press', async () => {
    const tall = [box(1, 2, 1.4, 0.6, 0, 1), box(1, 2, 1.8, 2.1, 1.4, 2, -HALF_PI)];
    const screen = await open(scannedHome(tall));
    await press(screen, 'stair-scan-apply');
    expect(screen.getByTestId('stair-scan-applied')).toBeTruthy();
    expect(screen.getByTestId('stair-scan-mismatch').props.children).toBe('Tarama kutularının toplam yüksekliği kat yüksekliğinden 40 cm farklı.');
  });

  it('a suggestion that does not fit the hall is not applied: the button is off, the not-recognised line gives the reason, the draft stays', async () => {
    const screen = await open(homeOf({
      spaces: [space('s-a', 'l1', 'Hall', { kind: 'STAIR_HALL' }, { floorPolygon: [[0, 0], [1.2, 0], [1.2, 1.2], [0, 1.2]], hasCapturedStairs: true, stairObjects: L_BOXES }), space('s-b', 'l2', 'Bedroom')],
    }));
    const before = screen.getByTestId('stair-riserCount-value').props.accessibilityValue.text;
    const apply = screen.getByTestId('stair-scan-apply');
    expect(apply.props.accessibilityState?.disabled === true || apply.props.disabled === true).toBe(true);
    expect(screen.getByTestId('stair-scan-none').props.children).toEqual(expect.stringContaining('Taramadaki merdiven tanınmadı'));
    expect(screen.getByTestId('stair-scan-none').props.children).toEqual(expect.stringContaining('sığmıyor'));
    await press(screen, 'stair-scan-apply');
    expect(screen.queryByTestId('stair-scan-applied')).toBeNull();
    expect(screen.getByTestId('stair-riserCount-value').props.accessibilityValue.text).toBe(before);
  });

  it('a reading with a tread under 0.20 m is not offered: the button is off and the line says the depth came out too short', async () => {
    const screen = await open(homeOf({
      spaces: [space('s-a', 'l1', 'Hall', { kind: 'STAIR_HALL' }, { floorPolygon: [[0, 0], [2.8, 0], [2.8, 2.2], [0, 2.2]], hasCapturedStairs: true, stairObjects: L_STEEP }), space('s-b', 'l2', 'Bedroom')],
    }));
    expect(screen.getByTestId('stair-scan-none').props.children).toEqual(expect.stringContaining('Taramadaki merdiven tanınmadı'));
    expect(screen.getByTestId('stair-scan-none').props.children).toEqual(expect.stringContaining('basamak derinliği çok kısa çıktı (16 cm)'));
    await press(screen, 'stair-scan-apply');
    expect(screen.queryByTestId('stair-scan-applied')).toBeNull();
  });

  it('an unrecognised layout: the button stays (off) and the reason is shown', async () => {
    const screen = await open(scannedHome(FOUR));
    expect(screen.getByTestId('stair-scan-none').props.children).toEqual(expect.stringContaining('Taramadaki merdiven tanınmadı'));
    expect(screen.getByTestId('stair-scan-apply').props.accessibilityState?.disabled === true || screen.getByTestId('stair-scan-apply').props.disabled === true).toBe(true);
    expect(screen.queryByTestId('stair-scan-applied')).toBeNull();
  });

  it('the suggestion is computed once for the two rooms and the riser count: other draft changes do not recompute it, a new riser count does (the reading keeps it)', async () => {
    mockScanCalls = 0;
    const screen = await open(scannedHome(L_BOXES));
    expect(mockScanCalls).toBeGreaterThan(0);
    const after = mockScanCalls;
    await press(screen, 'stair-width-inc');
    await press(screen, 'stair-rotate');
    await press(screen, 'stair-scan-apply');
    expect(mockScanCalls).toBe(after);
    await press(screen, 'stair-riserCount-inc');
    expect(mockScanCalls).toBe(after + 1);
  });

  describe('a winder turn in a short hall (the owner-like stair hall, an existing 15-riser stair)', () => {
    const HALL = [[0, 0], [2.99, 0], [2.99, 0.19], [2.66, 0.19], [2.66, 1.64], [0, 1.64]];
    const TURN = [box(1.1, 1.64, 1.31, 0.55, 0, 0.82, Math.PI), box(0.99, 1.66, 1.28, 1.83, 1.33, 1.14, -HALF_PI), box(1.07, 0.64, 0.74, 2.13, 2.18, 0.79, 0)];
    const stored = { ...defaultStairParams('STRAIGHT', 3.2), riserCount: 15, origin: [0.2, 0.3] };
    const turnHome = () => homeOf({
      levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'First', elevation: 3.2, sortOrder: 1 }],
      spaces: [space('s-a', 'l1', 'Hall', { kind: 'STAIR_HALL' }, { floorPolygon: HALL, hasCapturedStairs: true, stairObjects: TURN }), space('s-b', 'l2', 'Bedroom')],
      connections: [{ id: 'c1', kind: 'STAIR', openingAId: null, openingBId: null, params: stored, source: 'USER', spaceAId: 's-a', spaceBId: 's-b', stale: false }],
    });

    it('the button is on at the stair\'s own riser count, and the press says the tread depth is a guess (own warning line, not in the reason list)', async () => {
      const screen = await open(turnHome(), 'c1');
      expect(screen.getByTestId('stair-scan-apply').props.accessibilityState.disabled).toBeFalsy();
      expect(screen.queryByTestId('stair-scan-none')).toBeNull();
      await press(screen, 'stair-scan-apply');
      expect(screen.getByTestId('stair-scan-applied')).toBeTruthy();
      const line = screen.getByTestId('stair-scan-tread-estimated').props.children as string;
      expect(line).toContain('tahmini');
      expect(line).toMatch(/\(1[5-9] cm\)/);
      expect(JSON.stringify(screen.queryByTestId('stair-scan-reasons')?.props.children ?? '')).not.toContain('ölçülmedi');
    });

    it('a measured-looking suggestion (the L of two boxes) shows no guess line', async () => {
      const screen = await open(scannedHome(L_BOXES));
      await press(screen, 'stair-scan-apply');
      expect(screen.queryByTestId('stair-scan-tread-estimated')).toBeNull();
    });
  });
});
