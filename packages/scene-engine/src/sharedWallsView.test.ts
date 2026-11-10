import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { extrudeRoom, type MeshData } from './extrude';
import { bakeHomeLevels } from './homeShell';
import { homeDollhouse, homeDollhouseRooms, type DollhouseInput, type DollhouseSpace } from './homeDollhouse';
import { sharedWalls } from './sharedWalls';
import { sharedBodyMesh, sharedBodySpans, sharedRoomOpenings, sharedWallSkips } from './sharedWallsView';

const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
type Over = Partial<Omit<DollhouseSpace, 'room'>> & { room?: Partial<DollhouseSpace['room']> };
function space(id: string, over: Over = {}): DollhouseSpace {
  const { room, ...rest } = over;
  return {
    id, levelId: 'L0', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
    room: { id: `r-${id}`, name: id, floorPolygon: rect(4, 3), ceilingHeight: 2.6, openings: [], structureOpenings: [], structures: [], raisedAreas: [], invalid: false, ...room },
    ...rest,
  };
}
const home = (spaces: DollhouseSpace[]): DollhouseInput => ({ levels: [{ id: 'L0', sortOrder: 0, elevation: 0 }], spaces, connections: [] });
const door = (wallIndex: number, offset: number, width = 0.9, height = 2.1) =>
  ({ id: `o-${wallIndex}-${offset}`, wallIndex, type: 'DOOR', width, height, sillHeight: 0, offset, swing: 'NONE' }) as DollhouseSpace['room']['openings'][number];

/** Area of the triangles of a mesh, any orientation. */
function area(m: MeshData): number {
  let a = 0;
  for (let i = 0; i < m.indices.length; i += 3) {
    const p = [0, 1, 2].map((k) => m.indices[i + k]! * 3);
    const [ax, ay, az] = [m.positions[p[0]!]!, m.positions[p[0]! + 1]!, m.positions[p[0]! + 2]!];
    const u = [m.positions[p[1]!]! - ax, m.positions[p[1]! + 1]! - ay, m.positions[p[1]! + 2]! - az];
    const v = [m.positions[p[2]!]! - ax, m.positions[p[2]! + 1]! - ay, m.positions[p[2]! + 2]! - az];
    a += Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2;
  }
  return a;
}
const room43 = { floorPolygon: rect(4, 3), ceilingHeight: 2.6 };

describe('extrudeRoom skipWallIntervals', () => {
  it('is off by default: the same geometry with no, empty or foreign intervals', () => {
    const base = extrudeRoom(room43);
    for (const options of [{}, { skipWallIntervals: [] }, { skipWallIntervals: [{ wallIndex: 9, u0: 0, u1: 1, y0: 0, y1: 2.6 }] }]) {
      const other = extrudeRoom(room43, undefined, options);
      expect(other.walls.map((w) => [w.positions, w.outer.positions, w.cap.positions, w.reveals.positions])).toEqual(base.walls.map((w) => [w.positions, w.outer.positions, w.cap.positions, w.reveals.positions]));
    }
  });

  it('a full-height interval removes the outer face, the cap and the reveals there, and keeps the inner face', () => {
    const g = extrudeRoom({ ...room43, openings: [door(1, 1, 0.9)] }, undefined, { skipWallIntervals: [{ wallIndex: 1, u0: 0, u1: 3, y0: 0, y1: 2.6 }] });
    const w = g.walls[1]!;
    expect(w.outer.indices.length).toBe(0);
    expect(w.cap.indices.length).toBe(0);
    expect(w.reveals.indices.length).toBe(0);
    expect(area(w)).toBeCloseTo(3 * 2.6 - 0.9 * 2.1, 6); // the inner face keeps the door hole
    expect(g.walls[0]!.cap.indices.length).toBeGreaterThan(0);
  });

  it('a partial interval keeps the rest of the wall (outer face, cap) and the jambs of an opening outside it', () => {
    const g = extrudeRoom({ ...room43, openings: [door(1, 2.2, 0.7), door(1, 0.3, 0.5)] }, undefined, { skipWallIntervals: [{ wallIndex: 1, u0: 0, u1: 1.5, y0: 0, y1: 2.6 }] });
    const w = g.walls[1]!;
    // outer face: the wall's 3 m x 2.6 m minus the skipped 1.5 m minus the 0.7 x 2.1 door at 2.2
    expect(area(w.outer)).toBeCloseTo((3 - 1.5) * 2.6 - 0.7 * 2.1, 6);
    expect(area(w.cap)).toBeCloseTo(1.5 * 0.1, 6);
    // the door at 2.2 keeps its jambs and lintel reveal; the one at 0.3 (inside the interval) has none
    expect(area(w.reveals)).toBeCloseTo(2 * 2.1 * 0.1 + 0.7 * 0.1, 6);
  });

  it('an interval below the top (the neighbour is lower) leaves the outer face above it and the cap', () => {
    const g = extrudeRoom(room43, undefined, { skipWallIntervals: [{ wallIndex: 1, u0: 0, u1: 3, y0: 0, y1: 2.2 }] });
    const w = g.walls[1]!;
    expect(area(w.outer)).toBeCloseTo(3 * 0.4, 6);
    expect(area(w.cap)).toBeCloseTo(3 * 0.1, 6);
  });
});

