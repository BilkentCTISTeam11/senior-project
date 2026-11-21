import { describe, expect, it } from 'vitest';
import { homeDollhouseRooms } from './homeDollhouse';
import { sharedWalls } from './sharedWalls';
import { homeStairs } from './homeStairs';
import { wallsOf } from './polygon';
import { bodyWallRects, fadeStep, roomWallRects, wallOccluders, wallsFacingOut, WALL_FACING_MARGIN, WALL_GHOST_ALPHA, type WallRect } from './wallFade';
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
    expect(fadeStep(1, WALL_GHOST_ALPHA, 50, 100)).toBeCloseTo(1 - (1 - WALL_GHOST_ALPHA) / 2, 10);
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

describe('roomWallRects normals (E31)', () => {
  const square = wallsOf([[0, 0], [4, 0], [4, 3], [0, 3]]);
  it('walls from wallsOf carry the outward plan normal; plain segments carry none', () => {
    const rects = roomWallRects([{ spaceId: 's', transform: { x: 0, z: 0, rotationY: 0, y: 0 }, height: 2.5, walls: square }]);
    // Wall 0 runs along +x at z = 0, the room lies at z > 0: out is -z.
    expect(rects[0]!.nx).toBeCloseTo(0); expect(rects[0]!.nz).toBeCloseTo(-1);
    expect(rects[1]!.nx).toBeCloseTo(1); expect(rects[1]!.nz).toBeCloseTo(0);
    expect(roomWallRects([{ spaceId: 's', transform: { x: 0, z: 0, rotationY: 0, y: 0 }, height: 2, walls: [{ start: [0, 0], end: [1, 0] }] }])[0]!.nx).toBeUndefined();
  });
  it('the normal turns with the room', () => {
    const rects = roomWallRects([{ spaceId: 's', transform: { x: 10, z: 20, rotationY: Math.PI / 2, y: 3 }, height: 2.5, walls: square }]);
    // rotateY(+90deg): (x, z) -> (z, -x); wall 0's outward (0, -1) becomes (-1, 0).
    expect(rects[0]!.nx).toBeCloseTo(-1); expect(rects[0]!.nz).toBeCloseTo(0);
    for (const r of rects) expect(Math.hypot(r.nx!, r.nz!)).toBeCloseTo(1);
  });
});

