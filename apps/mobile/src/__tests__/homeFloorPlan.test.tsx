import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ActionSheetIOS, processColor } from 'react-native';
import type { ReactNode } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { homePlan, type HomePlanInput } from '@keyif/scene-engine';
import RoomsScreen from '../app/(tabs)/rooms';
import HomeScreen from '../app/homes/[id]';
import { HomeFloorPlan, fitProjection } from '../rooms/HomeFloorPlan';
import { client, useMe } from '../api/client';
import { queryClient } from '../api/queryClient';
import { useSession } from '../auth/session';
import { homesKey, type HomeDetail } from '../capture/homeCapture.api';
import { colors } from '../theme';
import { animationLog, lastGesture, lastGestureWith, resetAnimationLog, resetGestures, resetSharedValues, setReducedMotion, sharedValues } from '../test-utils/gestureMocks';
import i18n from '../i18n';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';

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
const rect = (w: number, d: number) => [[0, 0], [w, 0], [w, d], [0, d]];
type SpaceOptions = { placed?: boolean; invalid?: boolean; roomType?: string | null; kind?: string; w?: number; d?: number; openings?: unknown[]; structures?: unknown[]; structureOpenings?: unknown[] };
function space(id: string, levelId: string, x: number, z: number, options: SpaceOptions = {}) {
  const invalid = options.invalid ?? false;
  return {
    id, levelId, kind: options.kind ?? 'ROOM', roomType: options.roomType ?? null, elevation: 0, rotationY: 0, x, z, placed: options.placed ?? true,
    room: { id: `r-${id}`, name: id.toUpperCase(), invalid, ceilingHeight: 2.6, floorPolygon: invalid ? [] : rect(options.w ?? 4, options.d ?? 3),
      openings: options.openings ?? [], structures: options.structures ?? [], structureOpenings: options.structureOpenings ?? [] },
  };
}
const door = (id: string, wallIndex: number, offset: number, type = 'DOOR') => ({ id, type, wallIndex, offset, width: 0.9, height: 2, sillHeight: 0, swing: 'NONE' });
const level = (id: string, name: string, sortOrder: number) => ({ id, name, sortOrder, elevation: sortOrder * 3 });
const connection = (id: string, a: string, oa: string | null, b: string | null, ob: string | null, stale = false) =>
  ({ id, kind: 'DOOR', openingAId: oa, openingBId: ob, params: null, source: 'CAPTURE', spaceAId: a, spaceBId: b, stale });

const base = {
  id: 'h1', name: 'My flat', customName: null, createdAt: '2026-11-08T10:00:00Z', updatedAt: '2026-11-08T10:00:00Z',
  levels: [level('l2', 'Upstairs', 2), level('l1', 'Ground', 1), level('l0', 'Cellar', 0)],
  spaces: [
    space('s-a', 'l1', 0, 0, { roomType: 'LIVING', openings: [door('da', 1, 1), door('wa', 0, 1.2, 'WINDOW')] }),
    space('s-b', 'l1', 4, 0, { roomType: 'BATHROOM', openings: [door('db', 3, 1)], structures: [
      { id: 'w1', kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 2, depth: 0.1, rotationY: 0 },
      { id: 'w2', kind: 'WALL', shape: 'RECT', x: 1, z: 2, width: 1, depth: 0.1, rotationY: 0, drop: 0.3 },
    ] }),
    space('s-c', 'l1', 0, 0, { placed: false, w: 2, d: 2 }),
    space('s-i', 'l1', 0, 0, { invalid: true }),
    space('s-u', 'l2', 0, 0),
  ],
  connections: [connection('c1', 's-a', 'da', 's-b', 'db'), connection('c2', 's-a', 'da', null, null), connection('c3', 's-a', 'da', 's-b', 'db', true)],
};
const home = base as unknown as HomeDetail;
const input = base as unknown as HomePlanInput;
const WIDTH = 340, HEIGHT = 272;

