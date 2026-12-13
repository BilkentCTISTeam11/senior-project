import { describe, expect, it } from 'vitest';
import { pointMetrics } from './geometry-metrics';
import {
  alignLegacy, alignMeasured, azimuthFromPose, boxFitLocal, cameraPitch, invertRigid, type Mat4, minAreaYaw, rotateAbout, rotateY, transformPoints,
  undoCameraPitch, type Vec3,
} from './gen-align';
import { loadBench } from './__fixtures__/bench-fixture';

/** Column-major pose: yaw about +Y, then translation. */
const pose = (yaw: number, t: Vec3): number[] => {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, t[0], t[1], t[2], 1];
};

/** Surface samples of an armchair-like solid in its own frame (+Y up, origin at the bottom centre): a seat block and a backrest at -z. */
function chairLike(n = 3000): Float64Array {
  const out: number[] = [];
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const blocks: Array<[Vec3, Vec3]> = [[[-0.4, 0, -0.35], [0.4, 0.45, 0.35]], [[-0.4, 0.45, -0.35], [0.4, 0.9, -0.2]]];
  for (let i = 0; i < n; i++) {
    const [lo, hi] = blocks[i % 2]!;
    const p: number[] = [0, 1, 2].map((k) => lo[k]! + rnd() * (hi[k]! - lo[k]!));
    const ax = Math.floor(rnd() * 3);
    p[ax] = rnd() < 0.5 ? lo[ax]! : hi[ax]!;
    out.push(...p);
  }
  return Float64Array.from(out);
}

const shift = (p: Float64Array, t: Vec3) => p.map((v, i) => v + t[i % 3]!);

