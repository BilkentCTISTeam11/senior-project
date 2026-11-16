import { describe, expect, it } from 'vitest';
import { rotateY, spaceToHome, type RoomOpening, type RoomStructure, type RoomZone, type StructureOpening, type Vec2 } from '@keyif/scene-schema';
import {
  defaultPlanLevel,
  homePlan,
  planHitTest,
  type HomePlanConnection,
  type HomePlanInput,
  type HomePlanSpace,
} from './homePlan';
import { zoneAreas } from './zones';

const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
const opening = (o: Partial<RoomOpening> & { id: string }): RoomOpening =>
  ({ wallIndex: 0, type: 'DOOR', width: 1, height: 2.1, sillHeight: 0, offset: 0.5, swing: 'NONE', ...o }) as RoomOpening;
const wall = (o: Partial<RoomStructure> & { id: string }): RoomStructure =>
  ({ kind: 'WALL', shape: 'RECT', x: 2, z: 1, width: 2, depth: 0.1, rotationY: 0, ...o }) as RoomStructure;
const sOpening = (o: Partial<StructureOpening> & { id: string }): StructureOpening =>
  ({ structureId: 'w1', type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 0.2, swing: 'NONE', ...o }) as StructureOpening;

function space(id: string, over: Partial<Omit<HomePlanSpace, 'room'>> & { room?: Partial<HomePlanSpace['room']> } = {}): HomePlanSpace {
  const { room, ...rest } = over;
  return {
    id, levelId: 'L0', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
    room: { id: `r-${id}`, name: `Room ${id}`, floorPolygon: rect(4, 3), openings: [], structureOpenings: [], structures: [], invalid: false, ...room },
    ...rest,
  };
}
const conn = (o: Partial<HomePlanConnection> & { id: string }): HomePlanConnection =>
  ({ spaceAId: 'a', spaceBId: 'b', openingAId: 'oa', openingBId: 'ob', stale: false, ...o });
const home = (spaces: HomePlanSpace[], connections: HomePlanConnection[] = [], extraLevels: HomePlanInput['levels'] = []): HomePlanInput => ({
  levels: [{ id: 'L0', sortOrder: 0, elevation: 0 }, ...extraLevels],
  spaces,
  connections,
});
const near = (p: readonly number[], q: readonly number[]) => p.forEach((v, i) => expect(v).toBeCloseTo(q[i]!, 9));

