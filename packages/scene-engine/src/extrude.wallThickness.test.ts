import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { extrudeRoom, type ExtrudeOptions, type RoomGeometry } from './extrude';
import { pointInPolygon, signedArea } from './polygon';
import { wallOuterPolygon } from './wallThickness';
import { bodyFootprint, meshProblems, planArea, shellMeshes, ys } from './wallThickness.testKit';

/** LV-8k-1: per-wall thickness in the room shell (`ExtrudeOptions.wallThicknesses`, `wallOuterPolygon`). */
const RECT: Vec2[] = [[0, 0], [4, 0], [4, 3], [0, 3]];
const room = (floorPolygon: Vec2[] = RECT, extra: Record<string, unknown> = {}) => ({ floorPolygon, ceilingHeight: 2.7, ...extra }) as Parameters<typeof extrudeRoom>[0];
const T = (n: number, over: Record<number, number> = {}): number[] => Array.from({ length: n }, (_, i) => over[i] ?? 0.1);
const hash = (g: RoomGeometry): string => {
  const h = createHash('sha256');
  const visit = (v: unknown, key: string) => {
    if (v && typeof v === 'object' && 'positions' in v) {
      const m = v as { positions: Float32Array; normals: Float32Array; uvs: Float32Array; indices: Uint32Array };
      h.update(key);
      for (const a of [m.positions, m.normals, m.uvs, m.indices]) h.update(Buffer.from(a.buffer, a.byteOffset, a.byteLength));
    } else if (Array.isArray(v)) v.forEach((x, i) => visit(x, `${key}[${i}]`));
    else if (v && typeof v === 'object') for (const k of Object.keys(v).sort()) visit((v as Record<string, unknown>)[k], `${key}.${k}`);
    else h.update(`${key}=${String(v)}`);
  };
  visit(g, 'g');
  return h.digest('hex');
};
const round = (n: number) => Math.round(n * 1e4) / 1e4 + 0;
const pts = (m: { positions: Float32Array }, axes: 'xz' | 'xyz' = 'xz'): number[][] =>
  Array.from({ length: m.positions.length / 3 }, (_, i) => (axes === 'xz' ? [m.positions[i * 3]!, m.positions[i * 3 + 2]!] : [m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!]).map(round));
const sameSet = (a: number[][], b: number[][]) => expect(new Set(a.map((p) => p.join(',')))).toEqual(new Set(b.map((p) => p.join(','))));
const expectClean = (g: RoomGeometry) => {
  const problems = shellMeshes(g).flatMap(({ name, mesh }) => meshProblems(name, mesh));
  expect(problems).toEqual([]);
};
/** The footprint of the bodies is exactly the ring between the inner polygon and the outer outline. */
const expectFootprint = (poly: Vec2[], thicknesses: number[], g: RoomGeometry) => {
  const outer = wallOuterPolygon(poly, thicknesses);
  expect(outer.ok).toBe(true);
  if (!outer.ok) return;
  const ring: Vec2[] = outer.joins.flatMap((j) => [j.prevEnd, j.tip, j.nextStart]);
  expect(bodyFootprint(g)).toBeCloseTo(signedArea(ring) - signedArea(poly), 5);
};

