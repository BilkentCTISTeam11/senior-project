import { describe, expect, it } from 'vitest';
import { backProject, cameraPose, floorHeight, productCloud, type DepthFrame } from './depth';
import { fit } from './fit';
import type { FitVec3 } from './primitives';

/** A synthetic scene: a floor at y = 0, a cabinet turned by `yaw` about its centre, and a second box 0.5 m away. */
interface Box { centre: FitVec3; size: { w: number; h: number; d: number }; yaw: number }
const CABINET: Box = { centre: { x: 1, y: 0.45, z: -2 }, size: { w: 0.8, h: 0.9, d: 0.4 }, yaw: (30 * Math.PI) / 180 };
const OTHER: Box = { centre: { x: 2.2, y: 0.3, z: -2.4 }, size: { w: 0.4, h: 0.6, d: 0.4 }, yaw: 0 };

const sub = (a: FitVec3, b: FitVec3): FitVec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const norm = (a: FitVec3): FitVec3 => { const l = Math.hypot(a.x, a.y, a.z); return { x: a.x / l, y: a.y / l, z: a.z / l }; };
const cross = (a: FitVec3, b: FitVec3): FitVec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });

/** Camera to world, column-major, looking from `eye` at `target` (camera −z forward, +y up). */
function lookAt(eye: FitVec3, target: FitVec3): number[] {
  const f = norm(sub(target, eye));
  const x = norm(cross(f, { x: 0, y: 1, z: 0 }));
  const y = cross(x, f);
  return [x.x, x.y, x.z, 0, y.x, y.y, y.z, 0, -f.x, -f.y, -f.z, 0, eye.x, eye.y, eye.z, 1];
}

/** The ray parameter where a ray meets a turned box, or Infinity. */
function hitBox(o: FitVec3, d: FitVec3, box: Box): number {
  const c = Math.cos(-box.yaw), s = Math.sin(-box.yaw);
  const turn = (p: FitVec3) => ({ x: p.x * c + p.z * s, y: p.y, z: -p.x * s + p.z * c });
  const lo = turn(sub(o, box.centre));
  const ld = turn(d);
  const half = { x: box.size.w / 2, y: box.size.h / 2, z: box.size.d / 2 };
  let t0 = -Infinity, t1 = Infinity;
  for (const k of ['x', 'y', 'z'] as const) {
    if (Math.abs(ld[k]) < 1e-12) { if (Math.abs(lo[k]) > half[k]) return Infinity; continue; }
    const a = (-half[k] - lo[k]) / ld[k], b = (half[k] - lo[k]) / ld[k];
    t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b));
  }
  return t1 >= t0 && t0 > 0 ? t0 : Infinity;
}

/** A depth frame of the scene from `eye` (128 × 96 depth, 1920 × 1440 image, fx = fy = 1500). */
function render(eye: FitVec3, target: FitVec3, noise = 0, seed = 1): DepthFrame {
  const transform = lookAt(eye, target);
  const dw = 128, dh = 96, iw = 1920, ih = 1440;
  const intrinsics = [1500, 1500, 960, 720] as const;
  const sx = dw / iw, sy = dh / ih;
  const depth = new Float32Array(dw * dh);
  let state = seed;
  const rand = () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 2 ** 32 - 0.5; };
  for (let v = 0; v < dh; v++) {
    for (let u = 0; u < dw; u++) {
      const cam = { x: (u + 0.5 - intrinsics[2] * sx) / (intrinsics[0] * sx), y: -((v + 0.5 - intrinsics[3] * sy) / (intrinsics[1] * sy)), z: -1 };
      const dir = {
        x: transform[0]! * cam.x + transform[4]! * cam.y + transform[8]! * cam.z,
        y: transform[1]! * cam.x + transform[5]! * cam.y + transform[9]! * cam.z,
        z: transform[2]! * cam.x + transform[6]! * cam.y + transform[10]! * cam.z,
      };
      let t = Math.min(hitBox(eye, dir, CABINET), hitBox(eye, dir, OTHER));
      if (dir.y < 0) t = Math.min(t, -eye.y / dir.y);
      depth[v * dw + u] = Number.isFinite(t) ? t + noise * 2 * rand() : 0;
    }
  }
  return { depth, confidence: null, depthWidth: dw, depthHeight: dh, imageWidth: iw, imageHeight: ih, intrinsics, transform };
}