describe('extrudeRoom skipWallIntervals: robustness', () => {
  it('clamps intervals to the wall and drops empty or inverted ones', () => {
    const base = extrudeRoom(room43);
    const skipped = extrudeRoom(room43, undefined, {
      skipWallIntervals: [
        { wallIndex: 1, u0: 5, u1: 6, y0: 0, y1: 2.6 }, // past the wall's end
        { wallIndex: 1, u0: 2, u1: 1, y0: 0, y1: 2.6 }, // inverted
        { wallIndex: 1, u0: 0, u1: 3, y0: 1, y1: 1 }, // no height
        { wallIndex: 1, u0: -1, u1: 1.5, y0: -1, y1: 9 }, // sticks out on every side: clamped to 0..1.5 x 0..2.6
      ],
    });
    const w = skipped.walls[1]!;
    expect(area(w.outer)).toBeCloseTo((3 - 1.5) * 2.6, 6);
    expect(area(w.cap)).toBeCloseTo(1.5 * 0.1, 6);
    expect(w.outer.positions.every(Number.isFinite)).toBe(true);
    expect(area(skipped.walls[0]!.outer)).toBeCloseTo(area(base.walls[0]!.outer), 6);
  });

  it('overlapping openings (an own one and a union one) cut the inner face once, like the outer face', () => {
    const own = { ...door(1, 0.5, 1.0, 2.1), id: 'own' };
    const union = { ...door(1, 0.9, 1.0, 2.3), id: 'union' }; // overlaps the own door over 0.6 m and is taller
    const g = extrudeRoom({ ...room43, openings: [own, union] }, undefined, { skipWallIntervals: [{ wallIndex: 1, u0: 2.5, u1: 3, y0: 0, y1: 2.6 }] });
    const w = g.walls[1]!;
    // the hole is the union of the two: u 0.5..1.9, the part 0.5..0.9 at 2.1 high, the rest 2.3 high
    const hole = 0.4 * 2.1 + 1.0 * 2.3;
    expect(area(w)).toBeCloseTo(3 * 2.6 - hole, 6);
    expect(area(w.outer)).toBeCloseTo((3 - 0.5) * 2.6 - hole, 6);
  });
});

