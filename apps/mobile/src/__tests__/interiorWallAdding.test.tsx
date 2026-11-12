import { act, render } from '@testing-library/react-native';
import {
  ensureCounterClockwise, interiorWallAxis, reanchorStructures, structureCorners, validateStructures, wallAttachmentOf, wallsOf,
} from '@keyif/scene-engine';
import { type RoomStructure, type StructureOpening, type Vec2 } from '@keyif/scene-schema';
import { FloorPlanCanvas } from '../rooms/FloorPlanCanvas';
import { END_INSET, trimOf } from '../capture/interiorWalls';
import {
  NEW_WALL_THICKNESS, newInteriorWall, newInteriorWallReasons, nudgedEnds, nudgedMarks, removeInteriorWall, snapDirection, snapInteriorPoint, snapTolerance,
  withMarkedLength,
} from '../capture/interiorWallEdits';
import salon from '../capture/__fixtures__/field/salon-interior-walls-2026-11-01.json';
import { rectangle, roomDocument } from '../rooms/configurator';
import i18n from '../i18n';
import * as announcer from '../ui/announce';
import { lastGesture, resetGestures } from '../test-utils/gestureMocks';
import { usePlanScrollLock } from '../rooms/planScrollLock';

jest.mock('../api/client', () => ({ useMe: jest.fn(), client: { POST: jest.fn(), GET: jest.fn(), DELETE: jest.fn(), PATCH: jest.fn() } }));
jest.mock('../api/queryClient', () => ({
  queryClient: { invalidateQueries: jest.fn().mockResolvedValue(undefined), clear: jest.fn(), setQueryData: jest.fn(), fetchQuery: jest.fn(), getQueryData: jest.fn() },
}));
jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());

const fixture = salon as unknown as {
  floorPolygon: Vec2[]; ceilingHeight: number; openings: { id: string }[]; structures: RoomStructure[]; structureOpenings: StructureOpening[];
};
const [S1, S2] = fixture.structures as [RoomStructure, RoomStructure];
const S1_START = interiorWallAxis(S1).start;
/** The outer corner beside the WC (the end of the short wall that leads to S1). */
const WC_CORNER: Vec2 = [2.926, 1.014];
const room43 = rectangle(4, 3);
const close = (a: Vec2, b: Vec2, digits = 6) => { expect(a[0]).toBeCloseTo(b[0], digits); expect(a[1]).toBeCloseTo(b[1], digits); };
const wallAt = (polygon: Vec2[], test: (wall: ReturnType<typeof wallsOf>[number]) => boolean) => wallsOf(ensureCounterClockwise(polygon)).find(test)!;
const free = (point: Vec2) => ({ point, snap: null });

beforeEach(async () => {
  jest.clearAllMocks();
  await i18n.changeLanguage('tr');
  jest.spyOn(announcer, 'announce').mockImplementation(() => () => {});
});

