/**
 * Test-only oracles of the home-level gates (review 2): independent of the engine code they check (polygon-clipping on a snapped grid,
 * double precision). Not exported from the package index.
 */
import pc from 'polygon-clipping';
import { spaceToHome, type Vec2 } from '@keyif/scene-schema';
import { areaGroupOf } from '../homeAreaTable';
import type { DollhouseInput } from '../homeDollhouse';
import { homeStairs } from '../homeStairs';
import { isHangingWall, structureCorners } from '../structures';
import { spaceVoids } from '../homeVoids';
import { homePolygon } from './homeCorpus';

type MultiPolygon = ReturnType<typeof pc.union>;
type Polygon = MultiPolygon[number];

export const lcg = (seed: number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
};

export const ringArea = (r: readonly (readonly number[])[]): number => Math.abs(r.reduce((a, p, i) => a + p[0]! * r[(i + 1) % r.length]![1]! - r[(i + 1) % r.length]![0]! * p[1]!, 0)) / 2;
export const mpArea = (mp: MultiPolygon): number => mp.reduce((s, pl) => s + pl.reduce((t, r, i) => t + (i === 0 ? 1 : -1) * ringArea(r), 0), 0);

/** Area of a triangle mesh (3D, m2). */
export const meshArea = (m: { positions: Float32Array; indices: ArrayLike<number> }): number => {
  let s = 0;
  for (let i = 0; i < m.indices.length; i += 3) {
    const p = (k: number) => [m.positions[m.indices[i + k]! * 3]!, m.positions[m.indices[i + k]! * 3 + 1]!, m.positions[m.indices[i + k]! * 3 + 2]!] as const;
    const [a, b, c] = [p(0), p(1), p(2)];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    s += Math.hypot(u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!) / 2;
  }
  return s;
};

/** Runs `op` on a grid of 1 micrometre, then coarser (near-coincident edges of rotated rooms land on the same points). */
function onGrids<T>(op: (g: (p: readonly number[]) => [number, number]) => T): T {
  let last: unknown;
  for (const grid of [1e-6, 1e-5, 1e-4]) {
    try {
      return op((p) => [Math.round(p[0]! / grid) * grid, Math.round(p[1]! / grid) * grid]);
    } catch (e) {
      last = e;
    }
  }
  throw last;
}

/**
 * The floor area a room must have after the cut: the room polygon minus the union of the cut rings, where a ring vertex within 2 cm of a wall
 * lies on that wall (the engine's documented snap: the rings are rounded to a millimetre, so without it a sliver would stay beside a wall).
 * `SpaceVoidCut.area` is NOT the reference: it is the area of the mm-rounded ring, not clipped to the room, and differs from the clipped cut by
 * up to ~30 cm2 in a healthy pose.
 */
export function expectedFloorArea(poly: readonly Vec2[], rings: readonly (readonly Vec2[])[]): number {
  const snap = (p: Vec2): Vec2 => {
    let q = p;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
      const dx = b[0] - a[0], dz = b[1] - a[1], l2 = dx * dx + dz * dz;
      const t = Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dz) / l2));
      const c: Vec2 = [a[0] + t * dx, a[1] + t * dz];
      if (Math.hypot(q[0] - c[0], q[1] - c[1]) < 0.02) q = c;
    }
    return q;
  };
  return onGrids((g) => {
    const cutPolys = rings.map((r) => [r.map((p) => g(snap(p)))] as [[number, number][]]);
    const room = [[poly.map(g)]] as MultiPolygon;
    const cut = pc.union(cutPolys[0] as Polygon, ...(cutPolys.slice(1) as Polygon[]));
    return mpArea(room) - mpArea(pc.intersection(room, cut));
  });
}

/** Independent: per level, the union of the counted rooms' polygons minus every void of that level (gallery cuts, stair openings). */
export function unionMinusVoids(input: DollhouseInput): number {
  const cuts = spaceVoids(input).voids;
  const stairs = homeStairs(input);
  let total = 0;
  for (const level of input.levels) {
    const polys = input.spaces
      .filter((s) => s.levelId === level.id && s.placed && !s.room.invalid && s.room.floorPolygon.length >= 3 && areaGroupOf(s.kind, s.roomType) !== 'OUTDOOR')
      .map((s) => homePolygon(s));
    if (polys.length === 0) continue;
    // Standing structures (columns, interior walls) are no floor: "taramadan net alan" takes their footprint off the room that holds them.
    const standing = input.spaces
      .filter((s) => s.levelId === level.id && s.placed && !s.room.invalid && areaGroupOf(s.kind, s.roomType) !== 'OUTDOOR')
      .flatMap((s) => (s.room.structures ?? []).filter((st) => !isHangingWall(st)).map((st) => structureCorners(st).map((p) => { const h = spaceToHome(s, 0, p); return [h.x, h.z] as Vec2; })));
    const holes: Vec2[][] = [
      ...cuts.filter((v) => v.levelId === level.id).flatMap((v) => v.cuts.flatMap((c) => c.rings)),
      ...stairs.filter((st) => st.upperLevelId === level.id).flatMap((st) => st.stairwell),
      ...standing,
    ];
    total += onGrids((g) => {
      const geoms = polys.map((p) => [[p.map(g)]] as MultiPolygon);
      let region = pc.union(geoms[0]!, ...geoms.slice(1));
      if (holes.length > 0) region = pc.difference(region, ...holes.map((h) => [[h.map(g)]] as MultiPolygon));
      return mpArea(region);
    });
  }
  return total;
}