describe('homePlan', () => {
  it('transforms an L-shaped, rotated, translated room like spaceToHome and by hand', () => {
    const L: Vec2[] = [[0, 0], [4, 0], [4, 1], [1, 1], [1, 3], [0, 3]];
    const s = space('a', { x: 5, z: 2, rotationY: Math.PI / 2, room: { floorPolygon: L } });
    const plan = homePlan(home([s]), 'L0');
    const room = plan.rooms[0]!;
    // rotateY([4,0], 90deg) = [0,-4]; + (5,2) = (5,-2)
    near(room.polygon[1]!, [5, -2]);
    // [1,3] -> [3,-1]... rotateY([1,3]) = [0+3, -1+0] = [3,-1]; + (5,2) = (8,1)
    near(room.polygon[4]!, [8, 1]);
    L.forEach((p, i) => {
      const h = spaceToHome(s, 0, p);
      near(room.polygon[i]!, [h.x, h.z]);
      near(rotateY(p, s.rotationY), [h.x - 5, h.z - 2]);
    });
    expect(room.area).toBeCloseTo(6, 6);
    // label point is inside (the L's centroid is outside nothing here, but must be in the polygon)
    expect(planHitTest(plan, room.labelPoint!)).toBe('a');
    expect(plan.bounds).toEqual({ minX: Math.min(...room.polygon.map((p) => p[0])), minZ: Math.min(...room.polygon.map((p) => p[1])), maxX: Math.max(...room.polygon.map((p) => p[0])), maxZ: Math.max(...room.polygon.map((p) => p[1])) });
  });

  it('puts the label point inside a U-shaped room whose centroid is outside', () => {
    const U: Vec2[] = [[0, 0], [6, 0], [6, 4], [4, 4], [4, 1], [2, 1], [2, 4], [0, 4]];
    const plan = homePlan(home([space('a', { room: { floorPolygon: U } })]), 'L0');
    expect(planHitTest(plan, plan.rooms[0]!.labelPoint!)).toBe('a');
  });

  it('keeps only the chosen level rooms and links', () => {
    const upper = space('u', { levelId: 'L1', room: { openings: [opening({ id: 'ou' })] } });
    const a = space('a', { room: { openings: [opening({ id: 'oa' })] } });
    const b = space('b', { x: 4, room: { openings: [opening({ id: 'ob' })] } });
    const input = home([a, b, upper], [conn({ id: 'c1' }), conn({ id: 'c2', spaceAId: 'u', spaceBId: null, openingAId: 'ou' })], [{ id: 'L1', sortOrder: 1, elevation: 3 }]);
    const p0 = homePlan(input, 'L0');
    expect(p0.rooms.map((r) => r.spaceId)).toEqual(['a', 'b']);
    expect(p0.links.map((l) => l.id)).toEqual(['c1']);
    const p1 = homePlan(input, 'L1');
    expect(p1.rooms.map((r) => r.spaceId)).toEqual(['u']);
    expect(p1.links.map((l) => l.id)).toEqual(['c2']);
  });

  it('lists an invalid room with no polygon and keeps it out of bounds and hit tests', () => {
    const bad = space('bad', { x: 100, room: { invalid: true, floorPolygon: [] } });
    const plan = homePlan(home([space('a'), bad]), 'L0');
    const r = plan.rooms.find((x) => x.spaceId === 'bad')!;
    expect(r).toMatchObject({ invalid: true, polygon: [], labelPoint: null, area: 0 });
    expect(plan.bounds).toEqual({ minX: 0, minZ: 0, maxX: 4, maxZ: 3 });
    expect(planHitTest(plan, [100, 0])).toBeNull();
  });

  it('draws outer openings on edge i to i+1 and skips an out-of-range wallIndex', () => {
    const s = space('a', {
      x: 10, z: 20,
      room: { openings: [opening({ id: 'd', wallIndex: 1, offset: 0.5, width: 1 }), opening({ id: 'bad', wallIndex: 4 }), opening({ id: 'neg', wallIndex: -1 })] },
    });
    const plan = homePlan(home([s]), 'L0');
    expect(plan.doors.map((d) => d.openingId)).toEqual(['d']);
    // wall 1: (4,0) -> (4,3), dir +z; from 0.5 to 1.5
    near(plan.doors[0]!.a, [14, 20.5]);
    near(plan.doors[0]!.b, [14, 21.5]);
    near(plan.doors[0]!.centre, [14, 21]);
    expect(plan.doors[0]).toMatchObject({ host: 'outer', type: 'DOOR', width: 1 });
  });

  it('measures interior openings from the wall local -X end and skips a missing host', () => {
    const s = space('a', {
      room: {
        structures: [wall({ id: 'w1', x: 2, z: 1, width: 2, rotationY: 0 }), wall({ id: 'w2', x: 3, z: 2, width: 2, rotationY: Math.PI / 2 })],
        structureOpenings: [sOpening({ id: 'so1', offset: 0.2, width: 0.9 }), sOpening({ id: 'so2', structureId: 'w2', offset: 0 }), sOpening({ id: 'orphan', structureId: 'nope' })],
      },
    });
    const plan = homePlan(home([s]), 'L0');
    expect(plan.doors.map((d) => d.openingId)).toEqual(['so1', 'so2']);
    // w1 runs x 1..3 at z=1: so1 from 1.2 to 2.1
    near(plan.doors[0]!.a, [1.2, 1]);
    near(plan.doors[0]!.b, [2.1, 1]);
    // w2 rotated 90 deg: local +X -> (cos, -sin) = (0,-1); start = (3,3); offset 0 starts there, runs to z=2.1
    near(plan.doors[1]!.a, [3, 3]);
    near(plan.doors[1]!.b, [3, 2.1]);
    expect(plan.doors[0]!.host).toBe('interior');
  });

  it('flags hanging walls and reports thickness, drawing columns not at all', () => {
    const s = space('a', { room: { structures: [wall({ id: 'w1' }), wall({ id: 'w2', drop: 0.4, depth: 0.2 }), wall({ id: 'col', kind: 'COLUMN' })] } });
    const plan = homePlan(home([s]), 'L0');
    expect(plan.walls.map((w) => [w.structureId, w.hanging, w.thickness])).toEqual([['w1', false, 0.1], ['w2', true, 0.2]]);
    near(plan.walls[0]!.a, [1, 1]);
    near(plan.walls[0]!.b, [3, 1]);
  });

  it('keeps the door, window and passage kinds the schema names', () => {
    const s = space('a', {
      room: { openings: [opening({ id: 'd' }), opening({ id: 'w', type: 'WINDOW', kind: 'WINDOW', wallIndex: 2 }), opening({ id: 'p', type: 'OPENING', kind: 'PASSAGE', wallIndex: 3 })] },
    });
    const plan = homePlan(home([s]), 'L0');
    expect(plan.doors.map((d) => [d.openingId, d.type, d.kind])).toEqual([['d', 'DOOR', undefined], ['w', 'WINDOW', 'WINDOW'], ['p', 'OPENING', 'PASSAGE']]);
  });

  it('builds a link between opening centres, an entrance marker, and drops stale links', () => {
    const a = space('a', { room: { openings: [opening({ id: 'oa', wallIndex: 1 })] } });
    const b = space('b', { x: 4, room: { openings: [opening({ id: 'ob', wallIndex: 3 })] } });
    const plan = homePlan(home([a, b], [
      conn({ id: 'c1' }),
      conn({ id: 'ent', spaceBId: null, openingBId: null }),
      conn({ id: 'old', stale: true }),
      conn({ id: 'dangling', openingAId: 'missing' }),
      conn({ id: 'none', openingAId: null }),
    ]), 'L0');
    expect(plan.links.map((l) => l.id)).toEqual(['c1', 'ent']);
    const l = plan.links[0]!;
    expect(l.kind).toBe('link');
    if (l.kind === 'link') {
      near(l.a, [4, 1]); // wall 1 offset .5 width 1 -> centre at z 1
      near(l.b, [4, 2]);
    }
    expect(plan.links[1]).toMatchObject({ kind: 'entrance' });
  });

  it('marks both rooms when they overlap by more than 30 percent of the smaller area', () => {
    const a = space('a');
    const big = homePlan(home([a, space('b', { x: 1 })]), 'L0'); // overlap 3x3 of 12
    expect(big.rooms.map((r) => r.overlaps)).toEqual([true, true]);
    const small = homePlan(home([a, space('b', { x: 3.5 })]), 'L0'); // 0.5x3 of 12 = 12.5 percent
    expect(small.rooms.map((r) => r.overlaps)).toEqual([false, false]);
    const touching = homePlan(home([a, space('b', { x: 4 })]), 'L0');
    expect(touching.rooms.map((r) => r.overlaps)).toEqual([false, false]);
  });

  it('excludes unplaced rooms from bounds and lays them out in a strip right of it', () => {
    const plan = homePlan(home([
      space('a'),
      space('u1', { placed: false, room: { floorPolygon: [[5, 5], [7, 5], [7, 6], [5, 6]] } }),
      space('u2', { placed: false, room: { floorPolygon: rect(1, 2) } }),
    ]), 'L0');
    expect(plan.bounds).toEqual({ minX: 0, minZ: 0, maxX: 4, maxZ: 3 });
    const [, u1, u2] = plan.rooms;
    expect(u1!.placed).toBe(false);
    near(u1!.polygon[0]!, [5, 0]); // strip x = 4 + 1, z = bounds.minZ
    near(u1!.polygon[2]!, [7, 1]);
    near(u2!.polygon[0]!, [5, 2]); // 1 m high + 1 m gap
    expect(plan.stripBounds).toEqual({ minX: 5, minZ: 0, maxX: 7, maxZ: 4 });
    expect(plan.extent).toEqual({ minX: 0, minZ: 0, maxX: 7, maxZ: 4 });
    expect(u1!.overlaps).toBe(false);
  });

  it('draws unplaced rooms without doors or links and starts the strip at x 0 when nothing is placed', () => {
    const u = space('u', { placed: false, room: { openings: [opening({ id: 'oa' })] } });
    const plan = homePlan(home([u], [conn({ id: 'c', spaceAId: 'u', spaceBId: null, openingAId: 'oa' })]), 'L0');
    expect(plan.bounds).toBeNull();
    expect(plan.doors).toEqual([]);
    expect(plan.links).toEqual([]);
    expect(plan.stripBounds).toEqual({ minX: 0, minZ: 0, maxX: 4, maxZ: 3 });
    expect(plan.extent).toEqual(plan.stripBounds);
  });

  it('returns empty lists and null bounds for an empty or unknown level', () => {
    for (const id of ['L0', 'nope']) {
      expect(homePlan(home([]), id)).toEqual({ rooms: [], walls: [], columns: [], doors: [], links: [], stairs: [], voids: [], bounds: null, stripBounds: null, extent: null });
    }
    const other = homePlan(home([space('a')]), 'L9');
    expect(other.rooms).toEqual([]);
    expect(other.bounds).toBeNull();
  });
});