describe('P3-2g-f part B: snapping', () => {
  it('the snap distance is min(0.15, max(0.05, 8·mpp))', () => {
    expect(snapTolerance(0)).toBe(0.05);
    expect(snapTolerance(0.01)).toBeCloseTo(0.08, 9);
    expect(snapTolerance(0.1)).toBe(0.15);
  });
  it('an end goes onto a wall line (the foot), onto a corner before that, else stays', () => {
    const host: RoomStructure = { id: 'h', kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 2, depth: 0.1, rotationY: 0 };
    expect(snapInteriorPoint(room43, [], [1, 0.04], 0)).toMatchObject({ point: [1, 0], snap: 'wall' });
    expect(snapInteriorPoint(room43, [], [0.03, 0.04], 0)).toMatchObject({ point: [0, 0], snap: 'corner' });
    expect(snapInteriorPoint(room43, [], [2, 1.2], 0)).toEqual({ point: [2, 1.2], snap: null });
    // Interior walls: their centre line and their ends.
    expect(snapInteriorPoint(room43, [host], [2.2, 1.46], 0)).toMatchObject({ point: [2.2, 1.5], snap: 'wall' });
    expect(snapInteriorPoint(room43, [host], [3.02, 1.52], 0)).toMatchObject({ point: [3, 1.5], snap: 'corner' });
    // The distance grows with the zoomed-out plan: 0.12 m away snaps at 0.02 m per point, not at 0.
    expect(snapInteriorPoint(room43, [], [1, 0.12], 0.02).snap).toBe('wall');
    expect(snapInteriorPoint(room43, [], [1, 0.12], 0).snap).toBeNull();
  });
  it('the direction turns to 90° against the longest wall within 3°, keeping the length or the snapped line', () => {
    const tilted: Vec2 = [1 + 1.5 * Math.sin(0.03), 1.5 * Math.cos(0.03)];
    const square = snapDirection(room43, [1, 0], free(tilted));
    close(square.point, [1, 1.5]);
    // 5° stays.
    const five: Vec2 = [1 + 1.5 * Math.sin(0.09), 1.5 * Math.cos(0.09)];
    expect(snapDirection(room43, [1, 0], free(five)).point).toEqual(five);
    // Snapped onto the far wall: the end stays on it.
    const far = snapInteriorPoint(room43, [], [1.1, 2.98], 0);
    close(snapDirection(room43, [1, 0], far).point, [1, 3]);
    // A corner is exact and kept.
    const corner = snapInteriorPoint(room43, [], [4, 3], 0);
    expect(snapDirection(room43, [3.9, 0], corner)).toBe(corner);
  });
});

