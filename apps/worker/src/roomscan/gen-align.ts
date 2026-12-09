import { bounds, nearestDistances, type Points, subsample } from './geometry-metrics.js';

/**
 * RS-03 (PR-2): metric alignment of a generated mesh (SAM 3D via fal, or any single-view generator) to the ARKit/RoomPlan box.
 *
 * Two modes, selected by `ROOMSCAN_GEN_ALIGN` (see gen-config.ts):
 *  - `measured` (new default): +Y up; the footprint is snapped to the box axes (minimum-area rectangle, 1 deg steps); among the 4
 *    axis-aligned quarter turns the one whose BOX fit lies closest to the MEASURED points (visual hull of the GEN masks, plus LiDAR
 *    free-space when depth exists) wins; then the editor's BOX fit (bottom centre to the box bottom centre, every axis stretched to the
 *    box). No azimuth is read, so M9 bugs 1 (detector azimuth in the provisional box frame) and 2 (bin-centre yaw) cannot occur here.
 *    (Without measured points the chain falls back to `legacy` with the pose-derived azimuth: bug 1 fixed, bug 2 remains there.)
 *  - `legacy` (rollback): today's `tools/m9-match gen/fit.py`: yaw = (45 deg bin + 0.5) * 45 deg, min-area snap, quarter turn when the
 *    footprint's long side disagrees with the box, BOX fit. The one change is M9 bug 3: a missing `azimuthDeg` is derived from the
 *    camera pose (`azimuthFromPose`) instead of silently becoming bin 0.
 * Benchmark (synthetic, Company OS docs/ROOMSCAN_BENCH.md, clean / occluded, metric Chamfer): legacy 4.2 / 4.3 cm; measured yaw on the
 * same call 3.1 / 3.2 cm; best of 4 GEN views 2.9 / 3.1 cm; box proxy 9.7 cm. A uniform scale instead of the BOX stretch was worse
 * (3.5-3.9 cm, 8 % dimension error), so the stretch stays. fal's returned `metadata` (scale/rotation/translation) is NOT used: 48
 * conventions were searched in the bench and none placed a mesh better than 24 cm.
 *
 * Point sets are flat [x, y, z, ...] in metres; matrices are 16 numbers, column-major (the GEN metadata's `matrixOrder`).
 */
export type Mat4 = readonly number[];
export type Vec3 = [number, number, number];

export interface MeasuredBox {
  /** Width, height, depth in metres (box-local x, y, z). */
  size: Vec3;
  /** Box-local (origin at the box centre, +Y up) to ARKit world, column-major. */
  boxToWorld: Mat4;
}

export type AlignMode = 'measured' | 'legacy';

export function transformPoints(m: Mat4, p: Points): Points {
  if (m.length !== 16) throw new Error('matrix must be 16 numbers (column-major)');
  const out = new Float64Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i]!, y = p[i + 1]!, z = p[i + 2]!;
    for (let r = 0; r < 3; r++) out[i + r] = m[r]! * x + m[4 + r]! * y + m[8 + r]! * z + m[12 + r]!;
  }
  return out;
}

/** Inverse of a rigid (rotation + translation) column-major matrix. Box poses and camera poses are rigid. */
export function invertRigid(m: Mat4): number[] {
  const out = new Array<number>(16).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out[c * 4 + r] = m[r * 4 + c]!;
  for (let r = 0; r < 3; r++) out[12 + r] = -(out[r]! * m[12]! + out[4 + r]! * m[13]! + out[8 + r]! * m[14]!);
  out[15] = 1;
  return out;
}

/** p' = Ry(a) p with x' = cos a x + sin a z, z' = -sin a x + cos a z (the convention of geometry-metrics and the bench). */
export function rotateY(p: Points, a: number): Points {
  const c = Math.cos(a), s = Math.sin(a);
  const out = new Float64Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i]!, z = p[i + 2]!;
    out[i] = c * x + s * z;
    out[i + 1] = p[i + 1]!;
    out[i + 2] = -s * x + c * z;
  }
  return out;
}

