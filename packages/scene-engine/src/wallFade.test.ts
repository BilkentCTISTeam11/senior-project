import { describe, expect, it } from 'vitest';
import { homeDollhouseRooms } from './homeDollhouse';
import { sharedWalls } from './sharedWalls';
import { homeStairs } from './homeStairs';
import { bodyWallRects, fadeStep, roomWallRects, wallOccluders, WALL_GHOST_ALPHA, type WallRect } from './wallFade';
import evim from './__fixtures__/evimStairHome.json';

// A wall along x at z = 0, x 0..4, heights 0..2.5.
const W: WallRect = { id: 'w', ax: 0, az: 0, bx: 4, bz: 0, y0: 0, y1: 2.5 };
const occ = (camera: [number, number, number], focus: [number, number, number][], walls: WallRect[] = [W], nearWall?: number) =>
  wallOccluders({ camera, focusPoints: focus, walls, nearWall });

describe('wallOccluders', () => {
  it('a wall between camera and focus is an occluder', () => {
    expect(occ([2, 1.5, -5], [[2, 1, 3]]).has('w')).toBe(true);
  });
  it('focus behind the wall from the camera side still crosses; same side does not', () => {
    expect(occ([2, 1.5, 5], [[2, 1, 3]]).size).toBe(0);
    expect(occ([2, 1.5, 5], [[2, 1, -3]]).has('w')).toBe(true);
  });
  it('the segment passing above or beside the rectangle does not cross', () => {
    expect(occ([2, 5, -5], [[2, 4, 3]]).size).toBe(0); // above the top at the crossing
    expect(occ([9, 1, -5], [[9, 1, 3]]).size).toBe(0); // beyond the wall end
  });
  it('camera on the wall plane or focus on the wall plane is not crossed strictly inside', () => {
    expect(occ([2, 3, 0], [[2, 1, 3]], [W], 0).size).toBe(0); // camera on the plane, above the wall
    expect(occ([2, 1, -3], [[2, 1, 0]], [W], 0).size).toBe(0);
    expect(occ([-3, 1, 0], [[7, 1, 0]], [W], 0).size).toBe(0); // along the plane
  });
  it('degenerate zero-length wall is ignored, even with the camera on it', () => {
    const z: WallRect = { id: 'z', ax: 1, az: 1, bx: 1, bz: 1, y0: 0, y1: 2.5 };
    expect(occ([1, 1, 1], [[1, 1, 3]], [z]).size).toBe(0);
  });
  it('camera inside a room crosses none of its walls', () => {
    const room: WallRect[] = [
      { id: 'a', ax: 0, az: 0, bx: 4, bz: 0, y0: 0, y1: 2.5 },
      { id: 'b', ax: 4, az: 0, bx: 4, bz: 4, y0: 0, y1: 2.5 },
      { id: 'c', ax: 4, az: 4, bx: 0, bz: 4, y0: 0, y1: 2.5 },
      { id: 'd', ax: 0, az: 4, bx: 0, bz: 0, y0: 0, y1: 2.5 },
    ];
    expect(occ([2, 2, 2], [[1, 1, 1], [3, 1, 3]], room).size).toBe(0);
  });
  it('a vertical segment inside a room side crosses nothing', () => {
    expect(occ([2, 5, 1], [[2, 0, 1]]).size).toBe(0);
  });
  it('a steep ray crosses only where the height fits', () => {
    expect(occ([2, 10, -1], [[2, 0, 1]]).size).toBe(0); // crosses z=0 at y=5 > 2.5
    expect(occ([2, 3, -1], [[2, 0, 1]]).has('w')).toBe(true); // y=1.5
  });
  it('nearWall: camera within 0.3 m of the wall inside its height range', () => {
    expect(occ([2, 1, 0.2], [[2, 1, 3]]).has('w')).toBe(true);
    expect(occ([2, 1, 0.4], [[2, 1, 3]]).size).toBe(0);
    expect(occ([2, 3, 0.2], [[2, 3, 3]]).size).toBe(0); // above the wall
    expect(occ([-0.2, 1, 0], [[-0.2, 1, 3]]).has('w')).toBe(true); // beyond the end, within 0.3
    expect(occ([2, 1, 0.5], [[2, 1, 3]], [W], 0.6).has('w')).toBe(true);
  });
  it('any focus point is enough', () => {
    expect(occ([2, 1.5, 5], [[2, 1, 3], [2, 1, -3]]).has('w')).toBe(true);
    expect(occ([2, 1.5, 5], [[2, 1, 3], [1, 1, 4]]).size).toBe(0);
  });
});