describe('P3-2g-f part B: the wall from two marks', () => {
  it('a square start on a room wall is an attachment that reanchorStructures keeps; −X end at the first mark', () => {
    const wall = newInteriorWall(room43, [1, 0], [1, 1.5], 'n')!;
    expect(wall).toMatchObject({ kind: 'WALL', shape: 'RECT', width: 1.5, depth: NEW_WALL_THICKNESS });
    const axis = interiorWallAxis(wall);
    close(axis.start, [1, 0]);
    close([axis.start[0] + axis.dir[0] * axis.length, axis.start[1] + axis.dir[1] * axis.length], [1, 1.5]);
    const bottom = wallAt(room43, (w) => Math.abs(w.start[1]) < 1e-9 && Math.abs(w.end[1]) < 1e-9);
    expect(wallAttachmentOf(wall, room43)).toEqual({ wallIndex: bottom.index, offset: 1 });
    // The room grows to 5 × 4: still attached, still 1 m along its wall.
    const [moved] = reanchorStructures([wall], room43, rectangle(5, 4));
    expect(wallAttachmentOf(moved!, rectangle(5, 4))).toMatchObject({ wallIndex: bottom.index });
    expect(moved!.x).toBeCloseTo(1, 6);
    expect(validateStructures({ floorPolygon: room43, ceilingHeight: 2.7, raisedAreas: [], ceilingAreas: [], openings: [], structures: [wall] })).toEqual([]);
  });
  it('a square far end is a flipped attachment; both ends square spans the room', () => {
    const wall = newInteriorWall(room43, [1, 1.5], [1, 0], 'n')!;
    close(interiorWallAxis(wall).start, [1, 1.5]);
    expect(wallAttachmentOf(wall, room43)).toMatchObject({ flipped: true, offset: 1 });
    const across = newInteriorWall(room43, [1, 0], [1, 3], 'n')!;
    expect(wallAttachmentOf(across, room43)).toHaveProperty('farWallIndex');
  });
  it('at a corner the square end is kept half the thickness clear, flush with the side wall', () => {
    const wall = newInteriorWall(room43, [0, 0], [0, 1.5], 'n')!;
    expect(wall.x).toBeCloseTo(0.05, 9);
    expect(validateStructures({ floorPolygon: room43, ceilingHeight: 2.7, raisedAreas: [], ceilingAreas: [], openings: [], structures: [wall] })).toEqual([]);
  });
  it('an end met at an angle gets the capture\'s corner trim (trimOf with END_INSET)', () => {
    const start: Vec2 = [2, 1.5], end: Vec2 = [1, 0];
    const wall = newInteriorWall(room43, start, end, 'n')!;
    const dir: Vec2 = [(end[0] - start[0]) / Math.hypot(1, 1.5), (end[1] - start[1]) / Math.hypot(1, 1.5)];
    const bottom = wallAt(room43, (w) => Math.abs(w.start[1]) < 1e-9 && Math.abs(w.end[1]) < 1e-9);
    const trim = trimOf(dir, { kind: 'edge', wall: bottom }, NEW_WALL_THICKNESS).total;
    expect(trim).toBeGreaterThan(END_INSET);
    expect(wall.width).toBeCloseTo(Math.hypot(1, 1.5) - trim, 9);
    close(interiorWallAxis(wall).start, start);
    expect(validateStructures({ floorPolygon: room43, ceilingHeight: 2.7, raisedAreas: [], ceilingAreas: [], openings: [], structures: [wall] })).toEqual([]);
  });
  it('rotation convention: a free wall\'s corners are its marks ± half the thickness across it (structureCorners)', () => {
    const wall = newInteriorWall(room43, [1, 1], [3, 2], 'n')!;
    const length = Math.hypot(2, 1);
    const n: Vec2 = [-1 / length * 0.05, 2 / length * 0.05];
    const expected: Vec2[] = [[1 + n[0], 1 + n[1]], [1 - n[0], 1 - n[1]], [3 + n[0], 2 + n[1]], [3 - n[0], 2 - n[1]]];
    const corners = structureCorners(wall);
    for (const point of expected) expect(corners.some((corner) => Math.hypot(corner[0] - point[0], corner[1] - point[1]) < 1e-9)).toBe(true);
    expect(wall.rotationY).toBeCloseTo(Math.atan2(-1, 2), 12);
  });
  it('the steppers: the length from the start end; the nudge moves both ends across', () => {
    close(withMarkedLength([1, 0], [1, 1.5], 1.55), [1, 1.55]);
    const [a, b] = nudgedMarks([1, 0], [1, 1.5], 0.05);
    close(a, [0.95, 0]);
    close(b, [0.95, 1.5]);
    // Still on its wall after the nudge: the square attachment is kept.
    expect(wallAttachmentOf(newInteriorWall(room43, a, b, 'n')!, room43)).toMatchObject({ offset: 0.95 });
  });
});