const tapHandler = () => lastGestureWith('Tap', 'maxDistance')!.handlers as Record<string, (...args: unknown[]) => void>;
/** The screen point (zoom 1, no pan) of a home-frame point on level l1. */
function screenOf(point: [number, number], levelId = 'l1', source: HomePlanInput = input): [number, number] {
  const plan = homePlan(source, levelId);
  const p = fitProjection(plan.extent!, WIDTH, HEIGHT);
  return [p.origin[0] + point[0] * p.pixelsPerMetre, p.origin[1] + point[1] * p.pixelsPerMetre];
}
const tapAt = async (point: [number, number]) => { await act(() => { tapHandler().onEnd!({ x: point[0], y: point[1] }, true); }); };
/** The string inside an SVG text node (react-native-svg wraps it in a TSpan element). */
const textOf = (node: { props: { children?: unknown } }): unknown => {
  const child = node.props.children as { props?: { children?: unknown } } | string | undefined;
  return typeof child === 'object' && child?.props ? child.props.children : child;
};
const stroke = (value: string) => ({ type: 0, payload: (processColor(value) as number) >>> 0 });

beforeEach(async () => {
  await AsyncStorage.clear(); queryClient.clear(); jest.clearAllMocks();
  resetGestures(); resetSharedValues(); resetAnimationLog(); setReducedMotion(false);
  jest.spyOn(ActionSheetIOS, 'showActionSheetWithOptions').mockImplementation(() => {});
  queryClient.setDefaultOptions({ queries: { retry: false } });
  await i18n.changeLanguage('en');
  useSession.setState({ status: 'authenticated', principal: { id: 'customer', role: 'END_USER', email: 't@example.com' } });
  (useMe as jest.Mock).mockReturnValue({ data: { role: 'END_USER', onboardingSeenMobile: true, entitlements: {} } });
  (useLocalSearchParams as jest.Mock).mockReturnValue({ id: 'h1' });
});
afterEach(async () => { await cleanup(); queryClient.clear(); jest.restoreAllMocks(); setReducedMotion(false); });

describe('HomeFloorPlan drawing', () => {
  it('draws a path per placed and unplaced valid room, none for an invalid one, on the default level', async () => {
    const screen = await render(<HomeFloorPlan home={home} />);
    expect(screen.getByTestId('home-floor-plan')).toBeTruthy();
    for (const id of ['s-a', 's-b', 's-c']) expect(screen.getByTestId(`home-plan-room-${id}`)).toBeTruthy();
    expect(screen.queryByTestId('home-plan-room-s-i')).toBeNull();
    expect(screen.queryByTestId('home-plan-room-s-u')).toBeNull();
  });
  it('skips an empty lowest level for the default', async () => {
    const screen = await render(<HomeFloorPlan home={home} />);
    expect(screen.getByTestId('home-plan-level-l1').props.accessibilityState).toEqual({ selected: true });
    expect(screen.getByTestId('home-plan-level-l0').props.accessibilityState).toEqual({ selected: false });
  });
  it('shows the level control only with two or more levels, and switches the drawn rooms', async () => {
    const screen = await render(<HomeFloorPlan home={home} />);
    expect(screen.getAllByRole('tab')).toHaveLength(3);
    expect(screen.getAllByRole('tab').every((tab) => tab.props.style.minHeight >= 44)).toBe(true);
    await fireEvent.press(screen.getByTestId('home-plan-level-l2'));
    expect(screen.getByTestId('home-plan-room-s-u')).toBeTruthy();
    expect(screen.queryByTestId('home-plan-room-s-a')).toBeNull();
    expect(screen.getByTestId('home-plan-level-l2').props.accessibilityState).toEqual({ selected: true });
    expect(screen.getByTestId('home-floor-plan').props.accessibilityLabel).toBe('Floor plan: Upstairs, 1 room');
    await fireEvent.press(screen.getByTestId('home-plan-level-l0'));
    expect(screen.getByText('No rooms to draw on this floor.')).toBeTruthy();
    const single = await render(<HomeFloorPlan home={{ ...home, levels: [level('l1', 'Ground', 1)] } as unknown as HomeDetail} />);
    expect(single.queryAllByRole('tab')).toHaveLength(0);
  });
  it('is one accessible element with a label counting placed valid rooms and a hint, in both languages', async () => {
    const screen = await render(<HomeFloorPlan home={home} />);
    const plan = screen.getByTestId('home-floor-plan');
    expect(plan.props.accessible).toBe(true);
    expect(plan.props.accessibilityLabel).toBe('Floor plan: Ground, 2 rooms, 1 not placed');
    expect(plan.props.accessibilityHint).toBe('Use the list of rooms below to open a room.');
    await i18n.changeLanguage('tr');
    await screen.rerender(<HomeFloorPlan home={{ ...home }} />);
    expect(screen.getByTestId('home-floor-plan').props.accessibilityLabel).toBe('Kat planı: Ground, 2 oda, 1 yerleşmedi');
  });
  it('tags unplaced rooms, draws them dashed, and draws walls, doors, windows, links and the entrance', async () => {
    const screen = await render(<HomeFloorPlan home={home} />);
    expect(textOf(screen.getByTestId('home-plan-tag-s-c'))).toBe('Not placed');
    expect(screen.queryByTestId('home-plan-tag-s-a')).toBeNull();
    expect(screen.getByTestId('home-plan-room-s-c').props.strokeDasharray).toEqual(['6', '4']);
    expect(screen.getByTestId('home-plan-wall-w1').props.strokeDasharray).toBeUndefined();
    expect(screen.getByTestId('home-plan-wall-w2').props.strokeDasharray).toEqual(['6', '4']);
    expect(screen.getAllByTestId(/^home-plan-link-/)).toHaveLength(1);
    expect(screen.getByTestId('home-plan-entrance-c2')).toBeTruthy();
    expect(textOf(screen.getByTestId('home-plan-label-s-a'))).toBe('S-A');
  });
  it('highlights the selected room and outlines overlapping rooms in orange', async () => {
    const overlapping = { ...base, spaces: [space('s-a', 'l1', 0, 0), space('s-d', 'l1', 1, 0), space('s-e', 'l1', 20, 0)] } as unknown as HomeDetail;
    const screen = await render(<HomeFloorPlan home={overlapping} selectedSpaceId="s-e" />);
    expect(screen.getByTestId('home-plan-room-s-a').props.stroke).toEqual(stroke(colors.warning));
    expect(screen.getByTestId('home-plan-room-s-d').props.stroke).toEqual(stroke(colors.warning));
    expect(screen.getByTestId('home-plan-room-s-e').props.stroke).toEqual(stroke(colors.copper[600]));
  });
  it('renders nothing when every room is invalid', async () => {
    const invalid = { ...base, spaces: [space('s-i', 'l1', 0, 0, { invalid: true })] } as unknown as HomeDetail;
    const screen = await render(<HomeFloorPlan home={invalid} />);
    expect(screen.queryByTestId('home-floor-plan')).toBeNull();
  });
});

