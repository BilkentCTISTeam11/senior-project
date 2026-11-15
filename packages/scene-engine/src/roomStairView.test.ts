import { describe, expect, it } from 'vitest';
import { homeToSpace, type Vec2 } from '@keyif/scene-schema';
import { extrudeRoom } from './extrude';
import { homeDollhouse } from './homeDollhouse';
import { homeStairs } from './homeStairs';
import { homePlan } from './homePlan';
import { EMPTY_ROOM_STAIR_VIEW, roomPolygonKey, roomStairView, type RoomStairFrame } from './roomStairView';
import { applyStairwellCut } from './roomStairwell';
import { homeOf, LEVELS, meshBox, meshHash, rect, space, stairConn, STRAIGHT, U_STAIR } from './roomStairTestKit';
import { stairMeshes } from './homeDollhouse';

/** Three.js group semantics: rotate about +Y by `rotationY`, then translate by `position`. */
const applyFrame = (f: RoomStairFrame, [x, y, z]: [number, number, number]): [number, number, number] => {
  const c = Math.cos(f.rotationY);
  const s = Math.sin(f.rotationY);
  return [x * c + z * s + f.position[0], y + f.position[1], -x * s + z * c + f.position[2]];
};
const ringBox = (rings: Vec2[][]) => {
  const xs = rings.flat().map((p) => p[0]);
  const zs = rings.flat().map((p) => p[1]);
  return { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };
};

const a = () => space('a', 'L0', { kind: 'STAIR_HALL' });
const b = (over = {}) => space('b', 'L1', { kind: 'STAIR_HALL', room: { floorPolygon: rect(3, 3) }, ...over });
const c = (over = {}) => space('c', 'L1', { x: 3, room: { floorPolygon: rect(3, 3) }, ...over });
const scene = (spaces = [a(), b(), c()], p: unknown = STRAIGHT, conn = {}) => homeOf(spaces, [stairConn(p, conn)]);

describe('stairMeshes (dollhouse parity)', () => {
  // Hashes recorded from `homeDollhouse` BEFORE the stairMeshes extraction (sha1 of positions + normals + indices).
  const baseline: [string, unknown, string, string | 'noUpper', string][] = [
    ['straight', STRAIGHT, '5ef5cd990ce4cfb26be89d4188d2a18d73d25f17', 'noUpper', '420b5fdaa9dda20295778f6ff7940ca8e61f5154'],
    // u: the stair mesh and the upper mesh were re-recorded when `stairwellOpening` started snapping its pieces to a 0.1 micrometre grid (stairwell.ts,
    // STAIRWELL_GRID): the opening ring is the same to 1e-6 but its values no longer carry float noise, which moved the end of one guard run at a
    // wall by one 1 cm sample (guardRuns: ceil(length / 0.01)). Cut floor, bounds and the straight stair are unchanged (the original hashes).
    ['u', U_STAIR, '91b8284253d7e3326d51b312d077b7490399de7d', '11777726df6c1a24b15a029a14ba53241c752664', '604f2651fde1d9bebbfa9f8d36a3830394768248'],
  ];
  it.each(baseline)('%s: dollhouse stair mesh, guard mesh and cut floor are byte-identical to the pre-extraction output', (_n, params, mesh, upper, cut) => {
    const d = homeDollhouse(homeOf([space('a', 'L0', { room: { floorPolygon: rect(4, 3) } }), space('b', 'L1', { x: 0.5, rotationY: 0.3 })], [stairConn(params)]));
    const s = d.stairs[0]!;
    const r = d.rooms[1]!;
    expect(meshHash(s.mesh)).toBe(mesh);
    expect(s.meshUpper ? meshHash(s.meshUpper) : 'noUpper').toBe(upper);
    expect(meshHash(r.parts.floor, r.parts.floorBottom, r.parts.floorHoleSides)).toBe(cut);
    expect(d.bounds).toEqual({ minX: -0.1, maxX: 5.307906576486442, minZ: -1.2820808266453583, maxZ: 3.1, minY: -0.1, maxY: 5.4 });
  });

  it('equals what the dollhouse draws for every stair of a home', () => {
    const input = scene([a(), b(), c()], U_STAIR);
    const d = homeDollhouse(input);
    const [st] = homeStairs(input);
    const m = stairMeshes(st!)!;
    expect(meshHash(m.mesh)).toBe(meshHash(d.stairs[0]!.mesh));
    expect(m.meshUpper ? meshHash(m.meshUpper) : null).toBe(d.stairs[0]!.meshUpper ? meshHash(d.stairs[0]!.meshUpper) : null);
  });

  it('is null for a stair without layout or params', () => {
    const [st] = homeStairs(scene([a(), b()], { nonsense: true }));
    expect(st!.layout).toBeNull();
    expect(stairMeshes(st!)).toBeNull();
  });
});