describe('P3-2g-f part B review fixes', () => {
  it('an end in a corner takes the larger trim of both walls: a 30° wall from a corner stays inside', () => {
    const start: Vec2 = [1.5, 1.5 * Math.tan(Math.PI / 6)], corner: Vec2 = [0, 0];
    const wall = newInteriorWall(room43, start, corner, 'n')!;
    const marked = Math.hypot(start[0], start[1]);
    const dir: Vec2 = [-start[0] / marked, -start[1] / marked];
    const trims = wallsOf(ensureCounterClockwise(room43)).filter((w) => Math.hypot(w.start[0], w.start[1]) < 1e-9 || Math.hypot(w.end[0], w.end[1]) < 1e-9)
      .map((w) => trimOf(dir, { kind: 'edge', wall: w }, NEW_WALL_THICKNESS).total);
    expect(trims).toHaveLength(2);
    expect(wall.width).toBeCloseTo(marked - Math.max(...trims), 9);
    expect(validateStructures({ floorPolygon: room43, ceilingHeight: 2.7, raisedAreas: [], ceilingAreas: [], openings: [], structures: [wall] })).toEqual([]);
  });
  it('a square end 0.8° off the marks is measured along the wall normal: no overshoot on a 12 m run, no sideways drift', () => {
    const room = rectangle(4, 12);
    const end: Vec2 = [1 + 12 * Math.tan((0.8 * Math.PI) / 180), 12];
    const wall = newInteriorWall(room, [1, 0], end, 'n')!;
    expect(wall.width).toBeCloseTo(12, 9);
    expect(wall.x).toBeCloseTo(1, 9);
    const axis = interiorWallAxis(wall);
    expect(axis.start[1] + axis.dir[1] * axis.length).toBeCloseTo(12, 9);
    expect(validateStructures({ floorPolygon: room, ceilingHeight: 2.7, raisedAreas: [], ceilingAreas: [], openings: [], structures: [wall] })).toEqual([]);
    expect(wallAttachmentOf(wall, room)).toHaveProperty('farWallIndex');
  });
  it('the side shift keeps an angled end on its room wall (snapped or lying on it) and the direction', () => {
    const start = { point: [2, 1.5] as Vec2, snap: null };
    const onWall = snapInteriorPoint(room43, [], [1, 0.02], 0);
    for (const end of [onWall, { point: [1, 0] as Vec2, snap: null }]) {
      const [a, b] = nudgedEnds(room43, [], [start, end], 0.05);
      expect(b.point[1]).toBeCloseTo(0, 12);
      expect(b.snap).toBe('wall');
      // Same direction as before.
      const before: Vec2 = [end.point[0] - 2, end.point[1] - 1.5], after: Vec2 = [b.point[0] - a.point[0], b.point[1] - a.point[1]];
      expect(before[0] * after[1] - before[1] * after[0]).toBeCloseTo(0, 9);
      // The wall built from the shifted ends is still trimmed onto the room wall, inside.
      expect(validateStructures({ floorPolygon: room43, ceilingHeight: 2.7, raisedAreas: [], ceilingAreas: [], openings: [], structures: [newInteriorWall(room43, a.point, b.point, 'n')!] })).toEqual([]);
    }
    // A free end just moves across.
    const [, free2] = nudgedEnds(room43, [], [start, { point: [3, 2.5], snap: null }], 0.05);
    expect(free2.snap).toBeNull();
  });
  it('snap corners: interior wall ends are found with duplicate or zero-length room walls too', () => {
    const polygon: Vec2[] = [[0, 0], [0, 0], [4, 0], [4, 3], [0, 3]];
    const host: RoomStructure = { id: 'h', kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 2, depth: 0.1, rotationY: 0 };
    expect(snapInteriorPoint(polygon, [host], [1.02, 1.53], 0)).toMatchObject({ point: [1, 1.5], snap: 'corner' });
    expect(snapInteriorPoint(polygon, [host], [3.02, 1.47], 0)).toMatchObject({ point: [3, 1.5], snap: 'corner' });
  });
  it('a new wall lying along an interior wall, on top of it, is refused (ON_WALL); beside it or meeting its end is fine', () => {
    const host: RoomStructure = { id: 'h', kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 2, depth: 0.1, rotationY: 0 };
    const r = { floorPolygon: room43, ceilingHeight: 2.7 };
    const check = (a: Vec2, b: Vec2) => newInteriorWallReasons(r, [], [host], [], newInteriorWall(room43, a, b, 'n')!);
    expect(check([2.5, 1.5], [3.8, 1.5])).toContain('ON_WALL');
    expect(check([2.5, 1.52], [3.8, 1.52])).toContain('ON_WALL');
    expect(check([2.5, 1.8], [3.8, 1.8])).toEqual([]);
    expect(check([3, 1.5], [3.8, 1.5])).toEqual([]);
    expect(i18n.t('capture.openings.addWall.reasons.ON_WALL')).toBe('Başka bir iç duvarın üstünde.');
    expect(i18n.getFixedT('en')('capture.openings.addWall.reasons.ON_WALL')).toBe('On top of another interior wall.');
  });
});