describe('HomeFloorPlan shared walls (P3-3f)', () => {
  const pair = (gap: number) => ({ ...base, spaces: [space('s-a', 'l1', 0, 0), space('s-b', 'l1', 4 + gap, 0)] }) as unknown as HomeDetail;
  it('draws one poche body between two rooms 0.20 m apart, lighter when the faces are only 0.07 m apart, none beyond 0.30 m', async () => {
    const normal = await render(<HomeFloorPlan home={pair(0.2)} />);
    expect(normal.getAllByTestId('home-plan-shared-wall')).toHaveLength(1);
    expect(normal.getByTestId('home-plan-shared-wall').props.fillOpacity).toBe(1);
    await cleanup();
    const low = await render(<HomeFloorPlan home={pair(0.07)} />);
    expect(low.getByTestId('home-plan-shared-wall').props.fillOpacity).toBe(0.35);
    await cleanup();
    const far = await render(<HomeFloorPlan home={pair(0.6)} />);
    expect(far.queryByTestId('home-plan-shared-wall')).toBeNull();
  });
});

describe('HomeFloorPlan shared walls with a door (P3-3f)', () => {
  const withDoor = (opening: object) => ({ ...base, spaces: [space('s-a', 'l1', 0, 0, { openings: [{ ...door('d1', 1, 1), ...opening }] }), space('s-b', 'l1', 4.2, 0)] }) as unknown as HomeDetail;
  /** The extent of a polygon's points along the wall (the plan's longer side), in pixels. */
  const along = (path: string) => {
    const n = path.match(/-?\d+(\.\d+)?/g)!.map(Number); // react-native-svg turns the points into a path "M x y x y ... z"
    const xs = n.filter((_, i) => i % 2 === 0), ys = n.filter((_, i) => i % 2 === 1);
    const horizontal = Math.max(...xs) - Math.min(...xs) > Math.max(...ys) - Math.min(...ys);
    return horizontal ? [Math.min(...xs), Math.max(...xs)] as const : [Math.min(...ys), Math.max(...ys)] as const;
  };
  it('cuts the doorway out of the body: two solid spans (1 m, the 0.9 m door, 1.1 m) and a high window leaves it whole', async () => {
    const screen = await render(<HomeFloorPlan home={withDoor({})} />);
    const spans = screen.getAllByTestId('home-plan-shared-wall').map((s) => along(s.props.d)).sort((p, q) => p[0] - q[0]);
    expect(spans).toHaveLength(2);
    const scale = spans[0]![1] - spans[0]![0]; // pixels per metre (the first span is 1 m)
    expect((spans[1]![0] - spans[0]![1]) / scale).toBeCloseTo(0.9, 1);
    expect((spans[1]![1] - spans[1]![0]) / scale).toBeCloseTo(1.1, 1);
    await cleanup();
    const high = await render(<HomeFloorPlan home={withDoor({ type: 'WINDOW', sillHeight: 1.5, height: 0.6 })} />);
    expect(high.getAllByTestId('home-plan-shared-wall')).toHaveLength(1);
  });
});

