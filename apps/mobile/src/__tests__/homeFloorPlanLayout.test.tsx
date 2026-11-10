import { act, cleanup, render } from '@testing-library/react-native';
import { homePlan, sharedWalls, type DollhouseInput } from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import { processColor } from 'react-native';
import type { SharedValue } from 'react-native-reanimated';
import { HomeFloorPlan, fitProjection } from '../rooms/HomeFloorPlan';
import type { PlacementLayoutView } from '../rooms/placementLayout';
import type { HomeDetail } from '../capture/homeCapture.api';
import { colors } from '../theme';
import { animatedPropsOf, fakeStateManager, lastGesture, lastGestureWith, resetAnimatedProps, resetGestures, resetSharedValues } from '../test-utils/gestureMocks';
import { playTouch, touches } from '../test-utils/panArbiter';
import { placementHome, planInputOf } from '../test-utils/placementHome';
import i18n from '../i18n';

jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());

type Handlers = Record<string, (...args: unknown[]) => void>;
const base = placementHome();
const extent = homePlan(planInputOf(base), 'l1').extent!;
const projection = fitProjection(extent, 340, 272);
const toScreen = (p: Vec2): Vec2 => [projection.origin[0] + p[0] * projection.pixelsPerMetre, projection.origin[1] + p[1] * projection.pixelsPerMetre];
const stroke = (value: string) => ({ type: 0, payload: (processColor(value) as number) >>> 0 });
const firstPoint = (d: string): [number, number] => { const [x, y] = d.slice(1).split(' ').map(Number); return [x!, y!]; };
const shared = sharedWalls(base as unknown as DollhouseInput);
const bodyId = shared.bodies[0]!.id;

function layoutView(over: Partial<PlacementLayoutView> = {}, xf: number[] = [0, 0, 0, 0, 0, 0, 0]): PlacementLayoutView {
  return {
    baseHome: base, shared, selectedId: null, selectedBodyId: null, draggingId: null, handPlacedIds: new Set(), crossingIds: new Set(), ghostLevelId: null,
    snapLines: [], readout: null, transform: { get: () => xf, set: jest.fn() } as unknown as SharedValue<number[]>, onSelect: jest.fn(), onDrag: jest.fn(), ...over,
  };
}
const plan = (home: HomeDetail, layout?: PlacementLayoutView) => layout
  ? <HomeFloorPlan home={home} levelId="l1" fitExtent={extent} layout={layout} />
  : <HomeFloorPlan home={home} levelId="l1" fitExtent={extent} />;
const tapHandler = () => lastGestureWith('Tap', 'maxDistance')!.handlers as unknown as Handlers;
const pan = () => lastGestureWith('Pan', 'manualActivation')!.handlers as unknown as Handlers;

beforeEach(async () => { resetGestures(); resetSharedValues(); resetAnimatedProps(); await i18n.changeLanguage('en'); });
afterEach(async () => { await cleanup(); });

