import { describe, expect, it } from 'vitest';
import { homeDollhouse, type DollhouseInput, type DollhouseSpace } from '@keyif/scene-engine';
import { spaceToHome } from '@keyif/scene-schema';
import { clampTarget, easeInOut, frameOf, highlightOf, isometricPosition, lerpFrame, pointerNdc, rayPlanePoint, roomWallVisibility, stairMainShown, upperLevelShown, visibleRooms, visibleStairs } from './dollhouseView';

const rect: [number, number][] = [[0, 0], [4, 0], [4, 3], [0, 3]];
const space = (id: string, over: Partial<Omit<DollhouseSpace, 'room'>> = {}): DollhouseSpace => ({
  id, levelId: 'L0', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id: `r-${id}`, name: id, floorPolygon: rect, ceilingHeight: 2.6, openings: [], structureOpenings: [], structures: [], raisedAreas: [], invalid: false },
  ...over,
});
const levels = [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 2.8 }, { id: 'L2', sortOrder: 2, elevation: 5.6 }];
const input = (spaces: DollhouseSpace[]): DollhouseInput => ({ levels, spaces, connections: [] });

describe('visibleRooms', () => {
  const rooms = [{ levelId: 'L0' }, { levelId: 'L1' }, { levelId: 'L2' }];
  it('keeps the selected level and the lower ones by sortOrder', () => {
    expect(visibleRooms(rooms, levels, 'L0')).toHaveLength(1);
    expect(visibleRooms(rooms, levels, 'L1').map((r) => r.levelId)).toEqual(['L0', 'L1']);
    expect(visibleRooms(rooms, levels, 'L2')).toHaveLength(3);
  });
  it('orders by sortOrder, not by list position, and shows nothing for an unknown level', () => {
    const shuffled = [{ id: 'a', sortOrder: 5 }, { id: 'b', sortOrder: 1 }];
    expect(visibleRooms([{ levelId: 'a' }, { levelId: 'b' }], shuffled, 'b').map((r) => r.levelId)).toEqual(['b']);
    expect(visibleRooms(rooms, levels, 'nope')).toEqual([]);
  });
});

describe('roomWallVisibility', () => {
  // The wall on the local x = 0 side has the inward normal +x.
  const westWall = (room: ReturnType<typeof homeDollhouse>['rooms'][number]) => room.walls.findIndex((w) => w.inwardNormal[0] > 0.9);

  it('hides the wall between the camera and the room, unrotated', () => {
    const [room] = homeDollhouse(input([space('a', { x: 10, z: 20 })])).rooms;
    const vis = roomWallVisibility(room!, { x: 10 - 6, z: 20 + 1.5 }, []);
    expect(vis[westWall(room!)]).toBe(false);
    expect(vis.filter(Boolean)).toHaveLength(3);
  });

  it('uses the room frame for a rotated room: same local camera, same wall hidden', () => {
    const s = space('a', { x: 10, z: 20, rotationY: Math.PI / 2 });
    const [room] = homeDollhouse(input([s])).rooms;
    const local: [number, number] = [-6, 1.5];
    const cam = spaceToHome(s, 0, local);
    const vis = roomWallVisibility(room!, { x: cam.x, z: cam.z }, []);
    expect(vis[westWall(room!)]).toBe(false);
    expect(vis.filter(Boolean)).toHaveLength(3);
    // The unrotated reading of the same home-frame point would be wrong: it lands on another side.
    const naive = roomWallVisibility({ ...room!, transform: { ...room!.transform, rotationY: 0 } }, { x: cam.x, z: cam.z }, []);
    expect(naive).not.toEqual(vis);
  });

  it('shows all walls from inside and keeps the previous state inside the hysteresis band', () => {
    const [room] = homeDollhouse(input([space('a')])).rooms;
    expect(roomWallVisibility(room!, { x: 2, z: 1.5 }, []).every(Boolean)).toBe(true);
    const w = westWall(room!);
    const prev = room!.walls.map(() => true);
    prev[w] = false;
    expect(roomWallVisibility(room!, { x: 0.01, z: 1.5 }, prev)[w]).toBe(false);
    prev[w] = true;
    expect(roomWallVisibility(room!, { x: 0.01, z: 1.5 }, prev)[w]).toBe(true);
  });
});