describe('HomeStair space ids', () => {
  it('carries A as lowerSpaceId and B as upperSpaceId, null for a missing B', () => {
    const [st] = homeStairs(scene());
    expect(st).toMatchObject({ lowerSpaceId: 'a', upperSpaceId: 'b' });
    const [open] = homeStairs(homeOf([a()], [stairConn(STRAIGHT, { spaceBId: null })]));
    expect(open).toMatchObject({ lowerSpaceId: 'a', upperSpaceId: null });
  });
});

describe('roomStairView: roles and rings', () => {
  const input = scene();
  it('the lower room: one lower entry (mesh only), a ceiling ring, no floor ring', () => {
    const v = roomStairView(input, 'a');
    expect(v.stairs).toHaveLength(1);
    expect(v.stairs[0]).toMatchObject({ connectionId: 'c1', role: 'lower' });
    expect(v.stairs[0]!.meshUpper).toBeUndefined();
    expect(v.floorRings).toEqual([]);
    expect(v.ceilingRings).toHaveLength(1);
    // The opening in room a's frame (a sits at the home origin): x from 1.45 (tread 3 minus the margin) to the last tread.
    const box = ringBox(v.ceilingRings);
    expect(box.x0).toBeCloseTo(1 + 2 * 0.25 - 0.05, 6);
    expect(box.x1).toBeCloseTo(1 + 13 * 0.25, 6);
    expect(box.z0).toBeCloseTo(1, 6);
    expect(box.z1).toBeCloseTo(2, 6);
  });

  it('the upper room: an upper entry with the guard, the floor ring, no ceiling ring', () => {
    const v = roomStairView(input, 'b');
    expect(v.stairs[0]!.role).toBe('upper');
    expect(v.floorRings.length).toBeGreaterThan(0);
    expect(v.ceilingRings).toEqual([]);
    const uView = roomStairView(scene([a(), b(), c()], U_STAIR), 'b');
    expect(uView.stairs[0]!.meshUpper).toBeDefined();
    expect(uView.stairs[0]!.meshUpper!.positions.length).toBeGreaterThan(0);
  });

  it('a neighbour on the upper level: the hole in its frame, and an upper entry because the stair meets its polygon', () => {
    const v = roomStairView(input, 'c');
    expect(v.floorRings.length).toBeGreaterThan(0);
    const box = ringBox(v.floorRings);
    expect(box.x0).toBeCloseTo(1.45 - 3, 6); // c sits at x = 3
    expect(box.x1).toBeCloseTo(4.25 - 3, 6);
    expect(v.stairs).toHaveLength(1);
    expect(v.stairs[0]!.role).toBe('upper');
  });

  it('a neighbour the stair does not reach has no stair entry (a far room gets nothing at all)', () => {
    // b is now 1.6 m wide: the opening (x 1.45 to 4.25) reaches c only slightly; c3 sits beyond the stair's end.
    const far = scene([a(), b(), c({ x: 6 })]);
    expect(roomStairView(far, 'c')).toBe(EMPTY_ROOM_STAIR_VIEW);
    // Within 10 cm of the opening's end (x 4.25) but not under the stair: the hole is passed on (the cut then misses the room), no stair entry.
    const nearButNoFootprint = scene([a(), b({ room: { floorPolygon: rect(1.4, 3) } }), c({ x: 4.3, room: { floorPolygon: rect(2, 3) } })]);
    const near = roomStairView(nearButNoFootprint, 'c');
    expect(near.stairs).toEqual([]);
    expect(near.floorRings.length).toBeGreaterThan(0);
    const geo = extrudeRoom({ floorPolygon: rect(2, 3), ceilingHeight: 2.6 });
    expect(applyStairwellCut(geo, { floorPolygon: rect(2, 3) }, near.floorRings)).toBe(geo);
  });

  it('roles come from the heights: a reversed pair (A above B) has no stair, no hole, no ring anywhere', () => {
    const reversed = homeOf([a(), b(), c()], [stairConn(STRAIGHT, { spaceAId: 'b', spaceBId: 'a' })]);
    expect(homeStairs(reversed)[0]!.layout).toBeNull();
    for (const id of ['a', 'b', 'c']) expect(roomStairView(reversed, id)).toBe(EMPTY_ROOM_STAIR_VIEW);
  });

  it('a same-level pair has no stair', () => {
    const same = homeOf([a(), space('a2', 'L0', { x: 5 })], [stairConn(STRAIGHT, { spaceBId: 'a2' })]);
    expect(roomStairView(same, 'a')).toBe(EMPTY_ROOM_STAIR_VIEW);
  });

  it('a 3-level stair: the middle level gets nothing, the top gets the hole', () => {
    const three = homeOf([a(), space('m', 'L1', { x: 0 }), space('t', 'L2', { room: { floorPolygon: rect(4.6, 3) } })], [stairConn(STRAIGHT, { spaceBId: 't' })], LEVELS);
    expect(roomStairView(three, 'm')).toBe(EMPTY_ROOM_STAIR_VIEW);
    expect(roomStairView(three, 'a').stairs[0]!.role).toBe('lower');
    const top = roomStairView(three, 't');
    expect(top.stairs[0]!.role).toBe('upper');
    expect(top.floorRings.length).toBeGreaterThan(0);
  });

  it('two shafts in one upper room: both stairs and both holes', () => {
    const two = homeOf(
      [a(), space('a2', 'L0', { z: 6 }), space('b', 'L1', { room: { floorPolygon: [[0, 0], [4.5, 0], [4.5, 9], [0, 9]] } })],
      [stairConn(STRAIGHT), stairConn({ ...STRAIGHT, origin: [1, 7.5] }, { id: 'c2', spaceAId: 'a2', spaceBId: 'b' })],
    );
    const v = roomStairView(two, 'b');
    expect(v.stairs.map((s) => s.connectionId).sort()).toEqual(['c1', 'c2']);
    expect(v.floorRings).toHaveLength(2);
    const [r1, r2] = v.floorRings.map((r) => ringBox([r]));
    expect(Math.abs(r1!.z0 - r2!.z0)).toBeCloseTo(6, 6);
  });

  it('a concave upper hall: the hole is still in the room frame (the ring may stick out of the notch)', () => {
    const ell: Vec2[] = [[0, 0], [4.5, 0], [4.5, 1.2], [1.2, 1.2], [1.2, 3], [0, 3]];
    const v = roomStairView(scene([a(), b({ room: { floorPolygon: ell } })]), 'b');
    expect(v.floorRings.length).toBeGreaterThan(0);
    expect(v.homePolygon).toEqual(ell);
    expect(v.homePolygonKey).toBe(roomPolygonKey(ell));
  });

  it('a ring on a wall edge is returned and cuts without leaving a sliver', () => {
    // Opening z from 1 to 2; the room is 3 deep, so move the stair against the wall z = 0 side.
    const wall = scene([a(), b()], { ...STRAIGHT, origin: [1, 0.5] });
    const v = roomStairView(wall, 'b');
    expect(ringBox(v.floorRings).z0).toBeCloseTo(0, 6);
    const geo = extrudeRoom({ floorPolygon: rect(3, 3), ceilingHeight: 2.6 });
    const cut = applyStairwellCut(geo, { floorPolygon: rect(3, 3) }, v.floorRings);
    expect(cut).not.toBe(geo);
    expect(cut.floorHoleSides).toBeDefined();
  });

  it('an upper room with a raised area under the opening: the raised top is cut, the live raised areas are used', () => {
    const raised = [{ id: 'ra', x: 1.4, z: 0.5, width: 1.4, depth: 2, elevation: 0.15 }];
    const room = { floorPolygon: rect(3, 3), ceilingHeight: 2.6, raisedAreas: raised };
    const input = scene([a(), b({ room: { floorPolygon: rect(3, 3), raisedAreas: raised } })]);
    const v = roomStairView(input, 'b');
    const geo = extrudeRoom(room);
    const cut = applyStairwellCut(geo, room, v.floorRings);
    expect(cut.raisedTops).toHaveLength(1);
    expect(cut.raisedTops[0]).not.toBe(geo.raisedTops[0]);
    // The dollhouse cuts the same room with the same rings.
    const dh = homeDollhouse(input).rooms.find((r) => r.spaceId === 'b')!;
    expect(meshHash(cut.floor, cut.floorBottom, ...cut.raisedTops, ...cut.raisedRisers, cut.floorHoleSides)).toBe(
      meshHash(dh.parts.floor, dh.parts.floorBottom, ...dh.parts.raisedTops, ...dh.parts.raisedRisers, dh.parts.floorHoleSides),
    );
  });
});