describe('wallsFacingOut (E31)', () => {
  const rects = roomWallRects([{ spaceId: 'r', transform: { x: 0, z: 0, rotationY: 0, y: 0 }, height: 2.5, walls: wallsOf([[0, 0], [4, 0], [4, 3], [0, 3]]) }]);
  const facing = (camera: [number, number, number], previous?: string[]) => [...wallsFacingOut(camera, rects, previous ? new Set(previous) : undefined)].sort();
  it('camera inside the room, or straight above it: no wall shows its outer side', () => {
    expect(facing([2, 1.5, 1.5])).toEqual([]);
    expect(facing([2, 30, 1.5])).toEqual([]);
  });
  it('camera outside one wall: that wall only; at a corner: both walls of the corner', () => {
    expect(facing([2, 1.5, -6])).toEqual(['r:0']);
    expect(facing([9, 4, 1.5])).toEqual(['r:1']);
    expect(facing([9, 4, -6])).toEqual(['r:0', 'r:1']);
    expect(facing([-5, 1, 9])).toEqual(['r:2', 'r:3']);
  });
  it('every orbit angle outside the room opens at least one wall and never all four', () => {
    for (let k = 0; k < 72; k++) {
      const a = (k / 72) * Math.PI * 2;
      const f = facing([2 + 12 * Math.cos(a), 5, 1.5 + 12 * Math.sin(a)]);
      expect(f.length).toBeGreaterThanOrEqual(1);
      expect(f.length).toBeLessThanOrEqual(2);
    }
  });
  it('the camera height does not matter (a wall is open from above its top too)', () => {
    expect(facing([2, 0.1, -6])).toEqual(['r:0']);
    expect(facing([2, 40, -6])).toEqual(['r:0']);
  });
  it('inside the margin the last state stands; beyond it the side decides', () => {
    const m = WALL_FACING_MARGIN;
    expect(facing([2, 1, -m / 2])).toEqual([]);
    expect(facing([2, 1, -m / 2], ['r:0'])).toEqual(['r:0']);
    expect(facing([2, 1, m / 2], ['r:0'])).toEqual(['r:0']);
    expect(facing([2, 1, m + 0.01], ['r:0'])).toEqual([]);
    expect(facing([2, 1, -m - 0.01])).toEqual(['r:0']);
  });
  it('shared bodies (no normal) and zero-length walls never face out', () => {
    const body = bodyWallRects([{ id: 'b', polygon: [[0, 0], [4, 0], [4, 0.1], [0, 0.1]], yMin: 0, yMax: 2.5 }]);
    expect(wallsFacingOut([2, 1, -6], body).size).toBe(0);
    expect(wallsFacingOut([2, 1, -6], [{ id: 'z', ax: 1, az: 1, bx: 1, bz: 1, y0: 0, y1: 2, nx: 0, nz: -1 }]).size).toBe(0);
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
  it('E31: from every orbit angle outside the closed Stairs box at least one of its walls shows its outer side, and the far ones stay', () => {
    const stairs = roomWallRects(rooms.rooms.filter((r) => r.spaceId === conn.spaceAId));
    expect(stairs.every((w) => w.nx !== undefined)).toBe(true);
    for (let k = 0; k < 36; k++) {
      const a = (k / 36) * Math.PI * 2;
      for (const y of [lowerY + 0.6, lowerY + 3, lowerY + 9]) {
        const open = wallsFacingOut([cx + 12 * Math.cos(a), y, cz + 12 * Math.sin(a)], stairs);
        expect(open.size).toBeGreaterThanOrEqual(1);
        expect(open.size).toBeLessThan(stairs.length);
      }
    }
  });
  it('camera directly above the stair centre: none of the stair-hall walls', () => {
    const s = wallOccluders({ camera: [cx, lowerY + 12, cz], focusPoints: [mid], walls });
    const hall = [...s].filter((id) => hallIds.some((h) => id.startsWith(`${h}:`)));
    expect(hall).toEqual([]);
  });
});

describe('wallOccluders hysteresis (previous)', () => {
  const wall: WallRect = { id: 'w', ax: 0, az: 0, bx: 4, bz: 0, y0: 0, y1: 3 };
  const focus: [number, number, number] = [2, 1, -3];
  it('a hidden wall stays hidden just past the end of its rectangle, a clear one does not flip on until it is really crossed', () => {
    // The segment from the camera to the focus crosses the wall plane 0.05 m beyond its end (u = 4.05).
    const cam: [number, number, number] = [5.3, 1, 3];
    const f: [number, number, number] = [2.8, 1, -3];
    const out = (previous?: Set<string>) => wallOccluders({ camera: cam, focusPoints: [f], walls: [wall], nearWall: 0, ...(previous ? { previous } : {}) });
    expect(out().has('w')).toBe(false);
    expect(out(new Set(['w'])).has('w')).toBe(true);
    expect(out(new Set(['other'])).has('w')).toBe(false);
  });
  it('a hidden wall stays hidden while the camera is within the hold band on the focus side of its plane', () => {
    const cam: [number, number, number] = [2, 1, -0.05];
    expect(wallOccluders({ camera: cam, focusPoints: [focus], walls: [wall], nearWall: 0 }).has('w')).toBe(false);
    expect(wallOccluders({ camera: cam, focusPoints: [focus], walls: [wall], nearWall: 0, previous: new Set(['w']) }).has('w')).toBe(true);
    // Clearly past the band: clear.
    expect(wallOccluders({ camera: [2, 1, -1], focusPoints: [focus], walls: [wall], nearWall: 0, previous: new Set(['w']) }).has('w')).toBe(false);
  });
});

describe('bodyWallRects inside (P3-6p)', () => {
  // Body between room A (z <= 0, face on z = 0) and room B (z >= 0.1, face on z = 0.1): A's face is p0->p1, B's is p2->p3.
  const ccw = [[0, 0], [4, 0], [4, 0.1], [0, 0.1]] as const;
  const cw = [[0, 0.1], [4, 0.1], [4, 0], [0, 0]] as const; // mirrored: A is the room at z >= 0.1
  const body = (polygon: typeof ccw | typeof cw) => ({ id: 'b', polygon: polygon as never, yMin: 0, yMax: 2.5 });
  const withN = (r: readonly WallRect[]) => r.filter((x) => x.nx !== undefined);

  it('inside "a": only the edge on A\'s face carries the unit normal pointing to the other face; the other edge none', () => {
    const r = bodyWallRects([body(ccw)], new Map([['b', 'a' as const]]));
    expect(r).toHaveLength(2);
    expect(withN(r)).toHaveLength(1);
    expect(withN(r)[0]).toMatchObject({ id: 'body:b', ax: 0, az: 0, bx: 4, bz: 0, nz: 1 });
    expect(withN(r)[0]!.nx!).toBeCloseTo(0, 9);
    expect(Math.hypot(withN(r)[0]!.nx!, withN(r)[0]!.nz!)).toBeCloseTo(1, 9);
  });
  it('inside "b": the edge on B\'s face, normal pointing back toward A', () => {
    const r = bodyWallRects([body(ccw)], new Map([['b', 'b' as const]]));
    expect(withN(r)).toHaveLength(1);
    expect(withN(r)[0]).toMatchObject({ ax: 4, az: 0.1, bx: 0, bz: 0.1, nz: -1 });
    expect(withN(r)[0]!.nx!).toBeCloseTo(0, 9);
  });
  it('a mirrored (clockwise) polygon gives the same directions: the normal always points to the other face', () => {
    const a = withN(bodyWallRects([body(cw)], new Map([['b', 'a' as const]])))[0]!;
    expect(a.nz).toBeCloseTo(-1, 9); // A's face is at z = 0.1, the other face at z = 0
    const b = withN(bodyWallRects([body(cw)], new Map([['b', 'b' as const]])))[0]!;
    expect(b.nz).toBeCloseTo(1, 9);
  });
  it('bodies without inside are unchanged: no normals, also when another body is named', () => {
    expect(withN(bodyWallRects([body(ccw)]))).toHaveLength(0);
    expect(withN(bodyWallRects([body(ccw)], new Map([['x', 'a' as const]])))).toHaveLength(0);
  });
  it('wallsFacingOut on an opened body: camera on the neighbour\'s side beyond the margin fades it, the room side keeps it, inside the margin the last state stands', () => {
    // Room A is the open one (z < 0); its face is on z = 0, the neighbour B is at z > 0.1.
    const rects = bodyWallRects([body(ccw)], new Map([['b', 'a' as const]]));
    const facing = (cam: [number, number, number], prev?: string[]) => [...wallsFacingOut(cam, rects, prev ? new Set(prev) : undefined)];
    expect(facing([2, 1.5, 3])).toEqual(['body:b']);
    expect(facing([2, 1.5, -3])).toEqual([]);
    const m = WALL_FACING_MARGIN;
    expect(facing([2, 1.5, m / 2])).toEqual([]);
    expect(facing([2, 1.5, m / 2], ['body:b'])).toEqual(['body:b']);
    expect(facing([2, 1.5, -m / 2], ['body:b'])).toEqual(['body:b']);
    expect(facing([2, 1.5, -m - 0.01], ['body:b'])).toEqual([]);
  });
});

describe('wallOccluders segmentExempt (P3-6p)', () => {
  const wall: WallRect = { id: 'w', ax: 0, az: 0, bx: 4, bz: 0, y0: 0, y1: 2.5 };
  it('an exempt wall behind the target is not an occluder; a wall that is not exempt still is', () => {
    const input = { camera: [2, 1, -4] as [number, number, number], focusPoints: [[2, 1, 4] as [number, number, number]], walls: [wall] };
    expect(wallOccluders(input).has('w')).toBe(true);
    expect(wallOccluders({ ...input, segmentExempt: new Set(['w']) }).has('w')).toBe(false);
    expect(wallOccluders({ ...input, segmentExempt: new Set(['other']) }).has('w')).toBe(true);
  });
  it('the near-camera rule still applies to an exempt wall', () => {
    const input = { camera: [2, 1, -0.2] as [number, number, number], focusPoints: [[2, 1, -4] as [number, number, number]], walls: [wall], segmentExempt: new Set(['w']) };
    expect(wallOccluders(input).has('w')).toBe(true);
    expect(wallOccluders({ ...input, camera: [2, 1, -0.5] }).has('w')).toBe(false);
  });
});
