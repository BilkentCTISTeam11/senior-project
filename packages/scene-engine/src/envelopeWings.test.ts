import { beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import type { HomeExterior, Vec2 } from '@keyif/scene-schema';
import evim from './__fixtures__/evimStairHome.json';
import { deepFreeze, home, inMulti, movedHome, room, setbackHome } from './__fixtures__/envelopeHomes';
import { balconies } from './envelopeBalconies';
import { buildEnvelope } from './envelopeFacade';
import { envelopeMeshes } from './envelopeMeshes';
import { buildRoofs, roofHeightAt } from './envelopeRoof';
import { multiArea, normalisePoly, unionMulti } from './offsetRing';
import type { Envelope, RoofResult } from './envelopeTypes';
import type { MeshData } from './extrude';
import type { DollhouseInput } from './homeDollhouse';

/**
 * P3-9 S1b part A: a gable (and a hip) on a NOTCHED rectilinear plan (L, T, U, Z): the patch is split into rectangular wings, each with its own
 * ridge along its long axis at the SAME eave height; the roof is the upper envelope of the wings (valleys where they meet), one closed solid.
 * The oracles below are written from the formulas, not from the implementation.
 */
const t = { wallThickness: 0.3, stairs: [] as const };
const TAN = Math.tan((30 * Math.PI) / 180);
const O = 0.5; // the default overhang
const G = 0.3; // the wall thickness: the patch is the room grown by it

const L: Vec2[] = [[0, 0], [10, 0], [10, 3], [4, 3], [4, 6], [0, 6]];
const T: Vec2[] = [[0, 0], [10, 0], [10, 3], [6, 3], [6, 6], [4, 6], [4, 3], [0, 3]];
const U: Vec2[] = [[0, 0], [10, 0], [10, 6], [7, 6], [7, 3], [3, 3], [3, 6], [0, 6]];
const Z: Vec2[] = [[0, 0], [8, 0], [8, 2], [12, 2], [12, 6], [4, 6], [4, 4], [0, 4]];

type Rect = [number, number, number, number]; // x0, x1, z0, z1 of the patch (outer face), no overhang
interface WingSpec {
  r: Rect;
  axis: 'x' | 'z';
  /** The dominant wing that cuts this one at its ridge, and the half-plane (the side the wing does NOT protrude on) that is cut away. */
  cut?: { by: number; side: (p: Vec2) => boolean };
}
interface Shape {
  name: string;
  poly: Vec2[];
  wings: WingSpec[];
  /** Expected ridge heights above the eave per wing (half span x tan), in the order of `wings`. */
  halves: number[];
}
const grow = (r: Rect, d: number): Rect => [r[0] - d, r[1] + d, r[2] - d, r[3] + d];
const inRect = (p: Vec2, r: Rect, e = 0) => p[0] >= r[0] - e && p[0] <= r[1] + e && p[1] >= r[2] - e && p[1] <= r[3] + e;

const SHAPES: Shape[] = [
  // B (the leg, 4.6 x 6.6) is higher than A (the bar, 10.6 x 3.6): A dies into B's slope, it is cut at B's ridge (x = 2) on the side it does not protrude on
  { name: 'L', poly: L, wings: [{ r: [-G, 10 + G, -G, 3 + G], axis: 'x', cut: { by: 1, side: (p) => p[0] < 2 } }, { r: [-G, 4 + G, -G, 6 + G], axis: 'z' }], halves: [1.8, 2.3] },
  // the stem (2.6 wide) is lower than the bar (3.6): it dies into the bar's north slope, cut at the bar's ridge (z = 1.5) on its flush south side
  { name: 'T', poly: T, wings: [{ r: [-G, 10 + G, -G, 3 + G], axis: 'x' }, { r: [4 - G, 6 + G, -G, 6 + G], axis: 'z', cut: { by: 0, side: (p) => p[1] < 1.5 } }], halves: [1.8, 1.3] },
  // equal ridges: the larger wing (the base) is the main one, the arms are cut at its ridge
  {
    name: 'U',
    poly: U,
    wings: [
      { r: [-G, 10 + G, -G, 3 + G], axis: 'x' },
      { r: [-G, 3 + G, -G, 6 + G], axis: 'z', cut: { by: 0, side: (p) => p[1] < 1.5 } },
      { r: [7 - G, 10 + G, -G, 6 + G], axis: 'z', cut: { by: 0, side: (p) => p[1] < 1.5 } },
    ],
    halves: [1.8, 1.8, 1.8],
  },
  // parallel ridges (stepped): no cut, the gable end of one stands over the slope of the other
  { name: 'Z', poly: Z, wings: [{ r: [-G, 8 + G, -G, 4 + G], axis: 'x' }, { r: [4 - G, 12 + G, 2 - G, 6 + G], axis: 'x' }], halves: [2.3, 2.3] },
];

const settings = (over: Partial<NonNullable<HomeExterior['roof']>> = {}): HomeExterior => ({ v: 1, roof: { type: 'GABLE', scope: 'TOP', ...over } });
const oneLevel = (polygon: Vec2[]): Envelope => buildEnvelope(home([room({ id: 'a', x: 0, z: 0, w: 10, d: 6, polygon })], 1), t);
const roofOf = (env: Envelope, over: Partial<NonNullable<HomeExterior['roof']>> = {}): RoofResult => {
  const roofs = buildRoofs(env, settings(over)).filter((r) => r.levelId === env.levels[0]!.levelId);
  expect(roofs).toHaveLength(1);
  return roofs[0]!;
};
/** A roof that must have been built as wings (the same properties hold, vacuously, for the flat fallback). */
const winged = (env: Envelope, over: Partial<NonNullable<HomeExterior['roof']>> = {}): RoofResult => {
  const r = roofOf(env, over);
  expect(r.type, 'built, not refused').toBe(over.type ?? 'GABLE');
  expect(r.wings?.length ?? 0).toBeGreaterThanOrEqual(2);
  return r;
};
const meshesOf = (env: Envelope, r: RoofResult) => envelopeMeshes(env, [], [r], null, 'HIGH').levels[0]!.slots;

/** The oracle: the upper envelope of the wing roofs (gable tents or hip pyramids), overhang only beyond the patch, a cut wing absent beyond the dominant ridge. */
function oracle(shape: Shape, hip: boolean, eave: number, p: Vec2, tan = TAN, O = 0.5): number | null {
  const inP = shape.wings.some((w) => inRect(p, w.r));
  const base = (w: WingSpec) => inRect(p, w.r) || (inRect(p, grow(w.r, O)) && !inP);
  let best: number | null = null;
  shape.wings.forEach((w) => {
    if (hip && w.cut) w = { ...w, cut: undefined };
    if (!base(w)) return;
    if (w.cut && w.cut.side(p) && base(shape.wings[w.cut.by]!)) return;
    const [x0, x1, z0, z1] = w.r;
    const h = hip
      ? Math.min(p[0] - x0, x1 - p[0], p[1] - z0, z1 - p[1])
      : w.axis === 'x'
        ? (z1 - z0) / 2 - Math.abs(p[1] - (z0 + z1) / 2)
        : (x1 - x0) / 2 - Math.abs(p[0] - (x0 + x1) / 2);
    best = best === null ? eave + tan * h : Math.max(best, eave + tan * h);
  });
  return best;
}
const heightAt = (r: RoofResult, p: Vec2): number | null => roofHeightAt(r.cells, p);

// ---- mesh oracles ----
const tri = (m: MeshData, i: number) => [0, 1, 2].map((k) => {
  const v = m.indices[i * 3 + k]! * 3;
  return [m.positions[v]!, m.positions[v + 1]!, m.positions[v + 2]!] as [number, number, number];
});
const triCount = (m: MeshData) => m.indices.length / 3;
const key = (p: number[]) => p.map((v) => Math.round(v / 1e-5)).join(',');
function edgeUsesBad(meshes: (MeshData | undefined)[]): number {
  const d = new Map<string, number>();
  for (const m of meshes) if (m) for (let i = 0; i < triCount(m); i++) {
    const k = tri(m, i).map(key);
    for (const [a, b] of [[k[0]!, k[1]!], [k[1]!, k[2]!], [k[2]!, k[0]!]] as [string, string][]) if (a !== b) d.set(`${a}>${b}`, (d.get(`${a}>${b}`) ?? 0) + 1);
  }
  let bad = 0;
  for (const [k, n] of d) {
    const [a, b] = k.split('>');
    if (n !== 1 || d.get(`${b}>${a}`) !== 1) bad++;
  }
  return bad;
}
const cross = (a: number[], b: number[]) => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
const sub = (a: number[], b: number[]) => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
/** Signed volume of the welded meshes (divergence theorem). */
const volume = (meshes: (MeshData | undefined)[]): number => {
  let v = 0;
  for (const m of meshes) if (m) for (let i = 0; i < triCount(m); i++) {
    const [a, b, c] = tri(m, i) as [number[], number[], number[]];
    const x = cross(b, c);
    v += (a[0]! * x[0]! + a[1]! * x[1]! + a[2]! * x[2]!) / 6;
  }
  return v;
};
/** Sum over the up-facing triangles of projected area x mean height: the integral of the top surface height over the footprint. */
function topIntegral(m: MeshData): { volumeUnder: number; area: number } {
  let v = 0, a = 0;
  for (let i = 0; i < triCount(m); i++) {
    const [p, q, r] = tri(m, i) as [number[], number[], number[]];
    const n = cross(sub(q, p), sub(r, p));
    if (n[1]! <= 1e-9) continue;
    const proj = n[1]! / 2;
    v += proj * ((p[1]! + q[1]! + r[1]!) / 3);
    a += proj;
  }
  return { volumeUnder: v, area: a };
}
/** The largest pairwise overlap area of coplanar triangles (0 = none overlap). */
function coplanarOverlap(meshes: (MeshData | undefined)[]): number {
  type T3 = { pts: number[][]; n: number[]; d: number };
  const tris: T3[] = [];
  for (const m of meshes) if (m) for (let i = 0; i < triCount(m); i++) {
    const pts = tri(m, i) as number[][];
    const n = cross(sub(pts[1]!, pts[0]!), sub(pts[2]!, pts[0]!));
    const l = Math.hypot(n[0]!, n[1]!, n[2]!);
    if (l < 1e-12) continue;
    const u = n.map((x) => x / l);
    tris.push({ pts, n: u, d: u[0]! * pts[0]![0]! + u[1]! * pts[0]![1]! + u[2]! * pts[0]![2]! });
  }
  const clip = (subject: number[][], clipper: number[][], drop: number): number[][] => {
    let out = subject;
    const proj = (p: number[]) => [p[(drop + 1) % 3]!, p[(drop + 2) % 3]!];
    const c = clipper.map(proj);
    const orient = (c[1]![0]! - c[0]![0]!) * (c[2]![1]! - c[0]![1]!) - (c[1]![1]! - c[0]![1]!) * (c[2]![0]! - c[0]![0]!) > 0 ? 1 : -1;
    for (let i = 0; i < 3 && out.length > 0; i++) {
      const a = c[i]!, b = c[(i + 1) % 3]!;
      const side = (p: number[]) => orient * ((b[0]! - a[0]!) * (p[1]! - a[1]!) - (b[1]! - a[1]!) * (p[0]! - a[0]!));
      const next: number[][] = [];
      out.forEach((p, k) => {
        const q = out[(k + 1) % out.length]!;
        const sp = side(p), sq = side(q);
        if (sp >= 0) next.push(p);
        if ((sp > 0 && sq < 0) || (sp < 0 && sq > 0)) {
          const s = sp / (sp - sq);
          next.push([p[0]! + s * (q[0]! - p[0]!), p[1]! + s * (q[1]! - p[1]!)]);
        }
      });
      out = next;
    }
    return out;
  };
  let worst = 0;
  for (let i = 0; i < tris.length; i++) for (let j = i + 1; j < tris.length; j++) {
    const a = tris[i]!, b = tris[j]!;
    const dot = a.n[0]! * b.n[0]! + a.n[1]! * b.n[1]! + a.n[2]! * b.n[2]!;
    if (dot < 1 - 1e-6 || Math.abs(a.d - b.d) > 1e-4) continue; // the same orientation and plane only (a back-to-back pair is a slab, not an overlap)
    const drop = a.n.map(Math.abs).indexOf(Math.max(...a.n.map(Math.abs)));
    const proj = (p: number[]) => [p[(drop + 1) % 3]!, p[(drop + 2) % 3]!];
    const poly = clip(a.pts.map(proj), b.pts, drop);
    let area = 0;
    poly.forEach((p, k) => {
      const q = poly[(k + 1) % poly.length]!;
      area += p[0]! * q[1]! - q[0]! * p[1]!;
    });
    worst = Math.max(worst, Math.abs(area) / 2);
  }
  return worst;
}

const segEq = (a: Vec2, b: Vec2, c: Vec2, d: Vec2, tol = 1e-3) => (Math.hypot(a[0] - c[0], a[1] - c[1]) < tol && Math.hypot(b[0] - d[0], b[1] - d[1]) < tol) || (Math.hypot(a[0] - d[0], a[1] - d[1]) < tol && Math.hypot(b[0] - c[0], b[1] - c[1]) < tol);

/** Valleys expected per shape (gable), from the plane equations with the 0.5 m overhang. */
const VALLEYS: Record<string, [Vec2, Vec2][]> = {
  L: [[[2.5, 1.5], [4.8, 3.8]], [[2.5, 1.5], [4.8, -0.8]]],
  T: [[[3.2, 3.8], [5, 2]], [[5, 2], [6.8, 3.8]]],
  U: [[[1.5, 1.5], [3.8, 3.8]], [[1.5, 1.5], [-0.8, 3.8]], [[8.5, 1.5], [6.2, 3.8]], [[8.5, 1.5], [10.8, 3.8]]],
  Z: [[[3.7, 3], [8.3, 3]]],
};

for (const shape of SHAPES) {
  describe(`winged gable on a ${shape.name} plan`, () => {
    let env: Envelope, eave: number, r: RoofResult, slots: ReturnType<typeof meshesOf>;
    beforeEach(() => {
      if (r) return; // built once; a build that fails is retried (and fails) in every test
      const e = oneLevel(shape.poly);
      const rr = winged(e);
      env = e;
      eave = e.levels[0]!.capTopY;
      slots = meshesOf(e, rr);
      r = rr;
    });

    it('is built (not refused): kind GABLE, wing count, no fallback, no refusal reason', () => {
      expect(r.requested).toBe('GABLE');
      expect(r.type).toBe('GABLE');
      expect(r.fallback).toBe(false);
      expect(r.wingRefusal ?? null).toBeNull();
      expect(r.notes.map((n) => n.code)).not.toContain('ROOF_SHAPE_UNSUPPORTED');
      expect(r.wings).toHaveLength(shape.wings.length);
      expect(r.parapet).toBeNull();
    });

    it('ridge heights: half the span x tan 30 degrees above the SAME eave, per wing; the main wing is the largest', () => {
      const got = r.wings!.map((w) => +((w.ridgeY - eave) / TAN).toFixed(6)).sort((a, b) => a - b);
      expect(got).toEqual([...shape.halves].sort((a, b) => a - b).map((h) => +h.toFixed(6)));
      for (const w of r.wings!) expect(w.ridgeY - eave).toBeCloseTo(w.halfSpan * TAN, 6);
      expect(r.ridgeY! - eave).toBeCloseTo(Math.max(...shape.halves) * TAN, 6);
      const area = (w: NonNullable<RoofResult['wings']>[number]) => w.length * w.width;
      const main = r.wings!.filter((w) => w.main);
      expect(main).toHaveLength(1);
      expect(area(main[0]!)).toBeCloseTo(Math.max(...r.wings!.map(area)), 6);
      expect(r.eaveY).toBeCloseTo(eave, 9);
      // `ridgeLine` is the ridge of the highest wing, the one `ridgeY` is the height of
      const highest = r.wings!.reduce((b, w) => (w.ridgeY > b.ridgeY + 1e-9 ? w : b), r.wings![0]!);
      expect(highest.ridgeY).toBeCloseTo(r.ridgeY!, 9);
      expect(segEq(r.ridgeLine![0], r.ridgeLine![1], highest.ridge[0], highest.ridge[1], 1e-6)).toBe(true);
    });

    it('the heights equal the independent upper-envelope oracle over the whole footprint (grid of 0.0371 m offset samples)', () => {
      let n = 0;
      let worst = 0;
      for (let x = -1.2 + 0.0113; x < 13; x += 0.0371) for (let z = -1.2 + 0.0173; z < 7.6; z += 0.0371) {
        const want = oracle(shape, false, eave, [x, z]);
        const got = heightAt(r, [x, z]);
        if (want === null) {
          expect(got, `outside at ${x.toFixed(3)},${z.toFixed(3)}`).toBeNull();
          continue;
        }
        expect(got, `at ${x.toFixed(3)},${z.toFixed(3)}`).not.toBeNull();
        worst = Math.max(worst, Math.abs(got! - want));
        n++;
      }
      expect(n).toBeGreaterThan(2000);
      expect(worst).toBeLessThan(1e-6);
    });

    it('ONE closed solid: weld positions, every directed edge used once per direction (roof + soffit)', () => {
      expect(slots.roof).toBeDefined();
      expect(slots.soffit).toBeDefined();
      expect(edgeUsesBad([slots.roof, slots.soffit])).toBe(0);
    });

    it('no two coplanar triangles of the same orientation overlap', () => {
      expect(coplanarOverlap([slots.roof, slots.soffit])).toBeLessThan(1e-9);
    });

    it('the volume is the slab thickness times the footprint, and the integral of the top height matches the oracle within 1 %', () => {
      const solid = volume([slots.roof, slots.soffit]);
      let sampled = 0, area = 0, integral = 0;
      const h = 0.02;
      for (let x = -1.2 + h / 2; x < 13; x += h) for (let z = -1.2 + h / 2; z < 7.6; z += h) {
        const o = oracle(shape, false, eave, [x, z]);
        if (o === null) continue;
        area += h * h;
        integral += h * h * o;
        sampled += h * h * 0.15;
      }
      expect(solid).toBeGreaterThan(0);
      expect(Math.abs(solid - sampled) / sampled).toBeLessThan(0.01);
      const top = topIntegral(slots.roof!);
      expect(Math.abs(top.area - area) / area).toBeLessThan(0.01);
      expect(Math.abs(top.volumeUnder - integral) / integral).toBeLessThan(0.01);
    });

    it('the valley lines are where the plane equations put them (endpoints within 1 mm), and every valley is a crease of equal heights', () => {
      const valleys = r.creases!.filter((c) => c.kind === 'VALLEY');
      for (const [a, b] of VALLEYS[shape.name]!) {
        expect(valleys.some((c) => segEq(c.a, c.b, a, b)), `valley ${JSON.stringify([a, b])} in ${JSON.stringify(valleys.map((c) => [c.a, c.b]))}`).toBe(true);
      }
      expect(valleys).toHaveLength(VALLEYS[shape.name]!.length);
      for (const c of valleys) {
        const mid: Vec2 = [(c.a[0] + c.b[0]) / 2, (c.a[1] + c.b[1]) / 2];
        const want = oracle(shape, false, eave, mid)!;
        expect(want).toBeGreaterThan(eave - O * TAN - 1e-9);
      }
    });

    it('the eave is constant: the roof meets every wall top at or above the eave, and the drip edge is at the eave minus overhang x tan', () => {
      const patch = env.levels[0]!.capRegion[0]![0]!;
      let low = Infinity;
      patch.forEach((a, i) => {
        const b = patch[(i + 1) % patch.length]!;
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const nx = (b[1] - a[1]) / l, nz = -(b[0] - a[0]) / l; // outward
        for (let s = 0.05; s < l; s += 0.1) {
          const p: Vec2 = [a[0] + ((b[0] - a[0]) / l) * s - nx * 1e-4, a[1] + ((b[1] - a[1]) / l) * s - nz * 1e-4];
          const h = heightAt(r, p)!;
          expect(h).toBeGreaterThanOrEqual(eave - 1e-6);
          low = Math.min(low, h);
        }
      });
      expect(low).toBeCloseTo(eave, 3); // sampled 0.1 mm inside the wall: the slope adds 0.06 mm
      let drip = Infinity;
      for (const c of r.cells) for (const p of c.ring) drip = Math.min(drip, c.plane[0] * p[0] + c.plane[1] * p[1] + c.plane[2]);
      expect(drip).toBeCloseTo(eave - O * TAN, 6);
    });

    it('the roof is never below the wall top over the footprint', () => {
      const patch = env.levels[0]!.capRegion;
      for (let x = -0.29; x < 12.3; x += 0.113) for (let z = -0.29; z < 6.3; z += 0.113) {
        if (!inMulti([x, z], patch)) continue;
        expect(heightAt(r, [x, z])!).toBeGreaterThanOrEqual(eave - 1e-9);
      }
    });

    it('a rigid motion of the whole home (16 angles) leaves wings, ridge heights, valleys, faces and triangle counts unchanged', () => {
      const stats = (h: DollhouseInput) => {
        const e = buildEnvelope(h, t);
        const rr = winged(e);
        const s = meshesOf(e, rr);
        return {
          type: rr.type,
          wings: rr.wings!.length,
          ridges: rr.wings!.map((w) => +(w.ridgeY - rr.eaveY).toFixed(4)).sort(),
          valleys: rr.creases!.filter((c) => c.kind === 'VALLEY').map((c) => +Math.hypot(c.b[0] - c.a[0], c.b[1] - c.a[1]).toFixed(3)).sort(),
          faces: rr.cells.length,
          tris: [triCount(s.roof!), triCount(s.soffit!)],
          area: +rr.cells.reduce((a, c) => a + Math.abs(c.ring.reduce((q, p, i) => q + p[0] * c.ring[(i + 1) % c.ring.length]![1] - c.ring[(i + 1) % c.ring.length]![0] * p[1], 0)) / 2, 0).toFixed(3),
          closed: edgeUsesBad([s.roof, s.soffit]),
        };
      };
      const base = home([room({ id: 'a', x: 0, z: 0, w: 10, d: 6, polygon: shape.poly })], 1);
      const ref = stats(base);
      expect(ref.closed).toBe(0);
      for (let k = 0; k < 16; k++) {
        const m = stats(movedHome(base, (k * Math.PI) / 8, 2.5, -6));
        expect(m, `angle ${k}`).toEqual(ref);
      }
    });

    it('is deterministic and pure on a deep-frozen envelope', () => {
      const frozen = deepFreeze(oneLevel(shape.poly));
      const a = buildRoofs(frozen, settings());
      expect(a[0]!.type).toBe('GABLE');
      expect(buildRoofs(frozen, settings())).toEqual(a);
      expect(JSON.stringify(envelopeMeshes(frozen, [], a, null, 'HIGH'))).toBe(JSON.stringify(envelopeMeshes(frozen, [], a, null, 'HIGH')));
    });
  });
}

describe('winged gable: the gable ends and the steps', () => {
  it('T: the stem\'s gable end at its north wall and the bar\'s two gable ends rise from the eave to the roof surface and no higher', () => {
    const shape = SHAPES[1]!;
    const env = oneLevel(T);
    const eave = env.levels[0]!.capTopY;
    const r = winged(env);
    const skin = meshesOf(env, r).skin!;
    let top = -Infinity;
    const heights = new Set<number>();
    for (let i = 0; i < skin.positions.length; i += 3) {
      const y = skin.positions[i + 1]!;
      if (y <= eave + 1e-3) continue; // the facade below the eave
      const want = oracle(shape, false, eave, [skin.positions[i]!, skin.positions[i + 2]!]);
      // a wall vertex above the eave lies ON the roof surface at the plan position of the wall
      expect(want, 'a wall above the eave stands under the roof').not.toBeNull();
      expect(y).toBeLessThanOrEqual(want! + 1e-4);
      expect(y).toBeGreaterThanOrEqual(eave - 1e-4);
      top = Math.max(top, y);
      heights.add(+(y - eave).toFixed(3));
    }
    expect(top - eave).toBeCloseTo(1.8 * TAN, 3); // the bar's gable ends
    expect([...heights].some((h) => Math.abs(h - 1.3 * TAN) < 2e-3)).toBe(true); // the stem's gable end
  });

  it('Z (stepped): the gable end of one wing stands over the slope of the other as a vertical step, the solid stays closed', () => {
    const env = oneLevel(Z);
    const r = winged(env);
    const eave = r.eaveY;
    // the gable end of B at x = 3.7: above the slope of A for z in (3, 4.3), none for z < 3
    const stepAt = (x: number, z: number) => [heightAt(r, [x - 1e-4, z]), heightAt(r, [x + 1e-4, z])] as const;
    const [lo, hi] = stepAt(3.7, 3.6);
    expect(hi!).toBeGreaterThan(lo! + 0.3);
    expect(hi!).toBeCloseTo(eave + TAN * (2.3 - 0.4), 6);
    const [a, b] = stepAt(3.7, 2.5);
    expect(Math.abs(b! - a!)).toBeLessThan(1e-6);
    expect(edgeUsesBad([meshesOf(env, r).roof, meshesOf(env, r).soffit])).toBe(0);
  });
});

describe('settings sweep: pitch, overhang and ridge axis keep the roof a closed solid that equals the oracle', () => {
  for (const shape of SHAPES) {
    for (const hip of [false, true]) {
      for (const [pitch, overhang] of [[15, 0], [45, 1], [30, 0.2]] as const) {
        it(`${shape.name} ${hip ? 'hip' : 'gable'} at ${pitch} degrees with ${overhang} m overhang`, () => {
          const env = oneLevel(shape.poly);
          const eave = env.levels[0]!.capTopY;
          const r = winged(env, { type: hip ? 'HIP' : 'GABLE', pitchDeg: pitch, overhang });
          const tan = Math.tan((pitch * Math.PI) / 180);
          let worst = 0;
          for (let x = -1.4 + 0.0113; x < 13.4; x += 0.0731) for (let z = -1.4 + 0.0173; z < 7.8; z += 0.0731) {
            const want = oracle(shape, hip, eave, [x, z], tan, overhang);
            const got = heightAt(r, [x, z]);
            if (want === null) expect(got).toBeNull();
            else worst = Math.max(worst, Math.abs(got! - want));
          }
          expect(worst).toBeLessThan(1e-6);
          const s = meshesOf(env, r);
          expect(edgeUsesBad([s.roof, s.soffit])).toBe(0);
          expect(coplanarOverlap([s.roof, s.soffit])).toBeLessThan(1e-9);
        });
      }
    }
    it(`${shape.name} gable with the ridge on the SHORT axis is built and closed`, () => {
      const env = oneLevel(shape.poly);
      const r = winged(env, { ridge: 'SHORT' });
      const s = meshesOf(env, r);
      expect(edgeUsesBad([s.roof, s.soffit])).toBe(0);
      expect(r.wings!.every((w) => w.halfSpan >= Math.min(w.length, w.width) / 2 - 1e-9)).toBe(true);
      expect(Math.max(...r.wings!.map((w) => w.halfSpan))).toBeGreaterThan(2.5);
    });
  }
});

describe('fuzz: random rectilinear plans (unions of rectangles, any rotation, pitch, overhang, ridge axis, gable and hip)', () => {
  const lcg = (seed: number) => {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let x = a;
      x = Math.imul(x ^ (x >>> 15), x | 1);
      x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
  };
  it('every plan is either refused with a named limit or becomes one closed solid whose faces tile the footprint and sit above the drip line; nothing throws', () => {
    let built = 0, refused = 0, singles = 0;
    for (const seed of [11, 22]) {
      const r = lcg(seed);
      for (let n = 0; n < 90; n++) {
        const rects = Array.from({ length: 2 + Math.floor(r() * 4) }, () => {
          const x = Math.round(r() * 8), z = Math.round(r() * 8), w = 2 + Math.round(r() * 7), d = 2 + Math.round(r() * 7);
          return [[[x, z], [x + w, z], [x + w, z + d], [x, z + d]] as Vec2[]];
        });
        const union = unionMulti(rects.map((p) => [p]));
        if (union.length !== 1 || union[0]!.length !== 1) continue;
        const ring = normalisePoly(union[0]!)[0];
        if (!ring || ring.length < 4) continue;
        const hip = r() < 0.4, pitch = 12 + r() * 35, overhang = r() < 0.3 ? 0 : r(), ridge = r() < 0.3 ? 'SHORT' : 'LONG';
        const moved = movedHome(home([room({ id: 'a', x: 0, z: 0, w: 10, d: 6, polygon: ring })], 1), r() * Math.PI * 2, r() * 5, r() * 5);
        const env = buildEnvelope(moved, t);
        const roofs = buildRoofs(env, { v: 1, roof: { type: hip ? 'HIP' : 'GABLE', scope: 'TOP', pitchDeg: pitch, overhang, ridge } });
        const top = roofs[roofs.length - 1]!;
        if (top.fallback) {
          expect(top.wingRefusal, JSON.stringify(ring)).not.toBeNull();
          refused++;
          continue;
        }
        // Review 2: a single roof (a gable or hip over a rectangle-like plan) is part of the fuzz too: the same closed solid, the same tiling.
        if (!top.wings) singles++;
        built++;
        const s = envelopeMeshes(env, [], roofs, null, 'HIGH').levels[0]!.slots;
        expect(edgeUsesBad([s.roof, s.soffit]), JSON.stringify({ ring, hip, pitch, overhang, ridge })).toBe(0);
        const drip = top.eaveY - top.overhang * Math.tan((top.pitchDeg * Math.PI) / 180);
        const area = (c: RoofResult['cells'][number]) => Math.abs(c.ring.reduce((a, p, i) => a + p[0] * c.ring[(i + 1) % c.ring.length]![1] - c.ring[(i + 1) % c.ring.length]![0] * p[1], 0)) / 2;
        const grownArea = multiArea(top.grown); // an overhang wider than half a narrow notch closes it and leaves an open pocket: a hole of the footprint, not a gap in a face
        expect(top.cells.reduce((a, c) => a + area(c), 0)).toBeCloseTo(grownArea, 3);
        for (const c of top.cells) for (const p of c.ring) expect(c.plane[0] * p[0] + c.plane[1] * p[1] + c.plane[2]).toBeGreaterThanOrEqual(drip - 1e-4);
      }
    }
    expect(built).toBeGreaterThan(100);
    expect(built + refused).toBeGreaterThan(100);
    expect(singles).toBeGreaterThan(0);
  });

  it('review 2: single roofs over rectangles and squares (hip and gable, any rotation, pitch, overhang, ridge axis) are one closed solid that tiles the footprint', () => {
    const r = lcg(33);
    let hips = 0, squares = 0;
    for (let n = 0; n < 160; n++) {
      const w = 3 + Math.round(r() * 8) / 2, square = r() < 0.4, d = square ? w : 3 + Math.round(r() * 8) / 2;
      const ring: Vec2[] = [[2, 3], [2 + w, 3], [2 + w, 3 + d], [2, 3 + d]];
      const hip = r() < 0.6, pitch = 12 + r() * 35, overhang = r() < 0.3 ? 0 : r(), ridge = r() < 0.3 ? 'SHORT' : 'LONG';
      const moved = movedHome(home([room({ id: 'a', x: 0, z: 0, w: 10, d: 6, polygon: ring })], 1), r() * Math.PI * 2, r() * 5, r() * 5);
      const env = buildEnvelope(moved, t);
      const roofs = buildRoofs(env, { v: 1, roof: { type: hip ? 'HIP' : 'GABLE', scope: 'TOP', pitchDeg: pitch, overhang, ridge } });
      const top = roofs[roofs.length - 1]!;
      expect(top.fallback, JSON.stringify({ ring, hip })).toBeFalsy();
      expect(top.wings).toBeFalsy();
      if (hip) hips++;
      if (square) squares++;
      const s = envelopeMeshes(env, [], roofs, null, 'HIGH').levels[0]!.slots;
      expect(edgeUsesBad([s.roof, s.soffit]), JSON.stringify({ ring, hip, pitch, overhang, ridge, n })).toBe(0);
      const area = (c: RoofResult['cells'][number]) => Math.abs(c.ring.reduce((a, p, i) => a + p[0] * c.ring[(i + 1) % c.ring.length]![1] - c.ring[(i + 1) % c.ring.length]![0] * p[1], 0)) / 2;
      expect(top.cells.reduce((a, c) => a + area(c), 0)).toBeCloseTo(multiArea(top.grown), 3);
    }
    expect(hips).toBeGreaterThan(50);
    expect(squares).toBeGreaterThan(30);
  });

  it('review 2: a single gable over a rectangle with one notched corner (fills 88 % or more) is one closed solid at any rotation', () => {
    const r = lcg(44);
    let singles = 0;
    for (let n = 0; n < 120; n++) {
      const w = 7 + Math.round(r() * 8) / 2, d = 5 + Math.round(r() * 6) / 2, nw = 1 + Math.round(r() * 3) / 2, nd = 1 + Math.round(r() * 3) / 2;
      const ring: Vec2[] = [[0, 0], [w, 0], [w, d - nd], [w - nw, d - nd], [w - nw, d], [0, d]];
      const pitch = 15 + r() * 30, overhang = r() < 0.3 ? 0 : r();
      const moved = movedHome(home([room({ id: 'a', x: 0, z: 0, w: 10, d: 6, polygon: ring })], 1), r() * Math.PI * 2, r() * 40, r() * 40);
      const env = buildEnvelope(moved, t);
      const roofs = buildRoofs(env, { v: 1, roof: { type: 'GABLE', scope: 'TOP', pitchDeg: pitch, overhang, ridge: 'LONG' } });
      const top = roofs[roofs.length - 1]!;
      if (top.fallback) continue;
      if (!top.wings) singles++;
      const s = envelopeMeshes(env, [], roofs, null, 'HIGH').levels[0]!.slots;
      expect(edgeUsesBad([s.roof, s.soffit]), JSON.stringify({ ring, pitch, overhang, n })).toBe(0);
    }
    expect(singles).toBeGreaterThan(20);
  });
});

describe('winged hip', () => {
  for (const shape of SHAPES) {
    describe(`on a ${shape.name} plan`, () => {
      let env: Envelope, eave: number, r: RoofResult, slots: ReturnType<typeof meshesOf>;
      beforeEach(() => {
        if (r) return;
        const e = oneLevel(shape.poly);
        const rr = winged(e, { type: 'HIP' });
        env = e;
        eave = e.levels[0]!.capTopY;
        slots = meshesOf(e, rr);
        r = rr;
      });

      it('is built: kind HIP, the wings, ridge heights, no fallback', () => {
        expect(r.type).toBe('HIP');
        expect(r.fallback).toBe(false);
        expect(r.wings).toHaveLength(shape.wings.length);
        expect(r.wings!.map((w) => +((w.ridgeY - eave) / TAN).toFixed(6)).sort()).toEqual(shape.halves.map((h) => +h.toFixed(6)).sort());
        expect(r.notes.map((n) => n.code)).not.toContain('ROOF_NOT_CONVEX');
      });

      it('heights equal the oracle (hips continuous, no step), one closed solid, no coplanar overlap, the roof never below the wall top', () => {
        let worst = 0;
        for (let x = -1.2 + 0.0113; x < 13; x += 0.0371) for (let z = -1.2 + 0.0173; z < 7.6; z += 0.0371) {
          const want = oracle(shape, true, eave, [x, z]);
          const got = heightAt(r, [x, z]);
          if (want === null) {
            expect(got).toBeNull();
            continue;
          }
          worst = Math.max(worst, Math.abs(got! - want));
        }
        expect(worst).toBeLessThan(1e-6);
        expect(edgeUsesBad([slots.roof, slots.soffit])).toBe(0);
        expect(coplanarOverlap([slots.roof, slots.soffit])).toBeLessThan(1e-9);
        for (const c of r.cells) for (const p of c.ring) expect(c.plane[0] * p[0] + c.plane[1] * p[1] + c.plane[2]).toBeGreaterThanOrEqual(eave - O * TAN - 1e-6);
        // the hip meets the eave on every side: no wall rises above it
        expect(meshesOf(env, r).skin!.positions.every((_, i) => i % 3 !== 1 || meshesOf(env, r).skin!.positions[i]! <= eave + 1e-3)).toBe(true);
      });
    });
  }
});

describe('what stays refused (flat fallback with the existing note and the reason)', () => {
  const flat = (env: Envelope, type: 'GABLE' | 'HIP') => roofOf(env, { type });
  it('a plan that is not rectilinear (a diagonal wall)', () => {
    const diag = oneLevel([[0, 0], [10, 0], [10, 3], [4, 3], [4, 6], [2, 7], [0, 6]]);
    const g = flat(diag, 'GABLE');
    expect(g.type).toBe('FLAT');
    expect(g.fallback).toBe(true);
    expect(g.notes.map((n) => n.code)).toContain('ROOF_SHAPE_UNSUPPORTED');
    expect(g.wingRefusal).toBe('NOT_RECTILINEAR');
    const h = flat(diag, 'HIP');
    expect(h.type).toBe('FLAT');
    expect(h.notes.map((n) => n.code)).toContain('ROOF_NOT_CONVEX');
    expect(h.wingRefusal).toBe('NOT_RECTILINEAR');
  });

  it('a patch with a hole (a courtyard)', () => {
    const ring = [room({ id: 'n', x: 0, z: 0, w: 9, d: 3 }), room({ id: 's', x: 0, z: 6, w: 9, d: 3 }), room({ id: 'w', x: 0, z: 3, w: 3, d: 3 }), room({ id: 'e', x: 6, z: 3, w: 3, d: 3 })];
    const env = buildEnvelope(home(ring, 1), t);
    expect(env.levels[0]!.capRegion[0]!.length).toBeGreaterThan(1);
    const g = roofOf(env);
    expect(g.type).toBe('FLAT');
    expect(g.notes.map((n) => n.code)).toContain('ROOF_SHAPE_UNSUPPORTED');
    expect(g.wingRefusal).toBe('HOLES');
  });

  it('more wings than the cap (an eight-step staircase needs eight)', () => {
    const stairs: Vec2[] = [[0, 0], [24, 0], [24, 3], [21, 3], [21, 6], [18, 6], [18, 9], [15, 9], [15, 12], [12, 12], [12, 15], [9, 15], [9, 18], [6, 18], [6, 21], [3, 21], [3, 24], [0, 24]];
    const g = roofOf(oneLevel(stairs));
    expect(g.type).toBe('FLAT');
    expect(g.wingRefusal).toBe('TOO_MANY_WINGS');
    expect(g.notes.map((n) => n.code)).toContain('ROOF_SHAPE_UNSUPPORTED');
  });

  it('a wing narrower than the minimum (a 1.2 m wide arm)', () => {
    const g = roofOf(oneLevel([[0, 0], [10, 0], [10, 3], [0.6, 3], [0.6, 6], [0, 6]]));
    expect(g.type).toBe('FLAT');
    expect(g.wingRefusal).toBe('WING_TOO_NARROW');
    expect(g.notes.map((n) => n.code)).toContain('ROOF_SHAPE_UNSUPPORTED');
  });

  it('a rectangle and a near-rectangle are not wings: they keep the single gable / hip they always had', () => {
    const rect = roofOf(oneLevel([[0, 0], [10, 0], [10, 6], [0, 6]]));
    expect(rect.type).toBe('GABLE');
    expect(rect.wings ?? null).toBeNull();
    expect(rect.wingRefusal ?? null).toBeNull();
    const notch = roofOf(oneLevel([[0, 0], [10, 0], [10, 6], [1, 6], [1, 5], [0, 5]]));
    expect(notch.type).toBe('GABLE');
    expect(notch.wings ?? null).toBeNull();
  });
});

describe('the Evim upper level (the owner\'s own home) gets a winged gable', () => {
  const EVIM = evim as unknown as DollhouseInput;
  const env = buildEnvelope(EVIM, t);
  const upper = env.levels[1]!;
  const roofs = buildRoofs(env, null);
  const r = roofs.find((x) => x.levelId === upper.levelId && x.requested === 'GABLE')!;

  it('is no longer refused: kind GABLE with three wings, a main ridge about 1.8 m above the eave', () => {
    expect(r.type).toBe('GABLE');
    expect(r.fallback).toBe(false);
    expect(r.notes.map((n) => n.code)).not.toContain('ROOF_SHAPE_UNSUPPORTED');
    expect(r.wings).toHaveLength(3);
    expect(r.ridgeY! - r.eaveY).toBeGreaterThan(1.7);
    expect(r.ridgeY! - r.eaveY).toBeLessThan(1.9);
    expect(r.wings!.every((w) => Math.min(w.length, w.width) >= 1.5)).toBe(true);
  });

  it('every upper room\'s footprint is under the roof (corners and centre), and the roof is at or above the eave over the patch within the scan\'s skew', () => {
    expect(r.type).toBe('GABLE');
    for (const rm of upper.rooms) {
      const cx = rm.poly.reduce((s, p) => s + p[0], 0) / rm.poly.length, cz = rm.poly.reduce((s, p) => s + p[1], 0) / rm.poly.length;
      for (const p of [...rm.poly, [cx, cz] as Vec2]) {
        const h = heightAt(r, p);
        expect(h, `${rm.spaceId} ${p}`).not.toBeNull();
        expect(h!).toBeGreaterThanOrEqual(r.eaveY - 0.07);
      }
    }
    // the plan is skewed 1-2 degrees off the grid: the eave is constant to a few cm only
    const patch = upper.capRegion[0]![0]!;
    for (const p of patch) expect(heightAt(r, p)!).toBeGreaterThanOrEqual(r.eaveY - 0.07);
  });

  it('is one closed solid within the budget, and the rest of the home is unchanged (the ground-level terrace stays flat)', () => {
    const slots = envelopeMeshes(env, balconies(EVIM, env), roofs, null, 'HIGH').levels[1]!.slots;
    expect(r.type).toBe('GABLE');
    // the soffit slot also holds the underside of the level's overhang over the storey below (open, at the slab): the roof solid is what lies above the eave line - 1 m
    const above = (m: MeshData | undefined, y: number): MeshData | undefined => {
      if (!m) return m;
      const idx: number[] = [];
      for (let i = 0; i < m.indices.length; i += 3) if ([0, 1, 2].every((k) => m.positions[m.indices[i + k]! * 3 + 1]! > y)) idx.push(m.indices[i]!, m.indices[i + 1]!, m.indices[i + 2]!);
      return { ...m, indices: new Uint32Array(idx) };
    };
    expect(edgeUsesBad([slots.roof, above(slots.soffit, r.eaveY - 1)])).toBe(0);
    expect(coplanarOverlap([slots.roof, above(slots.soffit, r.eaveY - 1)])).toBeLessThan(1e-9);
    const lower = roofs.find((x) => x.levelId === env.levels[0]!.levelId)!;
    expect(lower.type).toBe('FLAT');
    expect(lower.wings ?? null).toBeNull();
  });
});

describe('rectangles are byte-identical to before', () => {
  const NOTCH: Vec2[] = [[0, 0], [10, 0], [10, 6], [1, 6], [1, 5], [0, 5]];
  const HASHES: Record<string, string> = {
    'rect FLAT HIGH': '153a110fb2bd4425', 'rect FLAT LOW': '3f457675c6c8273a', 'rect GABLE HIGH': 'a6fc62365c96ab9b', 'rect GABLE LOW': 'ecd9c3a9b8b29127',
    'rect HIP HIGH': 'fa85ad037c04558c', 'rect HIP LOW': '41a5c484214c3be6', 'rect SHED HIGH': '3025601e5820f380', 'rect SHED LOW': 'eab3c262fd2f01b6',
    'notch FLAT HIGH': '116a6aa0192681d4', 'notch FLAT LOW': '04d05e82a6feb81a', 'notch GABLE HIGH': 'd0d404e16e35543b', 'notch GABLE LOW': 'ee36ce2ae35a17f8',
    'notch HIP HIGH': '1122f04d135b49a2', 'notch HIP LOW': '27f06919b83483e4', 'notch SHED HIGH': '0f9bdb18be235a5a', 'notch SHED LOW': 'b4db3ea83a6428f2',
    'setback FLAT HIGH': '25e1254e83d60674', 'setback FLAT LOW': '891d83d90d72c198', 'setback GABLE HIGH': '398d0de05dde53a6', 'setback GABLE LOW': '854b136529c70c3c',
    'setback HIP HIGH': 'eda060634f498462', 'setback HIP LOW': 'a269b24a936fce96', 'setback SHED HIGH': 'be88853a887c4b3f', 'setback SHED LOW': 'd6a3acaf930ccce8',
  };
  const homes: Record<string, DollhouseInput> = { rect: home([room({ id: 'a', x: 0, z: 0, w: 10, d: 6 })], 1), notch: home([room({ id: 'a', x: 0, z: 0, w: 10, d: 6, polygon: NOTCH })], 1), setback: setbackHome() };
  it('the mesh buffers of a rectangle, a near-rectangle with a notch and a setback home are the same as before S1b (sha1 of positions and indices, all four types, both details)', () => {
    const got: Record<string, string> = {};
    for (const [name, h] of Object.entries(homes)) for (const type of ['FLAT', 'GABLE', 'HIP', 'SHED'] as const) for (const detail of ['HIGH', 'LOW'] as const) {
      const env = buildEnvelope(h, t);
      const m = envelopeMeshes(env, balconies(h, env), buildRoofs(env, { v: 1, roof: { type, scope: 'TOP' } }), null, detail);
      const hash = createHash('sha1');
      for (const l of m.levels) for (const k of Object.keys(l.slots).sort()) {
        const s = l.slots[k as keyof typeof l.slots]!;
        hash.update(l.levelId + k);
        hash.update(Buffer.from(s.positions.buffer));
        hash.update(Buffer.from(s.indices.buffer));
      }
      got[`${name} ${type} ${detail}`] = hash.digest('hex').slice(0, 16);
    }
    expect(got).toEqual(HASHES);
  });
});
