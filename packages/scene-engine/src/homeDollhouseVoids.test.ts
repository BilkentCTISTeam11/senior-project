import pc from 'polygon-clipping';
import { describe, expect, it } from 'vitest';
import { homeToSpace, type Vec2 } from '@keyif/scene-schema';
import { WALL_THICKNESS, type MeshData } from './extrude';
import { homeDollhouse, homeDollhouseRooms, homeDollhouseStairs, isDollhouseDrawable, type DollhouseInput, type DollhouseParts, type DollhouseSpace } from './homeDollhouse';
import { homeStairs } from './homeStairs';
import { homeVoids, spaceVoids, voidRingsFor, type SpaceVoid } from './homeVoids';
import { stairwellRingsFor } from './roomStairwell';
import { homeOf, LEVELS, meshAreaXZ, meshBox, meshHash, rect, space, stairConn } from './roomStairTestKit';
import evim from './__fixtures__/evimStairHome.json';

/**
 * P3-6q S2: the gallery voids in the dollhouse (`cutStairwells` cuts the stair rings and the space-void cuts in one go) and the
 * merged void list. Gallery home: a 6 x 4 living room `R`, 5.6 m high, on L0; on L1 an upper room `U` (5 x 4, x -2.6..2.4) over 40 %
 * of it, and `B` beside `U`. A stair from `A` (a small L0 room beside `R`) to `U` runs over the tall room, so the stairwell and the
 * space cut overlap inside `U`.
 */

const TWO = LEVELS.slice(0, 2);
type Over = Partial<Omit<DollhouseSpace, 'room'>> & { room?: Partial<DollhouseSpace['room']> };
const at = (id: string, levelId: string, w: number, d: number, x: number, z: number, over: Over = {}): DollhouseSpace =>
  space(id, levelId, { x, z, ...over, room: { name: id, floorPolygon: rect(w, d), ...(over.room ?? {}) } });

const R = at('R', 'L0', 6, 4, 0, 0, { room: { ceilingHeight: 5.6 } });
const U = at('U', 'L1', 5, 4, -2.6, 0);
const B = at('B', 'L1', 4, 4, -6.6, 0);
const A = at('A', 'L0', 2, 3, -2, 0.5);
const STAIR = { version: 1, type: 'STRAIGHT', origin: [0.5, 1.5], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25 } as const;
const stairToU = (id = 'c1', params: unknown = STAIR, upper = 'U') => stairConn(params, { id, spaceAId: 'A', spaceBId: upper });

const gallery = (): DollhouseInput => homeOf([R, U, B], [], TWO);
const withStair = (): DollhouseInput => homeOf([R, U, B, A], [stairToU()], TWO);

const roomOf = (d: { rooms: { spaceId: string; parts: DollhouseParts }[] }, id: string) => d.rooms.find((r) => r.spaceId === id)!;
const shoelace = (r: readonly (readonly number[])[]): number => r.reduce((s, p, i) => s + p[0]! * r[(i + 1) % r.length]![1]! - r[(i + 1) % r.length]![0]! * p[1]!, 0) / 2;
const mpArea = (mp: pc.MultiPolygon): number => mp.reduce((s, poly) => s + poly.reduce((a, ring, i) => a + (i === 0 ? 1 : -1) * Math.abs(shoelace(ring)), 0), 0);
const geom = (rings: readonly Vec2[][]): pc.Geom[] => rings.map((r) => [r.map((p) => [p[0], p[1]] as [number, number])] as pc.Polygon);
const polyArea = (r: readonly Vec2[]) => Math.abs(shoelace(r));