describe('homePlan robustness', () => {
  it('treats a non-finite vertex, a 2-point polygon and a non-finite placed position as no polygon', () => {
    const nan = space('n', { room: { floorPolygon: [[0, 0], [NaN, 0], [4, 3], [0, 3]] } });
    const two = space('t', { room: { floorPolygon: [[0, 0], [4, 0]] } });
    const badPos = space('p', { x: Infinity });
    const ok = space('ok');
    const plan = homePlan(home([nan, two, badPos, ok]), 'L0');
    for (const id of ['n', 't', 'p']) {
      const r = plan.rooms.find((x) => x.spaceId === id)!;
      expect(r.polygon).toEqual([]);
      expect(r.labelPoint).toBeNull();
      expect(r.area).toBe(0);
    }
    expect(plan.bounds).toEqual({ minX: 0, minZ: 0, maxX: 4, maxZ: 3 });
    // A non-finite position of an unplaced room does not matter: it is laid out in its own frame.
    const unplaced = homePlan(home([space('u', { placed: false, x: NaN })]), 'L0');
    expect(unplaced.rooms[0]!.polygon).toHaveLength(4);
  });

  it('does not consume strip spacing for an invalid room between two unplaced rooms, and keeps a rotated room shape', () => {
    const a = space('a', { placed: false });
    const bad = space('b', { placed: false, room: { invalid: true } });
    const c = space('c', { placed: false, rotationY: 1, room: { floorPolygon: [[0, 0], [2, 0], [2, 1], [0, 1]] } });
    const plan = homePlan(home([a, bad, c]), 'L0');
    const [ra, rb, rc] = plan.rooms;
    expect(rb!.polygon).toEqual([]);
    // a occupies z 0..3, then the gap; c starts at 4 straight after (nothing reserved for b)
    expect(Math.min(...rc!.polygon.map((p) => p[1]))).toBeCloseTo(4, 9);
    expect(rc!.polygon.map((p) => p[0] - rc!.polygon[0]![0])).toEqual([0, 2, 2, 0]);
    expect(rc!.polygon.map((p) => p[1] - rc!.polygon[0]![1])).toEqual([0, 0, 1, 1]);
    expect(ra!.polygon[0]).toEqual([0, 0]);
  });
});

