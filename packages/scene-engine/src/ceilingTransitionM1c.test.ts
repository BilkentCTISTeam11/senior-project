import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { type CeilingArea, type CeilingFrame, type Vec2 } from '@keyif/scene-schema';
import { validateCeilingAreas, ceilingFrameTransitionGeometry, fullSplitGeometry } from './ceilingAreas';
import { extrudeRoom, type MeshData } from './extrude';

const H = 2.7;
const rect: Vec2[] = [[0, 0], [5, 0], [5, 4], [0, 4]];
const room = { floorPolygon: rect, ceilingHeight: H };
const L: Vec2[] = [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]];
const FULL = { kind: 'FULL' as const };
const chamfer = (run: number) => ({ kind: 'CHAMFER' as const, run });

/** Region z in [2, 4] of the 5x4 room: the step line z = 2, positive side = +z. */
const splitArea = (over: Partial<CeilingArea> = {}): CeilingArea =>
  ({
    id: 's', x: 0, z: 2, width: 5, depth: 2, elevation: 0.3,
    polygon: [[0, 2], [5, 2], [5, 4], [0, 4]],
    split: { a: [0, 2], b: [5, 2], side: 1 },
    transition: FULL,
    ...over,
  }) as CeilingArea;

const transitionIssues = (r: typeof room, areas: CeilingArea[], frame?: CeilingFrame) =>
  validateCeilingAreas({ ...r, ceilingAreas: areas, raisedAreas: [], ceilingFrame: frame }).filter(
    (i) => i.code === 'CEILING_TRANSITION_INVALID',
  );

const verts = (m: MeshData) =>
  Array.from({ length: m.positions.length / 3 }, (_, i) => [
    m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!,
  ] as [number, number, number]);
function planArea(m: MeshData): number {
  let s = 0;
  const p = verts(m);
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => p[m.indices[t + k]!]!) as [number[], number[], number[]];
    s += Math.abs((b[0]! - a[0]!) * (c[2]! - a[2]!) - (c[0]! - a[0]!) * (b[2]! - a[2]!)) / 2;
  }
  return s;
}
function planarity(m: MeshData): number {
  const p = verts(m);
  const [a, b, c] = [p[0]!, p[1]!, p[2]!];
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
  const len = Math.hypot(n[0]!, n[1]!, n[2]!);
  return Math.max(...p.map((q) => Math.abs((q[0] - a[0]) * n[0]! + (q[1] - a[1]) * n[1]! + (q[2] - a[2]) * n[2]!) / len));
}
const facesDown = (m: MeshData) => {
  const p = verts(m);
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => p[m.indices[t + k]!]!) as [number[], number[], number[]];
    if ((b[2]! - a[2]!) * (c[0]! - a[0]!) - (b[0]! - a[0]!) * (c[2]! - a[2]!) >= 0) return false;
  }
  return true;
};