describe('homeDollhouse: a space void cuts the floor of the room above', () => {
  const input = gallery();
  const voids = spaceVoids(input).voids;
  const cut = voids[0]!.cuts[0]!;

  it('the gallery home has one void whose cut is 40 % of the tall room', () => {
    expect(voids).toHaveLength(1);
    expect(cut.spaceId).toBe('U');
    expect(cut.area).toBeCloseTo(9.6, 6);
  });

  it('the overlapping room has a hole of the cut area and hole sides along the cut edge', () => {
    const ctx = homeDollhouseRooms(input);
    const d = homeDollhouseStairs(input, ctx);
    const u = roomOf(d, 'U');
    expect(meshAreaXZ(roomOf(ctx, 'U').parts.floor)).toBeCloseTo(20, 4);
    expect(Math.abs(meshAreaXZ(u.parts.floor) - (20 - cut.area))).toBeLessThan(1e-4);
    expect(Math.abs(meshAreaXZ(u.parts.floorBottom) - (20 - cut.area))).toBeLessThan(1e-4);
    const sides = u.parts.floorHoleSides!;
    expect(sides.positions.length).toBeGreaterThan(0);
    // The only cut edge off a wall is x = 0 in the home frame = 2.6 in U's frame (4 m long, y 0 to -WALL_THICKNESS).
    const bx = meshBox(sides);
    expect(bx.x0).toBeCloseTo(2.6, 6);
    expect(bx.x1).toBeCloseTo(2.6, 6);
    expect([bx.z0, bx.z1]).toEqual([0, 4]);
    expect(bx.y1).toBeCloseTo(0, 6);
    expect(bx.y0).toBeCloseTo(-WALL_THICKNESS, 6);
  });

  it('rooms without a ring stay the very same object (the tall room, the room beside)', () => {
    const ctx = homeDollhouseRooms(input);
    const d = homeDollhouseStairs(input, ctx);
    ctx.rooms.forEach((r, i) => {
      if (r.spaceId === 'U') expect(d.rooms[i]).not.toBe(r);
      else expect(d.rooms[i]).toBe(r);
    });
    // The input room is never mutated.
    expect(roomOf(ctx, 'U').parts.floorHoleSides).toBeUndefined();
  });

  it('`homeDollhouse` takes the same cut', () => {
    const u = roomOf(homeDollhouse(input), 'U');
    expect(Math.abs(meshAreaXZ(u.parts.floor) - (20 - cut.area))).toBeLessThan(1e-4);
  });

  it('{ voids: [] } disables the space cuts, nothing passed computes them, an explicit list is used as given', () => {
    const ctx = homeDollhouseRooms(input);
    const off = homeDollhouseStairs(input, ctx, { voids: [] });
    expect(roomOf(off, 'U')).toBe(roomOf(ctx, 'U'));
    expect(roomOf(homeDollhouse(input, { voids: [] }), 'U').parts.floorHoleSides).toBeUndefined();
    const given = homeDollhouseStairs(input, ctx, { voids });
    expect(meshHash(roomOf(given, 'U').parts.floor)).toBe(meshHash(roomOf(homeDollhouseStairs(input, ctx), 'U').parts.floor));
  });

  it('a cut that would remove the whole floor leaves the room untouched', () => {
    const ctx = homeDollhouseRooms(input);
    const all: SpaceVoid = { ...voids[0]!, cuts: [{ spaceId: 'U', rings: [[[-4, -1], [4, -1], [4, 5], [-4, 5]]], area: 48 }] };
    const d = homeDollhouseStairs(input, ctx, { voids: [all] });
    expect(roomOf(d, 'U')).toBe(roomOf(ctx, 'U'));
  });
});

describe('homeDollhouse: a stairwell inside the cut is cut once', () => {
  const input = withStair();
  const stair = homeStairs(input, (sp) => isDollhouseDrawable(sp, input.levels))[0]!;
  const voids = spaceVoids(input).voids;

  it('the stair is resolved and its well overlaps the space cut', () => {
    expect(stair.layout).not.toBeNull();
    expect(stair.upperLevelId).toBe('L1');
    expect(voids.map((v) => v.id)).toEqual(['SPACE:R:L1']);
    const overlap = mpArea(pc.intersection(geom(stair.stairwell)[0]!, geom(voids[0]!.cuts[0]!.rings)[0]!));
    expect(overlap).toBeGreaterThan(0.5);
  });

  it('the removed area is the area of the union of the stair ring and the space cut, not the sum', () => {
    const d = homeDollhouse(input);
    const u = roomOf(d, 'U');
    const uPoly: Vec2[] = [[-2.6, 0], [2.4, 0], [2.4, 4], [-2.6, 4]];
    const cutArea = voids[0]!.cuts[0]!.area;
    const stairIn = mpArea(pc.intersection(geom(stair.stairwell)[0]!, geom([uPoly])[0]!));
    const union = pc.union(geom(stair.stairwell)[0]!, ...geom(voids[0]!.cuts[0]!.rings));
    const removedExpected = mpArea(pc.intersection(union, geom([uPoly])[0]!));
    const removed = 20 - meshAreaXZ(u.parts.floor);
    expect(Math.abs(removed - removedExpected)).toBeLessThan(1e-4);
    expect(removed).toBeLessThan(cutArea + stairIn - 0.5);
    // The same floor as the stair alone plus the space cut alone would not give: the stair-only floor is bigger.
    const stairOnly = roomOf(homeDollhouse(input, { voids: [] }), 'U');
    expect(meshAreaXZ(stairOnly.parts.floor)).toBeGreaterThan(meshAreaXZ(u.parts.floor));
    expect(Math.abs(20 - meshAreaXZ(stairOnly.parts.floor) - stairIn)).toBeLessThan(1e-4);
  });
});