describe('legacy byte identity', () => {
  const base = hash(extrudeRoom(room()));
  const opts = (o: ExtrudeOptions) => hash(extrudeRoom(room(), undefined, o));
  it('no option, an empty option, an all-default array, a wrong-length or garbage array: the uniform shell, byte for byte', () => {
    expect(opts({})).toBe(base);
    expect(opts({ wallThicknesses: undefined })).toBe(base);
    expect(opts({ wallThicknesses: T(4) })).toBe(base);
    expect(opts({ wallThicknesses: [0.1, 0.1, 0.1] })).toBe(base);
    expect(opts({ wallThicknesses: [0.1, NaN, 0.1, 0.1] })).toBe(base);
    expect(opts({ wallThicknesses: [0.1, -1, 0.1, 0.1] })).toBe(base);
    expect(opts({ wallThicknesses: 'x' as never })).toBe(base);
  });
  it('an array equal to a non-default scalar is also the uniform shell', () => {
    expect(hash(extrudeRoom(room(), 0.2, { wallThicknesses: T(4, { 0: 0.2, 1: 0.2, 2: 0.2, 3: 0.2 }) }))).toBe(hash(extrudeRoom(room(), 0.2)));
  });
  it('an outline that is not simple falls back to the uniform shell, byte for byte (short wall between two reflex corners, 0.6 m)', () => {
    // A 0.3 m wall pocket: the 0.6 m body of its bottom wall runs into the walls above it.
    const pocket: Vec2[] = [[0, 0], [4, 0], [4, 3], [2.3, 3], [2.3, 2.7], [1.7, 2.7], [1.7, 3], [0, 3]];
    const thick = T(8, { 4: 0.6 });
    expect(wallOuterPolygon(pocket, thick)).toEqual({ ok: false, reason: 'SELF_INTERSECTING' });
    expect(hash(extrudeRoom(room(pocket), undefined, { wallThicknesses: thick }))).toBe(hash(extrudeRoom(room(pocket))));
  });
  it('a thick wall changes only the wall bodies: the slab depth, the floor and the ceiling are the uniform ones', () => {
    const uniform = extrudeRoom(room());
    const thick = extrudeRoom(room(), undefined, { wallThicknesses: T(4, { 0: 0.25 }) });
    for (const k of ['floor', 'floorBottom', 'floorEdge', 'ceiling', 'ceilingTop', 'ceilingEdge'] as const) expect(hash({ [k]: thick[k] } as never)).toBe(hash({ [k]: uniform[k] } as never));
    expect(Math.min(...ys(thick.floorBottom))).toBeCloseTo(-0.1, 6);
    expect(thick.area).toBe(uniform.area);
  });
});

describe('one 25 cm wall on a rectangle', () => {
  const t = T(4, { 0: 0.25 });
  const g = extrudeRoom(room(), undefined, { wallThicknesses: t });
  it('the outer corners are at the right points', () => {
    const outer = wallOuterPolygon(RECT, t);
    expect(outer.ok).toBe(true);
    if (!outer.ok) return;
    expect(outer.outer).toEqual([[-0.1, -0.25], [4.1, -0.25], [4.1, 3.1], [-0.1, 3.1]]);
    expect(outer.joins[1]).toMatchObject({ kind: 'CONVEX', prevEnd: [4, -0.25], nextStart: [4.1, 0], tip: [4.1, -0.25], chord: false });
  });
  it('the caps: the thick wall is 25 cm deep, the others 10 cm, every wall ends square', () => {
    sameSet(pts(g.walls[0]!.cap), [[0, 0], [4, 0], [4, -0.25], [0, -0.25]]);
    sameSet(pts(g.walls[1]!.cap), [[4, 0], [4, 3], [4.1, 3], [4.1, 0]]);
    sameSet(pts(g.walls[3]!.cap), [[0, 3], [0, 0], [-0.1, 0], [-0.1, 3]]);
  });
  it('the corner blocks at the two mixed corners meet the walls: no gap, no overlap (footprint = outer ring minus the room)', () => {
    expect(g.corners.map((c) => c.vertexIndex)).toEqual([0, 1, 2, 3]);
    sameSet(pts(g.corners[1]!.prev).slice(0, 3), [[4, 0], [4, -0.25], [4.1, -0.25]]);
    sameSet(pts(g.corners[0]!.next).slice(0, 3), [[0, 0], [-0.1, -0.25], [0, -0.25]]);
    expect(bodyFootprint(g)).toBeCloseTo(4.2 * 3.35 - 12, 5);
    expectFootprint(RECT, t, g);
  });
  it('no NaN, every face winds to its normal; the outer faces look outward and the inner face inward', () => {
    expectClean(g);
    expect([...g.walls[0]!.outer.normals.slice(0, 3)].map(round)).toEqual([0, 0, -1]);
    expect([...g.walls[0]!.normals.slice(0, 3)].map(round)).toEqual([0, 0, 1]);
    expect([...g.walls[1]!.outer.normals.slice(0, 3)].map(round)).toEqual([1, 0, 0]);
    // the wedge faces continue the outer planes: x = 4.1 / z = -0.25
    expect([...g.corners[1]!.next.normals.slice(9, 12)].map(round)).toEqual([1, 0, 0]);
    expect([...g.corners[1]!.prev.normals.slice(9, 12)].map(round)).toEqual([0, 0, -1]);
  });
  it('the roof and floor slab rims follow the bodies (the slab depth stays 10 cm)', () => {
    sameSet(pts(g.roofBands[0]!.mesh).filter((p) => p[1]! < 0), [[0, -0.25], [4, -0.25]]);
    expect(Math.min(...ys(g.floorBands[0]!.mesh))).toBeCloseTo(-0.1, 6);
    expect(Math.max(...ys(g.roofBands[0]!.mesh))).toBeCloseTo(2.8, 6);
  });
});