describe('P3-2g-f part B: the checks', () => {
  const r = { floorPolygon: room43, ceilingHeight: 2.7 };
  const host: RoomStructure = { id: 'h', kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 2, depth: 0.1, rotationY: 0 };
  const reasons = (wall: RoomStructure | null, structures: RoomStructure[] = [], structureOpenings: StructureOpening[] = [], openings: unknown[] = []) =>
    newInteriorWallReasons(r, openings as never, structures, structureOpenings, wall!);
  it('a valid wall has none; shorter than 0.30 m, outside, through another wall or over a column fails', () => {
    expect(reasons(newInteriorWall(room43, [1, 0], [1, 1.5], 'n'))).toEqual([]);
    expect(reasons(newInteriorWall(room43, [1, 1], [1, 1.25], 'n'))).toEqual(['LENGTH']);
    expect(reasons(newInteriorWall(room43, [1, 2], [1, 3.4], 'n'))).toContain('OUTSIDE');
    // Through the host's middle: refused; ending on its line (a T) or at its end (an L): fine.
    expect(reasons(newInteriorWall(room43, [2.5, 0], [2.5, 2.5], 'n'), [host])).toEqual(['CROSSING']);
    expect(reasons(newInteriorWall(room43, [2.5, 0], [2.5, 1.5], 'n'), [host])).toEqual([]);
    expect(reasons(newInteriorWall(room43, [3, 0], [3, 1.5], 'n'), [host])).toEqual([]);
    const column: RoomStructure = { id: 'c', kind: 'COLUMN', shape: 'RECT', x: 1, z: 1, width: 0.3, depth: 0.3, rotationY: 0 };
    expect(reasons(newInteriorWall(room43, [1, 0], [1, 1.5], 'n'), [column])).toEqual(['COLUMN']);
  });
  it('covering an outer door, and the structure limit', () => {
    const door = { id: 'd', type: 'DOOR', wallIndex: wallAt(room43, (w) => Math.abs(w.start[1]) < 1e-9 && Math.abs(w.end[1]) < 1e-9).index,
      width: 0.9, height: 2.1, sillHeight: 0, offset: 0.6, swing: 'NONE' };
    expect(reasons(newInteriorWall(room43, [1, 0], [1, 1.5], 'n'), [], [], [door])).toContain('BLOCKS_OPENING');
    const many = Array.from({ length: 20 }, (_, i): RoomStructure => ({ id: `c${i}`, kind: 'COLUMN', shape: 'RECT', x: 3.8, z: 0.15 + i * 0.13, width: 0.1, depth: 0.1, rotationY: 0 }));
    expect(reasons(newInteriorWall(room43, [1, 0], [1, 1.5], 'n'), many)).toContain('COUNT');
  });
  it('field room: from the outer corner beside the WC to S1\'s end, where S1 has a door, fails with the junction reason', () => {
    const room = { floorPolygon: fixture.floorPolygon, ceilingHeight: fixture.ceilingHeight };
    const start = snapInteriorPoint(fixture.floorPolygon, fixture.structures, [WC_CORNER[0] + 0.02, WC_CORNER[1] + 0.01], 0.01);
    const end = snapDirection(fixture.floorPolygon, start.point, snapInteriorPoint(fixture.floorPolygon, fixture.structures, [S1_START[0] + 0.02, S1_START[1] - 0.02], 0.01));
    expect(start).toMatchObject({ point: WC_CORNER, snap: 'corner' });
    close(end.point, S1_START);
    const wall = newInteriorWall(fixture.floorPolygon, start.point, end.point, 'new')!;
    expect(newInteriorWallReasons(room, fixture.openings as never, fixture.structures, fixture.structureOpenings, wall)).toEqual(['JUNCTION']);
    // Without S1, S2's passage still meets that end (S2 ends 5 cm away): both passages go, then the wall is valid.
    let draft = removeInteriorWall(fixture.structures, fixture.structureOpenings, S1.id)!;
    expect(newInteriorWallReasons(room, fixture.openings as never, draft.structures, draft.structureOpenings, wall)).toEqual(['JUNCTION']);
    draft = removeInteriorWall(draft.structures, draft.structureOpenings, S2.id)!;
    expect(newInteriorWallReasons(room, fixture.openings as never, draft.structures, draft.structureOpenings, wall)).toEqual([]);
  });
});

