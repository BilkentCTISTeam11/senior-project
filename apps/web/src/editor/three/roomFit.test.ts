import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import type { CameraPose } from './cameraTransition';
import { fitOrthoTop, fitPose, freeWindow, posePointsFit, roomPoints } from './roomFit';

type Polygon = [number, number][];
const rect = (w: number, d: number): Polygon => [[0, 0], [w, 0], [w, d], [0, d]];
const ROOMS: Record<string, { polygon: Polygon; height: number }> = {
  square: { polygon: rect(4, 4), height: 2.7 },
  long: { polygon: rect(10, 2.5), height: 2.7 },
  deep: { polygon: rect(2.5, 10), height: 2.7 },
  L: { polygon: [[0, 0], [6, 0], [6, 2.5], [2.5, 2.5], [2.5, 7], [0, 7]], height: 2.7 },
  high: { polygon: rect(3, 3), height: 6 },
};
const SCREENS: [number, number][] = [[360, 740], [390, 844], [430, 932], [844, 390], [1280, 800], [2560, 1080]];

/** The corners in CSS pixels through a real three.js camera, the way the editor draws them. */
function pixels(pose: CameraPose, points: Vector3[], width: number, height: number) {
  const camera = new PerspectiveCamera(pose.fov, width / height, 0.05, 200);
  camera.position.set(...pose.position);
  camera.lookAt(...pose.target);
  camera.updateMatrixWorld();
  return points.map((p) => {
    const q = p.clone().project(camera);
    return { x: ((q.x + 1) / 2) * width, y: ((1 - q.y) / 2) * height, inFront: q.z < 1 };
  });
}
const start = (polygon: Polygon, height: number, fov: number): CameraPose => {
  const xs = polygon.map((p) => p[0]);
  const zs = polygon.map((p) => p[1]);
  const cx = Math.max(...xs) / 2;
  const cz = Math.max(...zs) / 2;
  const span = Math.max(...xs, ...zs, height);
  return { position: [cx + span * 0.74, height * 0.9 + span * 0.47, cz + span * 1.15], target: [cx, height * 0.35, cz], fov };
};

describe('fitPose', () => {
  for (const [name, { polygon, height }] of Object.entries(ROOMS))
    for (const [w, h] of SCREENS)
      for (const fov of [50, 73.7, 28])
        it(`${name} room, ${w}x${h}, ${fov} degrees: every corner is in the free part, and it is as near as it can be`, () => {
          const window = freeWindow(w, h);
          const points = roomPoints(polygon, height);
          const from = start(polygon, height, fov);
          const pose = fitPose(from, points, w / h, window);
          const seen = pixels(pose, points, w, h);
          for (const p of seen) {
            expect(p.inFront).toBe(true);
            expect(p.x).toBeGreaterThanOrEqual(window.left * w - 0.01);
            expect(p.x).toBeLessThanOrEqual(window.right * w + 0.01);
            expect(p.y).toBeGreaterThanOrEqual(window.top * h - 0.01);
            expect(p.y).toBeLessThanOrEqual(window.bottom * h + 0.01);
          }
          // Tight: the picture touches both sides, or top and bottom.
          const spanX = Math.max(...seen.map((p) => p.x)) - Math.min(...seen.map((p) => p.x));
          const spanY = Math.max(...seen.map((p) => p.y)) - Math.min(...seen.map((p) => p.y));
          expect(Math.max(spanX / ((window.right - window.left) * w), spanY / ((window.bottom - window.top) * h))).toBeCloseTo(1, 4);
          // Same lens and same direction of view.
          expect(pose.fov).toBe(fov);
          const direction = (p: CameraPose) => new Vector3(...p.target).sub(new Vector3(...p.position)).normalize();
          expect(direction(pose).distanceTo(direction(from))).toBeLessThan(1e-9);
        });

  it('works looking straight down', () => {
    const { polygon, height } = ROOMS.long!;
    const window = freeWindow(390, 844);
    const points = roomPoints(polygon, height);
    const pose = fitPose({ position: [5, 12, 1.251], target: [5, 0.3, 1.25], fov: 50 }, points, 390 / 844, window);
    for (const p of pixels(pose, points, 390, 844)) {
      expect(p.x).toBeGreaterThanOrEqual(window.left * 390 - 0.5);
      expect(p.x).toBeLessThanOrEqual(window.right * 390 + 0.5);
    }
  });
});

describe('posePointsFit', () => {
  it('agrees with the camera: the usual pose shows a 5.2 x 4.1 m room at 1280 px and cuts it at 390 px', () => {
    const points = roomPoints(rect(5.2, 4.1), 2.7);
    const pose = start(rect(5.2, 4.1), 2.7, 50);
    const all = { left: 0, right: 1, top: 0, bottom: 1 };
    expect(posePointsFit(pose, points, 1280 / 800, all)).toBe(true);
    expect(posePointsFit(pose, points, 390 / 844, all)).toBe(false);
  });
});

describe('freeWindow', () => {
  const px = (w: number, h: number, covered?: number) => {
    const f = freeWindow(w, h, covered);
    return { left: f.left * w, right: f.right * w, top: f.top * h, bottom: f.bottom * h };
  };
  it('on a phone leaves out the top row, the tool column and the bottom row', () => {
    expect(px(390, 844)).toEqual({ left: 8, right: 390 - 68, top: 64, bottom: 844 - 68 });
  });
  it('ends above a sheet that covers the bottom', () => {
    expect(px(390, 844, 164).bottom).toBeCloseTo(844 - 164 - 8);
  });
  it('ignores a sheet that leaves (almost) nothing', () => {
    expect(px(390, 844, 772)).toEqual(px(390, 844));
  });
  it('stays a window on a very small canvas', () => {
    const f = freeWindow(100, 100);
    expect(f.right).toBeGreaterThan(f.left);
    expect(f.bottom).toBeGreaterThan(f.top);
  });
});

describe('fitOrthoTop (2D top view)', () => {
  it('keeps the usual frame when the room fits', () => {
    expect(fitOrthoTop({ width: 5, depth: 4, span: 5 }, 1.6, { left: 0, right: 1, top: 0, bottom: 1 })).toEqual({ half: 5 * 0.62, x: 0, z: 0 });
  });
  it.each([[10, 2.5], [2.5, 10], [4, 4]])('puts a %s x %s m room into the free part of a phone', (width, depth) => {
    const [w, h] = [390, 844];
    const free = freeWindow(w, h);
    const { half, x, z } = fitOrthoTop({ width, depth, span: Math.max(width, depth) }, w / h, free, free);
    // Room centre at the origin, camera at (x, z), screen up = -z.
    const toX = (wx: number) => (((wx - x) / (half * (w / h)) + 1) / 2) * w;
    const toY = (wz: number) => (((wz - z) / half + 1) / 2) * h;
    expect(toX(-width / 2)).toBeGreaterThanOrEqual(free.left * w - 0.01);
    expect(toX(width / 2)).toBeLessThanOrEqual(free.right * w + 0.01);
    expect(toY(-depth / 2)).toBeGreaterThanOrEqual(free.top * h - 0.01);
    expect(toY(depth / 2)).toBeLessThanOrEqual(free.bottom * h + 0.01);
  });
});
