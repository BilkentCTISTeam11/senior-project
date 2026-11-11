import { describe, expect, it } from 'vitest';
import { spaceToHome, type Vec2 } from '@keyif/scene-schema';
import { WALL_THICKNESS } from './extrude';
import { homeDollhouse, isDollhouseDrawable, type DollhouseInput, type DollhouseSpace, type DollhouseParts } from './homeDollhouse';
import type { MeshData } from './extrude';
import { ensureCounterClockwise, signedArea, wallsOf } from './polygon';

const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];

function space(id: string, over: Partial<Omit<DollhouseSpace, 'room'>> & { room?: Partial<DollhouseSpace['room']> } = {}): DollhouseSpace {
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
const home = (spaces: DollhouseSpace[]): DollhouseInput => ({
  levels: [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 2.8 }],
  spaces,
  connections: [],
});

function allMeshes(p: DollhouseParts): MeshData[] {
  return [
    p.floor, p.floorEdge, p.floorBottom,
    ...p.floorBands.flatMap((b) => [b.mesh, b.side]),
    ...p.walls.flatMap((w) => [w, w.outer, w.cap, w.startCap, w.endCap, w.reveals]),
    ...p.corners.flatMap((c) => [c.prev, c.next, c.floor, c.floorPrevSide, c.floorNextSide]),
    ...p.structures.flatMap((s) => [s.sides, s.top]),
    ...p.raisedTops, ...p.raisedRisers,
  ];
}