describe('P3-2g-f part B: the plan reports free points (f3a)', () => {
  beforeEach(() => { resetGestures(); });
  it('in closed mode a tap gives the plan point and metres per point, without the 15 × 12 m clamp or a wall hit', async () => {
    const onFreePoint = jest.fn(), onWall = jest.fn();
    const document = roomDocument(rectangle(20, 14), 2.7, []);
    const screen = await render(<FloorPlanCanvas document={document} onWall={onWall} onFreePoint={onFreePoint} freeMarks={[{ point: [1, 1] }, { point: [18, 13] }]} />);
    const tap = lastGesture('Tap')!.handlers.onEnd as (event: object, success: boolean) => void;
    // The far corner of a 20 × 14 m room is outside 15 × 12 m.
    await act(() => tap({ x: 359, y: 287 }, true));
    expect(onWall).not.toHaveBeenCalled();
    const [point, metresPerPoint] = onFreePoint.mock.calls[0]!;
    expect(point[0]).toBeGreaterThan(15);
    expect(point[1]).toBeGreaterThan(12);
    expect(metresPerPoint).toBeGreaterThan(0);
    expect(screen.getByTestId('plan-free-mark-1')).toBeTruthy();
    expect(screen.queryByTestId('plan-free-mark-2')).toBeNull();
  });
});

describe('P3-2g-g part D: the marked ends on the plan', () => {
  beforeEach(() => { resetGestures(); });
  // Unzoomed, 360 pt wide: one screen point is 600 / 360 SVG units.
  const pt = 600 / 360;
  /** react-native-svg keeps a text's x / y as a one-item array. */
  const n = (value: unknown) => (Array.isArray(value) ? value[0] : value) as number;
  const document = roomDocument(rectangle(4, 3), 2.7, []);
  it('D1/D2/D4: 4 pt dots, filled when snapped and an outline when free, numbered beyond each end, the active one ringed', async () => {
    const screen = await render(<FloorPlanCanvas document={document} onFreePoint={jest.fn()} activeFreeMark={0}
      freeMarks={[{ point: [1, 0], snapped: true, label: '1' }, { point: [1, 2], snapped: false, label: '2' }]} />);
    const snapped = screen.getByTestId('plan-free-mark-0').props, free = screen.getByTestId('plan-free-mark-1').props;
    expect(snapped.r).toBeCloseTo(4 * pt, 9);
    expect(free.r).toBeCloseTo(4 * pt, 9);
    expect(snapped.fill).not.toBe(free.fill);
    expect(free.fill).toEqual(snapped.stroke);
    expect(snapped.fill).toEqual(free.stroke);
    const one = screen.getByTestId('plan-free-mark-label-0').props, two = screen.getByTestId('plan-free-mark-label-1').props;
    expect([one.children.props.children, two.children.props.children]).toEqual(['1', '2']);
    // Along the wall (here the plan's z axis): "1" before end 1, "2" past end 2, 12 pt from each end.
    expect(n(one.y)).toBeCloseTo((snapped.cy as number) - 12 * pt, 6);
    expect(n(two.y)).toBeCloseTo((free.cy as number) + 12 * pt, 6);
    expect(n(one.x)).toBeCloseTo(snapped.cx as number, 6);
    expect(screen.getByTestId('plan-free-mark-active').props).toMatchObject({ cx: snapped.cx, cy: snapped.cy, fill: null });
  });
  it('D3: the length beside the midpoint, clear of the bar; nothing without two ends', async () => {
    const screen = await render(<FloorPlanCanvas document={document} onFreePoint={jest.fn()} activeFreeMark={1}
      freeMarks={[{ point: [1, 0], label: '1' }, { point: [1, 2], label: '2' }]} freeLength={{ text: '2,00 m', halfThickness: 0.05 }} />);
    const text = screen.getByTestId('plan-free-length').props;
    expect(text.children.props.children).toBe('2,00 m');
    const a = screen.getByTestId('plan-free-mark-0').props, b = screen.getByTestId('plan-free-mark-1').props;
    expect(n(text.y)).toBeCloseTo(((a.cy as number) + (b.cy as number)) / 2, 6);
    expect(Math.abs(n(text.x) - (a.cx as number))).toBeGreaterThan(12 * pt);
    expect(screen.getByTestId('plan-free-mark-active').props.cx).toBe(b.cx);
    await screen.rerender(<FloorPlanCanvas document={document} onFreePoint={jest.fn()} activeFreeMark={0} freeMarks={[{ point: [1, 0], label: '1' }]} />);
    expect(screen.queryByTestId('plan-free-length')).toBeNull();
    // One end: no ring, its number above it.
    expect(screen.queryByTestId('plan-free-mark-active')).toBeNull();
    expect(n(screen.getByTestId('plan-free-mark-label-0').props.y)).toBeCloseTo((screen.getByTestId('plan-free-mark-0').props.cy as number) - 12 * pt, 6);
  });
});

