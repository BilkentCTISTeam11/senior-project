import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ReactNode, Ref } from 'react';
import { rotatePlanPoint } from '@keyif/scene-engine';
import { queryClient } from '../api/queryClient';
import { StairEditor } from '../capture/StairEditor';
import type { HomeDetail } from '../capture/homeCapture.api';
import type { PanelHandle } from '../panel/handle';
import i18n from '../i18n';

jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), PATCH: jest.fn(), POST: jest.fn(), DELETE: jest.fn() }, useMe: jest.fn() }));
jest.mock('../ui/Toast', () => ({ ...jest.requireActual('../ui/Toast'), toast: { show: jest.fn() } }));
const mockLayout = { pinned: true };
jest.mock('../rooms/pinnedPlan', () => ({ usePinnedPlan: () => ({ pinned: mockLayout.pinned, showPanel: mockLayout.pinned, maxWidth: 400 }) }));
const mockSend = jest.fn();
const mockWeb: { props: Record<string, unknown> | null; mounts: number; throws?: boolean } = { props: null, mounts: 0 };
jest.mock('../panel/PanelWebView', () => {
  const React = jest.requireActual('react');
  return {
    PanelWebView: (props: { handleRef?: Ref<PanelHandle> }) => {
      mockWeb.props = props as Record<string, unknown>;
      React.useEffect(() => { mockWeb.mounts += 1; }, []);
      if (mockWeb.throws) throw new Error('webview boom');
      React.useImperativeHandle(props.handleRef, () => ({ sendToPage: mockSend }), []);
      return null;
    },
  };
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}><SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>{children}</SafeAreaProvider></QueryClientProvider>;
}
const square = ([[0, 0], [6, 0], [6, 6], [0, 6]] as [number, number][]).map((p) => rotatePlanPoint(p, (16 * Math.PI) / 180));
const space = (id: string, levelId: string) => ({
  id, levelId, kind: 'ROOM', roomType: null, elevation: 0, rotationY: 0, x: 0, z: 0, placed: true,
  room: { id: `r-${id}`, name: id, invalid: false, ceilingHeight: 2.6, floorPolygon: square, openings: [], structures: [], structureOpenings: [] },
});
const uParams = { version: 1, type: 'U', origin: [1, 1], direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.27, turn: 'LEFT', flightSplit: 8, landingDepth: 0.9, flightGap: 0.3 };
const home = {
  id: 'h1', name: 'Flat', customName: null, createdAt: '2026-11-08T10:00:00Z', updatedAt: '2026-11-08T10:00:00Z',
  levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'Upstairs', elevation: 2.8, sortOrder: 1 }],
  spaces: [space('s-a', 'l1'), space('s-b', 'l2')],
  connections: [{ id: 'cs1', kind: 'STAIR', openingAId: null, openingBId: null, params: uParams, source: 'USER', spaceAId: 's-a', spaceBId: 's-b', stale: false }],
} as unknown as HomeDetail;
const open = () => render(<StairEditor home={home} connectionId="cs1" onClose={jest.fn()} />, { wrapper });
type Screen = Awaited<ReturnType<typeof open>>;
const press = (screen: Screen, id: string) => fireEvent.press(screen.getByTestId(id));
/** The draft messages only: the editor also sends `homeStair/view` (P3-6h), which has its own tests below. */
const drafts = () => mockSend.mock.calls.map((c) => c[0] as { type: string; rev: number; params: Record<string, unknown> }).filter((m) => m.type === 'homeStair/draft');
const tick = async (ms: number) => { await act(async () => { jest.advanceTimersByTime(ms); }); };

beforeEach(async () => {
  await AsyncStorage.clear(); queryClient.clear(); jest.clearAllMocks();
  mockLayout.pinned = true; mockWeb.props = null; mockWeb.mounts = 0; mockWeb.throws = false;
  await i18n.changeLanguage('tr');
});
afterEach(async () => { await cleanup(); jest.useRealTimers(); queryClient.clear(); });


/** The origin the latest draft carries; a draft goes out 150 ms after the last change while 3B shows. */
const originNow = async () => { await tick(150); return drafts().at(-1)!.params.origin as [number, number]; };
const azimuth = async (rad: number) => { await act(async () => { (mockWeb.props!.onCameraAzimuth as (a: number) => void)(rad); }); };
const drag = async (point: [number, number], phase: 'start' | 'move' | 'end' | 'cancel') => { await act(async () => { (mockWeb.props!.onStairDrag as (p: [number, number], ph: string) => void)(point, phase); }); };
const deg = (d: number) => (d * Math.PI) / 180;
const C = Math.cos(deg(16)), S = Math.sin(deg(16));
const open3d = async () => {
  jest.useFakeTimers();
  const screen = await open();
  await press(screen, 'stair-preview-3d');
  await waitFor(() => expect(mockWeb.mounts).toBe(1));
  const base = await originNow();
  return { screen, base };
};
const diff = (a: [number, number], b: [number, number]): [number, number] => [b[0] - a[0], b[1] - a[1]];