describe('homeDollhouse with shared walls', () => {
  const input = (aOpen: unknown[] = [], bOpen: unknown[] = []) =>
    home([space('a', { room: { openings: aOpen as never } }), space('b', { x: 4.2, room: { openings: bOpen as never } })]);

  it('without the option nothing changes', () => {
    const d = homeDollhouse(input());
    expect(d.sharedWalls).toBeUndefined();
    expect(d.rooms[0]!.shared).toBeUndefined();
    expect(d.rooms[0]!.parts.walls[1]!.outer.indices.length).toBeGreaterThan(0);
  });

  it('the two rooms skip the shared interval; the door of one is cut in both inner faces', () => {
    const inp = input([door(1, 1, 0.9)]);
    const sw = sharedWalls(inp);
    const d = homeDollhouse(inp, { sharedWalls: sw });
    expect(d.sharedWalls).toBe(sw);
    const [a, b] = d.rooms;
    expect(a!.parts.walls[1]!.outer.indices.length).toBe(0);
    expect(b!.parts.walls[3]!.outer.indices.length).toBe(0);
    expect(a!.parts.walls[1]!.cap.indices.length).toBe(0);
    expect(area(a!.parts.walls[1]!)).toBeCloseTo(3 * 2.6 - 0.9 * 2.1, 6);
    expect(area(b!.parts.walls[3]!)).toBeCloseTo(3 * 2.6 - 0.9 * 2.1, 6);
    // the other walls are untouched
    expect(a!.parts.walls[0]!.outer.indices.length).toBeGreaterThan(0);
    expect(a!.shared!.intervals).toHaveLength(1);
  });

  it('the body\'s top, ends and jambs cover the slot the two walls used to leave, and the door is open in it', () => {
    const inp = input([door(1, 1, 0.9)]);
    const sw = sharedWalls(inp);
    const m = sharedBodyMesh(sw.bodies[0]!);
    // top: 3 m x 0.2 m minus nothing (the door stops at 2.1 < 2.6); ends 2 x (0.2 x 2.6); jambs 2 x (0.2 x 2.1) and a lintel 0.9 x 0.2
    expect(area(m)).toBeCloseTo(3 * 0.2 + 2 * 0.2 * 2.6 + 2 * 0.2 * 2.1 + 0.9 * 0.2, 4);
    // every normal of the top points up
    const upNormals = [...m.normals].filter((_, i) => i % 3 === 1 && m.normals[i]! > 0.99).length;
    expect(upNormals).toBeGreaterThan(0);
  });

  it('an opening that reaches the top interrupts the body\'s top', () => {
    const inp = input([door(1, 1, 0.9, 2.6)]);
    const m = sharedBodyMesh(sharedWalls(inp).bodies[0]!);
    expect(area(m)).toBeCloseTo((3 - 0.9) * 0.2 + 2 * 0.2 * 2.6 + 2 * 0.2 * 2.6, 4);
  });

  it('the union opening list: own ones inside the interval are replaced, the partner\'s come in, others stay', () => {
    const inp = input([door(1, 1, 0.9)], [door(3, 0.2, 0.8)]);
    const sw = sharedWalls(inp);
    const a = inp.spaces[0]!;
    const list = sharedWalls(inp).byRoom.get('a')!;
    const out = sharedRoomOpenings(a.room.openings, list);
    expect(out.filter((o) => o.id.startsWith('shared:'))).toHaveLength(2); // a's 1..1.9 and b's door (u_a 2..2.8): not 50 % overlapping
    expect(out.some((o) => o.id === a.room.openings[0]!.id)).toBe(false);
    expect(sharedWallSkips(list)).toEqual([{ wallIndex: 1, u0: 0, u1: 3, y0: 0, y1: 2.6 }]);
    expect(sharedRoomOpenings(a.room.openings, undefined)).toEqual([...a.room.openings]);
    expect(sw.bodies).toHaveLength(1);
  });

  it('the part of a taller room\'s own opening above the body\'s top stays an opening of its own', () => {
    const inp = home([space('a', { room: { ceilingHeight: 3.2, openings: [{ ...door(1, 1, 0.9, 2.9), type: 'WINDOW' }] as never } }), space('b', { x: 4.2 })]);
    const sw = sharedWalls(inp);
    expect(sw.bodies[0]!.yMax).toBeCloseTo(2.6, 9);
    const out = sharedRoomOpenings(inp.spaces[0]!.room.openings, sw.byRoom.get('a')!);
    const own = out.filter((o) => o.id.startsWith('o-1-1'));
    expect(own).toHaveLength(1);
    expect(own[0]).toMatchObject({ sillHeight: expect.closeTo(2.6, 6), height: expect.closeTo(0.3, 6), offset: 1, width: 0.9 });
    expect(out.some((o) => o.id.startsWith('shared:'))).toBe(true);
  });

  it('sharedBodySpans: the plan body is solid along the wall with the doorway cut out at 1.2 m, a high window left solid', () => {
    const inp = input([door(1, 1, 0.9)], [{ ...door(3, 0.2, 0.8), id: 'w', type: 'WINDOW', sillHeight: 1.5, height: 0.6 }]);
    const body = sharedWalls(inp).bodies[0]!;
    expect(body.openings).toHaveLength(2);
    const spans = sharedBodySpans(body);
    // a's door u 1..1.9 is cut; b's window (sill 1.5) is above the plan's cut and stays solid
    expect(spans).toHaveLength(2);
    expect(spans[0]![0][1]).toBeCloseTo(0, 6);
    expect(spans[0]![1][1]).toBeCloseTo(1, 6);
    expect(spans[1]![0][1]).toBeCloseTo(1.9, 6);
    expect(spans[1]![1][1]).toBeCloseTo(3, 6);
    expect(spans.every((q) => q[0][0] === 4 && q[3][0] === 4.2)).toBe(true);
    expect(sharedBodySpans({ ...body, openings: [] })).toEqual([body.polygon]);
  });

  it('bakeHomeLevels adds the bodies to their level once', () => {
    const inp = input([door(1, 1, 0.9)]);
    const sw = sharedWalls(inp);
    const ctx = homeDollhouseRooms(inp, { sharedWalls: sw });
    const without = bakeHomeLevels(ctx.rooms)[0]!;
    const withBodies = bakeHomeLevels(ctx.rooms, { bodies: sw.bodies })[0]!;
    expect(withBodies.walls.indices.length).toBeGreaterThan(without.walls.indices.length);
    expect(withBodies.walls.colors.length).toBe(withBodies.walls.positions.length);
    expect(withBodies.slabs.indices.length).toBe(without.slabs.indices.length);
  });
});