/** Rotation by `angle` about a unit `axis` (Rodrigues). */
export function rotateAbout(p: Points, axis: Vec3, angle: number): Points {
  const n = Math.hypot(...axis);
  const [ux, uy, uz] = [axis[0] / n, axis[1] / n, axis[2] / n];
  const c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
  const R = [
    c + ux * ux * t, ux * uy * t - uz * s, ux * uz * t + uy * s,
    uy * ux * t + uz * s, c + uy * uy * t, uy * uz * t - ux * s,
    uz * ux * t - uy * s, uz * uy * t + ux * s, c + uz * uz * t,
  ];
  const out = new Float64Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i]!, y = p[i + 1]!, z = p[i + 2]!;
    out[i] = R[0]! * x + R[1]! * y + R[2]! * z;
    out[i + 1] = R[3]! * x + R[4]! * y + R[5]! * z;
    out[i + 2] = R[6]! * x + R[7]! * y + R[8]! * z;
  }
  return out;
}

/**
 * The camera's pitch (radians, positive = looking down) from its ARKit pose: the camera looks along its -Z, so forward = -column 2.
 */
export function cameraPitch(cameraToWorld: Mat4): number {
  const fy = -cameraToWorld[9]!;
  return Math.asin(Math.max(-1, Math.min(1, -fy)));
}

/**
 * Gravity correction for generators that reconstruct "as seen by their own level camera" (Stable Fast 3D in the bench: 8.7 cm without,
 * 3.7 cm with it): the phone looked down by `cameraPitch`, so the mesh comes out tilted towards the camera. `tiltAxis` is the generator's
 * horizontal axis perpendicular to its viewing direction, in the generator's export frame (+Y up). SAM 3D's output was benchmarked
 * WITHOUT this step (its canonical frame is already upright), so the SAM 3D profile does not apply it.
 */
export function undoCameraPitch(p: Points, cameraToWorld: Mat4, tiltAxis: Vec3): Points {
  return rotateAbout(p, tiltAxis, -cameraPitch(cameraToWorld));
}

function centred(p: Points): Points {
  const n = p.length / 3;
  const c = [0, 0, 0];
  for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) c[k]! += p[i + k]! / n;
  const out = new Float64Array(p.length);
  for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) out[i + k] = p[i + k]! - c[k]!;
  return out;
}

/** Yaw (radians, 0..89 deg in 1 deg steps) that minimises the footprint's axis-aligned area. */
export function minAreaYaw(p: Points): number {
  let best = Infinity, bestA = 0;
  for (let deg = 0; deg < 90; deg++) {
    const a = (deg * Math.PI) / 180;
    const c = Math.cos(a), s = Math.sin(a);
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i < p.length; i += 3) {
      const x = c * p[i]! + s * p[i + 2]!, z = -s * p[i]! + c * p[i + 2]!;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
    const area = (x1 - x0) * (z1 - z0);
    if (area < best - 1e-12) { best = area; bestA = a; }
  }
  return bestA;
}

/** The editor's fit BOX in box-local metres: bottom centre onto the box's bottom centre, every axis stretched to the box. */
export function boxFitLocal(p: Points, size: Vec3): Points {
  const b = bounds(p);
  const ext = [0, 1, 2].map((k) => Math.max(b.max[k]! - b.min[k]!, 1e-6));
  const c = [(b.min[0] + b.max[0]) / 2, b.min[1], (b.min[2] + b.max[2]) / 2];
  const out = new Float64Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    out[i] = ((p[i]! - c[0]!) * size[0]) / ext[0]!;
    out[i + 1] = ((p[i + 1]! - c[1]!) * size[1]) / ext[1]! - size[1] / 2;
    out[i + 2] = ((p[i + 2]! - c[2]!) * size[2]) / ext[2]!;
  }
  return out;
}

/** Azimuth (deg, 0..360) of the camera in the SAVED box's frame, measured like iOS: atan2(x, z), +z = the object's front. */
export function azimuthFromPose(cameraToWorld: Mat4, boxToWorld: Mat4): number {
  const inv = invertRigid(boxToWorld);
  const [x, , z] = transformPoints(inv, new Float64Array([cameraToWorld[12]!, cameraToWorld[13]!, cameraToWorld[14]!]));
  const deg = (Math.atan2(x!, z!) * 180) / Math.PI;
  return ((deg % 360) + 360) % 360;
}

export interface AlignInput {
  /** Generator output in its export frame (glTF, +Y up), any scale and position. */
  points: Points;
  box: MeasuredBox;
  /** Measured points of the object in ARKit world (visual hull / LiDAR). Required for `measured`. */
  measured?: Points;
  /** Legacy only: the conditioning view's `azimuthDeg` and pose (for bug 3's fallback). */
  view?: { azimuthDeg?: number | null; cameraToWorld?: Mat4 };
}