describe('HomeFloorPlan onPlanPress and levelId', () => {
  it('reports the tapped plan point in metres instead of a room press, and not during a multi-touch', async () => {
    const onPlanPress = jest.fn(), onRoomPress = jest.fn();
    await render(<HomeFloorPlan home={home} onPlanPress={onPlanPress} onRoomPress={onRoomPress} />);
    await tapAt(screenOf([1, 1]));
    expect(onPlanPress).toHaveBeenCalledTimes(1);
    expect(onPlanPress.mock.calls[0]![0][0]).toBeCloseTo(1, 6);
    expect(onPlanPress.mock.calls[0]![0][1]).toBeCloseTo(1, 6);
    await tapAt(screenOf([2.5, 0.75]));
    expect(onPlanPress.mock.calls[1]![0][0]).toBeCloseTo(2.5, 6);
    expect(onPlanPress.mock.calls[1]![0][1]).toBeCloseTo(0.75, 6);
    expect(onRoomPress).not.toHaveBeenCalled();
    onPlanPress.mockClear();
    await act(() => { tapHandler().onTouchesDown!({ numberOfTouches: 2 }); });
    await tapAt(screenOf([1, 1]));
    expect(onPlanPress).not.toHaveBeenCalled();
  });
  it('a controlled levelId shows that level and hides the level tabs', async () => {
    const screen = await render(<HomeFloorPlan home={home} levelId="l2" />);
    expect(screen.queryByTestId('home-plan-level-l1')).toBeNull();
    expect(screen.queryByTestId('home-plan-level-l2')).toBeNull();
    expect(screen.getByTestId('home-plan-room-s-u')).toBeTruthy();
    expect(screen.queryByTestId('home-plan-room-s-a')).toBeNull();
  });
  it('without the props the tabs and room taps behave as before', async () => {
    const onRoomPress = jest.fn();
    const screen = await render(<HomeFloorPlan home={home} onRoomPress={onRoomPress} />);
    expect(screen.getByTestId('home-plan-level-l1')).toBeTruthy();
    await tapAt(screenOf([1, 1]));
    expect(onRoomPress).toHaveBeenCalledWith('s-a');
  });
});