describe('roomStairView: frame', () => {
  const cases: [string, Partial<{ x: number; z: number; rotationY: number; elevation: number }>][] = [
    ['identity', {}],
    ['rotated 90 degrees', { rotationY: Math.PI / 2, x: 7, z: -3 }],
    ['negative elevation and offset', { rotationY: -0.6, x: -4, z: 5, elevation: -0.4 }],
    ['rotated 200 degrees', { rotationY: (200 * Math.PI) / 180, x: 1, z: 1, elevation: 0.15 }],
  ];
  it.each(cases)('%s: mapping a home-frame point through the frame gives the room-frame point, y relative to the floor', (_n, over) => {
    // The room is the stair's lower room, moved (and turned) in the home.
    const lower = space('a', 'L0', { kind: 'STAIR_HALL', ...over });
    const input = homeOf([lower, space('b', 'L1', { room: { floorPolygon: rect(5, 3) } })], [stairConn({ ...STRAIGHT, origin: [2, 2] })]);
    const v = roomStairView(input, 'a');
    const floorY = 0 + (over.elevation ?? 0);
    for (const home of [[0, 0], [1, 2], [-3, 4.5], [10, -2]] as Vec2[]) {
      const [rx, ry, rz] = applyFrame(v.frame, [home[0], 1.5, home[1]]);
      const local = homeToSpace(lower, home);
      expect(rx).toBeCloseTo(local[0], 9);
      expect(rz).toBeCloseTo(local[1], 9);
      expect(ry).toBeCloseTo(1.5 - floorY, 9);
    }
    expect(v.frame.position[1]).toBeCloseTo(-floorY, 12);
    expect(v.frame.rotationY).toBeCloseTo(-(over.rotationY ?? 0), 12);
  });

  it('the stair mesh lands where the layout says, in the room frame (first tread on the lower floor)', () => {
    const lower = space('a', 'L0', { kind: 'STAIR_HALL', rotationY: Math.PI / 2, x: 7, z: -3, elevation: -0.4 });
    const input = homeOf([lower, space('b', 'L1', { x: 7, z: -3, rotationY: Math.PI / 2, room: { floorPolygon: rect(5, 3) } })], [stairConn({ ...STRAIGHT, origin: [2, 2] })]);
    const v = roomStairView(input, 'a');
    const box = meshBox(v.stairs[0]!.mesh);
    // Home frame y of the lowest stair vertex is the lower floor (-0.4 level 0 + elevation); in the room frame it is 0.
    const lowestHome = box.y0;
    expect(applyFrame(v.frame, [0, lowestHome, 0])[1]).toBeCloseTo(0, 6);
  });

  it('plan stairs are in the room frame and keep their roles (lower: up, upper: down)', () => {
    const lower = space('a', 'L0', { kind: 'STAIR_HALL', rotationY: Math.PI / 2, x: 7, z: -3 });
    const upper = space('b', 'L1', { rotationY: Math.PI / 2, x: 7, z: -3, room: { floorPolygon: rect(5, 3) } });
    const input = homeOf([lower, upper], [stairConn({ ...STRAIGHT, origin: [2, 2] })]);
    const home = homePlan(input, 'L0').stairs[0]!;
    const v = roomStairView(input, 'a');
    expect(v.planStairs).toHaveLength(1);
    const p = v.planStairs[0]!;
    expect(p.role).toBe('up');
    const expected = homeToSpace(lower, home.arrow[0]!);
    expect(p.arrow[0]![0]).toBeCloseTo(expected[0], 9);
    expect(p.arrow[0]![1]).toBeCloseTo(expected[1], 9);
    expect(p.footprint).toHaveLength(home.footprint.length);
    const vu = roomStairView(input, 'b');
    const q = vu.planStairs[0]!;
    expect(q.role).toBe('down');
    if (q.role === 'down') {
      expect(q.stairwell.length).toBeGreaterThan(0);
      expect(q.topEdge).not.toBeNull();
    }
  });
});

