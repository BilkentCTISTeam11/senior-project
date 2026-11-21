import { act, cleanup, render } from '@testing-library/react-native';
import { homePlan, type HomePlanInput } from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import { HomeFloorPlan, fitProjection } from '../rooms/HomeFloorPlan';
import type { HomeDetail } from '../capture/homeCapture.api';
import { fakeStateManager, lastGesture, lastGestureWith, resetGestures, resetSharedValues } from '../test-utils/gestureMocks';
import i18n from '../i18n';

jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());

const square = [[0, 0], [6, 0], [6, 3], [0, 3]];
const space = (id: string, levelId: string, name: string) => ({
  id, levelId, kind: 'ROOM', roomType: null, elevation: 0, rotationY: 0, x: 0, z: 0, placed: true,
  room: { id: `r-${id}`, name, invalid: false, ceilingHeight: 2.6, floorPolygon: square, openings: [], structures: [], structureOpenings: [] },
});
const stairParams = { version: 1, type: 'STRAIGHT', origin: [0.2, 0.5], direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.27 };
const homeWith = (params: object | null = stairParams) => ({
  id: 'h1', name: 'Flat', customName: null, createdAt: '2026-11-08T10:00:00Z', updatedAt: '2026-11-08T10:00:00Z',
  levels: [{ id: 'l2', name: 'Upstairs', elevation: 2.8, sortOrder: 1 }, { id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }],
  spaces: [space('s-a', 'l1', 'Atelier'), space('s-b', 'l2', 'Bedroom')],
  connections: [{ id: 'cs1', kind: 'STAIR', openingAId: null, openingBId: null, params, source: 'USER', spaceAId: 's-a', spaceBId: 's-b', stale: false }],
});
const home = homeWith() as unknown as HomeDetail;
const input = homeWith() as unknown as HomePlanInput;
const WIDTH = 340, HEIGHT = 272;
const plan = homePlan(input, 'l1');
const footprint = plan.stairs.find((s) => s.connectionId === 'cs1')!.footprint;
const projection = fitProjection(plan.extent!, WIDTH, HEIGHT);
const toScreen = (p: Vec2): Vec2 => [projection.origin[0] + p[0] * projection.pixelsPerMetre, projection.origin[1] + p[1] * projection.pixelsPerMetre];
const centre: Vec2 = [
  footprint.reduce((sum, p) => sum + p[0], 0) / footprint.length,
  footprint.reduce((sum, p) => sum + p[1], 0) / footprint.length,
];
/** The first vertex of an SVG path `d` string (`M x y …`). */
const firstPoint = (d: string): [number, number] => { const [x, y] = d.slice(1).split(' ').map(Number); return [x!, y!]; };
type Handlers = Record<string, (...args: unknown[]) => void>;
const dragPan = () => lastGestureWith('Pan', 'manualActivation')!.handlers as unknown as Handlers;
const touches = (points: Vec2[]) => ({
  numberOfTouches: points.length,
  changedTouches: [{ id: 0, x: points.at(-1)?.[0] ?? 0, y: points.at(-1)?.[1] ?? 0 }],
  allTouches: points.map((p, id) => ({ id, x: p[0], y: p[1] })),
});

beforeEach(async () => { resetGestures(); resetSharedValues(); await i18n.changeLanguage('en'); });
afterEach(async () => { await cleanup(); });

describe('HomeFloorPlan fitExtent', () => {
  it('fits to the given extent, so the projection does not change when stairs (and so the level extent) change', async () => {
    const fitExtent = { minX: -2, minZ: -2, maxX: 9, maxZ: 7 };
    const screen = await render(<HomeFloorPlan home={home} levelId="l1" fitExtent={fitExtent} />);
    const before = screen.getByTestId('home-plan-room-s-a').props.d;
    const expected = fitProjection(fitExtent, WIDTH, HEIGHT);
    const first = square[0]! as [number, number];
    expect(firstPoint(before)[0]).toBeCloseTo(expected.origin[0] + first[0] * expected.pixelsPerMetre, 6);
    expect(firstPoint(before)[1]).toBeCloseTo(expected.origin[1] + first[1] * expected.pixelsPerMetre, 6);
    const moved = homeWith({ ...stairParams, origin: [4.5, 2], riserCount: 20 }) as unknown as HomeDetail;
    await screen.rerender(<HomeFloorPlan home={moved} levelId="l1" fitExtent={fitExtent} />);
    expect(screen.getByTestId('home-plan-room-s-a').props.d).toBe(before);
    await screen.rerender(<HomeFloorPlan home={moved} levelId="l1" fitExtent={{ ...fitExtent }} />);
    expect(screen.getByTestId('home-plan-room-s-a').props.d).toBe(before);
  });
  it('without fitExtent the level extent is used as before', async () => {
    const screen = await render(<HomeFloorPlan home={home} levelId="l1" />);
    const first = square[0]! as [number, number];
    const point = firstPoint(screen.getByTestId('home-plan-room-s-a').props.d);
    expect(point[0]).toBeCloseTo(projection.origin[0] + first[0] * projection.pixelsPerMetre, 6);
    expect(point[1]).toBeCloseTo(projection.origin[1] + first[1] * projection.pixelsPerMetre, 6);
  });
});