describe('frame', () => {
  it('centres on the home x/z and the shown heights; the camera sits at azimuth 45, elevation 35', () => {
    const d = homeDollhouse(input([space('a'), space('b', { levelId: 'L1', x: 0 })]));
    const ground = visibleRooms(d.rooms, levels, 'L0');
    const both = visibleRooms(d.rooms, levels, 'L1');
    const f0 = frameOf(d.bounds, ground);
    const f1 = frameOf(d.bounds, both);
    expect(f1.target[1]).toBeGreaterThan(f0.target[1]);
    expect(f1.radius).toBeGreaterThan(f0.radius);
    const [x, y, z] = isometricPosition(f0);
    const [tx, ty, tz] = f0.target;
    expect(x - tx).toBeCloseTo(z - tz, 9);
    expect(Math.atan2(y - ty, Math.hypot(x - tx, z - tz)) * 180 / Math.PI).toBeCloseTo(35, 6);
  });
  it('falls back to a default frame without rooms', () => {
    expect(frameOf(null, [])).toEqual({ target: [0, 0, 0], radius: 5 });
  });
});

describe('P3-6h level mode', () => {
  const rooms = [{ levelId: 'L0' }, { levelId: 'L1' }, { levelId: 'L2' }];
  it('only shows exactly the chosen level; upTo (the default) keeps the lower ones too', () => {
    expect(visibleRooms(rooms, levels, 'L1', 'only').map((r) => r.levelId)).toEqual(['L1']);
    expect(visibleRooms(rooms, levels, 'L1', 'upTo').map((r) => r.levelId)).toEqual(['L0', 'L1']);
    expect(visibleRooms(rooms, levels, 'L1')).toEqual(visibleRooms(rooms, levels, 'L1', 'upTo'));
    expect(visibleRooms(rooms, levels, 'nope', 'only')).toEqual([]);
  });
  const stairs = [{ id: 'a', lowerLevelId: 'L0', upperLevelId: 'L1' }, { id: 'b', lowerLevelId: 'L1', upperLevelId: 'L2' }];
  it('only keeps the stairs starting on the chosen level (main part) and those arriving on it (upper part only)', () => {
    expect(visibleStairs(stairs, levels, 'L1', 'only').map((s) => s.id)).toEqual(['a', 'b']);
    expect(visibleStairs(stairs, levels, 'L2', 'only').map((s) => s.id)).toEqual(['b']);
    expect(visibleStairs(stairs, levels, 'nope', 'only')).toEqual([]);
    // L1 only: stair a (L0 -> L1) is its upper part only, stair b (L1 -> L2) its main part only
    expect([stairMainShown(stairs[0]!, levels, 'L1', 'only'), upperLevelShown(stairs[0]!, levels, 'L1', 'only')]).toEqual([false, true]);
    expect([stairMainShown(stairs[1]!, levels, 'L1', 'only'), upperLevelShown(stairs[1]!, levels, 'L1', 'only')]).toEqual([true, false]);
    // upTo: the main part whenever the lower level is shown
    expect(stairMainShown(stairs[1]!, levels, 'L0')).toBe(false);
    expect(stairMainShown(stairs[1]!, levels, 'L2')).toBe(true);
    expect(visibleStairs(stairs, levels, 'L1').map((s) => s.id)).toEqual(['a', 'b']);
    expect(visibleStairs(stairs, levels, 'L0', 'only').map((s) => s.id)).toEqual(['a']);
  });
  it('the upper half of a stair shows only when its upper level is shown', () => {
    expect(upperLevelShown(stairs[0]!, levels, 'L0', 'only')).toBe(false);
    expect(upperLevelShown(stairs[0]!, levels, 'L1', 'only')).toBe(true);
    expect(upperLevelShown(stairs[0]!, levels, 'L0')).toBe(false);
    expect(upperLevelShown(stairs[0]!, levels, 'L2')).toBe(true);
  });
});

describe('P3-6h highlight', () => {
  it('picks lower, upper or none; the lower wins when both are the same room', () => {
    expect(highlightOf('a', { lower: 'a', upper: 'b' })).toBe('lower');
    expect(highlightOf('b', { lower: 'a', upper: 'b' })).toBe('upper');
    expect(highlightOf('c', { lower: 'a', upper: 'b' })).toBeNull();
    expect(highlightOf('a', undefined)).toBeNull();
    expect(highlightOf('a', { lower: 'a', upper: 'a' })).toBe('lower');
  });
});