describe('stair hall opening in the dollhouse', () => {
  it('the inferred opening is cut in the hall\'s own wall (both faces, with its jambs) and nothing else of the hall changes', () => {
    const params = { version: 1, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25 };
    const inp: DollhouseInput = {
      levels: [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 2.8 }],
      spaces: [
        space('hall', { kind: 'STAIR_HALL', room: { floorPolygon: rect(4.6, 3), ceilingHeight: 5 } }),
        space('up', { levelId: 'L1', room: { floorPolygon: rect(6, 3) } }), // contains the stair's arrival point
      ],
      connections: [{ id: 'c1', kind: 'STAIR', spaceAId: 'hall', spaceBId: 'up', openingAId: null, openingBId: null, stale: false, params } as DollhouseInput['connections'][number]],
    };
    const plain = homeDollhouse(inp).rooms[0]!;
    const cut = homeDollhouse(inp, { sharedWalls: sharedWalls(inp) }).rooms[0]!;
    const w = (r: typeof plain) => r.parts.walls[1]!;
    // 1.6 m wide, 2.8 .. 4.9 m high: 1.6 x 2.1 less in both faces, plus two jambs, a sill and a lintel through the 0.1 m wall
    expect(area(w(plain)) - area(w(cut))).toBeCloseTo(1.6 * 2.1, 4);
    expect(area(w(plain).outer) - area(w(cut).outer)).toBeCloseTo(1.6 * 2.1, 4);
    expect(area(w(cut).reveals)).toBeCloseTo(2 * 2.1 * 0.1 + 2 * 1.6 * 0.1, 4);
    expect(cut.parts.walls[0]!.outer.indices).toEqual(plain.parts.walls[0]!.outer.indices);
    expect(cut.shared!.inferred).toHaveLength(1);
  });
});
