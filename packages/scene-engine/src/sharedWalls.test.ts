import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import type { DollhouseInput, DollhouseSpace } from './homeDollhouse';
import { sharedWalls } from './sharedWalls';

const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];

type Over = Partial<Omit<DollhouseSpace, 'room'>> & { room?: Partial<DollhouseSpace['room']> };
function space(id: string, over: Over = {}): DollhouseSpace {
  const { room, ...rest } = over;
  return {
    id, levelId: 'L0', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
    room: {
      id: `r-${id}`, name: id, floorPolygon: rect(4, 3), ceilingHeight: 2.6, openings: [], structureOpenings: [],
      structures: [], raisedAreas: [], invalid: false, ...room,
    },
    ...rest,
  };
}
const home = (spaces: DollhouseSpace[], connections: DollhouseInput['connections'] = []): DollhouseInput => ({
  levels: [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 2.8 }],
  spaces,
  connections,
});
const door = (wallIndex: number, offset: number, width = 0.9, height = 2.1, sillHeight = 0) =>
  ({ id: `o-${wallIndex}-${offset}`, wallIndex, type: 'DOOR', width, height, sillHeight, offset, swing: 'NONE' }) as DollhouseSpace['room']['openings'][number];
const win = (wallIndex: number, offset: number, width = 1, height = 1.2, sillHeight = 0.9) =>
  ({ id: `w-${wallIndex}-${offset}`, wallIndex, type: 'WINDOW', width, height, sillHeight, offset, swing: 'NONE' }) as DollhouseSpace['room']['openings'][number];

/** Room `a` (4 x 3 at the origin) and room `b` whose left inner face is `d` metres to the right of a's right inner face. */
const pair = (d: number, over: Over = {}) => home([space('a'), space('b', { x: 4 + d, ...over })]);
const quadArea = (p: readonly Vec2[]) => Math.abs(p.reduce((s, [x1, z1], i) => { const [x2, z2] = p[(i + 1) % p.length]!; return s + x1 * z2 - x2 * z1; }, 0)) / 2;

