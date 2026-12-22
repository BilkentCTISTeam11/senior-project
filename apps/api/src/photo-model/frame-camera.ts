/**
 * OC-10a part 8b: the pinhole camera, the least squares and the triangulation shared by the frame fits of `frame-photos.ts`
 * (pm-5 outlines, pm-6 box corners) and `frame-landmarks.ts` (pm-7 landmarks). Moved here unchanged from `frame-photos.ts` so
 * the two fits share one camera without importing each other. Pure: no database, no storage, no clock, no randomness.
 */
import type { BoxMm, Mm3 } from './frame';

/** The photo slots a camera is fitted for. The back views, TOP, BOTTOM and CLOSEUP photos travel in the call as evidence but are never fitted. */
export const PHOTO_FRAME_SLOTS = ['FRONT', 'DIAGONAL_LEFT', 'DIAGONAL_RIGHT', 'SIDE'] as const;
export type PhotoFrameSlot = (typeof PHOTO_FRAME_SLOTS)[number];
export type PhotoSide = 'NONE' | 'LEFT' | 'RIGHT';

export const DEG = Math.PI / 180;

/**
 * One photo's pinhole camera (spec "The camera fit after the first paid trial"). Yaw θ about the vertical (θ > 0: the camera
 * stands towards the box's right face, x = W), pitch φ (> 0: looking down), roll ρ about the line of sight, the camera's
 * centre `at` (mm, the box's coordinates) and its focal length in image units (one unit = the photo's height; X runs from 0 to
 * the aspect, Y from 0 down to 1; the principal point is the photo's centre). Right r = (cos θ, 0, −sin θ), up
 * u = (−sin θ sin φ, cos φ, −cos θ sin φ), forward f = (−sin θ cos φ, −sin φ, −cos θ cos φ), then r and u turned by ρ.
 * A point P at d = P − at lands at X = aspect/2 + F·(r·d)/(f·d), Y = 1/2 − F·(u·d)/(f·d).
 */
export interface PhotoCamera {
  photo: number;
  slot: PhotoFrameSlot;
  side: PhotoSide;
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
  /** The focal length in image units (the photo's height = 1). */
  focal: number;
  /** The same as a 35 mm-equivalent focal length (on the 43.27 mm diagonal), mm. */
  focalMm: number;
  /** The camera's centre, mm in the box's coordinates. */
  at: Mm3;
  aspect: number;
  /**
   * CORNERS: fitted to the box's corners the answer placed (pm-6). OUTLINE: to the outline only (a pm-5 answer, or too few
   * corners). LANDMARKS: solved with the other photos from the points the answer marked (pm-7).
   */
  fit: 'CORNERS' | 'OUTLINE' | 'LANDMARKS';
  /** CORNERS: the corners' RMS reprojection error; LANDMARKS: its marks' RMS error; mm at their depth. OUTLINE: null. */
  cornerRmsMm: number | null;
}

/** A 35 mm frame's diagonal, mm: the reference of a 35 mm-equivalent focal length. */
const FULL_FRAME_DIAGONAL_MM = 43.27;
/** A phone's main camera: 26 mm equivalent (about 79.5° across the diagonal, 67° across the long edge of a 4:3 photo). */
export const PHOTO_FOCAL_MM = 26;
/** The bounded search of the lens when a photo has six corners or more: 22 to 40 mm equivalent (a wider lens, crops, a 2× crop's start). */
export const PHOTO_FOCAL_SEARCH_MM = [22, 24, 26, 28, 30, 33, 36, 40] as const;
/** The focal length in image units of a 35 mm-equivalent lens on a photo of this aspect. */
export const focalOf = (focalMm: number, aspect: number): number => (focalMm * Math.hypot(aspect, 1)) / FULL_FRAME_DIAGONAL_MM;
/** The 35 mm-equivalent focal length of a focal length in image units. */
export const focalMmOf = (focal: number, aspect: number): number => (focal * FULL_FRAME_DIAGONAL_MM) / Math.hypot(aspect, 1);