describe('HomeFloorPlan stair drag', () => {
  it('builds the drag pan only with onStairDrag, and keeps the old composition otherwise', async () => {
    await render(<HomeFloorPlan home={home} levelId="l1" />);
    expect(lastGesture('Exclusive')!.children!.map((c) => c.kind)).toEqual(['Tap', 'Tap']);
    resetGestures();
    await render(<HomeFloorPlan home={home} levelId="l1" onStairDrag={jest.fn()} dragStairId="cs1" />);
    expect(lastGesture('Exclusive')!.children!.map((c) => c.kind)).toEqual(['Pan', 'Tap', 'Tap']);
  });
  it('fails a touch outside the footprint and one with a second finger; never activates there', async () => {
    const onStairDrag = jest.fn();
    await render(<HomeFloorPlan home={home} levelId="l1" onStairDrag={onStairDrag} dragStairId="cs1" />);
    const outside = fakeStateManager();
    await act(() => { dragPan().onTouchesDown!(touches([toScreen([5.5, 2.8])]), outside); });
    expect(outside.fail).toHaveBeenCalledTimes(1);
    expect(outside.activate).not.toHaveBeenCalled();
    const two = fakeStateManager();
    await act(() => { dragPan().onTouchesDown!(touches([toScreen(centre), toScreen([5, 2.5])]), two); });
    expect(two.fail).toHaveBeenCalledTimes(1);
    expect(two.activate).not.toHaveBeenCalled();
    expect(onStairDrag).not.toHaveBeenCalled();
  });
  it('fails every touch when the stair id is unknown', async () => {
    await render(<HomeFloorPlan home={home} levelId="l1" onStairDrag={jest.fn()} dragStairId="nope" />);
    const manager = fakeStateManager();
    await act(() => { dragPan().onTouchesDown!(touches([toScreen(centre)]), manager); });
    expect(manager.fail).toHaveBeenCalledTimes(1);
  });
  it('activates on the footprint and reports start, move and end with home points', async () => {
    const onStairDrag = jest.fn(), onScrollLock = jest.fn();
    await render(<HomeFloorPlan home={home} levelId="l1" onStairDrag={onStairDrag} dragStairId="cs1" onScrollLock={onScrollLock} />);
    const manager = fakeStateManager();
    const at = toScreen(centre);
    await act(() => { dragPan().onTouchesDown!(touches([at]), manager); });
    expect(manager.activate).toHaveBeenCalledTimes(1);
    expect(onScrollLock).toHaveBeenLastCalledWith(true);
    await act(() => { dragPan().onStart!({ x: at[0], y: at[1] }); });
    expect(onStairDrag).toHaveBeenCalledTimes(1);
    expect(onStairDrag.mock.calls[0]![1]).toBe('start');
    expect(onStairDrag.mock.calls[0]![0][0]).toBeCloseTo(centre[0], 6);
    expect(onStairDrag.mock.calls[0]![0][1]).toBeCloseTo(centre[1], 6);
    const next = toScreen([centre[0] + 0.5, centre[1] + 0.25]);
    await act(() => { dragPan().onUpdate!({ x: next[0], y: next[1] }); });
    expect(onStairDrag.mock.calls[1]![1]).toBe('move');
    expect(onStairDrag.mock.calls[1]![0][0]).toBeCloseTo(centre[0] + 0.5, 6);
    expect(onStairDrag.mock.calls[1]![0][1]).toBeCloseTo(centre[1] + 0.25, 6);
    await act(() => { dragPan().onEnd!({ x: next[0], y: next[1] }, true); dragPan().onFinalize!({}, true); });
    expect(onStairDrag.mock.calls.map((c) => c[1])).toEqual(['start', 'move', 'end']);
    expect(onStairDrag.mock.calls[2]![0][0]).toBeCloseTo(centre[0] + 0.5, 6);
    expect(onScrollLock).toHaveBeenLastCalledWith(false);
  });
  it('treats a touch within the 12 pt margin as a hit and one beyond it as a miss', async () => {
    await render(<HomeFloorPlan home={home} levelId="l1" onStairDrag={jest.fn()} dragStairId="cs1" />);
    const xs = footprint.map((p) => p[0]), zs = footprint.map((p) => p[1]);
    const rightEdge = toScreen([Math.max(...xs), centre[1]]);
    const near = fakeStateManager(), far = fakeStateManager();
    await act(() => { dragPan().onTouchesDown!(touches([[rightEdge[0] + 8, rightEdge[1]]]), near); });
    expect(near.activate).toHaveBeenCalledTimes(1);
    await act(() => { dragPan().onFinalize!({}, false); });
    await act(() => { dragPan().onTouchesDown!(touches([[rightEdge[0] + 20, rightEdge[1]]]), far); });
    expect(far.fail).toHaveBeenCalledTimes(1);
    expect(Math.min(...zs)).toBeLessThan(Math.max(...zs));
  });
  it('a second finger during the drag cancels it at the last position and releases the lock only once', async () => {
    const onStairDrag = jest.fn(), onScrollLock = jest.fn(), onMultiTouch = jest.fn();
    await render(<HomeFloorPlan home={home} levelId="l1" onStairDrag={onStairDrag} dragStairId="cs1" onScrollLock={onScrollLock} onMultiTouch={onMultiTouch} />);
    const manager = fakeStateManager();
    const at = toScreen(centre), next = toScreen([centre[0] + 0.3, centre[1]]);
    await act(() => { dragPan().onTouchesDown!(touches([at]), manager); dragPan().onStart!({ x: at[0], y: at[1] }); dragPan().onUpdate!({ x: next[0], y: next[1] }); });
    const second = fakeStateManager();
    await act(() => { dragPan().onTouchesDown!(touches([next, [20, 20]]), second); });
    expect(second.fail).toHaveBeenCalledTimes(1);
    expect(onStairDrag.mock.calls.map((c) => c[1])).toEqual(['start', 'move', 'cancel']);
    expect(onStairDrag.mock.calls[2]![0][0]).toBeCloseTo(centre[0] + 0.3, 6);
    // The gesture then finalises: nothing more is reported and the lock is released once.
    await act(() => { dragPan().onEnd!({ x: 20, y: 20 }, false); dragPan().onFinalize!({}, false); });
    expect(onStairDrag).toHaveBeenCalledTimes(3);
    expect(onScrollLock.mock.calls.map((c) => c[0])).toEqual([true, false]);
    expect(onMultiTouch.mock.calls.map((c) => c[0])).toEqual([true, false]);
  });
  it('a system cancel of an active drag reports cancel', async () => {
    const onStairDrag = jest.fn();
    await render(<HomeFloorPlan home={home} levelId="l1" onStairDrag={onStairDrag} dragStairId="cs1" />);
    const at = toScreen(centre);
    await act(() => { dragPan().onTouchesDown!(touches([at]), fakeStateManager()); dragPan().onStart!({ x: at[0], y: at[1] }); dragPan().onFinalize!({}, false); });
    expect(onStairDrag.mock.calls.map((c) => c[1])).toEqual(['start', 'cancel']);
  });
  it('lifting the finger ends the drag through the state manager', async () => {
    await render(<HomeFloorPlan home={home} levelId="l1" onStairDrag={jest.fn()} dragStairId="cs1" />);
    const manager = fakeStateManager(), at = toScreen(centre);
    await act(() => { dragPan().onTouchesDown!(touches([at]), manager); dragPan().onStart!({ x: at[0], y: at[1] }); dragPan().onTouchesUp!(touches([]), manager); });
    expect(manager.end).toHaveBeenCalledTimes(1);
  });
  it('the scroll lock stays on while a second finger is down after the drag ended, and plain taps still work with the drag on', async () => {
    const onScrollLock = jest.fn(), onPlanPress = jest.fn();
    await render(<HomeFloorPlan home={home} levelId="l1" onStairDrag={jest.fn()} dragStairId="cs1" onScrollLock={onScrollLock} onPlanPress={onPlanPress} />);
    const watch = lastGesture('Manual')!.handlers as unknown as Handlers;
    const at = toScreen(centre);
    await act(() => { watch.onTouchesDown!({ numberOfTouches: 2 }); });
    expect(onScrollLock).toHaveBeenLastCalledWith(true);
    await act(() => { dragPan().onTouchesDown!(touches([at]), fakeStateManager()); dragPan().onStart!({ x: at[0], y: at[1] }); dragPan().onFinalize!({}, true); });
    expect(onScrollLock.mock.calls.map((c) => c[0])).toEqual([true]);
    await act(() => { watch.onFinalize!(); });
    expect(onScrollLock.mock.calls.map((c) => c[0])).toEqual([true, false]);
    const tap = lastGestureWith('Tap', 'maxDistance')!.handlers as unknown as Handlers;
    await act(() => { tap.onEnd!({ x: at[0], y: at[1] }, true); });
    expect(onPlanPress).toHaveBeenCalledTimes(1);
  });
});
