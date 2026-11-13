import { act, cleanup, render } from '@testing-library/react-native';
import { homePlan, homeViewAngle, rotatePlanPoint, viewBoundsOf, type HomePlanInput } from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import { HomeFloorPlan, fitProjection } from '../rooms/HomeFloorPlan';
import { projectPlanPoint } from '../rooms/canvasTransform';
import type { HomeDetail } from '../capture/homeCapture.api';
import { fakeStateManager, lastGestureWith, resetGestures, resetSharedValues } from '../test-utils/gestureMocks';
import i18n from '../i18n';

jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());

const deg = (d: number) => (d * Math.PI) / 180;
// The home as a scan captured 16 degrees off axis: the rooms are turned by 16 degrees in the home frame.
const turned = (poly: Vec2[]): Vec2[] => poly.map((p) => rotatePlanPoint(p, deg(16)));
const room = turned([[0, 0], [6, 0], [6, 3], [0, 3]]);
const space = (id: string, levelId: string) => ({
  id, levelId, kind: 'ROOM', roomType: null, elevation: 0, rotationY: 0, x: 0, z: 0, placed: true,
  room: { id: `r-${id}`, name: id, invalid: false, ceilingHeight: 2.6, floorPolygon: room, openings: [], structures: [], structureOpenings: [] },
});
const stairParams = { version: 1, type: 'STRAIGHT', origin: rotatePlanPoint([0.5, 0.5], deg(16)), direction: deg(16), width: 0.9, riserCount: 16, treadDepth: 0.27 };
const homeJson = {
  id: 'h1', name: 'Flat', customName: null, createdAt: '2026-11-08T10:00:00Z', updatedAt: '2026-11-08T10:00:00Z',
  levels: [{ id: 'l2', name: 'Upstairs', elevation: 2.8, sortOrder: 1 }, { id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }],
  spaces: [space('s-a', 'l1'), space('s-b', 'l2')],
  connections: [{ id: 'cs1', kind: 'STAIR', openingAId: null, openingBId: null, params: stairParams, source: 'USER', spaceAId: 's-a', spaceBId: 's-b', stale: false }],
};
const home = homeJson as unknown as HomeDetail;
const input = homeJson as unknown as HomePlanInput;
const WIDTH = 340, HEIGHT = 272;
const angle = homeViewAngle(input);
const plan = homePlan(input, 'l1');
const footprint = plan.stairs[0]!.footprint;
const extent = viewBoundsOf([...plan.rooms.flatMap((r) => r.polygon), ...footprint], angle)!;
const projection = fitProjection(extent, WIDTH, HEIGHT, 0.1, angle);
const toScreen = (p: Vec2): Vec2 => projectPlanPoint(p, projection);
const centre: Vec2 = [footprint.reduce((s, p) => s + p[0], 0) / footprint.length, footprint.reduce((s, p) => s + p[1], 0) / footprint.length];
const numbers = (d: string) => (d.match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g) ?? []).map(Number);
type Handlers = Record<string, (...args: unknown[]) => void>;
const touches = (points: Vec2[]) => ({ numberOfTouches: points.length, changedTouches: [{ id: 0, x: points.at(-1)?.[0] ?? 0, y: points.at(-1)?.[1] ?? 0 }], allTouches: points.map((p, id) => ({ id, x: p[0], y: p[1] })) });
const dragPan = () => lastGestureWith('Pan', 'manualActivation')!.handlers as unknown as Handlers;

beforeEach(async () => { resetGestures(); resetSharedValues(); await i18n.changeLanguage('en'); });
afterEach(async () => { await cleanup(); });