describe('steps between walls on one line', () => {
  const split: Vec2[] = [[0, 0], [2, 0], [4, 0], [4, 3], [0, 3]];
  it('collinear step: square ends, the thick wall starts at the step face (its own start cap), no corner block at the join', () => {
    const t = T(5, { 1: 0.25 });
    const g = extrudeRoom(room(split), undefined, { wallThicknesses: t });
    const join = (wallOuterPolygon(split, t) as { ok: true; joins: { vertex: number; kind: string; chord: boolean; prevEnd: number[]; nextStart: number[]; tip: number[] }[] }).joins[1]!;
    expect(join).toMatchObject({ kind: 'FLAT', prevEnd: [2, -0.1], nextStart: [2, -0.25], tip: [2, -0.175], chord: true });
    expect(g.corners.map((c) => c.vertexIndex)).toEqual([0, 2, 3, 4]);
    sameSet(pts(g.walls[0]!.cap), [[0, 0], [2, 0], [2, -0.1], [0, -0.1]]);
    sameSet(pts(g.walls[1]!.cap), [[2, 0], [4, 0], [4, -0.25], [2, -0.25]]);
    // the step face: the thick wall's start cap, from the inner corner to z = -0.25, facing -x
    sameSet(pts(g.walls[1]!.startCap), [[2, 0], [2, -0.25]]);
    expect([...g.walls[1]!.startCap.normals.slice(0, 3)].map(round)).toEqual([-1, 0, 0]);
    expect([...g.walls[0]!.endCap.normals.slice(0, 3)].map(round)).toEqual([1, 0, 0]);
    expectClean(g);
    expectFootprint(split, t, g);
  });
  it('the other way (thick then thin): the thick wall ends square with its own end cap', () => {
    const t = T(5, { 0: 0.25 });
    const g = extrudeRoom(room(split), undefined, { wallThicknesses: t });
    sameSet(pts(g.walls[0]!.cap), [[0, 0], [2, 0], [2, -0.25], [0, -0.25]]);
    expect(g.corners.map((c) => c.vertexIndex)).toEqual([0, 2, 3, 4]);
    expectClean(g);
    expectFootprint(split, t, g);
  });
  it('equal thickness on a collinear vertex: no corner, both ends coincide', () => {
    const t = T(5, { 0: 0.25, 1: 0.25 });
    const outer = wallOuterPolygon(split, t);
    expect(outer.ok).toBe(true);
    if (!outer.ok) return;
    expect(outer.joins[1]!.prevEnd).toEqual(outer.joins[1]!.nextStart);
    expect(extrudeRoom(room(split), undefined, { wallThicknesses: t }).corners.map((c) => c.vertexIndex)).toEqual([0, 2, 3, 4]);
  });
  it('near-collinear step (a 0.02 degree bend) is treated like the collinear one', () => {
    const bent: Vec2[] = [[0, 0], [2, 0.0007], [4, 0], [4, 3], [0, 3]];
    const t = T(5, { 1: 0.25 });
    const outer = wallOuterPolygon(bent, t);
    expect(outer.ok).toBe(true);
    if (!outer.ok) return;
    expect(outer.joins[1]!.kind).toBe('FLAT');
    expect(outer.joins[1]!.prevEnd[1]).toBeCloseTo(0.0007 - 0.1, 3);
    const g = extrudeRoom(room(bent), undefined, { wallThicknesses: t });
    expectClean(g);
  });
});