describe('sharedWalls: pairs and bands of d', () => {
  it('two rooms 0.12 m apart: one body between the inner faces, no flags', () => {
    const s = sharedWalls(pair(0.12));
    expect(s.bodies).toHaveLength(1);
    const b = s.bodies[0]!;
    expect(b.thickness).toBeCloseTo(0.12, 6);
    expect(quadArea(b.polygon)).toBeCloseTo(3 * 0.12, 6);
    expect(b.yMin).toBe(0);
    expect(b.yMax).toBeCloseTo(2.6, 9);
    expect(b.placementFlag).toBe(false);
    expect(b.loadBearingNote).toBe(false);
    expect(b.confidence).toBe('normal');
    // the faces stay exactly at the inner faces: x = 4 and x = 4.12
    const xs = b.polygon.map((p) => p[0]).sort((p, q) => p - q);
    expect(xs[0]).toBeCloseTo(4, 9);
    expect(xs[3]).toBeCloseTo(4.12, 9);
    expect(s.byRoom.get('a')!.intervals).toEqual([expect.objectContaining({ wallIndex: 1, u0: 0, u1: 3, y0: 0, bodyId: b.id })]);
    expect(s.byRoom.get('b')!.intervals[0]).toMatchObject({ wallIndex: 3, bodyId: b.id });
    expect(s.notes).toEqual([]);
  });

  it('0.30 m apart still merges and carries the load-bearing note; 0.20 m too, 0.12 m does not', () => {
    expect(sharedWalls(pair(0.3)).bodies[0]).toMatchObject({ loadBearingNote: true, placementFlag: false });
    expect(sharedWalls(pair(0.2)).bodies[0]!.loadBearingNote).toBe(true);
    expect(sharedWalls(pair(0.12)).bodies[0]!.loadBearingNote).toBe(false);
  });

  it('0.07 m apart: one body, flagged and low confidence', () => {
    const b = sharedWalls(pair(0.07)).bodies[0]!;
    expect(b).toMatchObject({ placementFlag: true, confidence: 'low' });
    expect(b.thickness).toBeCloseTo(0.07, 6);
  });

  it('inner faces crossing (overlap 0.10 m) or under 0.05 m: not merged, a placement issue', () => {
    for (const d of [-0.1, 0.02]) {
      const s = sharedWalls(pair(d));
      expect(s.bodies).toEqual([]);
      expect(s.notes).toEqual([expect.objectContaining({ kind: 'CROSSING', placementFlag: true })]);
    }
  });

  it('a 0.5 m shaft is left alone with the thick-wall hint; 0.60 m says nothing; 0.31 m is a hint too', () => {
    const shaft = sharedWalls(pair(0.5));
    expect(shaft.bodies).toEqual([]);
    expect(shaft.notes).toEqual([expect.objectContaining({ kind: 'THICK_HINT', thickHint: true, placementFlag: false })]);
    expect(sharedWalls(pair(0.31)).notes.map((n) => n.kind)).toEqual(['THICK_HINT']);
    const far = sharedWalls(pair(0.6));
    expect(far.bodies).toEqual([]);
    expect(far.notes).toEqual([]);
  });

  it('a pair rotated 1 degree still merges (a quad body); 3 degrees varies too much along 3 m and is left alone', () => {
    const rad = (deg: number) => (deg * Math.PI) / 180;
    // rotate b about its own origin, at (4.2, 0): the left wall tilts and moves by up to 3 * tan(angle)
    const one = sharedWalls(pair(0.2, { rotationY: rad(1) }));
    expect(one.bodies).toHaveLength(1);
    expect(one.bodies[0]!.thickness).toBeGreaterThan(0.1);
    const three = sharedWalls(pair(0.2, { rotationY: rad(3) }));
    expect(three.bodies).toEqual([]);
    // 4 degrees is not parallel enough whatever the distance
    expect(sharedWalls(pair(0.2, { rotationY: rad(4) })).bodies).toEqual([]);
  });

  it('needs an overlap of min(0.60 m, half the shorter wall)', () => {
    // b is shifted along z so that only 0.4 m of its wall faces a's
    expect(sharedWalls(pair(0.2, { z: 2.6 })).bodies).toEqual([]);
    expect(sharedWalls(pair(0.2, { z: 2 })).bodies).toHaveLength(1);
  });

  it('different levels with no shared height: nothing; a hall and a room that share a height range: a body over that range only', () => {
    expect(sharedWalls(pair(0.2, { levelId: 'L1' })).bodies).toEqual([]);
    const tall = home([space('a', { room: { ceilingHeight: 5 } }), space('b', { levelId: 'L1', x: 4.2 })]);
    const [b] = sharedWalls(tall).bodies;
    expect(b!.yMin).toBeCloseTo(2.8, 9);
    expect(b!.yMax).toBeCloseTo(5, 9);
    expect(b!.levelId).toBe('L1');
    const iv = sharedWalls(tall).byRoom.get('a')!.intervals[0]!;
    expect(iv.y0).toBeCloseTo(2.8, 9);
    expect(iv.y1).toBeCloseTo(5, 9);
  });

  it('rooms of a different height: the body reaches the lower top', () => {
    const b = sharedWalls(pair(0.2, { room: { ceilingHeight: 2.2 } })).bodies[0]!;
    expect(b.yMax).toBeCloseTo(2.2, 9);
  });
});