describe('plan aligned to the walls on the phone (a home captured 16 degrees off axis)', () => {
  it('Plan view: the arrows move along the walls, and the plan is drawn straight', async () => {
    jest.useFakeTimers();
    const screen = await open();
    const d = screen.getByTestId('home-plan-room-s-a').props.d as string;
    const n = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
    expect(Math.min(Math.abs(n[0]! - n[2]!), Math.abs(n[1]! - n[3]!))).toBeLessThan(1e-3);
    await press(screen, 'stair-preview-3d');
    await waitFor(() => expect(mockWeb.mounts).toBe(1));
    const base = await originNow();
    await press(screen, 'stair-preview-plan');
    await press(screen, 'stair-nudge-right');
    await press(screen, 'stair-preview-3d');
    const [dx, dz] = diff(base, await originNow());
    expect(dx).toBeCloseTo(0.1 * C, 2);
    expect(dz).toBeCloseTo(0.1 * S, 2);
  });

  it('3B: the default camera (45 degrees from the walls) maps right along the walls, like the plan', async () => {
    const { screen, base } = await open3d();
    await azimuth(deg(-135) - deg(16));
    await press(screen, 'stair-nudge-right');
    const [dx, dz] = diff(base, await originNow());
    expect(dx).toBeCloseTo(0.1 * C, 2);
    expect(dz).toBeCloseTo(0.1 * S, 2);
    await press(screen, 'stair-nudge-down');
    const [ex, ez] = diff(base, await originNow());
    expect(ex - dx).toBeCloseTo(-0.1 * S, 2);
    expect(ez - dz).toBeCloseTo(0.1 * C, 2);
  });
});

describe('drag the stair in 3B on the phone', () => {
  it('passes onStairDrag to the WebView and shows the 3B hint (3B only)', async () => {
    jest.useFakeTimers();
    const screen = await open();
    expect(screen.queryByTestId('stair-drag-hint-3d')).toBeNull();
    expect(screen.getByTestId('stair-drag-hint')).toBeTruthy();
    await press(screen, 'stair-preview-3d');
    await waitFor(() => expect(mockWeb.mounts).toBe(1));
    expect(mockWeb.props!.onStairDrag).toBeInstanceOf(Function);
    expect(screen.getByTestId('stair-drag-hint-3d')).toBeTruthy();
    expect(screen.queryByTestId('stair-drag-hint')).toBeNull();
    expect(i18n.t('homes.stairs.editor.placement.dragHint3d')).toBe("Merdiveni 3B'de de sürükleyebilirsin");
    await act(async () => { await i18n.changeLanguage('en'); });
    expect(i18n.t('homes.stairs.editor.placement.dragHint3d')).toBe('You can drag the staircase in 3D too');
  });

  it('start, moves and end move the stair by the pointer delta (grab offset kept), as one undo step', async () => {
    const { screen, base } = await open3d();
    await drag([1, 1], 'start');
    await drag([1.5, 1.2], 'move');
    await drag([1.8, 1.4], 'move');
    await drag([1.8, 1.4], 'end');
    const [dx, dz] = diff(base, await originNow());
    expect(dx).toBeCloseTo(0.8, 2);
    expect(dz).toBeCloseTo(0.4, 2);
    await press(screen, 'stair-undo');
    const [ux, uz] = diff(base, await originNow());
    expect(ux).toBeCloseTo(0, 2);
    expect(uz).toBeCloseTo(0, 2);
  });

  it('a tap (start and end) changes nothing; a cancel keeps the last position', async () => {
    const { base } = await open3d();
    await drag([2, 2], 'start');
    await drag([2, 2], 'end');
    const [tx, tz] = diff(base, await originNow());
    expect(Math.abs(tx) + Math.abs(tz)).toBeLessThan(1e-6);
    await drag([2, 2], 'start');
    await drag([2.3, 2.1], 'move');
    await drag([2.3, 2.1], 'cancel');
    const [cx, cz] = diff(base, await originNow());
    expect(cx).toBeCloseTo(0.3, 2);
    expect(cz).toBeCloseTo(0.1, 2);
  });

  it('the draft goes to the page throttled while the drag lasts (not only when the finger rests)', async () => {
    const { base } = await open3d();
    const before = drafts().length;
    await drag([1, 1], 'start');
    for (let i = 1; i <= 8; i++) {
      await drag([1 + i * 0.1, 1], 'move');
      await tick(50);
    }
    // 400 ms of continuous moves: the draft went out more than once before the end.
    expect(drafts().length - before).toBeGreaterThanOrEqual(2);
    await drag([1.8, 1], 'end');
    const [dx] = diff(base, await originNow());
    expect(dx).toBeCloseTo(0.8, 2);
  });
});