describe('FULL on a split area (LV-5e m1c)', () => {
  it('one plane, linear along the line normal, no riser on the cut', () => {
    const a = splitArea();
    expect(transitionIssues(room, [a])).toEqual([]);
    const g = extrudeRoom({ ...room, ceilingAreas: [a] });
    expect(g.droppedCeilingTops).toHaveLength(1);
    expect(g.droppedCeilingRisers).toHaveLength(0);
    const top = g.droppedCeilingTops[0]!;
    for (const [, y, z] of verts(top)) expect(y).toBeCloseTo(H - 0.3 * ((z - 2) / 2), 6);
    expect(Math.min(...verts(top).map((v) => v[1]))).toBeCloseTo(H - 0.3, 6);
    expect(verts(top).filter((v) => v[2] === 2).every((v) => Math.abs(v[1] - H) < 1e-6)).toBe(true);
    expect(planarity(top)).toBeLessThan(1e-6);
    expect(planArea(top)).toBeCloseTo(10, 6);
    expect(facesDown(top)).toBe(true);
  });

  it('works for a diagonal split and the negative side', () => {
    const a = splitArea({
      x: 0, z: 0, width: 5, depth: 4,
      polygon: [[0, 0], [5, 4], [0, 4]],
      split: { a: [0, 0], b: [5, 4], side: 1 },
    });
    expect(transitionIssues(room, [a])).toEqual([]);
    const f = fullSplitGeometry(rect, a, H);
    expect(f.ok && f.dMax).toBeCloseTo((4 * 5) / Math.hypot(5, 4), 6);
    const g = extrudeRoom({ ...room, ceilingAreas: [a] });
    expect(g.droppedCeilingRisers).toHaveLength(0);
    expect(planarity(g.droppedCeilingTops[0]!)).toBeLessThan(1e-6);
    expect(Math.min(...verts(g.droppedCeilingTops[0]!).map((v) => v[1]))).toBeCloseTo(H - 0.3, 6);
  });

  it('an L-shaped room whose region has vertices behind the line is invalid', () => {
    const lRoom = { floorPolygon: L, ceilingHeight: H };
    const a = {
      id: 'l', x: 0, z: 0, width: 4, depth: 3, elevation: 0.3,
      polygon: [[0, 3], [0, 0], [4, 0], [4, 2], [2, 2]] as Vec2[],
      split: { a: [0, 3], b: [1, 2.5], side: -1 },
      transition: FULL,
    } as CeilingArea;
    // Guard: without the transition the area is a valid split.
    expect(validateCeilingAreas({ ...lRoom, ceilingAreas: [{ ...a, transition: undefined }], raisedAreas: [] })).toEqual([]);
    expect(transitionIssues(lRoom, [a])).toHaveLength(1);
    expect(fullSplitGeometry(L, a, H).ok).toBe(false);
    // Falls back to the legacy geometry.
    expect(() => extrudeRoom({ ...lRoom, ceilingAreas: [a] })).not.toThrow();
    expect(extrudeRoom({ ...lRoom, ceilingAreas: [a] }).droppedCeilingRisers.length).toBeGreaterThan(0);
  });

  it('dMax and angle limits', () => {
    // 0.08 m deep region.
    const thin = splitArea({ z: 3.92, depth: 0.08, polygon: [[0, 3.92], [5, 3.92], [5, 4], [0, 4]], split: { a: [0, 3.92], b: [5, 3.92], side: 1 } });
    expect(transitionIssues(room, [thin])).toHaveLength(1);
    // atan(0.05 / 2) = 1.43 deg < 2.
    expect(transitionIssues(room, [splitArea({ elevation: 0.05 })])).toHaveLength(1);
    // atan(0.07 / 2) = 2.00 deg is accepted (just over).
    expect(transitionIssues(room, [splitArea({ elevation: 0.075 })])).toEqual([]);
  });

  it('an invalid split reports only the split issue', () => {
    const bad = splitArea({ split: { a: [0, 2], b: [0, 2.01], side: 1 } });
    const all = validateCeilingAreas({ ...room, ceilingAreas: [bad], raisedAreas: [] });
    expect(all.some((i) => i.code === 'CEILING_SPLIT_INVALID')).toBe(true);
    expect(all.some((i) => i.code === 'CEILING_TRANSITION_INVALID')).toBe(false);
  });
});

describe('FULL uses the derived region (LV-5e m1c)', () => {
  it('a stale stored polygon renders the derived region', () => {
    const stale = splitArea({ polygon: [[0, 2], [5, 2], [5, 3.5], [0, 3.5]], depth: 1.5 });
    expect(transitionIssues(room, [stale])).toEqual([]);
    const g = extrudeRoom({ ...room, ceilingAreas: [stale] });
    const top = g.droppedCeilingTops[0]!;
    expect(planArea(top)).toBeCloseTo(10, 6);
    expect(Math.min(...verts(top).map((v) => v[1]))).toBeCloseTo(H - 0.3, 6);
    expect(g.droppedCeilingRisers).toHaveLength(0);
  });
});