describe('corners', () => {
  it('a 90 degree convex corner with different thickness: the exact tip, the wedge faces continue the two outer lines', () => {
    const t = T(4, { 1: 0.3, 2: 0.2 });
    const outer = wallOuterPolygon(RECT, t);
    expect(outer).toMatchObject({ ok: true });
    if (!outer.ok) return;
    // wall 1 (x = 4) is 0.3 thick, wall 2 (z = 3) is 0.2 thick: the corner (4, 3) has its tip at (4.3, 3.2)
    expect(outer.joins[2]).toMatchObject({ prevEnd: [4.3, 3], nextStart: [4, 3.2], tip: [4.3, 3.2], chord: false });
    const g = extrudeRoom(room(), undefined, { wallThicknesses: t });
    expectClean(g);
    expectFootprint(RECT, t, g);
  });
  it('an acute corner takes the chord: the tip is the midpoint of the two square ends and the faces look along the chord normal', () => {
    const tri: Vec2[] = [[0, 0], [5, 0], [5, 1]];
    const t = T(3, { 0: 0.3 });
    const outer = wallOuterPolygon(tri, t);
    expect(outer.ok).toBe(true);
    if (!outer.ok) return;
    const j = outer.joins[0]!;
    expect(j.chord).toBe(true);
    expect(j.kind).toBe('CONVEX');
    expect(j.tip[0]).toBeCloseTo((j.prevEnd[0] + j.nextStart[0]) / 2, 9);
    expect(j.tip[1]).toBeCloseTo((j.prevEnd[1] + j.nextStart[1]) / 2, 9);
    const g = extrudeRoom(room(tri), undefined, { wallThicknesses: t });
    expectClean(g);
    // the chord face of the block looks away from the inner corner (0, 0)
    const half = g.corners.find((c) => c.vertexIndex === 0)!.prev;
    const normal = [half.normals[9]!, half.normals[11]!];
    expect(normal[0]! * j.tip[0] + normal[1]! * j.tip[1]).toBeGreaterThan(0);
    expectFootprint(tri, t, g);
  });
  it('an L room with a thick wall at the reflex corner: both walls end on the meeting of the offset lines', () => {
    const l: Vec2[] = [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]];
    const t = T(6, { 3: 0.3 });
    const outer = wallOuterPolygon(l, t);
    expect(outer.ok).toBe(true);
    if (!outer.ok) return;
    expect(outer.joins[3]).toMatchObject({ kind: 'REFLEX', prevEnd: [2.3, 2.1], nextStart: [2.3, 2.1], tip: [2.3, 2.1], chord: false });
    const g = extrudeRoom(room(l), undefined, { wallThicknesses: t });
    sameSet(pts(g.walls[2]!.cap), [[4, 2], [2, 2], [2.3, 2.1], [4, 2.1]]);
    sameSet(pts(g.walls[3]!.cap), [[2, 2], [2, 4], [2.3, 4], [2.3, 2.1]]);
    expect(g.corners.map((c) => c.vertexIndex)).not.toContain(3);
    expectClean(g);
    expectFootprint(l, t, g);
  });
  it('a slanted wall: its outer face is parallel at exactly its thickness', () => {
    const pent: Vec2[] = [[0, 0], [4, 0], [4, 2], [1.5, 3.5], [0, 3]];
    const t = T(5, { 2: 0.3 });
    const g = extrudeRoom(room(pent), undefined, { wallThicknesses: t });
    const w = g.walls[2]!;
    const length = Math.hypot(-2.5, 1.5);
    const dir = [-2.5 / length, 1.5 / length];
    const out = [dir[1]!, -dir[0]!];
    for (const [x, z] of pts(w.outer)) expect((x! - 4) * out[0]! + (z! - 2) * out[1]!).toBeCloseTo(0.3, 3);
    expectClean(g);
    expectFootprint(pent, t, g);
  });
  it('a clockwise outline: the array follows the stored edges (edge 0 of the clockwise ring is the west wall)', () => {
    const cw: Vec2[] = [[0, 0], [0, 3], [4, 3], [4, 0]];
    expect(signedArea(cw)).toBeLessThan(0);
    const g = extrudeRoom(room(cw), undefined, { wallThicknesses: [0.25, 0.1, 0.1, 0.1] });
    const all = g.walls.flatMap((w) => pts(w.cap));
    expect(Math.min(...all.map((p) => p[0]!))).toBeCloseTo(-0.25, 9);
    expect(Math.max(...all.map((p) => p[0]!))).toBeCloseTo(4.1, 9);
    expect(Math.min(...all.map((p) => p[1]!))).toBeCloseTo(-0.1, 6);
    expect(Math.max(...all.map((p) => p[1]!))).toBeCloseTo(3.1, 9);
    expectClean(g);
  });
  it('wallOuterPolygon refuses a clockwise or degenerate input and never throws', () => {
    expect(wallOuterPolygon([[0, 0], [0, 3], [4, 3], [4, 0]], T(4))).toEqual({ ok: false, reason: 'NOT_CCW' });
    expect(wallOuterPolygon(RECT, T(3))).toEqual({ ok: false, reason: 'DEGENERATE' });
    expect(wallOuterPolygon(RECT, [0.1, NaN, 0.1, 0.1])).toEqual({ ok: false, reason: 'DEGENERATE' });
    expect(wallOuterPolygon([[0, 0], [0, 0], [4, 3]], T(3))).toMatchObject({ ok: false });
    expect(wallOuterPolygon([[0, 0], [NaN, 0], [4, 3]], T(3))).toMatchObject({ ok: false });
  });
});