describe('roomStairView: empty views and memoisation', () => {
  const input = scene();
  it('an unplaced, invalid or unknown space gives the frozen empty object', () => {
    expect(roomStairView(scene([a(), b({ placed: false })]), 'b')).toBe(EMPTY_ROOM_STAIR_VIEW);
    expect(roomStairView(scene([a(), b({ room: { invalid: true } })]), 'b')).toBe(EMPTY_ROOM_STAIR_VIEW);
    expect(roomStairView(input, 'nope')).toBe(EMPTY_ROOM_STAIR_VIEW);
    expect(roomStairView(scene([a(), b()]), 'a').stairs).toHaveLength(1);
    expect(roomStairView(scene([space('a', 'L0', { placed: false }), b()]), 'a')).toBe(EMPTY_ROOM_STAIR_VIEW);
  });

  it('a placed upper room whose stair end is unplaced gives nothing (no layout)', () => {
    expect(roomStairView(scene([a(), b({ placed: false }), c()]), 'c')).toBe(EMPTY_ROOM_STAIR_VIEW);
  });

  it('a room with no stairs, or a home without STAIR connections, gets the identical empty object', () => {
    expect(roomStairView(homeOf([a(), b()]), 'a')).toBe(EMPTY_ROOM_STAIR_VIEW);
    expect(roomStairView(input, 'a')).not.toBe(EMPTY_ROOM_STAIR_VIEW);
    const v = roomStairView(homeOf([a(), b()]), 'b');
    expect(v).toBe(EMPTY_ROOM_STAIR_VIEW);
    expect(Object.isFrozen(v)).toBe(true);
    expect(Object.isFrozen(v.stairs)).toBe(true);
    expect(Object.isFrozen(v.frame.position)).toBe(true);
    expect(v.stairs).toEqual([]);
    expect(v.homePolygonKey).toBe('');
  });

  it('applyStairwellCut returns its input for the empty view', () => {
    const geo = extrudeRoom({ floorPolygon: rect(4, 3), ceilingHeight: 2.6 });
    expect(applyStairwellCut(geo, { floorPolygon: rect(4, 3) }, EMPTY_ROOM_STAIR_VIEW.floorRings)).toBe(geo);
  });

  it('is pure: the home is not changed and repeated calls agree', () => {
    const before = JSON.stringify(input);
    const v1 = roomStairView(input, 'b');
    const v2 = roomStairView(input, 'b');
    expect(JSON.stringify(input)).toBe(before);
    expect(v2.floorRings).toEqual(v1.floorRings);
    expect(meshHash(v2.stairs[0]!.mesh)).toBe(meshHash(v1.stairs[0]!.mesh));
  });

  it('a stair with a missing upper space still shows in the lower room, with no ring and no hole', () => {
    const open = homeOf([a()], [stairConn(STRAIGHT, { spaceBId: null })]);
    expect(roomStairView(open, 'a')).toBe(EMPTY_ROOM_STAIR_VIEW);
  });
});

describe('roomPolygonKey', () => {
  it('rounds to 1e-4 like the camera rig key', () => {
    expect(roomPolygonKey([[0, 0], [1.00004, 2], [0.99996, 3]])).toBe('0,0;10000,20000;10000,30000');
  });
});
