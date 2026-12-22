import { describe, expect, it } from 'vitest';
import { backProject, productFrameTransform, toProductFrame, worldToProduct, type DepthFrame } from './depth';
import { fit } from './fit';
import { fitVec3, type FitBox, type FitVec3 } from './primitives';
import { measureTubeRadius, type SilhouetteView } from './silhouette';
import { FIT_TEMPLATES } from './templates';

const sub = (a: FitVec3, b: FitVec3): FitVec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: FitVec3, b: FitVec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const unit = (a: FitVec3): FitVec3 => { const l = Math.sqrt(dot(a, a)); return { x: a.x / l, y: a.y / l, z: a.z / l }; };
const cross = (a: FitVec3, b: FitVec3): FitVec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });

/** Camera to frame, column-major, from `eye` looking at `target` (camera −z forward, +y up). */
function lookAt(eye: FitVec3, target: FitVec3): number[] {
  const f = unit(sub(target, eye));
  const x = unit(cross(f, { x: 0, y: 1, z: 0 }));
  const y = cross(x, f);
  return [x.x, x.y, x.z, 0, y.x, y.y, y.z, 0, -f.x, -f.y, -f.z, 0, eye.x, eye.y, eye.z, 1];
}

/** The closest distance between the ray o + s·d (s ≥ 0, d unit) and the segment a–b, and the ray parameter there. */
function raySegment(o: FitVec3, d: FitVec3, a: FitVec3, b: FitVec3): { distance: number; s: number } {
  const e = sub(b, a);
  const w = sub(o, a);
  const ee = dot(e, e), de = dot(d, e), dw = dot(d, w), ew = dot(e, w);
  const denom = ee - de * de; // d is unit
  let s = denom > 1e-14 ? (de * ew - ee * dw) / denom : 0;
  s = Math.max(0, s);
  let t = Math.max(0, Math.min(1, (ew + s * de) / ee));
  s = Math.max(0, dot(d, sub({ x: a.x + e.x * t, y: a.y + e.y * t, z: a.z + e.z * t }, o)));
  t = Math.max(0, Math.min(1, (dot(sub({ x: o.x + d.x * s, y: o.y + d.y * s, z: o.z + d.z * s }, a), e)) / ee));
  const p = { x: o.x + d.x * s, y: o.y + d.y * s, z: o.z + d.z * s };
  const q = { x: a.x + e.x * t, y: a.y + e.y * t, z: a.z + e.z * t };
  return { distance: Math.sqrt(dot(sub(p, q), sub(p, q))), s };
}

function rayHitsBox(o: FitVec3, d: FitVec3, box: FitBox): boolean {
  let t0 = 0, t1 = Infinity;
  for (const k of ['x', 'y', 'z'] as const) {
    if (Math.abs(d[k]) < 1e-12) { if (o[k] < box.min[k] || o[k] > box.max[k]) return false; continue; }
    const a = (box.min[k] - o[k]) / d[k], b = (box.max[k] - o[k]) / d[k];
    t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b));
  }
  return t1 >= t0;
}

interface Tube { path: FitVec3[]; radius: number }
interface Scene { tubes: Tube[]; boxes?: FitBox[] }

/**
 * A pixel is in the mask when its centre's ray passes within the tube's radius (capsules per segment) or hits a box.
 * `noise` (px): the tube edge moves by a uniform random amount in [−noise, noise] per pixel, so ±1 px is ±1 px.
 */