describe('openings in a thick wall', () => {
  const win = { id: 'w', type: 'WINDOW', wallIndex: 0, width: 1, height: 1.2, sillHeight: 0.9, offset: 1, swing: 'NONE' };
  it('the reveal is the full wall depth (0.25) with jambs perpendicular to the wall', () => {
    const g = extrudeRoom(room(RECT, { openings: [win] }), undefined, { wallThicknesses: T(4, { 0: 0.25 }) });
    const reveals = pts(g.walls[0]!.reveals, 'xyz');
    expect(new Set(reveals.map((p) => p[2]))).toEqual(new Set([0, -0.25]));
    expect(new Set(reveals.map((p) => p[0]))).toEqual(new Set([1, 2]));
    // the outer face holds the same hole: its vertices at x = 1 and 2 sit on z = -0.25
    const outer = pts(g.walls[0]!.outer, 'xyz').filter((p) => p[0] === 1 || p[0] === 2);
    expect(outer.length).toBeGreaterThan(0);
    for (const p of outer) expect(p[2]).toBe(-0.25);
    expectClean(g);
  });
  it('next to a thick neighbour the jambs of a default wall stay perpendicular (no skew), the aperture size is unchanged', () => {
    const next = { ...win, id: 'n', wallIndex: 1, offset: 0.5 };
    const g = extrudeRoom(room(RECT, { openings: [next] }), undefined, { wallThicknesses: T(4, { 0: 0.25 }) });
    for (const [x, , z] of pts(g.walls[1]!.reveals, 'xyz')) {
      expect([4, 4.1]).toContain(x);
      expect(z === 0.5 || z === 1.5).toBe(true);
    }
    expect(planArea(g.walls[1]!.reveals)).toBeCloseTo(2 * 1 * 0.1, 5); // sill and head: 1 m wide, 10 cm deep
    expectClean(g);
  });
  it('holes inside the slant of a reflex end (the outer face is shorter than the inner one) do not fold the outer face', () => {
    const l: Vec2[] = [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]];
    // wall 2 runs (4,2) -> (2,2), 2 m; with wall 3 at 0.3 the outer face of wall 2 ends 0.3 m before its inner end (u = 1.7)
    const nearEnd = { ...win, id: 'e', wallIndex: 2, offset: 1.15, width: 0.8, sillHeight: 0.2, height: 1 };
    const g = extrudeRoom(room(l, { openings: [nearEnd] }), undefined, { wallThicknesses: T(6, { 3: 0.3 }) });
    expectClean(g);
    const outerX = pts(g.walls[2]!.outer, 'xyz').map((p) => p[0]!);
    // u runs from x = 4 to x = 2; the outer face never goes past the meeting point x = 2.1
    expect(Math.min(...outerX)).toBeGreaterThanOrEqual(2.1 - 1e-4);
    const thin = extrudeRoom(room(l, { openings: [{ ...nearEnd, id: 'f', offset: 1.4, width: 0.5 }] }), undefined, { wallThicknesses: T(6, { 2: 0.3 }) });
    expectClean(thin);
    // the thick wall's own outer face ends at its meeting point too (x = 2.1)
    expect(Math.min(...pts(thin.walls[2]!.outer, 'xyz').map((p) => p[0]!))).toBeGreaterThanOrEqual(2.1 - 1e-4);
  });
  it('a hole at a reflex end of the outer face stays inside the face', () => {
    const l: Vec2[] = [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]];
    const door = { ...win, id: 'd', wallIndex: 2, offset: 0.2, width: 0.8, sillHeight: 0, height: 2 };
    const g = extrudeRoom(room(l, { openings: [door] }), undefined, { wallThicknesses: T(6, { 2: 0.3 }) });
    expectClean(g);
  });
});