export const dot = (a: Mm3, b: Mm3): number => a.x * b.x + a.y * b.y + a.z * b.z;
export const sub = (a: Mm3, b: Mm3): Mm3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
export const centreOf = (box: BoxMm): Mm3 => ({ x: box.width / 2, y: box.height / 2, z: box.depth / 2 });
export const distance = (a: Mm3, b: Mm3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** The camera's right, up and forward vectors. */
export function axesOf(yawDeg: number, pitchDeg: number, rollDeg: number): { r: Mm3; u: Mm3; f: Mm3 } {
  const [t, p, q] = [yawDeg * DEG, pitchDeg * DEG, rollDeg * DEG];
  const r0 = { x: Math.cos(t), y: 0, z: -Math.sin(t) };
  const u0 = { x: -Math.sin(t) * Math.sin(p), y: Math.cos(p), z: -Math.cos(t) * Math.sin(p) };
  const f = { x: -Math.sin(t) * Math.cos(p), y: -Math.sin(p), z: -Math.cos(t) * Math.cos(p) };
  const [c, s] = [Math.cos(q), Math.sin(q)];
  return {
    r: { x: c * r0.x + s * u0.x, y: c * r0.y + s * u0.y, z: c * r0.z + s * u0.z },
    u: { x: c * u0.x - s * r0.x, y: c * u0.y - s * r0.y, z: c * u0.z - s * r0.z },
    f,
  };
}

/** A point of the box (mm) as the camera sees it, in image units (X across, Y down), and its depth along the view (mm). */
export function projectPoint(cam: Pick<PhotoCamera, 'yawDeg' | 'pitchDeg' | 'rollDeg' | 'focal' | 'at' | 'aspect'>, p: Mm3): { X: number; Y: number; depth: number } {
  const { r, u, f } = axesOf(cam.yawDeg, cam.pitchDeg, cam.rollDeg);
  const d = sub(p, cam.at);
  const depth = dot(f, d);
  return { X: cam.aspect / 2 + (cam.focal * dot(r, d)) / depth, Y: 0.5 - (cam.focal * dot(u, d)) / depth, depth };
}

/** Solves A v = b by Gaussian elimination with partial pivoting; null when A is singular. */
export function solveLinear(a: readonly (readonly number[])[], b: readonly number[]): number[] | null {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let pivot = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[pivot]![c]!)) pivot = r;
    if (!(Math.abs(m[pivot]![c]!) > 1e-14)) return null;
    [m[c], m[pivot]] = [m[pivot]!, m[c]!];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const k = m[r]![c]! / m[c]![c]!;
      if (k !== 0) for (let j = c; j <= n; j++) m[r]![j]! -= k * m[c]![j]!;
    }
  }
  const v = m.map((row, i) => row[n]! / row[i]!);
  return v.every(Number.isFinite) ? v : null;
}

export const sumSq = (values: readonly number[]): number => values.reduce((sum, value) => sum + value * value, 0);

/** Levenberg–Marquardt with a forward-difference Jacobian: deterministic, a few dozen steps. */
export function leastSquares(start: readonly number[], residuals: (v: readonly number[]) => number[], iterations = 80): { v: number[]; cost: number } {
  let v = [...start];
  let r = residuals(v);
  let cost = sumSq(r);
  let lambda = 1e-3;
  const n = v.length;
  for (let it = 0; it < iterations; it++) {
    const jac = v.map((_, j) => {
      const w = [...v];
      w[j]! += 1e-6;
      return residuals(w).map((value, i) => (value - r[i]!) / 1e-6);
    });
    const a = jac.map((ji) => jac.map((jk) => ji.reduce((sum, value, m) => sum + value * jk[m]!, 0)));
    const g = jac.map((ji) => -ji.reduce((sum, value, m) => sum + value * r[m]!, 0));
    let stepped = false;
    for (let tries = 0; tries < 12 && !stepped; tries++) {
      const damped = a.map((row, i) => row.map((value, k) => (i === k ? value * (1 + lambda) + 1e-12 : value)));
      const step = solveLinear(damped, g);
      if (step) {
        const w = v.map((value, i) => value + step[i]!);
        const rw = residuals(w);
        const cw = sumSq(rw);
        if (cw < cost) {
          const gain = cost - cw;
          [v, r, cost, stepped] = [w, rw, cw, true];
          lambda = Math.max(1e-9, lambda / 3);
          if (gain < 1e-14 * Math.max(1, cost)) return { v, cost };
          continue;
        }
      }
      lambda *= 10;
    }
    if (!stepped || n === 0) break;
  }
  return { v, cost };
}

/** A residual for a point behind the camera (in image units): far outside any photo, so the fit turns away from it. */
export const BEHIND = 10;

/** The yaw range a slot allows its camera, degrees (signed; SIDE either side). */
export const slotYawOk = (slot: PhotoFrameSlot, yawDeg: number): boolean => {
  const a = Math.abs(yawDeg);
  if (slot === 'FRONT') return a <= 40;
  if (slot === 'SIDE') return a >= 50 && a <= 130;
  return slot === 'DIAGONAL_LEFT' ? yawDeg <= -10 && yawDeg >= -80 : yawDeg >= 10 && yawDeg <= 80;
};
export const slotYawStarts = (slot: PhotoFrameSlot): number[] =>
  slot === 'FRONT' ? [0, -25, 25] : slot === 'SIDE' ? [-90, 90, -65, 65] : slot === 'DIAGONAL_LEFT' ? [-45, -25, -65] : [45, 25, 65];
export const PITCH_STARTS = [5, 25, 45];
/** A fitted camera is taken as a photo of the product only within these: pitch −20..75°, roll ±25°. */
export const PITCH_RANGE = [-20, 75] as const;
export const ROLL_MAX = 25;
export const wrapDeg = (deg: number): number => ((((deg + 180) % 360) + 360) % 360) - 180;