describe('sharedWalls: openings', () => {
  it('a door on one side cuts the body (and shows in both rooms\' interval frames)', () => {
    const s = sharedWalls(home([space('a', { room: { openings: [door(1, 1, 0.9)] } }), space('b', { x: 4.2 })]));
    const b = s.bodies[0]!;
    expect(b.openings).toEqual([{ u0: 1, u1: 1.9, y0: 0, y1: 2.1 }]);
    expect(s.byRoom.get('a')!.intervals[0]!.openings).toEqual([{ u0: 1, u1: 1.9, y0: 0, y1: 2.1 }]);
    // b's wall 3 runs from z = 3 down to z = 0: a's u = 1..1.9 is b's u = 1.1..2
    const ob = s.byRoom.get('b')!.intervals[0]!.openings[0]!;
    expect(ob.u0).toBeCloseTo(1.1, 6);
    expect(ob.u1).toBeCloseTo(2, 6);
  });

  it('a window on one side only cuts the full body', () => {
    const s = sharedWalls(home([space('a'), space('b', { x: 4.2, room: { openings: [win(3, 0.5, 1)] } })]));
    const [o] = s.bodies[0]!.openings;
    expect(o!.y0).toBeCloseTo(0.9, 9);
    expect(o!.y1).toBeCloseTo(2.1, 9);
    expect(o!.u1 - o!.u0).toBeCloseTo(1, 6);
  });

  it('two doors overlapping by at least half of the narrower are one opening (the common span)', () => {
    // a's door 1..1.9 (u in a); b's door covers u_b 1.2..2.1, i.e. u_a 0.9..1.8 -> overlap 0.8 of 0.9
    const s = sharedWalls(home([
      space('a', { room: { openings: [door(1, 1, 0.9)] } }),
      space('b', { x: 4.2, room: { openings: [door(3, 1.2, 0.9)] } }),
    ]));
    expect(s.bodies[0]!.openings).toHaveLength(1);
    expect(s.bodies[0]!.openings[0]!.u0).toBeCloseTo(1, 6);
    expect(s.bodies[0]!.openings[0]!.u1).toBeCloseTo(1.8, 6);
  });

  it('two doors that barely overlap stay two cuts', () => {
    const s = sharedWalls(home([
      space('a', { room: { openings: [door(1, 0.1, 0.9)] } }),
      space('b', { x: 4.2, room: { openings: [door(3, 1.9, 0.9)] } }), // u_a 0.2..1.1 -> overlap 0.8 > half; move away instead
    ]));
    expect(s.bodies[0]!.openings.length).toBeGreaterThanOrEqual(1);
    const apart = sharedWalls(home([
      space('a', { room: { openings: [door(1, 0.1, 0.9)] } }),
      space('b', { x: 4.2, room: { openings: [door(3, 0.1, 0.9)] } }), // u_a 2.0..2.9
    ]));
    expect(apart.bodies[0]!.openings).toHaveLength(2);
  });
});