function render(scene: Scene, eye: FitVec3, target: FitVec3, opts: { width: number; height: number; imageWidth: number; imageHeight: number; f: number; noise: number; seed: number }): SilhouetteView {
  const transform = lookAt(eye, target);
  const intrinsics = [opts.f, opts.f, opts.imageWidth / 2 + 7.3, opts.imageHeight / 2 - 4.1] as const;
  const sx = opts.width / opts.imageWidth, sy = opts.height / opts.imageHeight;
  const fx = intrinsics[0] * sx, fy = intrinsics[1] * sy, cx = intrinsics[2] * sx, cy = intrinsics[3] * sy;
  const right = { x: transform[0]!, y: transform[1]!, z: transform[2]! };
  const up = { x: transform[4]!, y: transform[5]!, z: transform[6]! };
  const back = { x: transform[8]!, y: transform[9]!, z: transform[10]! };
  const mask = new Uint8Array(opts.width * opts.height);
  let state = opts.seed >>> 0;
  const rand = () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 2 ** 32; };
  for (let v = 0; v < opts.height; v++) {
    for (let u = 0; u < opts.width; u++) {
      const x = (u + 0.5 - cx) / fx, y = -(v + 0.5 - cy) / fy;
      const dir = unit({ x: right.x * x + up.x * y - back.x, y: right.y * x + up.y * y - back.y, z: right.z * x + up.z * y - back.z });
      const jitter = opts.noise * (2 * rand() - 1);
      let hit = false;
      for (const tube of scene.tubes) {
        for (let k = 0; k + 1 < tube.path.length && !hit; k++) {
          const { distance, s } = raySegment(eye, dir, tube.path[k]!, tube.path[k + 1]!);
          const depth = s * -dot(dir, back);
          if (depth > 0 && ((distance - tube.radius) * fx) / depth < jitter) hit = true;
        }
        if (hit) break;
      }
      if (!hit) hit = (scene.boxes ?? []).some((b) => rayHitsBox(eye, dir, b));
      if (hit) mask[v * opts.width + u] = 1;
    }
  }
  return { mask, width: opts.width, height: opts.height, imageWidth: opts.imageWidth, imageHeight: opts.imageHeight, intrinsics, transform };
}

/** An upright leaning back and a runner along z, as on a cantilever chair. */
const scene = (r: number): Scene => ({
  tubes: [
    { path: [fitVec3(0.25, r, 0.25), fitVec3(0.25, 0.42, 0.18)], radius: r },
    { path: [fitVec3(0.25, r, -0.3), fitVec3(0.25, r, 0.25)], radius: r },
  ],
});

// Three poses at 1–2 m; the targets are off the tubes so they do not sit at the principal point (an oblique view).
const POSES: [FitVec3, FitVec3][] = [
  [fitVec3(0.6, 0.9, 1.2), fitVec3(0, 0.3, 0)],
  [fitVec3(1.8, 0.6, 0.4), fitVec3(0, 0.25, -0.1)],
  [fitVec3(1.2, 1.1, -1.1), fitVec3(-0.1, 0.2, 0.1)],
];
const CAMERA = { width: 480, height: 360, imageWidth: 1920, imageHeight: 1440, f: 2900, seed: 1 };