describe('HomeFloorPlan gestures', () => {
  it('reports a tap through the hit test: the room under the point, the smaller one when nested, nothing on empty space or an invalid room', async () => {
    const onRoomPress = jest.fn();
    await render(<HomeFloorPlan home={home} onRoomPress={onRoomPress} />);
    await tapAt(screenOf([1, 1]));
    expect(onRoomPress).toHaveBeenLastCalledWith('s-a');
    await tapAt(screenOf([6, 1]));
    expect(onRoomPress).toHaveBeenLastCalledWith('s-b');
    onRoomPress.mockClear();
    await tapAt([1, 1]);
    expect(onRoomPress).not.toHaveBeenCalled();
  });
  it('maps taps through pinch and pan, and ignores a tap while pinching or after a two-finger touch', async () => {
    const onRoomPress = jest.fn();
    await render(<HomeFloorPlan home={home} onRoomPress={onRoomPress} />);
    const pinch = lastGesture('Pinch')!.handlers as Record<string, (event?: object) => void>;
    const pan = lastGestureWith('Pan', 'minPointers')!.handlers as Record<string, (event?: object) => void>;
    const at = screenOf([1, 1]);
    await act(() => { pinch.onStart!(); pinch.onUpdate!({ scale: 2 }); });
    await tapAt(at);
    expect(onRoomPress).not.toHaveBeenCalled(); // pinching
    await act(() => { pinch.onFinalize!(); });
    const zoom = sharedValues[0]!.value as number;
    expect(zoom).toBe(2);
    // Under zoom 2 about the centre the original screen point moved to c + 2 (p - c).
    const zoomed: [number, number] = [WIDTH / 2 + 2 * (at[0] - WIDTH / 2), HEIGHT / 2 + 2 * (at[1] - HEIGHT / 2)];
    await tapAt(zoomed);
    expect(onRoomPress).toHaveBeenLastCalledWith('s-a');
    await act(() => { pan.onStart!(); pan.onUpdate!({ translationX: 30, translationY: -20 }); });
    expect([sharedValues[2]!.value, sharedValues[3]!.value]).toEqual([30, -20]);
    onRoomPress.mockClear();
    await tapAt([zoomed[0] + 30, zoomed[1] - 20]);
    expect(onRoomPress).toHaveBeenLastCalledWith('s-a');
    // A second finger during the touch cancels the tap.
    onRoomPress.mockClear();
    await act(() => { tapHandler().onTouchesDown!({ numberOfTouches: 2 }); });
    await tapAt([zoomed[0] + 30, zoomed[1] - 20]);
    expect(onRoomPress).not.toHaveBeenCalled();
  });
  it('a double tap has a 250 ms window and does not select a room', async () => {
    const onRoomPress = jest.fn();
    await render(<HomeFloorPlan home={home} onRoomPress={onRoomPress} />);
    const record = lastGestureWith('Tap', 'numberOfTaps')!;
    expect(record.config.maxDelay).toEqual([250]);
    await act(() => { (record.handlers as Record<string, (...args: unknown[]) => void>).onEnd!({ x: screenOf([1, 1])[0], y: screenOf([1, 1])[1] }, true); });
    expect(onRoomPress).not.toHaveBeenCalled();
  });
  it('reports a second finger and releases it when a finger lifts', async () => {
    const onMultiTouch = jest.fn();
    await render(<HomeFloorPlan home={home} onMultiTouch={onMultiTouch} />);
    const watch = lastGesture('Manual')!.handlers as Record<string, (event?: object) => void>;
    await act(() => { watch.onTouchesDown!({ numberOfTouches: 1 }); });
    expect(onMultiTouch).not.toHaveBeenCalled();
    await act(() => { watch.onTouchesDown!({ numberOfTouches: 2 }); });
    expect(onMultiTouch).toHaveBeenLastCalledWith(true);
    await act(() => { watch.onTouchesUp!({ numberOfTouches: 2, changedTouches: [{}] }); });
    expect(onMultiTouch).toHaveBeenLastCalledWith(false);
  });
  it('double tap resets the camera, animated unless reduced motion is on; the reset button appears off the start camera', async () => {
    const screen = await render(<HomeFloorPlan home={home} />);
    const pinch = lastGesture('Pinch')!.handlers as Record<string, (event?: object) => void>;
    await act(() => { pinch.onStart!(); pinch.onUpdate!({ scale: 3 }); pinch.onFinalize!(); });
    await screen.rerender(<HomeFloorPlan home={home} />); // the mocked reaction runs after a commit
    expect(screen.getByTestId('home-plan-reset')).toBeTruthy();
    const doubleTap = lastGestureWith('Tap', 'numberOfTaps')!.handlers as Record<string, (...args: unknown[]) => void>;
    await act(() => { doubleTap.onEnd!({}, true); });
    expect(animationLog.length).toBeGreaterThan(0);
    expect(sharedValues.slice(0, 4).map((v) => v.value)).toEqual([1, 1, 0, 0]);
    await screen.rerender(<HomeFloorPlan home={home} />);
    expect(screen.queryByTestId('home-plan-reset')).toBeNull();
    await act(() => { pinch.onStart!(); pinch.onUpdate!({ scale: 3 }); pinch.onFinalize!(); });
    resetAnimationLog();
    setReducedMotion(true);
    await screen.rerender(<HomeFloorPlan home={home} />);
    const again = lastGestureWith('Tap', 'numberOfTaps')!.handlers as Record<string, (...args: unknown[]) => void>;
    await act(() => { again.onEnd!({}, true); });
    expect(animationLog).toEqual([]);
    expect(sharedValues[0]!.value).toBe(1);
  });
});