describe('frame transitions (LV-5e m1c)', () => {
  const frame = (over: Partial<CeilingFrame> = {}): CeilingFrame =>
    ({ width: 0.6, elevation: 0.2, ...over }) as CeilingFrame;

  it('FULL: ring quads planar, h-e at the wall to h at the open centre, no inner riser', () => {
    const f = frame({ transition: FULL });
    expect(transitionIssues(room, [], f)).toEqual([]);
    const g = extrudeRoom({ ...room, ceilingFrame: f });
    expect(g.ceilingFrameTops).toHaveLength(4);
    g.ceilingFrameTops.forEach((m) => {
      expect(planarity(m)).toBeLessThan(1e-6);
      expect(facesDown(m)).toBe(true);
      const ys = verts(m).map((v) => v[1]).sort();
      expect(ys[0]).toBeCloseTo(H - 0.2, 6);
      expect(ys[3]).toBeCloseTo(H, 6);
    });
    // Ring area = room minus open centre.
    expect(g.ceilingFrameTops.reduce((s, m) => s + planArea(m), 0)).toBeCloseTo(20 - 3.8 * 2.8, 6);
    // Only the 4 lip risers remain.
    expect(g.ceilingFrameRisers).toHaveLength(4);
    const legacy = extrudeRoom({ ...room, ceilingFrame: frame() });
    expect(legacy.ceilingFrameRisers).toHaveLength(8);
  });

  it('CHAMFER: flat ring + inclined ring, open centre at h, bands planar, areas sum', () => {
    const f = frame({ transition: chamfer(0.4) });
    expect(transitionIssues(room, [], f)).toEqual([]);
    const g = extrudeRoom({ ...room, ceilingFrame: f });
    expect(g.ceilingFrameTops).toHaveLength(8);
    const flats = g.ceilingFrameTops.filter((_, i) => i % 2 === 0);
    const slopes = g.ceilingFrameTops.filter((_, i) => i % 2 === 1);
    flats.forEach((m) => verts(m).forEach((v) => expect(v[1]).toBeCloseTo(H - 0.2, 6)));
    slopes.forEach((m) => {
      expect(planarity(m)).toBeLessThan(1e-6);
      expect(facesDown(m)).toBe(true);
      const ys = verts(m).map((v) => v[1]).sort();
      expect(ys[0]).toBeCloseTo(H - 0.2, 6);
      expect(ys[3]).toBeCloseTo(H, 6);
    });
    expect(flats.reduce((s, m) => s + planArea(m), 0)).toBeCloseTo(20 - 4.6 * 3.6, 6);
    expect(slopes.reduce((s, m) => s + planArea(m), 0)).toBeCloseTo(4.6 * 3.6 - 3.8 * 2.8, 6);
    expect(g.ceilingFrameRisers).toHaveLength(4);
    const exact = ceilingFrameTransitionGeometry(rect, f);
    expect(exact.ok && exact.open).toEqual([[0.6, 0.6], [4.4, 0.6], [4.4, 3.4], [0.6, 3.4]]);
  });

  it('CHAMFER limits: run < width, run >= 2 cm, angle 5-85 deg', () => {
    expect(transitionIssues(room, [], frame({ transition: chamfer(0.6) }))).toHaveLength(1);
    expect(transitionIssues(room, [], frame({ transition: chamfer(0.7) }))).toHaveLength(1);
    expect(transitionIssues(room, [], frame({ transition: chamfer(0.01) }))).toHaveLength(1);
    expect(transitionIssues(room, [], frame({ width: 1.5, elevation: 0.05, transition: chamfer(1) }))).toHaveLength(1);
    expect(transitionIssues(room, [], frame({ elevation: 0.5, transition: chamfer(0.03) }))).toHaveLength(1);
  });

  it('frame FULL needs an angle of at least 2 degrees', () => {
    expect(transitionIssues(room, [], frame({ width: 1, elevation: 0.03, transition: FULL }))).toHaveLength(1);
    expect(transitionIssues(room, [], frame({ width: 1, elevation: 0.05, transition: FULL }))).toEqual([]);
  });

  it('a transition is skipped when an earlier frame issue exists', () => {
    const wide = frame({ width: 2.5, transition: FULL });
    const all = validateCeilingAreas({ ...room, ceilingAreas: [], raisedAreas: [], ceilingFrame: wide });
    expect(all.map((i) => i.code)).toEqual(['CEILING_FRAME_TOO_WIDE']);
  });

  const sharp: Vec2[] = [[0, 0], [6, 0], [6, 2.2], [5.5, 2.2]]; // ~20 deg corner with a short adjacent edge
  it('a corner sharper than ~60 deg is invalid with a transition; legacy output unchanged', () => {
    const sharpRoom = { floorPolygon: sharp, ceilingHeight: H };
    const legacyFrame = frame({ width: 0.4 });
    expect(validateCeilingAreas({ ...sharpRoom, ceilingAreas: [], raisedAreas: [], ceilingFrame: legacyFrame })).toEqual([]);
    expect(transitionIssues(sharpRoom, [], { ...legacyFrame, transition: FULL })).toHaveLength(1);
    expect(transitionIssues(sharpRoom, [], { ...legacyFrame, transition: chamfer(0.3) })).toHaveLength(1);
    // Extrude falls back to the legacy frame, byte-identical to the frame without a transition.
    const hash = (g: ReturnType<typeof extrudeRoom>) =>
      createHash('sha256').update(JSON.stringify([g.ceilingFrameTops, g.ceilingFrameRisers].map((a) => a.map((m) => [Array.from(m.positions), Array.from(m.indices)])))).digest('hex');
    expect(hash(extrudeRoom({ ...sharpRoom, ceilingFrame: { ...legacyFrame, transition: FULL } }))).toBe(
      hash(extrudeRoom({ ...sharpRoom, ceilingFrame: legacyFrame })),
    );
  });

  it('an area and a frame both with transitions: no throw, both valid', () => {
    const a = splitArea();
    const f = frame({ transition: chamfer(0.3) });
    expect(transitionIssues(room, [a], f)).toEqual([]);
    expect(() => extrudeRoom({ ...room, ceilingAreas: [a], ceilingFrame: f })).not.toThrow();
    const g = extrudeRoom({ ...room, ceilingAreas: [a], ceilingFrame: f });
    expect(g.droppedCeilingTops).toHaveLength(1);
    expect(g.ceilingFrameTops).toHaveLength(8);
  });
});