describe('fadeStep', () => {
  it('ramps linearly down and up, clamps, and lands exactly on the target', () => {
    const rate = (1 - WALL_GHOST_ALPHA) / 120;
    expect(fadeStep(1, WALL_GHOST_ALPHA, 60)).toBeCloseTo(1 - rate * 60, 10);
    expect(fadeStep(1, WALL_GHOST_ALPHA, 120)).toBe(WALL_GHOST_ALPHA);
    expect(fadeStep(0.5, WALL_GHOST_ALPHA, 1000)).toBe(WALL_GHOST_ALPHA);
    expect(fadeStep(WALL_GHOST_ALPHA, 1, 30)).toBeCloseTo(WALL_GHOST_ALPHA + rate * 30, 10);
    expect(fadeStep(0.9, 1, 1000)).toBe(1);
    expect(fadeStep(1, 1, 16)).toBe(1);
    expect(fadeStep(1, 0.15, 0)).toBe(1);
    let a = 1;
    let frames = 0;
    while (a !== WALL_GHOST_ALPHA && frames < 100) { a = fadeStep(a, WALL_GHOST_ALPHA, 16, 120); frames++; }
    expect(frames).toBe(8); // 120/16 = 7.5
  });
  it('honours a custom ramp', () => {
    expect(fadeStep(1, 0.15, 50, 100)).toBeCloseTo(1 - 0.85 / 2, 10);
  });
});

describe('roomWallRects', () => {
  it('rotated upper-level room: inner-face walls in the home frame at the room elevation', () => {
    const rects = roomWallRects([
      { spaceId: 's', transform: { x: 10, z: 20, rotationY: Math.PI / 2, y: 3.2 }, height: 2.6, walls: [{ start: [0, 0], end: [4, 0] }, { start: [4, 0], end: [4, 3] }] },
    ]);
    expect(rects.map((r) => r.id)).toEqual(['s:0', 's:1']);
    // rotateY(+90deg): (x, z) -> (z, -x)
    expect(rects[0]!.y0).toBe(3.2); expect(rects[0]!.y1).toBeCloseTo(5.8);
    expect(rects[0]!.ax).toBeCloseTo(10); expect(rects[0]!.az).toBeCloseTo(20);
    expect(rects[0]!.bx).toBeCloseTo(10); expect(rects[0]!.bz).toBeCloseTo(16);
    expect(rects[1]!.bx).toBeCloseTo(13); expect(rects[1]!.bz).toBeCloseTo(16);
  });
  it('uses the wall index when given', () => {
    expect(roomWallRects([{ spaceId: 's', transform: { x: 0, z: 0, rotationY: 0, y: 0 }, height: 2, walls: [{ start: [0, 0], end: [1, 0], index: 5 }] }])[0]!.id).toBe('s:5');
  });
});

describe('bodyWallRects', () => {
  it('emits both long edges under body:id with yMin..yMax', () => {
    const r = bodyWallRects([{ id: 'b1', polygon: [[0, 0], [4, 0], [4, 0.1], [0, 0.1]], yMin: 3.2, yMax: 5.8 }]);
    expect(r).toHaveLength(2);
    expect(r.every((x) => x.id === 'body:b1' && x.y0 === 3.2 && x.y1 === 5.8)).toBe(true);
    expect(wallOccluders({ camera: [2, 4, -3], focusPoints: [[2, 4, 3]], walls: r }).has('body:b1')).toBe(true);
  });
});

describe('Evim stair home', () => {
  const input = evim as never;
  const rooms = homeDollhouseRooms(input, { sharedWalls: sharedWalls(input) });
  const walls = [...roomWallRects(rooms.rooms), ...bodyWallRects(rooms.sharedWalls?.bodies ?? [])];
  const stair = homeStairs(input)[0]!;
  const lowerY = rooms.rooms.find((r) => r.levelId === stair.lowerLevelId)!.transform.y;
  const conn = evim.connections[0]!;
  const hallIds = [conn.spaceAId, conn.spaceBId];
  const cx = conn.params.origin[0]!;
  const cz = conn.params.origin[1]!;
  const mid: [number, number, number] = [cx, lowerY + 1.6, cz];

  it('camera outside low around the stair, focus mid-rise: some wall occludes', () => {
    let found = false;
    for (let k = 0; k < 16 && !found; k++) {
      const a = (k / 16) * Math.PI * 2;
      const cam: [number, number, number] = [cx + 9 * Math.cos(a), lowerY + 0.6, cz + 9 * Math.sin(a)];
      if (wallOccluders({ camera: cam, focusPoints: [mid], walls }).size > 0) found = true;
    }
    expect(found).toBe(true);
  });
  it('camera directly above the stair centre: none of the stair-hall walls', () => {
    const s = wallOccluders({ camera: [cx, lowerY + 12, cz], focusPoints: [mid], walls });
    const hall = [...s].filter((id) => hallIds.some((h) => id.startsWith(`${h}:`)));
    expect(hall).toEqual([]);
  });
});