describe('Home screen with the plan', () => {
  function mockHome(detail: unknown = home) {
    (client.GET as jest.Mock).mockImplementation(async (path: string) => (path === '/api/v1/homes/{id}' ? ok(detail) : ok([])));
  }
  it('shows the plan in a card at the top; a room tap opens the same action list as the row; an invalid room cannot be tapped', async () => {
    mockHome();
    const screen = await render(<HomeScreen />, { wrapper });
    await waitFor(() => expect(screen.getByTestId('home-plan-card')).toBeTruthy());
    expect(screen.getByTestId('home-floor-plan')).toBeTruthy();
    await tapAt(screenOf([1, 1]));
    const labels = jest.mocked(ActionSheetIOS.showActionSheetWithOptions).mock.calls.at(-1)![0].options;
    expect(labels).toEqual(['Openings and walls', 'Open in editor', 'Rename', 'Cancel']);
    expect(screen.queryByTestId('home-plan-room-s-i')).toBeNull();
    jest.mocked(ActionSheetIOS.showActionSheetWithOptions).mockClear();
    await tapAt(screenOf([30, 30]));
    expect(ActionSheetIOS.showActionSheetWithOptions).not.toHaveBeenCalled();
  });
  it('turns the screen scroll off while two fingers are on the plan', async () => {
    mockHome();
    const screen = await render(<HomeScreen />, { wrapper });
    await waitFor(() => expect(screen.getByTestId('home-plan-card')).toBeTruthy());
    expect(screen.getByTestId('home-scroll').props.scrollEnabled).toBe(true);
    const watch = lastGesture('Manual')!.handlers as Record<string, (event?: object) => void>;
    await act(() => { watch.onTouchesDown!({ numberOfTouches: 2 }); });
    expect(screen.getByTestId('home-scroll').props.scrollEnabled).toBe(false);
    await act(() => { watch.onFinalize!(); });
    expect(screen.getByTestId('home-scroll').props.scrollEnabled).toBe(true);
  });
  it('still lists the rooms when every room is invalid (no plan)', async () => {
    mockHome({ ...base, spaces: [space('s-i', 'l1', 0, 0, { invalid: true })], connections: [] });
    const screen = await render(<HomeScreen />, { wrapper });
    await waitFor(() => expect(screen.getByTestId('home-room-s-i')).toBeTruthy());
    expect(screen.queryByTestId('home-floor-plan')).toBeNull();
  });
});