describe('OC-12 S5: depth frames → the product cloud → the fit (synthetic scene)', () => {
  it('back-projects a frame onto the scene it was rendered from', () => {
    const frame = render({ x: 1, y: 1.4, z: 0 }, { x: 1, y: 0.45, z: -2 });
    const points = backProject(frame);
    expect(points.length).toBeGreaterThan(5000);
    expect(Math.abs(floorHeight(points))).toBeLessThan(0.005);
    expect(cameraPose(frame.transform).position).toEqual({ x: 1, y: 1.4, z: 0 });
  });

  it('two front-left shots with ±3 mm depth noise: the cabinet is isolated, turned front to +z and fitted within 1 cm', () => {
    const target = CABINET.centre;
    // Shot from in front and from the front-left of the cabinet (its front faces local +z, turned 30°).
    const frames = [render({ x: 1.75, y: 1.4, z: -0.7 }, target, 0.003, 7), render({ x: 0.6, y: 1.2, z: -0.75 }, target, 0.003, 9)];
    const declared = { width: 0.8 * 1.02, depth: 0.4 * 1.02, height: 0.9 * 1.02 };
    const cloud = productCloud(frames, 1, declared);
    { const xs = cloud.points.map((p) => p.x), ys = cloud.points.map((p) => p.y), zs = cloud.points.map((p) => p.z);
      console.log(`[depth] n=${cloud.points.length} x=[${Math.min(...xs).toFixed(3)},${Math.max(...xs).toFixed(3)}] y=[${Math.min(...ys).toFixed(3)},${Math.max(...ys).toFixed(3)}] z=[${Math.min(...zs).toFixed(3)},${Math.max(...zs).toFixed(3)}] yaw=${(cloud.yaw*180/Math.PI).toFixed(1)} floor=${cloud.floor.toFixed(4)}`); }
    expect(cloud.points.length).toBeGreaterThan(1000);
    // The other box (0.5 m away) is not part of the product.
    expect(Math.max(...cloud.points.map((p) => Math.hypot(p.x, p.z)))).toBeLessThan(0.6);
    const report = fit('box_cabinet', { declared, points: cloud.points });
    console.log(`[depth] cabinet: w=${report.size.width.fitted.toFixed(4)} d=${report.size.depth.fitted.toFixed(4)} h=${report.size.height.fitted.toFixed(4)} rms=${report.residualRms?.toFixed(4)} unseen=[${report.unseen.join(',')}] sources=${['width', 'depth', 'height'].map((a) => report.size[a as 'width'].source).join('/')}`);
    expect(Math.abs(report.size.width.fitted - 0.8)).toBeLessThan(0.01);
    expect(Math.abs(report.size.depth.fitted - 0.4)).toBeLessThan(0.01);
    expect(Math.abs(report.size.height.fitted - 0.9)).toBeLessThan(0.01);
    expect(report.unseen).toContain('back');
  });

  it('shot mostly from the side: the declared width picks the front axis, so width and depth are not swapped', () => {
    const declared = { width: 0.8, depth: 0.4, height: 0.9 };
    const frames = [render({ x: 0.2, y: 1.4, z: -0.6 }, CABINET.centre, 0.003, 3), render({ x: -0.2, y: 1.2, z: -1.4 }, CABINET.centre, 0.003, 5)];
    const cloud = productCloud(frames, 1, declared);
    const report = fit('box_cabinet', { declared, points: cloud.points });
    expect(Math.abs(report.size.width.fitted - 0.8)).toBeLessThan(0.01);
    expect(Math.abs(report.size.depth.fitted - 0.4)).toBeLessThan(0.01);
    expect(report.residualRms as number).toBeLessThan(0.004);
  });

  it('refuses malformed frames', () => {
    const frame = render({ x: 1, y: 1.4, z: 0 }, { x: 1, y: 0.45, z: -2 });
    expect(() => backProject({ ...frame, depth: new Float32Array(3) })).toThrow();
    expect(() => backProject({ ...frame, transform: [1, 2, 3] })).toThrow();
    expect(() => productCloud([])).toThrow();
  });
});
