import { describe, expect, it } from 'vitest';
import { pointMetrics } from './geometry-metrics';
import { invertRigid, type MeasuredBox, transformPoints, type Vec3 } from './gen-align';
import { carveHull, depthPoints, hullQa, type Intrinsics, measuredPoints, type PosedView } from './visual-hull';
import { loadBench } from './__fixtures__/bench-fixture';

const pose = (yaw: number, t: Vec3): number[] => {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, t[0], t[1], t[2], 1];
};
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const norm = (a: Vec3): Vec3 => { const n = Math.hypot(...a); return [a[0] / n, a[1] / n, a[2] / n]; };
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** ARKit camera at `eye` looking at `at`: -Z forward, +Y up (column-major). */
function lookAt(eye: Vec3, at: Vec3): number[] {
  const back = norm(sub(eye, at));
  const right = norm(cross([0, 1, 0], back));
  const up = cross(back, right);
  return [...right, 0, ...up, 0, ...back, 0, ...eye, 1];
}

const K: Intrinsics = { fx: 150, fy: 150, cx: 80, cy: 60, width: 160, height: 120 };

/** Mask and depth of a solid box (ray casting, box-local slabs): the silhouette a perfect segmenter and LiDAR would give. */
function render(obj: MeasuredBox, c2w: number[], withDepth: boolean): PosedView {
  const w2b = invertRigid(obj.boxToWorld);
  const mask = new Uint8Array(K.width * K.height);
  const depth = new Float32Array(K.width * K.height);
  const eye = transformPoints(w2b, Float64Array.from([c2w[12]!, c2w[13]!, c2w[14]!]));
  for (let v = 0; v < K.height; v++) for (let u = 0; u < K.width; u++) {
    const dc: Vec3 = [(u + 0.5 - K.cx) / K.fx, -(v + 0.5 - K.cy) / K.fy, -1];
    const dw: Vec3 = [0, 1, 2].map((r) => c2w[r]! * dc[0] + c2w[4 + r]! * dc[1] + c2w[8 + r]! * dc[2]) as Vec3;
    const dl: Vec3 = [0, 1, 2].map((r) => w2b[r]! * dw[0] + w2b[4 + r]! * dw[1] + w2b[8 + r]! * dw[2]) as Vec3;
    let t0 = -Infinity, t1 = Infinity;
    for (let k = 0; k < 3; k++) {
      const h = obj.size[k]! / 2;
      const a = (-h - eye[k]!) / dl[k]!, b = (h - eye[k]!) / dl[k]!;
      t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b));
    }
    if (t1 >= t0 && t0 > 0) { mask[v * K.width + u] = 1; depth[v * K.width + u] = t0; }
  }
  return { cameraToWorld: c2w, intrinsics: K, mask: { width: K.width, height: K.height, data: mask }, ...(withDepth ? { depth: { width: K.width, height: K.height, depth, intrinsics: K } } : {}) };
}

const obj: MeasuredBox = { size: [0.6, 0.8, 0.5], boxToWorld: pose(0.3, [1, 0.4, -1]) };
const eyes: Vec3[] = [[3, 1.3, -0.2], [0.2, 1.3, 1], [-1, 1.3, -1.8], [1.8, 1.3, -3]];
const views = (d: boolean) => eyes.map((e) => render(obj, lookAt(e, [1, 0.4, -1]), d));
function boxSurface(b: MeasuredBox, n = 2000): Float64Array {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const p = [0, 1, 2].map((k) => (((i * [0.618, 0.414, 0.732][k]!) % 1) - 0.5) * b.size[k]!);
    const ax = i % 3;
    p[ax] = (i % 2 ? 0.5 : -0.5) * b.size[ax]!;
    out.push(...p);
  }
  return transformPoints(b.boxToWorld, Float64Array.from(out));
}