describe('homeVoids: the merged list', () => {
  // L0 / L1 / L2: R is 8.4 m high so it opens both upper levels; the stair goes up to U on L1.
  const R3 = at('R', 'L0', 6, 4, 0, 0, { room: { ceilingHeight: 8.4 } });
  const U2 = at('U2', 'L2', 5, 4, -2.6, 0);
  const three = homeOf([R3, U, B, A, U2], [stairToU()], LEVELS);
  const stairs = homeStairs(three, (sp) => isDollhouseDrawable(sp, three.levels));

  it('orders by upper level, then SPACE before STAIR, then id; ids and causes follow the cause', () => {
    const { voids } = homeVoids(three, stairs);
    expect(voids.map((v) => v.id)).toEqual(['SPACE:R:L1', 'STAIR:c1:L1', 'SPACE:R:L2']);
    expect(voids.map((v) => v.cause)).toEqual([{ kind: 'SPACE', spaceId: 'R' }, { kind: 'STAIR', connectionId: 'c1' }, { kind: 'SPACE', spaceId: 'R' }]);
    expect(voids.map((v) => [v.levelId, v.lowerLevelId])).toEqual([['L1', 'L0'], ['L1', 'L0'], ['L2', 'L0']]);
  });

  it('a stair void holds HomeStair.stairwell as it is; a space void holds the SpaceVoid rings', () => {
    const { voids } = homeVoids(three, stairs);
    const stairVoid = voids.find((v) => v.cause.kind === 'STAIR')!;
    expect(stairVoid.rings).toEqual(stairs[0]!.stairwell);
    expect(stairVoid.rings.length).toBeGreaterThan(0);
    expect(voids.find((v) => v.id === 'SPACE:R:L1')!.rings).toEqual(spaceVoids(three).voids.find((v) => v.id === 'SPACE:R:L1')!.rings);
  });

  it('carries the infos of spaceVoids; a precomputed spaceVoids result gives the same list', () => {
    const own = homeVoids(three, stairs);
    expect(own.infos).toEqual(spaceVoids(three).infos);
    expect(homeVoids(three, stairs, spaceVoids(three))).toEqual(own);
  });

  it('a stair without a layout makes no stair void; no stairs leaves the space voids', () => {
    const broken = homeOf([R3, U, B, A, U2], [stairToU('c1', { nonsense: true })], LEVELS);
    const brokenStairs = homeStairs(broken, (sp) => isDollhouseDrawable(sp, broken.levels));
    expect(homeVoids(broken, brokenStairs).voids.map((v) => v.id)).toEqual(['SPACE:R:L1', 'SPACE:R:L2']);
    expect(homeVoids(three, []).voids.map((v) => v.id)).toEqual(['SPACE:R:L1', 'SPACE:R:L2']);
  });
});

describe('voidRingsFor', () => {
  // U2 stands beside U at its own floor (2.9, not the stair's upper floor 2.8) and is also cut by the tall room.
  const side = at('S', 'L1', 8, 4, 2.4, 0, { elevation: 0.1 });
  const input = homeOf([R, U, B, A, side], [stairToU()], TWO);
  const stairs = homeStairs(input, (sp) => isDollhouseDrawable(sp, input.levels));
  const sv = spaceVoids(input).voids;
  const sSpace = input.spaces.find((s) => s.id === 'S')!;
  const uSpace = input.spaces.find((s) => s.id === 'U')!;
  const floorY = (s: DollhouseSpace) => 2.8 + s.elevation;

  it('the fixture has a room whose floor is not at the stair\'s upperY, cut by both causes', () => {
    expect(floorY(sSpace)).not.toBe(stairs[0]!.upperY);
    expect(sv[0]!.cuts.map((c) => c.spaceId)).toEqual(['S', 'U']);
    expect(stairwellRingsFor(sSpace, floorY(sSpace), stairs).length).toBeGreaterThan(0);
  });

  it('the stair part equals stairwellRingsFor (re-measured at the room\'s own floor), followed by the room\'s cut in the room frame', () => {
    const stairPart = stairwellRingsFor(sSpace, floorY(sSpace), stairs);
    const rings = voidRingsFor(sSpace, floorY(sSpace), stairs, sv);
    expect(rings.slice(0, stairPart.length)).toEqual(stairPart);
    const cutRings = sv[0]!.cuts.find((c) => c.spaceId === 'S')!.rings.map((r) => r.map((p) => homeToSpace(sSpace, p) as Vec2));
    expect(rings.slice(stairPart.length)).toEqual(cutRings);
  });

  it('without space voids it is exactly stairwellRingsFor; without stairs it is only the cut', () => {
    expect(voidRingsFor(uSpace, floorY(uSpace), stairs, [])).toEqual(stairwellRingsFor(uSpace, floorY(uSpace), stairs));
    expect(voidRingsFor(sSpace, floorY(sSpace), stairs, [])).toEqual(stairwellRingsFor(sSpace, floorY(sSpace), stairs));
    const cutOnly = voidRingsFor(uSpace, floorY(uSpace), [], sv);
    expect(cutOnly).toHaveLength(sv[0]!.cuts.find((c) => c.spaceId === 'U')!.rings.length);
  });

  it('a room with no cut and no opening, or on another level, gets nothing', () => {
    expect(voidRingsFor(input.spaces.find((s) => s.id === 'B')!, 2.8, [], sv)).toEqual([]);
    expect(voidRingsFor(R, 0, stairs, sv)).toEqual([]);
  });

  it('the cut rings are the cut of that room only', () => {
    const rings = voidRingsFor(uSpace, floorY(uSpace), [], sv);
    const area = rings.reduce((s, r) => s + polyArea(r), 0);
    expect(area).toBeCloseTo(sv[0]!.cuts.find((c) => c.spaceId === 'U')!.area, 6);
  });
});