describe('My Rooms thumbnails', () => {
  const summaries = (updatedAt: string) => [{ id: 'h1', name: 'My flat', levelCount: 3, spaceCount: 2, primaryRoomId: 'r-s-a', updatedAt }];
  const rooms = [
    { id: 'r-s-a', name: 'A', homeId: 'h1', spaceId: 's-a', source: 'CAPTURE', updatedAt: '2026-10-10' },
    { id: 'r-s-b', name: 'B', homeId: 'h1', spaceId: 's-b', source: 'CAPTURE', updatedAt: '2026-10-10' },
  ];
  const detailCalls = () => jest.mocked(client.GET).mock.calls.filter((call) => call[0] === '/api/v1/homes/{id}').length;
  function mockAll(detail: () => Promise<unknown>, updatedAt = '2026-11-08T10:00:00Z') {
    (client.GET as jest.Mock).mockImplementation(async (path: string) => {
      if (path === '/api/v1/rooms') return ok(rooms);
      if (path === '/api/v1/designs') return ok([]);
      if (path === '/api/v1/homes') return ok(summaries(updatedAt));
      if (path === '/api/v1/homes/{id}') return detail();
      return ok([]);
    });
  }
  it('shows a house icon while the home loads, then outlines of the placed valid rooms of the default level only', async () => {
    let release!: () => void;
    mockAll(() => new Promise((resolve) => { release = () => resolve(ok(home)); }));
    const screen = await render(<RoomsScreen />, { wrapper });
    await waitFor(() => expect(screen.getByTestId('home-section-h1')).toBeTruthy());
    expect(screen.getByTestId('home-thumb-icon-h1')).toBeTruthy();
    expect(screen.queryByTestId('home-thumb-h1')).toBeNull();
    await act(async () => { release(); });
    await waitFor(() => expect(screen.getByTestId('home-thumb-h1')).toBeTruthy());
    expect(screen.queryByTestId('home-thumb-icon-h1')).toBeNull();
    expect(screen.getByTestId('home-thumb-room-s-a')).toBeTruthy();
    expect(screen.getByTestId('home-thumb-room-s-b')).toBeTruthy();
    expect(screen.queryByTestId('home-thumb-room-s-c')).toBeNull(); // unplaced
    expect(screen.queryByTestId('home-thumb-room-s-i')).toBeNull(); // invalid
    expect(screen.queryByTestId('home-thumb-room-s-u')).toBeNull(); // another level
    expect(screen.getByTestId('home-thumb-h1').props.accessible).toBe(false);
    expect(screen.getByTestId('home-thumb-h1').props.style).toMatchObject({ width: 64, height: 48 });
  });
  it('shares the home cache: opening the home screen after a thumbnail load does not refetch', async () => {
    mockAll(async () => ok(home));
    const thumbs = await render(<RoomsScreen />, { wrapper });
    await waitFor(() => expect(thumbs.getByTestId('home-thumb-h1')).toBeTruthy());
    expect(detailCalls()).toBe(1);
    await thumbs.unmount();
    const screen = await render(<HomeScreen />, { wrapper });
    await waitFor(() => expect(screen.getByTestId('home-floor-plan')).toBeTruthy());
    expect(detailCalls()).toBe(1);
  });
  it('keeps the house icon when the home cannot be loaded, without an error text', async () => {
    mockAll(async () => { throw new Error('offline'); });
    const screen = await render(<RoomsScreen />, { wrapper });
    await waitFor(() => expect(detailCalls()).toBeGreaterThan(0));
    await waitFor(() => expect(screen.getByTestId('home-thumb-icon-h1')).toBeTruthy());
    expect(screen.queryByTestId('home-thumb-h1')).toBeNull();
    expect(screen.queryByText('The rooms could not be loaded.')).toBeNull();
  });
  it('refetches the home when its summary updatedAt changes, and reads it once otherwise', async () => {
    mockAll(async () => ok(home));
    const screen = await render(<RoomsScreen />, { wrapper });
    await waitFor(() => expect(screen.getByTestId('home-thumb-h1')).toBeTruthy());
    expect(detailCalls()).toBe(1);
    await act(async () => { queryClient.setQueryData(homesKey, summaries('2026-11-08T10:00:00Z')); });
    expect(detailCalls()).toBe(1);
    await act(async () => { queryClient.setQueryData(homesKey, summaries('2026-11-09T10:00:00Z')); });
    await waitFor(() => expect(detailCalls()).toBe(2));
  });
});