export interface AlignResult {
  mode: AlignMode;
  /**
   * The rotation about +Y (radians, `rotateY` convention) to bake into the GLB before the editor's BOX fit. The BOX fit re-centres by
   * the bounds, so this one number is the whole placement contract for the M9 tool's fit.py (replaces `phi + snap + quarter`).
   */
  bakeYaw: number;
  /** Measured only: which quarter turn won and the mean distance (m) of the fitted mesh to the measured points, per turn. */
  turn?: number;
  residuals?: number[];
  /** Mean distance (m) of the placed mesh to the measured points (null without measured points): the QA signal. */
  residual: number | null;
  /** Placed points in ARKit world. */
  world: Points;
  /** Legacy only: the azimuth used and where it came from. */
  azimuth?: { deg: number; source: 'meta' | 'pose' };
}

const RESIDUAL_SAMPLE = 3000;

function meanDistance(from: Points, to: Points): number {
  const d = nearestDistances(subsample(from, RESIDUAL_SAMPLE), to);
  let s = 0;
  for (const v of d) s += v;
  return s / Math.max(1, d.length);
}

export function alignMeasured(input: AlignInput): AlignResult {
  const { points, box, measured } = input;
  if (!measured || measured.length < 3) throw new Error('measured alignment needs measured points');
  const mloc = transformPoints(invertRigid(box.boxToWorld), measured);
  const p0 = centred(points);
  const snap = minAreaYaw(p0);
  const base = rotateY(p0, snap);
  const residuals: number[] = [];
  let best: { r: number; k: number; loc: Points } | null = null;
  for (let k = 0; k < 4; k++) {
    const loc = boxFitLocal(rotateY(base, (k * Math.PI) / 2), box.size);
    const r = meanDistance(loc, mloc);
    residuals.push(r);
    if (!best || r < best.r || (!Number.isFinite(best.r) && Number.isFinite(r))) best = { r, k, loc };
  }
  if (!best || !Number.isFinite(best.r)) throw new Error('alignment residual is not finite');
  return {
    mode: 'measured', bakeYaw: snap + (best.k * Math.PI) / 2, turn: best.k, residuals, residual: best.r,
    world: transformPoints(box.boxToWorld, best.loc),
  };
}

export function legacyAzimuth(view: AlignInput['view'], box: MeasuredBox): { deg: number; source: 'meta' | 'pose' } {
  const az = view?.azimuthDeg;
  if (typeof az === 'number' && Number.isFinite(az)) return { deg: az, source: 'meta' };
  // M9 bug 3: `azimuth_bin8(m)` gave bin 0 without `azimuthDeg`. The pose always exists on a GEN view.
  if (view?.cameraToWorld) return { deg: azimuthFromPose(view.cameraToWorld, box.boxToWorld), source: 'pose' };
  throw new Error('legacy alignment needs azimuthDeg or the camera pose');
}

export function alignLegacy(input: AlignInput): AlignResult {
  const { points, box } = input;
  const azimuth = legacyAzimuth(input.view, box);
  const bin = ((Math.floor(azimuth.deg / 45) % 8) + 8) % 8;
  const phi = ((bin + 0.5) * 45 * Math.PI) / 180;
  let p = rotateY(points, phi);
  const snap = minAreaYaw(p);
  p = rotateY(p, snap);
  const b = bounds(p);
  const quarter = (b.max[0] - b.min[0] > b.max[2] - b.min[2]) !== (box.size[0] > box.size[2]);
  if (quarter) p = rotateY(p, Math.PI / 2);
  const loc = boxFitLocal(p, box.size);
  const residual = input.measured && input.measured.length >= 3 ? meanDistance(loc, transformPoints(invertRigid(box.boxToWorld), input.measured)) : null;
  return { mode: 'legacy', bakeYaw: phi + snap + (quarter ? Math.PI / 2 : 0), residual, world: transformPoints(box.boxToWorld, loc), azimuth };
}

export function alignGenerated(input: AlignInput, mode: AlignMode): AlignResult {
  return mode === 'legacy' ? alignLegacy(input) : alignMeasured(input);
}