describe('HomeFloorPlan viewAngle', () => {
  it('the engine finds the 16 degree turn of this home', () => {
    expect(angle).toBeCloseTo(deg(-16), 6);
  });

  it('draws the turned rooms straight with a view angle, and as they are without one', async () => {
    const straight = await render(<HomeFloorPlan home={home} levelId="l1" viewAngle={angle} />);
    const pts = numbers(straight.getByTestId('home-plan-room-s-a').props.d);
    const corners: Vec2[] = [];
    for (let i = 0; i + 1 < pts.length; i += 2) corners.push([pts[i]!, pts[i + 1]!]);
    expect(corners.length).toBeGreaterThanOrEqual(4);
    for (let i = 0; i < 4; i++) {
      const a = corners[i]!, b = corners[(i + 1) % 4]!;
      expect(Math.min(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]))).toBeLessThan(1e-3);
    }
    await straight.unmount();
    const slanted = await render(<HomeFloorPlan home={home} levelId="l1" />);
    const q = numbers(slanted.getByTestId('home-plan-room-s-a').props.d);
    expect(Math.min(Math.abs(q[0]! - q[2]!), Math.abs(q[1]! - q[3]!))).toBeGreaterThan(1);
  });

  it('fits the turned extent (rooms and stair), centred: the corners land where the turned projection puts them', async () => {
    const screen = await render(<HomeFloorPlan home={home} levelId="l1" viewAngle={angle} />);
    const pts = numbers(screen.getByTestId('home-plan-room-s-a').props.d);
    room.forEach((corner, i) => {
      const at = toScreen(corner);
      expect(pts[i * 2]!).toBeCloseTo(at[0], 3);
      expect(pts[i * 2 + 1]!).toBeCloseTo(at[1], 3);
    });
    // Every corner of the turned content is inside the padded box.
    for (const p of [...room, ...footprint]) {
      const at = toScreen(p);
      expect(at[0]).toBeGreaterThanOrEqual(WIDTH * 0.1 - 1e-6);
      expect(at[0]).toBeLessThanOrEqual(WIDTH * 0.9 + 1e-6);
      expect(at[1]).toBeGreaterThanOrEqual(HEIGHT * 0.1 - 1e-6);
      expect(at[1]).toBeLessThanOrEqual(HEIGHT * 0.9 + 1e-6);
    }
  });

  it('a tap maps back to the home point through the turn (round trip at 16 degrees)', async () => {
    const onPlanPress = jest.fn();
    await render(<HomeFloorPlan home={home} levelId="l1" viewAngle={angle} onPlanPress={onPlanPress} />);
    const target: Vec2 = rotatePlanPoint([3.3, 1.2], deg(16));
    const at = toScreen(target);
    const tap = lastGestureWith('Tap', 'maxDistance')!.handlers as unknown as Handlers;
    await act(() => { tap.onEnd!({ x: at[0], y: at[1] }, true); });
    expect(onPlanPress).toHaveBeenCalledTimes(1);
    expect(onPlanPress.mock.calls[0]![0][0]).toBeCloseTo(target[0], 6);
    expect(onPlanPress.mock.calls[0]![0][1]).toBeCloseTo(target[1], 6);
  });

  it('a room tap hits the room under the turned point', async () => {
    const onRoomPress = jest.fn();
    await render(<HomeFloorPlan home={home} levelId="l1" viewAngle={angle} onRoomPress={onRoomPress} />);
    const at = toScreen(rotatePlanPoint([3, 1.5], deg(16)));
    const tap = lastGestureWith('Tap', 'maxDistance')!.handlers as unknown as Handlers;
    await act(() => { tap.onEnd!({ x: at[0], y: at[1] }, true); });
    expect(onRoomPress).toHaveBeenCalledWith('s-a');
  });

  it('the stair drag hit test uses the turned footprint, and reports home points with the offset intact', async () => {
    const onStairDrag = jest.fn();
    await render(<HomeFloorPlan home={home} levelId="l1" viewAngle={angle} onStairDrag={onStairDrag} dragStairId="cs1" />);
    // On screen the stair is an upright rectangle; a point beside it, inside the home-frame bounding box of the slanted shape, misses.
    const screenPts = footprint.map(toScreen);
    const left = Math.min(...screenPts.map((p) => p[0])), top = Math.min(...screenPts.map((p) => p[1]));
    const miss = fakeStateManager();
    await act(() => { dragPan().onTouchesDown!(touches([[left - 30, top - 30]]), miss); });
    expect(miss.fail).toHaveBeenCalledTimes(1);
    const hit = fakeStateManager();
    const at = toScreen(centre);
    await act(() => { dragPan().onTouchesDown!(touches([at]), hit); });
    expect(hit.activate).toHaveBeenCalledTimes(1);
    await act(() => { dragPan().onStart!({ x: at[0], y: at[1] }); });
    expect(onStairDrag.mock.calls[0]![1]).toBe('start');
    expect(onStairDrag.mock.calls[0]![0][0]).toBeCloseTo(centre[0], 6);
    expect(onStairDrag.mock.calls[0]![0][1]).toBeCloseTo(centre[1], 6);
    // 40 pt to the screen right is a move along the walls in the home frame.
    await act(() => { dragPan().onUpdate!({ x: at[0] + projection.pixelsPerMetre * 0.5, y: at[1] }); });
    const moved = onStairDrag.mock.calls[1]![0] as Vec2;
    expect(moved[0] - centre[0]).toBeCloseTo(0.5 * Math.cos(deg(16)), 6);
    expect(moved[1] - centre[1]).toBeCloseTo(0.5 * Math.sin(deg(16)), 6);
  });

  it('fitProjection with an angle carries it and centres the turned extent; without one it has no angle key', () => {
    const plain = fitProjection({ minX: 0, minZ: 0, maxX: 6, maxZ: 3 }, WIDTH, HEIGHT);
    expect('angle' in plain).toBe(false);
    expect(projection.angle).toBeCloseTo(angle, 12);
    const centreOfExtent: Vec2 = [(extent.minX + extent.maxX) / 2, (extent.minZ + extent.maxZ) / 2];
    // The turned extent's centre (view frame) maps to the box centre.
    const back = rotatePlanPoint(centreOfExtent, -angle);
    const s = projectPlanPoint(back, projection);
    expect(s[0]).toBeCloseTo(WIDTH / 2, 6);
    expect(s[1]).toBeCloseTo(HEIGHT / 2, 6);
  });
});