describe('P3-6h fly-to tween', () => {
  const from = { position: [0, 0, 0] as [number, number, number], target: [0, 2, 4] as [number, number, number] };
  const to = { position: [10, 20, 30] as [number, number, number], target: [4, 2, 0] as [number, number, number] };
  it('easeInOut runs 0 to 1, is symmetric and clamps', () => {
    expect(easeInOut(0)).toBe(0);
    expect(easeInOut(1)).toBe(1);
    expect(easeInOut(0.5)).toBeCloseTo(0.5);
    expect(easeInOut(0.25)).toBeLessThan(0.25);
    expect(easeInOut(0.75)).toBeGreaterThan(0.75);
    expect(easeInOut(0.2) + easeInOut(0.8)).toBeCloseTo(1);
    expect(easeInOut(-1)).toBe(0);
    expect(easeInOut(2)).toBe(1);
  });
  it('lerpFrame reaches both ends and blends position and target', () => {
    expect(lerpFrame(from, to, 0)).toEqual(from);
    expect(lerpFrame(from, to, 1)).toEqual(to);
    expect(lerpFrame(from, to, 0.5)).toEqual({ position: [5, 10, 15], target: [2, 2, 2] });
  });
});

describe('P3-6h clampTarget', () => {
  const bounds = { minX: 0, minY: 0, minZ: 0, maxX: 10, maxY: 6, maxZ: 8 };
  it('limits the target to the home box plus the margin on every axis', () => {
    expect(clampTarget([5, 3, 4], bounds)).toEqual([5, 3, 4]);
    expect(clampTarget([-20, -20, -20], bounds)).toEqual([-1, -1, -1]);
    expect(clampTarget([50, 50, 50], bounds)).toEqual([11, 7, 9]);
    expect(clampTarget([10.5, 6.5, 8.5], bounds, 0)).toEqual([10, 6, 8]);
  });
  it('leaves the target alone without bounds', () => {
    expect(clampTarget([99, 99, 99], null)).toEqual([99, 99, 99]);
  });
});

describe('plan aligned to the walls: isometric camera and stair drag helpers', () => {
  const frame = { target: [2, 1.5, 3] as [number, number, number], radius: 4 };
  const deg = (d: number) => (d * Math.PI) / 180;

  it('isometricPosition: no angle (or 0) is the old position', () => {
    expect(isometricPosition(frame, 0)).toEqual(isometricPosition(frame));
  });
  it('isometricPosition: the 45 degree view is measured from the wall axes; distance and height do not change', () => {
    const angle = deg(-16);
    const plain = isometricPosition(frame);
    const turned = isometricPosition(frame, angle);
    expect(turned[1]).toBeCloseTo(plain[1], 9);
    const a = [plain[0] - 2, plain[2] - 3], b = [turned[0] - 2, turned[2] - 3];
    expect(Math.hypot(b[0]!, b[1]!)).toBeCloseTo(Math.hypot(a[0]!, a[1]!), 9);
    // Turned back onto the screen (home -> screen is rotate by the angle) it is the unturned offset.
    const back = [b[0]! * Math.cos(angle) - b[1]! * Math.sin(angle), b[0]! * Math.sin(angle) + b[1]! * Math.cos(angle)];
    expect(back[0]).toBeCloseTo(a[0]!, 9);
    expect(back[1]).toBeCloseTo(a[1]!, 9);
    // ... and still equal parts x and z there (45 degrees from the axes).
    expect(back[0]).toBeCloseTo(back[1]!, 9);
  });

  it('rayPlanePoint: intersects the horizontal plane, parallel rays and planes behind the origin give null', () => {
    expect(rayPlanePoint([1, 5, 2], [0, -1, 0], 1)).toEqual([1, 2]);
    const p = rayPlanePoint([0, 4, 0], [1, -2, 0.5], 0)!;
    expect(p[0]).toBeCloseTo(2, 9);
    expect(p[1]).toBeCloseTo(1, 9);
    expect(rayPlanePoint([0, 4, 0], [1, 0, 0], 0)).toBeNull();
    expect(rayPlanePoint([0, 4, 0], [0, 1, 0], 0)).toBeNull(); // the plane is behind the ray
    expect(rayPlanePoint([0, 4, 0], [0, -1e-12, 1], 0)).toBeNull();
    expect(rayPlanePoint([0, 4, 0], [Number.NaN, -1, 0], 0)).toBeNull();
  });

  it('pointerNdc: client pixels to normalised device coordinates (y up); an empty rect gives null', () => {
    const rect = { left: 10, top: 20, width: 200, height: 100 };
    expect(pointerNdc(rect, [110, 70])).toEqual([0, -0]);
    expect(pointerNdc(rect, [10, 20])).toEqual([-1, 1]);
    expect(pointerNdc(rect, [210, 120])).toEqual([1, -1]);
    expect(pointerNdc({ ...rect, width: 0 }, [0, 0])).toBeNull();
  });
});