describe('Evim: no space voids, the dollhouse is what it was', () => {
  const input = evim as never as DollhouseInput;
  const meshes = (p: DollhouseParts): (MeshData | undefined)[] => [
    p.floor, p.floorEdge, p.floorBottom, p.floorHoleSides, ...p.raisedTops, ...p.raisedRisers,
    ...p.floorBands.flatMap((b) => [b.mesh, b.side]),
    ...p.walls.flatMap((w) => [w, w.outer, w.cap, w.startCap, w.endCap, w.reveals]),
  ];

  it('homeDollhouse(evim) equals the output with { voids: [] }, mesh by mesh', () => {
    expect(spaceVoids(input).voids).toEqual([]);
    const a = homeDollhouse(input);
    const b = homeDollhouse(input, { voids: [] });
    expect(a.rooms.length).toBe(b.rooms.length);
    expect(a.rooms.length).toBeGreaterThan(0);
    a.rooms.forEach((r, i) => {
      const ma = meshes(r.parts);
      const mb = meshes(b.rooms[i]!.parts);
      expect(ma.length).toBe(mb.length);
      ma.forEach((m, k) => {
        if (!m) return expect(mb[k]).toBeUndefined();
        expect(Array.from(m.positions)).toEqual(Array.from(mb[k]!.positions));
        expect(Array.from(m.indices)).toEqual(Array.from(mb[k]!.indices));
      });
    });
    expect(a).toEqual(b);
    expect(a.stairs.length).toBeGreaterThan(0);
  });
});

describe('homeDollhouse: voidGuards', () => {
  const input = gallery();

  it('the gallery home has one guard, in U on the upper level, on the cut edge off the walls', () => {
    const d = homeDollhouse(input);
    expect(d.voidGuards).toHaveLength(1);
    const g = d.voidGuards![0]!;
    expect(g).toMatchObject({ voidId: 'SPACE:R:L1', spaceId: 'U', levelId: 'L1' });
    expect(g.runs).toHaveLength(1);
    const b = meshBox(g.mesh);
    // U's floor is at y 2.8; the cut edge x = 0 in the home frame, the rail set back onto U's floor (x < 0).
    expect(b.y0).toBeCloseTo(2.8, 6);
    expect(b.y1).toBeCloseTo(3.9, 6);
    expect(b.x1).toBeLessThan(0);
  });

  it('follows the voids it was given: { voids: [] } and a home without voids give []', () => {
    const ctx = homeDollhouseRooms(input);
    // Absent (not an empty list) without a guard, so the output of a home with no gallery void is what it was.
    expect(homeDollhouseStairs(input, ctx, { voids: [] }).voidGuards).toBeUndefined();
    expect(homeDollhouse(input, { voids: [] }).voidGuards).toBeUndefined();
    expect(homeDollhouse(homeOf([U, B], [], TWO)).voidGuards).toBeUndefined();
    expect(homeDollhouseStairs(input, ctx, { voids: spaceVoids(input).voids }).voidGuards).toEqual(homeDollhouseStairs(input, ctx).voidGuards);
  });

  it('a room on a floor of its own (elevation) gets the guard at that floor', () => {
    const raised = homeOf([R, at('U', 'L1', 5, 4, -2.6, 0, { elevation: 0.1 }), B], [], TWO);
    const g = homeDollhouse(raised).voidGuards!;
    expect(g).toHaveLength(1);
    expect(meshBox(g[0]!.mesh).y0).toBeCloseTo(2.9, 6);
  });

  it('Evim has none, and its other output is unchanged', () => {
    const e = evim as never as DollhouseInput;
    expect(homeDollhouse(e).voidGuards).toBeUndefined();
    expect(homeDollhouse(e, { voids: [] }).voidGuards).toBeUndefined();
  });
});