describe('P3-2g-g R10: two fingers on a zoomable plan stop the parent scroll', () => {
  beforeEach(() => { resetGestures(); });
  const document = roomDocument(rectangle(4, 3), 2.7, []);
  it('a watcher in the plan gestures reports a second finger once, and any lift or end releases it', async () => {
    const onMultiTouch = jest.fn();
    await render(<FloorPlanCanvas document={document} zoomable onMultiTouch={onMultiTouch} onFreePoint={jest.fn()} />);
    const watch = lastGesture('Manual')!;
    expect(watch.enabled.at(-1)).toBe(true);
    expect(lastGesture('Race')!.children![1]!.children!).toContain(watch);
    const down = watch.handlers.onTouchesDown as (event: object) => void;
    const up = watch.handlers.onTouchesUp as (event: object) => void;
    const end = watch.handlers.onFinalize as () => void;
    down({ numberOfTouches: 1 });
    expect(onMultiTouch).not.toHaveBeenCalled();
    down({ numberOfTouches: 2 });
    down({ numberOfTouches: 3 });
    expect(onMultiTouch.mock.calls).toEqual([[true]]);
    up({ numberOfTouches: 2 });
    end();
    expect(onMultiTouch.mock.calls).toEqual([[true], [false]]);
    down({ numberOfTouches: 2 });
    (watch.handlers.onTouchesCancelled as (event: object) => void)({ numberOfTouches: 0 });
    expect(onMultiTouch.mock.calls).toEqual([[true], [false], [true], [false]]);
  });
  it('without the callback the plan gestures are unchanged (no watcher)', async () => {
    await render(<FloorPlanCanvas document={document} zoomable onFreePoint={jest.fn()} />);
    expect(lastGesture('Race')!.children![1]!.children!.map((child) => child.kind)).toEqual(['Tap', 'Pinch', 'Pan']);
  });
  it('usePlanScrollLock: scroll is off while the plan reports two fingers', async () => {
    let lock: ReturnType<typeof usePlanScrollLock> | undefined;
    const Probe = () => { lock = usePlanScrollLock(); return null; };
    await render(<Probe />);
    expect(lock!.scrollEnabled).toBe(true);
    await act(() => { lock!.onMultiTouch(true); });
    expect(lock!.scrollEnabled).toBe(false);
    await act(() => { lock!.onMultiTouch(false); });
    expect(lock!.scrollEnabled).toBe(true);
  });
});
