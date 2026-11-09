import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ReactNode, Ref } from 'react';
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
const square = [[0, 0], [6, 0], [6, 6], [0, 6]];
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
const views = () => mockSend.mock.calls.map((c) => c[0] as { type: string; levelId: string | null; mode: string; focus: string }).filter((m) => m.type === 'homeStair/view');
const tick = async (ms: number) => { await act(async () => { jest.advanceTimersByTime(ms); }); };

beforeEach(async () => {
  await AsyncStorage.clear(); queryClient.clear(); jest.clearAllMocks();
  mockLayout.pinned = true; mockWeb.props = null; mockWeb.mounts = 0; mockWeb.throws = false;
  await i18n.changeLanguage('tr');
});
afterEach(async () => { await cleanup(); jest.useRealTimers(); queryClient.clear(); });


/** The origin the latest draft carries (the stair's nudge result); a draft goes out 150 ms after the last change while 3B shows. */
const originNow = async () => { await tick(150); return drafts().at(-1)!.params.origin as [number, number]; };
const azimuth = async (rad: number) => { await act(async () => { (mockWeb.props!.onCameraAzimuth as (a: number) => void)(rad); }); };
const deg = (d: number) => (d * Math.PI) / 180;
const delta = (a: [number, number], b: [number, number]) => [Math.round((b[0] - a[0]) * 100) / 100, Math.round((b[1] - a[1]) * 100) / 100];
const open3d = async () => {
  jest.useFakeTimers();
  const screen = await open();
  await press(screen, 'stair-preview-3d');
  await waitFor(() => expect(mockWeb.mounts).toBe(1));
  const base = await originNow();
  return { screen, base };
};

describe('screen-relative arrows in 3B', () => {
  it('passes onCameraAzimuth to the WebView', async () => {
    await open3d();
    expect(mockWeb.props!.onCameraAzimuth).toBeInstanceOf(Function);
  });

  it('Plan view keeps the plan axes whatever azimuth arrived (right +x, down +z)', async () => {
    jest.useFakeTimers();
    const screen = await open();
    await press(screen, 'stair-preview-3d');
    await waitFor(() => expect(mockWeb.mounts).toBe(1));
    const base = await originNow();
    await azimuth(deg(90));
    await press(screen, 'stair-preview-plan');
    await press(screen, 'stair-nudge-right');
    await press(screen, 'stair-nudge-down');
    await press(screen, 'stair-preview-3d');
    expect(delta(base, await originNow())).toEqual([0.1, 0.1]);
  });

  it('3B: the arrows follow the screen (right / up away from the viewer) for the latest azimuth', async () => {
    const { screen, base } = await open3d();
    await azimuth(deg(90)); // looking towards +x: right is +z, up is +x
    await press(screen, 'stair-nudge-right');
    expect(delta(base, await originNow())).toEqual([0, 0.1]);
    await press(screen, 'stair-nudge-up');
    expect(delta(base, await originNow())).toEqual([0.1, 0.1]);
    await azimuth(deg(180)); // looking towards -z: right +x, up -z
    await press(screen, 'stair-nudge-right');
    await press(screen, 'stair-nudge-up');
    expect(delta(base, await originNow())).toEqual([0.2, 0]);
    await azimuth(0); // looking towards +z: everything flips
    await press(screen, 'stair-nudge-left');
    await press(screen, 'stair-nudge-down');
    expect(delta(base, await originNow())).toEqual([0.3, -0.1]);
    await press(screen, 'stair-nudge-left');
    expect(delta(base, await originNow())).toEqual([0.4, -0.1]);
  });

  it('3B before any azimuth arrived uses the plan axes, and a page reload forgets the azimuth', async () => {
    const { screen, base } = await open3d();
    await press(screen, 'stair-nudge-right');
    expect(delta(base, await originNow())).toEqual([0.1, 0]);
    await azimuth(deg(90));
    await act(async () => { (mockWeb.props!.onNotReady as () => void)(); });
    await press(screen, 'stair-nudge-right');
    expect(delta(base, await originNow())).toEqual([0.2, 0]);
  });

  it('the arrow labels do not change', async () => {
    const { screen } = await open3d();
    expect(screen.getByTestId('stair-nudge-right').props.accessibilityLabel).toBe('10 cm sağa taşı');
  });

  it('holding an arrow (long press) repeats every 120 ms until press-out', async () => {
    const { screen, base } = await open3d();
    await azimuth(deg(90));
    const button = screen.getByTestId('stair-nudge-up');
    await act(async () => { fireEvent(button, 'longPress'); });
    await tick(120 * 3);
    await act(async () => { fireEvent(button, 'pressOut'); });
    await tick(1000);
    // first step at once + three repeats: 4 x 10 cm along +x (up at azimuth 90)
    expect(delta(base, await originNow())).toEqual([0.4, 0]);
    // a plain press is still one step
    await press(screen, 'stair-nudge-up');
    expect(delta(base, await originNow())).toEqual([0.5, 0]);
  });

  it('the draft carries the home version', async () => {
    await open3d();
    expect(drafts().at(-1)).toMatchObject({ homeUpdatedAt: '2026-11-08T10:00:00Z' });
  });
});