describe('homeDollhouse', () => {
  it('places rooms per level with y = level + space elevation and rotation', () => {
    const d = homeDollhouse(home([
      space('a', { x: 1, z: 2, rotationY: Math.PI / 2 }),
      space('b', { levelId: 'L1', elevation: 0.15, x: 3, z: 4 }),
    ]));
    expect(d.rooms.map((r) => r.spaceId)).toEqual(['a', 'b']);
    expect(d.rooms[0]!.transform).toEqual({ x: 1, y: 0, z: 2, rotationY: Math.PI / 2 });
    expect(d.rooms[1]!.transform.y).toBeCloseTo(2.95, 9);
    expect(d.rooms[1]).toMatchObject({ levelId: 'L1', roomId: 'r-b', kind: 'ROOM', roomType: null, height: 2.6 });
  });

  it('excludes unplaced, invalid, degenerate and unknown-level spaces', () => {
    const d = homeDollhouse(home([
      space('ok'),
      space('unplaced', { placed: false }),
      space('invalid', { room: { invalid: true, floorPolygon: [] } }),
      space('two', { room: { floorPolygon: [[0, 0], [1, 0]] } }),
      space('nan', { room: { floorPolygon: [[0, 0], [NaN, 0], [1, 1]] } }),
      space('nolevel', { levelId: 'zzz' }),
    ]));
    expect(d.rooms.map((r) => r.spaceId)).toEqual(['ok']);
  });

  it('aligns walls with wallIndex for a clockwise polygon', () => {
    const cw: Vec2[] = [[0, 0], [0, 3], [4, 3], [4, 0]];
    const d = homeDollhouse(home([space('cw', { room: { floorPolygon: cw } })]));
    const r = d.rooms[0]!;
    expect(r.walls).toEqual(wallsOf(ensureCounterClockwise(cw)));
    expect(signedArea(r.walls.map((w) => w.start))).toBeGreaterThan(0);
    expect(r.parts.walls.map((w) => w.wallIndex)).toEqual(r.walls.map((_, i) => i));
    r.parts.walls.forEach((w, i) => expect(w.length).toBeCloseTo(r.walls[i]!.length, 9));
  });

  it('emits no vertex above the room height (plus a small tolerance) and no ceiling parts', () => {
    const d = homeDollhouse(home([
      space('a', { room: { floorPolygon: [[0, 0], [4, 0], [4, 1], [1, 1], [1, 3], [0, 3]], raisedAreas: [{ id: 'ra', x: 2, z: 0.2, width: 1, depth: 0.5, elevation: 0.15 }] } }),
    ]));
    const r = d.rooms[0]!;
    expect(Object.keys(r.parts).sort()).toEqual(
      ['corners', 'floor', 'floorBands', 'floorBottom', 'floorEdge', 'raisedRisers', 'raisedTops', 'structures', 'walls'],
    );
    expect(r.parts.raisedTops).toHaveLength(1);
    expect(r.parts.corners.every((c) => !('roof' in c))).toBe(true);
    let max = -Infinity;
    for (const m of allMeshes(r.parts)) for (let i = 1; i < m.positions.length; i += 3) max = Math.max(max, m.positions[i]!);
    expect(max).toBeLessThanOrEqual(r.height + 0.01);
  });

  it('skips a room whose extrusion throws', () => {
    const bad = space('bad');
    Object.defineProperty(bad.room, 'openings', { get() { throw new Error('boom'); } });
    const d = homeDollhouse(home([bad, space('good')]));
    expect(d.rooms.map((r) => r.spaceId)).toEqual(['good']);
  });

  it('returns bounds in the home frame, null when nothing is drawn', () => {
    expect(homeDollhouse(home([space('x', { placed: false })]))).toEqual({ rooms: [], stairs: [], bounds: null });
    const s = space('a', { x: 5, z: 2, rotationY: Math.PI / 2 });
    const upper = space('b', { levelId: 'L1' });
    const { bounds } = homeDollhouse(home([s, upper]));
    const pts = rect(4, 3).map((p) => spaceToHome(s, 0, p));
    const t = WALL_THICKNESS;
    expect(bounds!.minX).toBeCloseTo(Math.min(...pts.map((p) => p.x), 0) - t, 9);
    expect(bounds!.maxX).toBeCloseTo(Math.max(...pts.map((p) => p.x), 4) + t, 9);
    expect(bounds!.minZ).toBeCloseTo(Math.min(...pts.map((p) => p.z), 0) - t, 9);
    expect(bounds!.maxZ).toBeCloseTo(Math.max(...pts.map((p) => p.z), 3) + t, 9);
    expect(bounds!.maxY).toBeCloseTo(2.8 + 2.6, 9);
    expect(bounds!.minY).toBeLessThan(0);
  });

  it('skips rooms with coincident consecutive vertices (including the closing pair)', () => {
    const dup: Vec2[] = [[0, 0], [4, 0], [4, 0], [4, 3], [0, 3]];
    const closing: Vec2[] = [[0, 0], [4, 0], [4, 3], [0, 3], [0, 0]];
    const d = homeDollhouse(home([
      space('dup', { room: { floorPolygon: dup } }),
      space('closing', { room: { floorPolygon: closing } }),
      space('ok'),
    ]));
    expect(d.rooms.map((r) => r.spaceId)).toEqual(['ok']);
  });

  it('skips a room whose extruded floor has non-finite positions', () => {
    const huge: Vec2[] = [[0, 0], [1e308, 0], [1e308, 1e308], [0, 1e308]];
    const d = homeDollhouse(home([space('huge', { room: { floorPolygon: huge } }), space('ok')]));
    expect(d.rooms.map((r) => r.spaceId)).toEqual(['ok']);
  });

  it('keeps wall alignment and reveals for a room with a door', () => {
    const door = { id: 'd1', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 2, swing: 'NONE' } as never;
    const d = homeDollhouse(home([space('a', { room: { openings: [door] } })]));
    const r = d.rooms[0]!;
    expect(r.parts.walls.map((w) => w.wallIndex)).toEqual(r.walls.map((w) => w.index));
    expect(r.parts.walls[0]!.reveals.positions.length).toBeGreaterThan(0);
    expect(r.parts.walls[1]!.reveals.positions.length).toBe(0);
  });

  it('handles a concave clockwise L-shaped polygon', () => {
    const lCw: Vec2[] = [[0, 0], [0, 3], [1, 3], [1, 1], [4, 1], [4, 0]];
    const r = homeDollhouse(home([space('l', { room: { floorPolygon: lCw } })])).rooms[0]!;
    expect(r.walls).toHaveLength(6);
    expect(r.walls).toEqual(wallsOf(ensureCounterClockwise(lCw)));
    expect(r.parts.walls.map((w) => w.wallIndex)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('puts raised tops at their elevation and emits risers', () => {
    const area = { id: 'ra', x: 1, z: 1, width: 1, depth: 1, elevation: 0.2 };
    const r = homeDollhouse(home([space('a', { room: { raisedAreas: [area] } })])).rooms[0]!;
    expect(r.parts.raisedTops).toHaveLength(1);
    const pos = r.parts.raisedTops[0]!.positions;
    for (let i = 1; i < pos.length; i += 3) expect(pos[i]).toBeCloseTo(0.2, 6);
    expect(r.parts.raisedRisers.length).toBeGreaterThan(0);
    expect(r.parts.raisedRisers.every((m) => m.positions.length > 0)).toBe(true);
  });
});

describe('isDollhouseDrawable', () => {
  it('matches what homeDollhouse draws', () => {
    const levels = [{ id: 'L0', elevation: 0 }];
    expect(isDollhouseDrawable(space('ok'), levels)).toBe(true);
    expect(isDollhouseDrawable(space('np', { placed: false }), levels)).toBe(false);
    expect(isDollhouseDrawable(space('ok'), [{ id: 'other', elevation: 0 }])).toBe(false);
  });
});

it('separates wall handrails only on request and preserves the complete vertex set', async () => {
  const { homeOf, space: fixtureSpace, stairConn, STRAIGHT, U_STAIR } = await import('./roomStairTestKit');
  const { homeStairs } = await import('./homeStairs');
  const { stairMeshes } = await import('./homeDollhouse');
  const input = homeOf([fixtureSpace('a', 'L0'), fixtureSpace('b', 'L1')], [stairConn({ ...STRAIGHT, version: 2, railings: { wallHandrail: 'LEFT' } })]);
  const stair = homeStairs(input)[0]!;
  const legacy = stairMeshes(stair)!;
  const split = stairMeshes(stair, { separateWallHandrails: true })!;
  expect(split.wallHandrails).toBeDefined();
  const vertices = (meshes: MeshData[]) => meshes.flatMap((m) => {
    const result: string[] = [];
    for (let i = 0; i < m.positions.length; i += 3) result.push(m.positions.slice(i, i + 3).join(','));
    return result;
  }).sort();
  expect(vertices([split.mesh, split.wallHandrails!])).toEqual(vertices([legacy.mesh]));
  expect(legacy.wallHandrails).toBeUndefined();
  expect(split.mesh.indices.length + split.wallHandrails!.indices.length).toBe(legacy.mesh.indices.length);
  const guarded = homeStairs(homeOf([fixtureSpace('a', 'L0'), fixtureSpace('b', 'L1')], [stairConn({ ...U_STAIR, railings: { ...U_STAIR.railings, wallHandrail: 'LEFT' } })]))[0]!;
  const fullGuard = stairMeshes(guarded)!;
  const splitGuard = stairMeshes(guarded, { separateWallHandrails: true })!;
  expect(splitGuard.meshUpper?.positions).toEqual(fullGuard.meshUpper?.positions);
  expect(splitGuard.meshUpper?.indices).toEqual(fullGuard.meshUpper?.indices);
});