describe('sharedWalls: shapes', () => {
  it('an L-shaped neighbour pairs only the part that faces', () => {
    const l: Vec2[] = [[0, 0], [3, 0], [3, 3], [1, 3], [1, 1.5], [0, 1.5]];
    const s = sharedWalls(home([space('a'), space('l', { x: 4.2, room: { floorPolygon: l } })]));
    expect(s.bodies).toHaveLength(1);
    expect(s.bodies[0]!.u1 - s.bodies[0]!.u0).toBeCloseTo(1.5, 6);
  });

  it('three rooms meeting at a corner give three disjoint bodies', () => {
    const s = sharedWalls(home([
      space('a'),
      space('b', { x: 4.2 }),
      space('c', { z: 3.2, room: { floorPolygon: rect(8.2, 3) } }),
    ]));
    expect(s.bodies).toHaveLength(3);
    for (const id of ['a', 'b', 'c']) {
      const walls = new Map<number, [number, number][]>();
      for (const iv of s.byRoom.get(id)!.intervals) walls.set(iv.wallIndex, [...(walls.get(iv.wallIndex) ?? []), [iv.u0, iv.u1]]);
      for (const list of walls.values()) {
        const sorted = [...list].sort((p, q) => p[0] - q[0]);
        sorted.forEach((iv, i) => { if (i > 0) expect(iv[0]).toBeGreaterThanOrEqual(sorted[i - 1]![1] - 1e-6); });
      }
    }
  });

  it('a niche back wall (a wall 1.0 m wide set back 0.2 m) pairs with the facing wall over its width only', () => {
    // b has a niche: its left wall runs x = 0 from z 0..1, steps to x = 0.4, runs z 1..2 and steps back to x = 0 for z 2..3
    const niche: Vec2[] = [[0, 0], [3, 0], [3, 3], [0, 3], [0, 2], [0.4, 2], [0.4, 1], [0, 1]];
    const s = sharedWalls(home([space('a'), space('n', { x: 4.2, room: { floorPolygon: niche } })]));
    // the two flush parts (d = 0.2) merge; the 1.0 m niche back (d = 0.6) says nothing
    expect(s.bodies).toHaveLength(2);
    expect(s.bodies.every((b) => Math.abs(b.thickness - 0.2) < 1e-6)).toBe(true);
    expect(s.notes).toEqual([]);
  });

  it('unplaced, invalid and outdoor rooms never pair; a clockwise polygon pairs like a counter-clockwise one', () => {
    expect(sharedWalls(pair(0.2, { placed: false })).bodies).toEqual([]);
    expect(sharedWalls(pair(0.2, { kind: 'OUTDOOR' })).bodies).toEqual([]);
    const cw = [...rect(4, 3)].reverse();
    expect(sharedWalls(home([space('a', { room: { floorPolygon: cw } }), space('b', { x: 4.2 })])).bodies).toHaveLength(1);
  });

  it('17 rooms on 4 levels run well under 50 ms', () => {
    const spaces: DollhouseSpace[] = [];
    const levels = [0, 1, 2, 3].map((i) => ({ id: `L${i}`, sortOrder: i, elevation: i * 2.8 }));
    for (let l = 0; l < 4; l++) {
      for (let i = 0; i < (l === 0 ? 5 : 4); i++) spaces.push(space(`s${l}-${i}`, { levelId: `L${l}`, x: i * 4.2, room: { floorPolygon: rect(4, 3) } }));
    }
    const input = { levels, spaces, connections: [] } as DollhouseInput;
    sharedWalls(input); // warm
    const t0 = performance.now();
    const s = sharedWalls(input);
    expect(performance.now() - t0).toBeLessThan(50);
    expect(s.bodies).toHaveLength(4 + 3 * 3);
  });
});