describe('HomeFloorPlan layout mode', () => {
  it('tap selects the room under the finger, the shared wall of the selected room, or nothing', async () => {
    const view = layoutView({ selectedId: 's-a' });
    await render(plan(base, view));
    const at = (p: Vec2) => { const s = toScreen(p); return act(() => { tapHandler().onEnd!({ x: s[0], y: s[1] }, true); }); };
    await at([2, 1.5]);
    expect(view.onSelect).toHaveBeenLastCalledWith('s-a', null);
    await at([5.5, 1.5]);
    expect(view.onSelect).toHaveBeenLastCalledWith('s-b', null);
    await at([4.125, 1.5]);
    expect(view.onSelect).toHaveBeenLastCalledWith('s-a', bodyId);
    await at([2, 9]);
    expect(view.onSelect).toHaveBeenLastCalledWith(null, null);
  });
  it('a tap within the minimum target of a room (not inside it) still selects it', async () => {
    const view = layoutView();
    await render(plan(base, view));
    const s = toScreen([-0.1, 1.5]);
    await act(() => { tapHandler().onEnd!({ x: s[0], y: s[1] }, true); });
    expect(view.onSelect).toHaveBeenLastCalledWith('s-a', null);
  });
  it('builds the same gestures as the stair drag (one manual-activation pan) and never calls onPlanPress in layout mode', async () => {
    await render(plan(base, layoutView()));
    expect(lastGesture('Exclusive')!.children!.map((c) => c.kind)).toEqual(['Pan', 'Tap', 'Tap']);
  });
  const touch = (down: Vec2, moves: Vec2[] = [], up?: Vec2) => playTouch(pan(), tapHandler(), down, moves, up);
  const near = (p: Vec2, dx: number, dy = 0): Vec2 => [p[0] + dx, p[1] + dy];
  it('drags only the selected room once the finger has moved past the slop, and reports start, move and end with home points and the screen scale', async () => {
    const view = layoutView({ selectedId: 's-a' });
    await render(plan(base, view));
    const miss = await touch(toScreen([5.5, 1.5]));
    expect(miss.manager.fail).toHaveBeenCalledTimes(1);
    expect(miss.outcome).toBe('tap');
    const a = toScreen([2, 1.5]), b = toScreen([2.4, 1.5]);
    const result = await touch(a, [near(a, 8), b], b);
    expect(result.outcome).toBe('drag');
    expect(result.manager.activate).toHaveBeenCalledTimes(1);
    expect(result.manager.fail).not.toHaveBeenCalled();
    const calls = jest.mocked(view.onDrag).mock.calls;
    expect(calls.map((c) => c[1])).toEqual(['start', 'move', 'move', 'end']);
    expect(calls[0]![0][0]).toBeCloseTo(2, 6);
    expect(calls[2]![0][0]).toBeCloseTo(2.4, 6);
    expect(calls[3]![2]).toBeCloseTo(projection.pixelsPerMetre, 6);
  });
  it('a touch on the selected room that lifts without moving past the slop is a tap: the pan fails, nothing is dragged, the tap runs', async () => {
    const view = layoutView({ selectedId: 's-a' });
    await render(plan(base, view));
    const a = toScreen([2, 1.5]);
    const still = await touch(a);
    expect(still.outcome).toBe('tap');
    expect(still.manager.activate).not.toHaveBeenCalled();
    expect(still.manager.fail).toHaveBeenCalledTimes(1);
    expect(view.onDrag).not.toHaveBeenCalled();
    expect(view.onSelect).toHaveBeenLastCalledWith('s-a', null);
    const jitter = await touch(a, [near(a, 3, 2), near(a, 4, -2)]);
    expect(jitter.outcome).toBe('tap');
    expect(view.onDrag).not.toHaveBeenCalled();
    // Just past the slop it is a drag.
    const drag = await touch(a, [near(a, 7)]);
    expect(drag.outcome).toBe('drag');
    expect(jest.mocked(view.onDrag).mock.calls.map((c) => c[1])).toEqual(['start', 'move', 'end']);
  });
  it('a tap on the shared wall body or on a neighbouring room does not arm the drag (no margin around a room that is big enough)', async () => {
    const view = layoutView({ selectedId: 's-a' });
    await render(plan(base, view));
    const wall = await touch(toScreen([4.125, 1.5]));
    expect(wall.outcome).toBe('tap');
    expect(wall.manager.fail).toHaveBeenCalledTimes(1);
    expect(view.onSelect).toHaveBeenLastCalledWith('s-a', bodyId);
    const neighbour = await touch(toScreen([5.5, 1.5]));
    expect(neighbour.outcome).toBe('tap');
    expect(view.onSelect).toHaveBeenLastCalledWith('s-b', null);
    // Two points outside the edge of the selected room: still no grab.
    const edge = toScreen([0, 1.5]);
    expect((await touch(near(edge, -2))).outcome).toBe('tap');
    expect(view.onDrag).not.toHaveBeenCalled();
  });
  it('a second finger while the touch is armed ends it without a drag', async () => {
    const view = layoutView({ selectedId: 's-a' });
    await render(plan(base, view));
    const a = toScreen([2, 1.5]), manager = fakeStateManager();
    await act(() => { pan().onTouchesDown!(touches([a]), manager); });
    await act(() => { pan().onTouchesDown!(touches([a, near(a, 30)]), manager); });
    expect(manager.fail).toHaveBeenCalledTimes(1);
    await act(() => { pan().onTouchesMove!(touches([near(a, 30)]), manager); });
    expect(manager.activate).not.toHaveBeenCalled();
    expect(view.onDrag).not.toHaveBeenCalled();
  });
  it('a small selected room is padded out to a 44 pt target, measured on screen in the view frame and with the zoom', async () => {
    const tiny = placementHome({}, [
      { ...(base.spaces[0] as object), room: { ...(base.spaces[0] as { room: object }).room, floorPolygon: [[0, 0], [0.3, 0], [0.3, 0.3], [0, 0.3]] } },
      base.spaces[1],
    ]);
    const tinyExtent = homePlan(planInputOf(tiny), 'l1').extent!;
    const proj = fitProjection(tinyExtent, 340, 272);
    const view = layoutView({ baseHome: tiny, selectedId: 's-a', shared: null });
    await render(<HomeFloorPlan home={tiny} levelId="l1" fitExtent={tinyExtent} layout={view} />);
    const right = proj.origin[0] + 0.3 * proj.pixelsPerMetre, middle = proj.origin[1] + 0.15 * proj.pixelsPerMetre;
    // 0.3 m is about 8 pt here, so the margin is (44 - 8) / 2 = 18 pt: a touch 16 pt outside the room edge still arms it, one 24 pt outside does not.
    const armed = await touch([right + 16, middle], [[right + 24, middle]]);
    expect(armed.outcome).toBe('drag');
    const far = await touch([right + 24, middle], [[right + 32, middle]]);
    expect(far.outcome).toBe('tap');
    expect(far.manager.fail).toHaveBeenCalledTimes(1);
    expect(far.manager.activate).not.toHaveBeenCalled();
  });
  it('draws the selected room in a group that carries the live transform', async () => {
    const dx = 0.5;
    await render(plan(base, layoutView({ selectedId: 's-a', draggingId: 's-a' }, [1, 0, 0, 0, dx, 0, 0])));
    const matrix = (animatedPropsOf('home-plan-selected-group') as { matrix: number[] }).matrix;
    expect(matrix[0]).toBeCloseTo(1, 9);
    expect(matrix[4]).toBeCloseTo(dx * projection.pixelsPerMetre, 6);
    expect(matrix[5]).toBeCloseTo(0, 6);
  });
  it('has no group without a selection or outside the layout mode', async () => {
    const screen = await render(plan(base, layoutView()));
    expect(screen.queryByTestId('home-plan-selected-group')).toBeNull();
    await screen.rerender(plan(base));
    expect(screen.queryByTestId('home-plan-selected-group')).toBeNull();
    expect(lastGesture('Exclusive')!.children!.map((c) => c.kind)).toEqual(['Tap', 'Tap']);
  });
  it('hides the dragged room label and the shared walls that touch it while it moves, and shows a readout', async () => {
    const screen = await render(plan(base, layoutView({ selectedId: 's-a' })));
    expect(screen.getAllByTestId('home-plan-shared-wall').length).toBeGreaterThan(0);
    expect(screen.queryByTestId('home-plan-label-s-a')).not.toBeNull();
    await screen.rerender(plan(base, layoutView({ selectedId: 's-a', draggingId: 's-a', readout: 'Shift: 8 cm down' })));
    expect(screen.queryAllByTestId('home-plan-shared-wall')).toHaveLength(0);
    expect(screen.queryByTestId('home-plan-label-s-a')).toBeNull();
    expect(screen.queryByTestId('home-plan-label-s-b')).not.toBeNull();
    expect(screen.getByTestId('home-plan-readout')).toBeTruthy();
  });
  it('colours crossing rooms red and highlights the selected shared wall', async () => {
    const screen = await render(plan(base, layoutView({ selectedId: 's-a', selectedBodyId: bodyId, crossingIds: new Set(['s-a', 's-b']) })));
    expect(screen.getByTestId('home-plan-room-s-a').props.stroke).toEqual(stroke(colors.danger));
    expect(screen.getByTestId('home-plan-room-s-b').props.stroke).toEqual(stroke(colors.danger));
    expect(screen.getByTestId('home-plan-shared-wall-selected')).toBeTruthy();
    await screen.rerender(plan(base, layoutView({ selectedId: 's-a' })));
    expect(screen.getByTestId('home-plan-room-s-a').props.stroke).toEqual(stroke(colors.copper[600]));
    expect(screen.queryByTestId('home-plan-shared-wall-selected')).toBeNull();
  });
  it('freezes the unplaced strip from the base home while placed rooms move', async () => {
    const moved = placementHome({}, base.spaces.map((s) => ((s as { id: string }).id === 's-b' ? { ...(s as object), x: 20 } : s)));
    const frozen = homePlan(planInputOf(base), 'l1').rooms.find((r) => r.spaceId === 's-c')!.polygon[0]!;
    const screen = await render(plan(moved, layoutView({ baseHome: base })));
    const at = firstPoint(screen.getByTestId('home-plan-room-s-c').props.d);
    expect(at[0]).toBeCloseTo(toScreen(frozen)[0], 6);
    expect(at[1]).toBeCloseTo(toScreen(frozen)[1], 6);
    await screen.rerender(plan(moved));
    expect(firstPoint(screen.getByTestId('home-plan-room-s-c').props.d)[0]).not.toBeCloseTo(toScreen(frozen)[0], 1);
  });
  it('draws the other level as a ghost, snap lines, and the hand-placed tag', async () => {
    const lines = [
      { kind: 'parallel' as const, spaceId: 's-b', a: [4, 0.1] as Vec2, b: [4, 3] as Vec2, distance: 0.25 },
      { kind: 'door' as const, spaceId: 's-b', a: [4, 1.45] as Vec2, b: [4.25, 1.53] as Vec2 },
    ];
    const screen = await render(plan(base, layoutView({ ghostLevelId: 'l2', snapLines: lines, handPlacedIds: new Set(['s-b']) })));
    expect(screen.getByTestId('home-plan-ghost-s-u')).toBeTruthy();
    expect(screen.getAllByTestId('home-plan-snap-line')).toHaveLength(2);
    expect(screen.getByTestId('home-plan-tag-s-b')).toBeTruthy();
    await screen.rerender(plan(base));
    expect(screen.queryByTestId('home-plan-ghost-s-u')).toBeNull();
    expect(screen.queryByTestId('home-plan-snap-line')).toBeNull();
    expect(screen.queryByTestId('home-plan-tag-s-b')).toBeNull();
  });
  it('reports the level it shows', async () => {
    const onLevelChange = jest.fn();
    const screen = await render(<HomeFloorPlan home={base} onLevelChange={onLevelChange} />);
    expect(onLevelChange).toHaveBeenLastCalledWith('l1');
    await screen.rerender(<HomeFloorPlan home={base} levelId="l2" onLevelChange={onLevelChange} />);
    expect(onLevelChange).toHaveBeenLastCalledWith('l2');
  });
});