describe('niches', () => {
  const niche = (over: Record<string, number> = {}) => ({ zoneId: 'n', wallIndex: 0, u0: 1, u1: 2.5, y0: 0.6, y1: 1.8, depth: 0.23, ...over });
  const thick = { wallThicknesses: T(4, { 0: 0.25 }) };
  it('a 23 cm niche in a 25 cm wall: the back is 23 cm behind the inner face, inside the body, the outer face is intact', () => {
    const g = extrudeRoom(room(), undefined, { ...thick, niches: [niche()] });
    const w = g.walls[0]!;
    for (const z of pts(w.nicheBacks![0]!.mesh, 'xyz').map((p) => p[2]!)) expect(z).toBeCloseTo(-0.23, 6);
    expect(planArea(w.outer)).toBe(0);
    expect(w.outer.positions.length / 3).toBe(4); // one quad: no hole, no split
    for (const z of pts(w.outer, 'xyz').map((p) => p[2]!)) expect(z).toBe(-0.25);
    expectClean(g);
  });
  it('a niche deeper than the wall is drawn at the wall\'s own thickness (a default wall: 10 cm)', () => {
    const deep = extrudeRoom(room(), undefined, { ...thick, niches: [niche({ depth: 0.4 })] });
    for (const z of pts(deep.walls[0]!.nicheBacks![0]!.mesh, 'xyz').map((p) => p[2]!)) expect(z).toBeCloseTo(-0.25, 6);
    const plain = extrudeRoom(room(), undefined, { ...thick, niches: [niche({ wallIndex: 1, depth: 0.23 })] });
    for (const x of pts(plain.walls[1]!.nicheBacks![0]!.mesh, 'xyz').map((p) => p[0]!)) expect(x).toBeCloseTo(4.1, 6);
  });
  it('shared-interval skipping still works on a thick wall: the outer face and the cap are left out over the interval', () => {
    const skip = { wallIndex: 0, u0: 1, u1: 3, y0: 0, y1: 2.7 };
    const g = extrudeRoom(room(), undefined, { ...thick, skipWallIntervals: [skip] });
    const outerX = pts(g.walls[0]!.outer, 'xyz').map((p) => p[0]!);
    expect(outerX.some((x) => x > 1 + 1e-6 && x < 3 - 1e-6)).toBe(false);
    expect(Math.min(...pts(g.walls[0]!.cap).map((p) => p[0]!))).toBe(0);
    expectClean(g);
  });
  it('a deep niche near the reflex end of a short wall is drawn back from the mitre plane: its back stays inside the body', () => {
    const l: Vec2[] = [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]];
    // wall 2 (4,2)->(2,2) is 0.3 thick at its reflex end (2,2): the body is cut by the line from (2,2) to the meeting point (2.1, 2.3)
    const g = extrudeRoom(room(l), undefined, { wallThicknesses: T(6, { 2: 0.3 }), niches: [{ zoneId: 'n', wallIndex: 2, u0: 1.5, u1: 2, y0: 0.5, y1: 1.5, depth: 0.25 }] });
    const back = pts(g.walls[2]!.nicheBacks![0]!.mesh, 'xyz');
    for (const [, , z] of back) expect(z).toBeCloseTo(2.25, 6);
    // u runs from x = 4 towards x = 2: u1 = 2 - 0.1 * 0.25 / 0.3 -> x = 2.0833
    expect(Math.min(...back.map((p) => p[0]!))).toBeCloseTo(2 + (0.1 * 0.25) / 0.3, 3);
    // the back is on the body's side of the mitre plane: the plane passes (2,2) and (2.1,2.3)
    for (const [x, , z] of back) expect((x! - 2) * 0.3 - (z! - 2) * 0.1).toBeGreaterThanOrEqual(-1e-4);
    expectClean(g);
  });
});