describe('RS-03 metric alignment to the ARKit box', () => {
  it('rigid helpers: inverse, Y rotation and Rodrigues agree', () => {
    const m = pose(0.7, [1, 2, 3]);
    const p = Float64Array.from([0.3, -0.2, 0.9]);
    const back = transformPoints(invertRigid(m), transformPoints(m, p));
    back.forEach((v, i) => expect(v).toBeCloseTo(p[i]!, 9));
    rotateY(p, 0.4).forEach((v, i) => expect(v).toBeCloseTo(rotateAbout(p, [0, 1, 0], 0.4)[i]!, 9));
    expect(() => transformPoints([1, 2, 3], p)).toThrow();
    // A general rigid pose (pitched and rolled camera), not only yaw.
    const r = rotateAbout(Float64Array.from([1, 0, 0, 0, 1, 0, 0, 0, 1]), [0.3, 0.8, -0.5], 1.1);
    const g = [r[0]!, r[1]!, r[2]!, 0, r[3]!, r[4]!, r[5]!, 0, r[6]!, r[7]!, r[8]!, 0, -1, 0.5, 2, 1];
    transformPoints(invertRigid(g), transformPoints(g, p)).forEach((v, i) => expect(v).toBeCloseTo(p[i]!, 9));
  });

  it('azimuth from the pose is atan2(x, z) in the SAVED box frame (M9 bugs 1 and 3)', () => {
    const box = pose(Math.PI / 2, [5, 0.4, -2]);
    // Camera 2 m along the box's local +x: azimuth 90 deg whatever the box's own yaw in the world.
    const local = Float64Array.from([2, 1.2, 0]);
    const [x, y, z] = transformPoints(box, local);
    const cam = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x!, y!, z!, 1];
    expect(azimuthFromPose(cam, box)).toBeCloseTo(90, 6);
    // The recorded GEN metadata: its azimuthDeg is the renderer's true azimuth; the pose-derived one differs only by the box/pose noise.
    for (const o of loadBench()) for (const v of o.views) {
      const d = Math.abs(((azimuthFromPose(v.meta.cameraToWorld, o.box.boxToWorld) - v.meta.azimuthDeg! + 540) % 360) - 180);
      expect(d).toBeLessThan(8);
    }
  });

  it('measured mode recovers a known placement from an arbitrarily turned, scaled, shifted mesh', () => {
    const shape = chairLike();
    const size: Vec3 = [0.8, 0.9, 0.7];
    const boxToWorld = pose(0.6, [1.5, 0.45, -0.8]);
    const gt = transformPoints(boxToWorld, shift(shape, [0, -0.45, 0]));
    // The generator's frame: +Y up but an unknown yaw (here 200 deg), scale 0.6, offset.
    const generated = shift(rotateY(shape, (200 * Math.PI) / 180).map((v) => v * 0.6), [3, 1, -2]);
    const r = alignMeasured({ points: generated, box: { size, boxToWorld }, measured: gt });
    expect(pointMetrics(r.world, gt).chamfer).toBeLessThan(0.01);
    expect(r.residual!).toBeLessThan(0.01);
    expect(r.residuals).toHaveLength(4);
    // The one-number contract for fit.py: rotate the raw mesh by bakeYaw, then BOX fit gives the same placement.
    const viaBake = transformPoints(boxToWorld, boxFitLocal(rotateY(generated, r.bakeYaw), size));
    expect(pointMetrics(viaBake, r.world).chamfer).toBeLessThan(1e-6);
    // Legacy turns the mesh by the azimuth bin, so the result depends on which side the photo was taken from: for most of the four
    // quadrants the backrest lands on the wrong side. Measured mode does not read the azimuth at all.
    const wrong = [10, 100, 190, 280].filter((az) => pointMetrics(alignLegacy({ points: generated, box: { size, boxToWorld }, view: { azimuthDeg: az } }).world, gt).chamfer > 0.05);
    expect(wrong.length).toBeGreaterThanOrEqual(2);
    expect(alignLegacy({ points: generated, box: { size, boxToWorld }, view: { azimuthDeg: 10 } }).azimuth).toEqual({ deg: 10, source: 'meta' });
  });

  it('legacy: a missing azimuth comes from the pose (M9 bug 3), never bin 0; without either it refuses', () => {
    const box = { size: [1, 1, 1] as Vec3, boxToWorld: pose(0, [0, 0.5, 0]) };
    const cam: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -2, 1, 0, 1];
    const r = alignLegacy({ points: chairLike(300), box, view: { azimuthDeg: null, cameraToWorld: cam } });
    expect(r.azimuth).toEqual({ deg: 270, source: 'pose' });
    expect(() => alignLegacy({ points: chairLike(300), box, view: {} })).toThrow();
    expect(() => alignMeasured({ points: chairLike(300), box })).toThrow();
  });

  it('min-area yaw snaps a turned footprint to the axes', () => {
    const turned = rotateY(chairLike(), (23 * Math.PI) / 180);
    const a = (minAreaYaw(turned) * 180) / Math.PI;
    expect(Math.min(Math.abs(a - 67), Math.abs(a - 157 + 90))).toBeLessThanOrEqual(1);
  });

  it('gravity: the camera pitch comes from the pose and undoing it levels a camera-tilted mesh (SF3D-style generators)', () => {
    const down = (30 * Math.PI) / 180;
    // A camera pitched down 30 deg: its -Z axis points forward and down.
    const cam: Mat4 = [1, 0, 0, 0, 0, Math.cos(down), -Math.sin(down), 0, 0, Math.sin(down), Math.cos(down), 0, 0, 1.5, 2, 1];
    expect(cameraPitch(cam)).toBeCloseTo(down, 9);
    const level = chairLike(500);
    const tilted = rotateAbout(level, [1, 0, 0], down);
    undoCameraPitch(tilted, cam, [1, 0, 0]).forEach((v, i) => expect(v).toBeCloseTo(level[i]!, 9));
  });

  it('recorded bench outputs: measured yaw beats the bin-centre yaw on the same SAM 3D call', () => {
    const objs = loadBench({ depth: true });
    let legacy = 0, measured = 0;
    for (const o of objs) {
      const tag = Object.keys(o.raw).find((t) => t.startsWith('today'))!;
      const view = o.views.find((v) => `gen${v.index}` === tag.split('-')[1])!;
      legacy += pointMetrics(alignLegacy({ points: o.raw[tag]!, box: o.box, view: { azimuthDeg: view.meta.azimuthDeg } }).world, o.gt).chamfer;
      // The bench's measured points were its hull + LiDAR; here the GT surface stands in for them only to isolate the turn choice.
      measured += pointMetrics(alignMeasured({ points: o.raw[tag]!, box: o.box, measured: o.gt }).world, o.gt).chamfer;
    }
    expect(measured).toBeLessThan(legacy);
  });
});