describe('RS-03 visual hull + LiDAR free-space', () => {
  it('carves a box from 4 posed masks; LiDAR free-space tightens it', () => {
    const gt = boxSurface(obj);
    const hull = carveHull(obj, views(false), { cells: 48 });
    const withDepth = carveHull(obj, views(true), { cells: 48 });
    expect(hull.usedDepth).toBe(false);
    expect(withDepth.usedDepth).toBe(true);
    const a = pointMetrics(hull.points, gt).chamfer, b = pointMetrics(withDepth.points, gt).chamfer;
    expect(a).toBeLessThan(0.05);
    expect(b).toBeLessThanOrEqual(a + 1e-9);
    expect(depthPoints(obj, views(true)).length / 3).toBeGreaterThan(100);
    expect(measuredPoints(obj, views(true), { cells: 48 })!.source).toBe('hull+depth');
    expect(measuredPoints(obj, views(false), { cells: 48 })!.source).toBe('hull');
  });

  it('guards: empty masks carve everything away; thin results and unsafe categories never replace the box', () => {
    const empty = views(false).map((v) => ({ ...v, mask: { ...v.mask, data: new Uint8Array(v.mask.data.length) } }));
    const h = carveHull(obj, empty, { cells: 32 });
    expect(h.points.length).toBe(0);
    expect(measuredPoints(obj, empty, { cells: 32 })).toBeNull();
    expect(measuredPoints(obj, [])).toBeNull();
    expect(hullQa(obj, h, 'chair')).toEqual({ ok: false, reason: 'HULL_EMPTY' });
    const good = carveHull(obj, views(true), { cells: 48 });
    expect(hullQa(obj, good, 'chair')).toEqual({ ok: true });
    expect(hullQa(obj, good, 'lighting.floor_lamp')).toEqual({ ok: false, reason: 'HULL_UNSAFE_CATEGORY' });
    // A failed segmentation (all-object mask) or a single view leaves the padded block: never a hull fallback.
    const full = views(false).map((v) => ({ ...v, mask: { ...v.mask, data: new Uint8Array(v.mask.data.length).fill(1) } }));
    expect(hullQa(obj, carveHull(obj, full, { cells: 32 }), 'chair')).toEqual({ ok: false, reason: 'HULL_UNCARVED' });
    // ...and is not used as the yaw signal either. With depth, LiDAR free-space alone still carves a real shape.
    expect(measuredPoints(obj, full, { cells: 32 })).toBeNull();
    expect(measuredPoints(obj, views(false).slice(0, 1), { cells: 32 })).toBeNull();
    const fullWithDepth = views(true).map((v) => ({ ...v, mask: { ...v.mask, data: new Uint8Array(v.mask.data.length).fill(1) } }));
    expect(measuredPoints(obj, fullWithDepth, { cells: 32 })!.source).toBe('hull+depth');
    expect(hullQa(obj, carveHull(obj, views(true).slice(0, 1), { cells: 32 }), 'chair', { minPoints: 10 })).toEqual({ ok: false, reason: 'HULL_UNCARVED' });
    // A depth map without one valid pixel is not "used": the source stays `hull` (no 4-view spend, no depth-gated fallback).
    const blank = views(true).map((v) => ({ ...v, depth: { ...v.depth!, depth: new Float32Array(v.depth!.depth.length) } }));
    expect(carveHull(obj, blank, { cells: 32 }).usedDepth).toBe(false);
    expect(measuredPoints(obj, blank, { cells: 32 })!.source).toBe('hull');
    const big: MeasuredBox = { size: [0.6, 2.4, 0.5], boxToWorld: obj.boxToWorld };
    expect(hullQa(big, good, 'chair', { minPoints: 10 })).toEqual({ ok: false, reason: 'HULL_THIN' });
  });

  it('recorded bench views (SAM 2.1 masks, simulated LiDAR): hull + depth beats the box proxy for the chair and the bed', () => {
    for (const o of loadBench({ depth: true }).filter((x) => x.cls !== 'lamp')) {
      const posed = o.views.map((v) => ({ cameraToWorld: v.meta.cameraToWorld, intrinsics: v.meta.intrinsics, mask: v.mask!, depth: v.depth! }));
      const hull = carveHull(o.box, posed, { cells: 64 });
      expect(pointMetrics(hull.points, o.gt).chamfer).toBeLessThan(pointMetrics(boxSurface(o.box), o.gt).chamfer);
      expect(hullQa(o.box, hull, o.cls).ok).toBe(true);
    }
  });
});