describe('RoomDocument input', () => {
  it('the option never reads the schema: extrudeRoom takes the array only', () => {
    const doc = { ...room(), walls: [{ id: 'a', thickness: 0.4 }, { id: 'b' }, { id: 'c' }, { id: 'd' }] } as unknown as Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight'>;
    expect(hash(extrudeRoom(doc))).toBe(hash(extrudeRoom(room())));
  });
});

describe('a slight reflex bend between different thicknesses (the square ends would overlap in a sliver)', () => {
  type Piece = Vec2[];
  const pieces = (g: RoomGeometry): Piece[] => {
    const quad = (m: { positions: Float32Array }): Piece => (pts(m) as Vec2[]).slice(0, 4);
    const tri = (m: { positions: Float32Array }): Piece => (pts(m) as Vec2[]).slice(0, 3);
    return [...g.walls.map((w) => quad(w.cap)), ...g.corners.flatMap((c) => [tri(c.prev), tri(c.next)])];
  };
  const side = (a: Vec2, b: Vec2, p: Vec2) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
  const inside = (piece: Piece, p: Vec2): boolean => {
    const sign = Math.sign(piece.reduce((sum, a, i) => sum + (a[0] * piece[(i + 1) % piece.length]![1] - piece[(i + 1) % piece.length]![0] * a[1]), 0));
    return piece.every((a, i) => side(a, piece[(i + 1) % piece.length]!, p) * sign >= -1e-9);
  };
  const nearEdge = (piece: Piece, p: Vec2, d: number): boolean =>
    piece.some((a, i) => {
      const b = piece[(i + 1) % piece.length]!;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-9) return false;
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / (len * len)));
      return Math.hypot(a[0] + (b[0] - a[0]) * t - p[0], a[1] + (b[1] - a[1]) * t - p[1]) < d;
    });
  const cases: [string, number, number, number, number][] = [
    ['5 degrees, thicker next wall', -0.35, 0.1, 0.3, 4],
    ['5 degrees, thicker previous wall', -0.35, 0.3, 0.1, 4],
    ['22 degrees, thicker next wall', -0.8, 0.1, 0.3, 4],
    ['1 degree', -0.07, 0.1, 0.25, 4],
  ];
  it.each(cases)('%s: every point of the body ring is covered exactly once (0 uncovered, 0 overlapping), the step is one flat face', (_name, dz, tp, tn) => {
    const poly: Vec2[] = [[0, 0], [2, 0], [4, dz], [4, 3], [0, 3]];
    const t = [tp, tp, 0.1, 0.1, 0.1];
    t[1] = tn;
    const outer = wallOuterPolygon(poly, t);
    expect(outer.ok).toBe(true);
    if (!outer.ok) return;
    const g = extrudeRoom(room(poly), undefined, { wallThicknesses: t });
    expectClean(g);
    const list = pieces(g);
    const ring: Vec2[] = outer.joins.flatMap((j) => [j.prevEnd, j.tip, j.nextStart]);
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    let checked = 0;
    for (let i = 0; i < 40000; i++) {
      const p: Vec2 = [-0.5 + rnd() * 5, -1.3 + rnd() * 5];
      if (!pointInPolygon(p, ring) || pointInPolygon(p, poly)) continue;
      if (list.some((piece) => nearEdge(piece, p, 2e-3))) continue;
      checked++;
      expect(list.filter((piece) => inside(piece, p)).length, `point ${p}`).toBe(1);
    }
    expect(checked).toBeGreaterThan(2000);
  });
});