describe('HomeFloorPlan stairs (P3-6b)', () => {
  const stairParams = { version: 1, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25 };
  const stairHome = (params: unknown) => ({
    ...base,
    levels: [{ ...level('l2', 'Upstairs', 2), elevation: 2.8 }, { ...level('l1', 'Ground', 1), elevation: 0 }],
    spaces: [space('s-a', 'l1', 0, 0, { roomType: 'LIVING' }), space('s-u', 'l2', 0, 0)],
    connections: [{ ...connection('st1', 's-a', null, 's-u', null), kind: 'STAIR', params }],
  }) as unknown as HomeDetail;

  it('lower level: solid outline, Up label, a break, no link dot, count in the label', async () => {
    const screen = await render(<HomeFloorPlan home={stairHome(stairParams)} />);
    expect(screen.getByTestId('home-plan-stair-st1')).toBeTruthy();
    expect(textOf(screen.getByTestId('home-plan-stair-label-st1'))).toBe('Up');
    expect(screen.getByTestId('home-plan-stair-break-st1')).toBeTruthy();
    expect(screen.getByTestId('home-plan-stair-outline-st1').props.strokeDasharray).toBeFalsy();
    expect(screen.queryByTestId('home-plan-link-st1')).toBeNull();
    expect(screen.getByTestId('home-floor-plan').props.accessibilityLabel).toBe('Floor plan: Ground, 1 room, 1 staircase');
  });
  it('upper level: Down label, dashed outline, no break', async () => {
    const screen = await render(<HomeFloorPlan home={stairHome(stairParams)} />);
    await act(() => { fireEvent.press(screen.getByTestId('home-plan-level-l2')); });
    expect(textOf(screen.getByTestId('home-plan-stair-label-st1'))).toBe('Down');
    expect(screen.queryByTestId('home-plan-stair-break-st1')).toBeNull();
    expect(screen.getByTestId('home-floor-plan').props.accessibilityLabel).toContain('1 staircase');
    expect(screen.getByTestId('home-plan-stair-outline-st1').props.strokeDasharray).toBeTruthy();
  });
  it('upper level: draws the stairwell outline solid; lower level none', async () => {
    const screen = await render(<HomeFloorPlan home={stairHome(stairParams)} />);
    expect(screen.queryByTestId('home-plan-stairwell-st1-0')).toBeNull();
    await act(() => { fireEvent.press(screen.getByTestId('home-plan-level-l2')); });
    const ring = screen.getByTestId('home-plan-stairwell-st1-0');
    expect(ring.props.strokeWidth).toBe(1.5);
    expect(ring.props.strokeDasharray).toBeFalsy();
  });
  it('has the STAIRWELL_UNDER_WALL warning text in en and tr', () => {
    expect(en.homes.stairs.editor.warn.STAIRWELL_UNDER_WALL).toBe('The stairwell opening lies under an upper-floor wall; consult a structural engineer.');
    expect(tr.homes.stairs.editor.warn.STAIRWELL_UNDER_WALL).toBe('Merdiven boşluğu üst kattaki bir duvarın altına denk geliyor; statik mühendis görüşü gerekir.');
  });
  it('puts the break at the front of the first tread at or above 1.2 m (14 risers of 0.2 m)', async () => {
    const h = stairHome(stairParams);
    const [stair] = homePlan(h as unknown as HomePlanInput, 'l1').stairs;
    if (stair?.role !== 'up') throw new Error('expected an up stair');
    // Tread i (0-based) tops out at (i + 1) * 0.2 m, so the sixth tread (index 5) is the first at 1.2 m.
    expect(stair.treadLines).toHaveLength(13);
    expect(stair.breakLine).toEqual([stair.treadLines[5]!.a, stair.treadLines[5]!.b]);
    expect(stair.treadLines.map((l) => l.dashed)).toEqual(stair.treadLines.map((_, i) => i > 5));
    const screen = await render(<HomeFloorPlan home={h} />);
    const nums = (screen.getByTestId('home-plan-stair-break-st1').props.d as string).match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g)!.map(Number);
    const first = nums.slice(0, 2), last = nums.slice(-2);
    const a = screenOf(stair.breakLine![0] as [number, number], 'l1', h as unknown as HomePlanInput);
    const b = screenOf(stair.breakLine![1] as [number, number], 'l1', h as unknown as HomePlanInput);
    expect(first![0]).toBeCloseTo(a[0], 5); expect(first![1]).toBeCloseTo(a[1], 5);
    expect(last![0]).toBeCloseTo(b[0], 5); expect(last![1]).toBeCloseTo(b[1], 5);
  });
  it('malformed params draw nothing', async () => {
    const screen = await render(<HomeFloorPlan home={stairHome({ version: 1, type: 'STRAIGHT' })} />);
    expect(screen.queryByTestId('home-plan-stair-st1')).toBeNull();
    expect(screen.getByTestId('home-floor-plan').props.accessibilityLabel).toBe('Floor plan: Ground, 1 room');
  });
});

it('omits the stair legend on a floor without stairs', async () => {
  const screen = await render(<HomeFloorPlan home={home} />);
  expect(screen.queryByText(en.homes.plan.stairProjectionLegend)).toBeNull();
  expect(screen.queryByText(en.homes.plan.stairWellLegend)).toBeNull();
});