describe('OC-12 S5c: a tube radius from photo boundaries (synthetic masks)', () => {
  for (const r of [0.008, 0.0125, 0.015]) {
    for (const noise of [0, 1]) {
      it(`r = ${r * 1000} mm, ${noise ? '±1 px mask noise' : 'no noise'}, three views at 1–2 m: within 1 mm`, () => {
        const s = scene(r);
        const views = POSES.map(([eye, target], i) => render(s, eye, target, { ...CAMERA, noise, seed: 17 + i }));
        const result = measureTubeRadius(s.tubes.map((t) => t.path), views);
        expect(result).not.toBeNull();
        console.log(`[silhouette] r=${(r * 1000).toFixed(1)} mm noise=${noise} px: measured ${(result!.radius * 1000).toFixed(3)} mm, ` +
          `error ${((result!.radius - r) * 1000).toFixed(3)} mm, samples ${result!.samples}, views ${result!.views}, spread ${(result!.spread * 1000).toFixed(3)} mm`);
        expect(Math.abs(result!.radius - r)).toBeLessThan(0.001);
        expect(result!.views).toBe(3);
      });
    }
  }

  it('the fitted axis 3 mm off to one side still gives the radius within 1 mm (the two edges cancel the offset)', () => {
    const r = 0.0125;
    const s = scene(r);
    const views = POSES.map(([eye, target], i) => render(s, eye, target, { ...CAMERA, noise: 1, seed: 40 + i }));
    const shifted = s.tubes.map((t) => t.path.map((p) => ({ ...p, x: p.x + 0.003 })));
    const result = measureTubeRadius(shifted, views);
    expect(Math.abs(result!.radius - r)).toBeLessThan(0.001);
  });

  it('refuses malformed masks; an empty mask gives no measurement', () => {
    const s = scene(0.0125);
    const good = render(s, POSES[0]![0], POSES[0]![1], { ...CAMERA, noise: 0, seed: 1 });
    const paths = s.tubes.map((t) => t.path);
    expect(() => measureTubeRadius(paths, [{ ...good, mask: new Uint8Array(10) }])).toThrow(/mask/);
    expect(() => measureTubeRadius(paths, [{ ...good, width: 480.5 }])).toThrow(/width/);
    expect(() => measureTubeRadius(paths, [{ ...good, imageHeight: 0 }])).toThrow(/imageHeight/);
    expect(() => measureTubeRadius(paths, [{ ...good, intrinsics: [0, 2900, 960, 720] }])).toThrow(/intrinsics/);
    expect(() => measureTubeRadius(paths, [{ ...good, intrinsics: [2900, 2900, Number.NaN, 720] }])).toThrow(/intrinsics/);
    expect(() => measureTubeRadius(paths, [{ ...good, transform: good.transform.slice(0, 15) }])).toThrow(/transform/);
    expect(measureTubeRadius(paths, [{ ...good, mask: new Uint8Array(good.mask.length) }])).toBeNull();
  });

  it('its projection agrees with backProject (depth.ts), written apart from it', () => {
    // A depth frame whose every pixel is 1.5 m: back-projected pixel centres must project back onto the same pixel centres.
    const transform = lookAt(fitVec3(0.6, 0.9, 1.2), fitVec3(0, 0.3, 0));
    const frame: DepthFrame = { depth: new Float32Array(8 * 6).fill(1.5), confidence: null, depthWidth: 8, depthHeight: 6, imageWidth: 1920, imageHeight: 1440,
      intrinsics: [2900, 2900, 967.3, 715.9], transform };
    const points = backProject(frame);
    // A one-pixel-wide tube through each back-projected point, seen by the same camera with an 8 × 6 mask: its pixel is in.
    for (const [i, p] of points.entries()) {
      const tube = { path: [p, { ...p, y: p.y + 1e-4 }], radius: 1e-4 };
      const view = render({ tubes: [tube] }, fitVec3(0.6, 0.9, 1.2), fitVec3(0, 0.3, 0), { width: 8, height: 6, imageWidth: 1920, imageHeight: 1440, f: 2900, noise: 0, seed: 1 });
      expect(view.mask[i]).toBe(1);
    }
  });

  it('a world pose turned into the product frame sees a world point where the product-frame point is', () => {
    const world: FitVec3[] = [];
    for (let i = 0; i < 400; i++) {
      const a = (i * 0.37) % 1, b = (i * 0.61) % 1, c = (i * 0.11) % 1;
      // A box 0.6 × 0.8 × 0.4 m turned 25° about y, standing at (1.3, 0.2 floor, −2).
      const lx = (a - 0.5) * 0.6, lz = (b - 0.5) * 0.4, yaw = (25 * Math.PI) / 180;
      world.push(fitVec3(1.3 + lx * Math.cos(yaw) + lz * Math.sin(yaw), 0.2 + 0.02 + c * 0.8, -2 - lx * Math.sin(yaw) + lz * Math.cos(yaw)));
    }
    const cloud = toProductFrame(world, 0.2, [fitVec3(1.5, 1.2, 0)]);
    for (const [i, p] of world.entries()) {
      const q = worldToProduct(cloud, p);
      const r = cloud.points[i]!;
      expect(Math.hypot(q.x - r.x, q.y - r.y, q.z - r.z)).toBeLessThan(1e-12);
    }
    const T = lookAt(fitVec3(1.6, 1.3, -0.6), fitVec3(1.3, 0.5, -2));
    const P = productFrameTransform(cloud, T);
    const toCamera = (m: readonly number[], p: FitVec3) => {
      const d = sub(p, { x: m[12]!, y: m[13]!, z: m[14]! });
      return [dot(d, { x: m[0]!, y: m[1]!, z: m[2]! }), dot(d, { x: m[4]!, y: m[5]!, z: m[6]! }), dot(d, { x: m[8]!, y: m[9]!, z: m[10]! })];
    };
    for (const p of world.slice(0, 20)) {
      const a = toCamera(T, p);
      const b = toCamera(P, worldToProduct(cloud, p));
      for (let k = 0; k < 3; k++) expect(b[k]!).toBeCloseTo(a[k]!, 12);
    }
  });
});