describe('planHitTest', () => {
  it('picks the smallest containing polygon, hits strip rooms, and ignores invalid rooms and misses', () => {
    const plan = homePlan(home([
      space('big', { room: { floorPolygon: rect(10, 10) } }),
      space('small', { x: 1, z: 1, room: { floorPolygon: rect(2, 2) } }),
      space('bad', { room: { invalid: true, floorPolygon: [] } }),
      space('u', { placed: false, room: { floorPolygon: rect(2, 2) } }),
    ]), 'L0');
    expect(planHitTest(plan, [1.5, 1.5])).toBe('small');
    expect(planHitTest(plan, [8, 8])).toBe('big');
    expect(planHitTest(plan, [-5, -5])).toBeNull();
    const strip = plan.rooms.find((r) => r.spaceId === 'u')!;
    expect(planHitTest(plan, strip.labelPoint!)).toBe('u');
  });
});

describe('defaultPlanLevel', () => {
  const levels = [{ id: 'L2', sortOrder: 2, elevation: 6 }, { id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 3 }];
  it('is the lowest level by sortOrder with a valid room, skipping an empty lowest level', () => {
    const input: HomePlanInput = { levels, connections: [], spaces: [space('x', { levelId: 'L1' }), space('y', { levelId: 'L2' })] };
    expect(defaultPlanLevel(input)).toBe('L1');
  });
  it('counts unplaced rooms, skips levels with only invalid rooms, and is null with none', () => {
    const invalidOnly = space('i', { levelId: 'L0', room: { invalid: true, floorPolygon: [] } });
    expect(defaultPlanLevel({ levels, spaces: [invalidOnly, space('u', { levelId: 'L2', placed: false })] })).toBe('L2');
    expect(defaultPlanLevel({ levels, spaces: [invalidOnly] })).toBeNull();
    expect(defaultPlanLevel({ levels: [], spaces: [] })).toBeNull();
  });
});