/** The camera from parameters [yaw, pitch, roll (radians), x, y, z (metres)]. */
export const cameraOf = (v: readonly number[], focal: number, aspect: number) => ({
  yawDeg: v[0]! / DEG, pitchDeg: v[1]! / DEG, rollDeg: v[2]! / DEG, focal, aspect, at: { x: v[3]! * 1000, y: v[4]! * 1000, z: v[5]! * 1000 },
});
/** Starting parameters: looking at the box's centre from `dist` mm along the yaw and pitch. */
export function startOf(box: BoxMm, yawDeg: number, pitchDeg: number, dist: number): number[] {
  const { f } = axesOf(yawDeg, pitchDeg, 0);
  const c = centreOf(box);
  return [yawDeg * DEG, pitchDeg * DEG, 0, (c.x - f.x * dist) / 1000, (c.y - f.y * dist) / 1000, (c.z - f.z * dist) / 1000];
}

/** Rays closer than this in angle do not fix a point (two photos from the same direction), degrees. */
const RAY_ANGLE_MIN = 2;

/** The ray from a camera through an image point: its origin (the camera's centre) and unit direction. */
export function rayOf(cam: PhotoCamera, seen: { X: number; Y: number }): { o: Mm3; d: Mm3 } {
  const { r, u, f } = axesOf(cam.yawDeg, cam.pitchDeg, cam.rollDeg);
  const a = (seen.X - cam.aspect / 2) / cam.focal;
  const b = (0.5 - seen.Y) / cam.focal;
  const d = { x: f.x + a * r.x + b * u.x, y: f.y + a * r.y + b * u.y, z: f.z + a * r.z + b * u.z };
  const len = Math.hypot(d.x, d.y, d.z);
  return { o: cam.at, d: { x: d.x / len, y: d.y / len, z: d.z / len } };
}

/**
 * One corner from its observations: the point nearest their rays (least squares), refined on the reprojection error; its
 * error in each photo in mm (the image distance at the point's depth: × depth / focal). Null with fewer than two photos or
 * rays from one direction; `behind` names a photo whose camera has the point behind it.
 */
export function triangulate(observations: readonly { cam: PhotoCamera; seen: { X: number; Y: number } }[]): { point: Mm3; errors: { photo: number; mm: number }[]; behind: number[] } | null {
  if (observations.length < 2) return null;
  const rays = observations.map(({ cam, seen }) => rayOf(cam, seen));
  let widest = 0;
  for (const a of rays) for (const b of rays) widest = Math.max(widest, Math.acos(Math.min(1, Math.abs(dot(a.d, b.d)))) / DEG);
  if (widest < RAY_ANGLE_MIN) return null;
  const a = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const b = [0, 0, 0];
  for (const { o, d } of rays) {
    const dv = [d.x, d.y, d.z];
    const ov = [o.x, o.y, o.z];
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        const m = (i === j ? 1 : 0) - dv[i]! * dv[j]!;
        a[i]![j]! += m;
        b[i]! += m * ov[j]!;
      }
    }
  }
  const v = solveLinear(a, b);
  if (!v) return null;
  // Refined on the error the check measures: each photo's image distance at the point's depth, in metres.
  const residuals = (w: readonly number[]) => observations.flatMap(({ cam, seen }) => {
    const at = projectPoint(cam, { x: w[0]! * 1000, y: w[1]! * 1000, z: w[2]! * 1000 });
    return at.depth > 1 ? [((at.X - seen.X) * at.depth) / cam.focal / 1000, ((at.Y - seen.Y) * at.depth) / cam.focal / 1000] : [BEHIND, BEHIND];
  });
  const start = v.map((value) => value / 1000);
  const refined = leastSquares(start, residuals, 20);
  const w = refined.cost <= sumSq(residuals(start)) ? refined.v : start;
  const point = { x: w[0]! * 1000, y: w[1]! * 1000, z: w[2]! * 1000 };
  const behind: number[] = [];
  const errors = observations.map(({ cam, seen }) => {
    const at = projectPoint(cam, point);
    if (!(at.depth > 1)) behind.push(cam.photo);
    return { photo: cam.photo, mm: at.depth > 1 ? (Math.hypot(at.X - seen.X, at.Y - seen.Y) * at.depth) / cam.focal : Infinity };
  });
  return { point, errors, behind };
}

/** The image error of a point in a photo, mm at the point's depth (Infinity behind the camera). */
export function errorMmOf(cam: PhotoCamera, p: Mm3, seen: { X: number; Y: number }): number {
  const at = projectPoint(cam, p);
  return at.depth > 1 ? (Math.hypot(at.X - seen.X, at.Y - seen.Y) * at.depth) / cam.focal : Infinity;
}