describe('OC-12 S5c in the fit: silhouettes override the point-fitted tube radius', () => {
  it('a scan with swollen tubes (16 mm) and masks of the real 9.5 mm tubes: the radius comes from the masks', () => {
    const t = FIT_TEMPLATES.cantilever_chair;
    const truth = { width: 0.48, depth: 0.56, height: 0.82, seatHeight: 0.47, tubeRadius: 0.0095, seatThickness: 0.045, backThickness: 0.035 };
    const truthParts = t.parts(truth);
    const swollen = t.parts({ ...truth, tubeRadius: 0.016 });
    // Points: the swollen tubes and the true slabs (a chrome scan's tubes read thick), on a coarse grid of each part.
    const points: FitVec3[] = [];
    for (const part of swollen) {
      const g = part.geometry;
      if (g.kind === 'tube') {
        const [a, b] = [g.tube.path[0]!, g.tube.path[g.tube.path.length - 1]!];
        const axis = unit(sub(b, a));
        const helper = Math.abs(axis.y) < 0.9 ? fitVec3(0, 1, 0) : fitVec3(1, 0, 0);
        const e1 = unit(cross(axis, helper)), e2 = cross(axis, e1);
        for (let i = 0; i <= 20; i++) for (let k = 0; k < 12; k++) {
          const s = i / 20, ang = (k / 12) * 2 * Math.PI;
          points.push(fitVec3(a.x + (b.x - a.x) * s + g.tube.radius * (Math.cos(ang) * e1.x + Math.sin(ang) * e2.x),
            a.y + (b.y - a.y) * s + g.tube.radius * (Math.cos(ang) * e1.y + Math.sin(ang) * e2.y),
            a.z + (b.z - a.z) * s + g.tube.radius * (Math.cos(ang) * e1.z + Math.sin(ang) * e2.z)));
        }
      } else if (g.kind === 'box') {
        const { min, max } = g.box;
        for (let i = 0; i <= 10; i++) for (let j = 0; j <= 10; j++) {
          const u = min.x + ((max.x - min.x) * i) / 10, w = min.z + ((max.z - min.z) * j) / 10, h = min.y + ((max.y - min.y) * j) / 10;
          points.push(fitVec3(u, max.y, w), fitVec3(u, min.y, w), fitVec3(u, h, max.z), fitVec3(u, h, min.z));
        }
      }
    }
    const scene: Scene = {
      tubes: truthParts.filter((p) => p.geometry.kind === 'tube').map((p) => (p.geometry.kind === 'tube' ? { path: [...p.geometry.tube.path], radius: p.geometry.tube.radius } : { path: [], radius: 0 })),
      boxes: truthParts.filter((p) => p.geometry.kind === 'box').map((p) => (p.geometry.kind === 'box' ? p.geometry.box : { min: fitVec3(0, 0, 0), max: fitVec3(0, 0, 0) })),
    };
    const views = POSES.map(([eye, target], i) => render(scene, eye, target, { ...CAMERA, noise: 1, seed: 60 + i }));
    const declared = { width: 0.48, depth: 0.56, height: 0.82 };
    const withoutMasks = fit('cantilever_chair', { declared, points });
    const withMasks = fit('cantilever_chair', { declared, points, silhouettes: views });
    const radius = withMasks.radii.find((r) => r.param === 'tubeRadius')!;
    console.log(`[silhouette-fit] points only: tubeRadius ${(withoutMasks.params.tubeRadius! * 1000).toFixed(2)} mm (${withoutMasks.radii[0]!.source}); ` +
      `with masks: ${(radius.value * 1000).toFixed(2)} mm (${radius.source}, ${radius.silhouette?.samples} samples, ${radius.silhouette?.views} views); truth 9.50 mm`);
    expect(withoutMasks.radii[0]!.source).toBe('points');
    expect(Math.abs(withoutMasks.params.tubeRadius! - 0.0095)).toBeGreaterThan(0.004);
    expect(radius.source).toBe('silhouette');
    expect(Math.abs(radius.value - 0.0095)).toBeLessThan(0.001);
    expect(withMasks.params.tubeRadius).toBe(radius.value);
    const bare = fit('cantilever_chair', { declared });
    expect(bare.radii[0]!.source).toBe('declared');
  });
});