describe('PlanRoom.zones (P3-4 S3)', () => {
  const zone = (id: string, polygon: Vec2[], extra: Partial<RoomZone> = {}): RoomZone => ({ id, name: id, roomType: null, polygon, source: 'USER', ...extra });
  const kitchen = zone('k', [[0, 0], [3, 0], [3, 2.5], [0, 2.5]], { name: 'Mutfak', roomType: 'KITCHEN' });

  it('moves the zones with the space: the home-frame polygon is the room-frame polygon through spaceToHome', () => {
    const s = space('a', { x: 5, z: 2, rotationY: Math.PI / 3, room: { floorPolygon: rect(5, 6), zones: [kitchen] } });
    const room = homePlan(home([s]), 'L0').rooms[0]!;
    expect(room.zones).toHaveLength(1);
    const z = room.zones[0]!;
    expect([z.id, z.name, z.roomType]).toEqual(['k', 'Mutfak', 'KITCHEN']);
    kitchen.polygon.forEach((p, i) => {
      const h = spaceToHome(s, 0, p);
      near(z.polygon[i]!, [h.x, h.z]);
    });
    near([z.area], [7.5]);
    // the label point lies inside the zone's home-frame polygon
    expect(planHitTest({ rooms: [{ ...room, spaceId: 'z', polygon: z.polygon, area: z.area }] }, z.labelPoint)).toBe('z');
  });
  it('carries the zone net area from zoneAreas (a column inside the zone is taken off)', () => {
    const col = { id: 'c', kind: 'COLUMN', shape: 'RECT', x: 1, z: 1, width: 0.4, depth: 0.4, rotationY: 0 } as RoomStructure;
    const s = space('a', { room: { floorPolygon: rect(5, 6), structures: [col], zones: [kitchen] } });
    const z = homePlan(home([s]), 'L0').rooms[0]!.zones[0]!;
    const expected = zoneAreas({ floorPolygon: rect(5, 6), structures: [col], zones: [kitchen] }).zones[0]!.area;
    expect(z.area).toBe(expected);
    near([z.area], [7.5 - 0.16]);
  });
  it('keeps the zones of a room in the unplaced strip with the room', () => {
    const s = space('u', { placed: false, room: { floorPolygon: rect(5, 6), zones: [kitchen] } });
    const room = homePlan(home([s]), 'L0').rooms[0]!;
    const z = room.zones[0]!;
    // the strip moves the whole room frame by the same offset
    const dx = room.polygon[0]![0], dz = room.polygon[0]![1];
    kitchen.polygon.forEach((p, i) => near(z.polygon[i]!, [p[0] + dx, p[1] + dz]));
  });
  it('ignores an invalid zone set without throwing', () => {
    const outside = zone('o', [[4, 0], [9, 0], [9, 3], [4, 3]]);
    const tiny = zone('t', [[0, 0], [1, 0], [1, 1], [0, 1]]);
    for (const zones of [[outside], [kitchen, { ...kitchen, id: 'k2' }], [tiny]]) {
      const plan = homePlan(home([space('a', { room: { floorPolygon: rect(5, 6), zones } })]), 'L0');
      expect(plan.rooms[0]!.zones).toEqual([]);
      expect(plan.rooms[0]!.polygon).toHaveLength(4);
    }
  });
  it('leaves a room without zones unchanged and an invalid room without zones', () => {
    const plain = homePlan(home([space('a'), space('b', { room: { invalid: true, floorPolygon: [], zones: [kitchen] } })]), 'L0');
    expect(plain.rooms[0]!.zones).toEqual([]);
    expect(plain.rooms[1]!.zones).toEqual([]);
    const withZones = homePlan(home([space('a', { room: { zones: [zone('z', [[0, 0], [2, 0], [2, 3], [0, 3]])] } })]), 'L0').rooms[0]!;
    const { zones: _ignored, ...rest } = withZones;
    const { zones: _plain, ...plainRest } = plain.rooms[0]!;
    expect(rest).toEqual(plainRest);
  });
});