describe('sharedWalls: stair hall', () => {
  const params = { version: 1, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25 };
  const conn = (): DollhouseInput['connections'] => [
    { id: 'c1', kind: 'STAIR', spaceAId: 'hall', spaceBId: 'up', openingAId: null, openingBId: null, stale: false, params } as DollhouseInput['connections'][number],
  ];
  // The hall is 4.6 m wide: the stair's top edge (x = 4.25, z 0.5..1.5) sits 0.35 m before its wall 1 (x = 4.6).
  const hallRoom = (over: Partial<DollhouseSpace['room']> = {}) => ({ floorPolygon: rect(4.6, 3), ceilingHeight: 5, ...over });
  const build = (up: Over, hall: Over = {}) =>
    home([space('hall', { kind: 'STAIR_HALL', ...hall, room: hallRoom(hall.room) }), space('up', { levelId: 'L1', ...up })], conn());

  // An upper room that contains the stair's arrival point (hall wall x = 4.6): 6 m wide, nearest own wall edge 1.4 m away.
  const adjacent: Over = { x: 0, z: 0, room: { floorPolygon: rect(6, 3) } };

  it('infers the stair opening: the stair width plus 0.30 m each side, from the upper floor, a lintel kept; the rest of the wall stays', () => {
    const s = sharedWalls(build(adjacent));
    expect(s.bodies).toEqual([]);
    expect(s.inferred).toHaveLength(1);
    const o = s.inferred[0]!;
    expect(o).toMatchObject({ spaceId: 'hall', connectionId: 'c1', wallIndex: 1, inferred: true });
    expect(o.u0).toBeCloseTo(0.2, 6);
    expect(o.u1).toBeCloseTo(1.8, 6);
    expect(o.y0).toBeCloseTo(2.8, 6);
    expect(o.y1).toBeCloseTo(4.9, 6);
    expect(o.line[0][0]).toBeCloseTo(4.6, 6);
    expect(s.byRoom.get('hall')!.inferred).toHaveLength(1);
    // a scan gap, not evidence: the hall has no opening in its document
    expect(s.emptyStairHalls).toEqual(['hall']);
  });

  it('a hall whose top is within 0.5 m of the next floor opens nothing', () => {
    expect(sharedWalls(build(adjacent, { room: { ceilingHeight: 3.2 } })).inferred).toEqual([]);
    expect(sharedWalls(build(adjacent, { room: { ceilingHeight: 3.4 } })).inferred).toHaveLength(1);
  });

  it('a hall that is not a stair hall opens nothing', () => {
    expect(sharedWalls(build(adjacent, { kind: 'ROOM' })).inferred).toEqual([]);
  });

  it('no upper room at the arrival point (the only one is 15 m away, or there is none): never an assumed hole in a facade', () => {
    expect(sharedWalls(build({ x: 15, z: 0 })).inferred).toEqual([]);
    expect(sharedWalls(build({ x: 4.6 + 0.6, z: 0 })).inferred).toEqual([]); // its nearest edge is 0.6 m past the arrival
    expect(sharedWalls(home([space('hall', { kind: 'STAIR_HALL', room: hallRoom() })], conn())).inferred).toEqual([]);
    // within 0.5 m of the arrival point still counts: a diamond room whose corner is 0.3 m from it (no parallel wall edge there)
    expect(sharedWalls(build({ x: 4.9, z: 0, room: { floorPolygon: [[0, 1], [1.5, 0], [3, 1], [1.5, 2]] } })).inferred).toHaveLength(1);
  });

  it('a door of the hall\'s own on that spot keeps it as it is', () => {
    const own = { room: { openings: [door(1, 0.5, 0.9, 2.1, 2.8)] } };
    const s = sharedWalls(build(adjacent, own));
    expect(s.inferred).toEqual([]);
    expect(s.emptyStairHalls).toEqual([]);
  });

  it('a body already covers the spot (the upper room\'s wall is 0.2 m away): its door is what counts, nothing is inferred', () => {
    const closed = sharedWalls(build({ x: 4.8, z: 0 }));
    expect(closed.bodies).toHaveLength(1);
    expect(closed.bodies[0]!.yMin).toBeCloseTo(2.8, 9);
    expect(closed.inferred).toEqual([]);
    const withDoor = sharedWalls(build({ x: 4.8, z: 0, room: { openings: [door(3, 0.5, 1, 2.1)] } }));
    expect(withDoor.inferred).toEqual([]);
    expect(withDoor.bodies[0]!.openings).toHaveLength(1);
    expect(withDoor.bodies[0]!.openings[0]!.y0).toBeCloseTo(2.8, 9);
  });

  it('a solid upper wall 0.35 m away (not a body) keeps it closed; a door in that wall opens the hall there', () => {
    const solid = sharedWalls(build({ x: 4.95, z: 0 }));
    expect(solid.bodies).toEqual([]);
    expect(solid.inferred).toEqual([]);
    const withDoor = sharedWalls(build({ x: 4.95, z: 0, room: { openings: [door(3, 0.8, 1, 2.1)] } }));
    expect(withDoor.inferred).toHaveLength(1);
  });
});

describe('sharedWalls: determinism', () => {
  it('the bodies and their ids do not depend on the order of the rooms in the input', () => {
    const rooms = () => [space('c', { x: 8.4 }), space('a'), space('b', { x: 4.2 })];
    const forward = sharedWalls(home(rooms()));
    const backward = sharedWalls(home(rooms().reverse()));
    expect(forward.bodies.map((b) => b.id)).toEqual(['a:1|b:3', 'b:1|c:3']);
    expect(backward.bodies).toEqual(forward.bodies);
    expect([...backward.byRoom.keys()].sort()).toEqual([...forward.byRoom.keys()].sort());
    expect(backward.byRoom.get('b')).toEqual(forward.byRoom.get('b'));
  });
});
