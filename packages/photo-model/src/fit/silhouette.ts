/**
 * OC-12 S5c: a round tube's radius from photo boundaries. LiDAR is too sparse for 1–2 cm tubes beyond about 1 m, so the
 * thickness of a thin part comes from the product mask of each photo.
 *
 * For each view and each sample point along the fitted tube's axis (the middle 70 % of every segment, away from joints
 * and caps), the axis is projected into the mask. A scanline square to the projected axis is walked outwards both ways
 * to the mask's edge. Each edge pixel's ray is a tangent of the tube, so its distance to the axis line is the radius.
 * This is the exact form of "the pixel width at the axis depth in metres": width × depth / f reads high by about
 * 1/cos θ off the principal point. The two edges are averaged, which cancels an axis fitted slightly off to one side to
 * first order. The radius is the median over every sample of every view.
 *
 * Conventions (ARKit, as `depth.ts`): the camera looks along its −z with +x right and +y up; image pixel u covers
 * [u, u + 1) with its centre at u + 0.5; intrinsics are in the colour image's pixels and are scaled to the mask's size.
 * Transforms are camera to the fit's (product) frame, 16 numbers column-major (`productFrameTransform` converts ARKit's
 * world poses).
 */
import type { FitVec3 } from './primitives.js';

export interface SilhouetteView {
  /** Row-major, `width × height`, non-zero where the product is. */
  mask: Uint8Array;
  width: number;
  height: number;
  /** The colour image's size, which the intrinsics are given in. */
  imageWidth: number;
  imageHeight: number;
  /** fx, fy, cx, cy in colour-image pixels. */
  intrinsics: readonly [number, number, number, number];
  /** Camera to the fit's frame, 16 numbers, column-major. */
  transform: readonly number[];
}

export interface SilhouetteRadius {
  /** The median radius over every accepted sample (m). */
  radius: number;
  samples: number;
  /** Views that gave at least one sample. */
  views: number;
  /** The median absolute deviation of the samples (m). */
  spread: number;
}

/** Fewer accepted samples than this give no measurement. */
export const SILHOUETTE_MIN_SAMPLES = 6;
/** Sample points per path segment, spread over its middle 70 %. */
const SAMPLES_PER_SEGMENT = 15;
/** The scanline step (px) and the run of outside pixels that ends the tube (px): a single flipped pixel is not an edge. */
const SCAN_STEP = 0.1;
const OUT_RUN = 2;
/** A tube seen within this angle of its own axis is skipped (its silhouette is a short blob). */
const MIN_VIEW_ANGLE = (30 * Math.PI) / 180;

const sub = (a: FitVec3, b: FitVec3): FitVec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: FitVec3, b: FitVec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: FitVec3, b: FitVec3): FitVec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const norm = (a: FitVec3): number => Math.sqrt(dot(a, a));

/** Throws on a malformed view (sizes, mask length, intrinsics, transform). */
export function checkSilhouetteView(view: SilhouetteView): void {
  for (const [name, v] of [['width', view.width], ['height', view.height], ['imageWidth', view.imageWidth], ['imageHeight', view.imageHeight]] as const) {
    if (!(Number.isInteger(v) && v > 0)) throw new Error(`The silhouette ${name} must be a positive integer`);
  }
  if (!(view.mask instanceof Uint8Array) || view.mask.length !== view.width * view.height) throw new Error('The mask does not match its size');
  const k = view.intrinsics;
  if (k.length !== 4 || k.some((v) => !Number.isFinite(v)) || !(k[0] > 0 && k[1] > 0)) throw new Error('The intrinsics must be four finite numbers with fx, fy > 0');
  if (view.transform.length !== 16 || view.transform.some((v) => !Number.isFinite(v))) throw new Error('The transform must be 16 finite numbers');
}

interface Camera {
  centre: FitVec3;
  /** Camera axes in the fit's frame: right, up, back (the camera looks along −back). */
  right: FitVec3;
  up: FitVec3;
  back: FitVec3;
  fx: number;
  fy: number;
  cx: number;
  cy: number;
}

function cameraOf(view: SilhouetteView): Camera {
  const m = view.transform;
  const sx = view.width / view.imageWidth;
  const sy = view.height / view.imageHeight;
  return {
    centre: { x: m[12]!, y: m[13]!, z: m[14]! },
    right: { x: m[0]!, y: m[1]!, z: m[2]! },
    up: { x: m[4]!, y: m[5]!, z: m[6]! },
    back: { x: m[8]!, y: m[9]!, z: m[10]! },
    fx: view.intrinsics[0] * sx,
    fy: view.intrinsics[1] * sy,
    cx: view.intrinsics[2] * sx,
    cy: view.intrinsics[3] * sy,
  };
}

/** A point → continuous pixel coordinates (U, V) and its depth in front of the camera; null behind it. */
function project(c: Camera, p: FitVec3): { u: number; v: number; depth: number } | null {
  const d = sub(p, c.centre);
  const depth = -dot(d, c.back);
  if (!(depth > 1e-6)) return null;
  return { u: c.cx + (c.fx * dot(d, c.right)) / depth, v: c.cy - (c.fy * dot(d, c.up)) / depth, depth };
}

/** The ray through continuous pixel (U, V), in the fit's frame (not unit). */
function ray(c: Camera, u: number, v: number): FitVec3 {
  const x = (u - c.cx) / c.fx;
  const y = -(v - c.cy) / c.fy;
  return { x: c.right.x * x + c.up.x * y - c.back.x, y: c.right.y * x + c.up.y * y - c.back.y, z: c.right.z * x + c.up.z * y - c.back.z };
}

/** The distance between the line through `o` along `d` and the line through `a` along `axis`; null when parallel. */
function lineDistance(o: FitVec3, d: FitVec3, a: FitVec3, axis: FitVec3): number | null {
  const n = cross(d, axis);
  const l = norm(n);
  if (l < 1e-12 * norm(d) * norm(axis)) return null;
  return Math.abs(dot(sub(o, a), n)) / l;
}

const inside = (view: SilhouetteView, u: number, v: number): boolean => {
  const i = Math.floor(u);
  const j = Math.floor(v);
  return i >= 0 && j >= 0 && i < view.width && j < view.height && view.mask[j * view.width + i] !== 0;
};

/** From (u, v) along (nu, nv): the distance (px) to the first run of OUT_RUN px outside the mask; null past `max`. */
function edgeAlong(view: SilhouetteView, u: number, v: number, nu: number, nv: number, max: number): number | null {
  let firstOut: number | null = null;
  for (let s = 0; s <= max; s += SCAN_STEP) {
    if (inside(view, u + s * nu, v + s * nv)) {
      firstOut = null;
      continue;
    }
    if (firstOut === null) firstOut = s;
    if (s - firstOut >= OUT_RUN) return firstOut - SCAN_STEP / 2;
  }
  return null;
}

/**
 * The radius of a tube whose axis follows `paths` (one or more polylines in the fit's frame), measured on every view's
 * mask. `maxRadius` (m) bounds the scan; a sample whose two edges differ by more than half their sum (the scan ran into
 * another part, or the tube is partly hidden) is dropped. Null when fewer than `SILHOUETTE_MIN_SAMPLES` samples remain.
 */
export function measureTubeRadius(paths: readonly (readonly FitVec3[])[], views: readonly SilhouetteView[], maxRadius = 0.05): SilhouetteRadius | null {
  for (const view of views) checkSilhouetteView(view);
  const samples: number[] = [];
  let usedViews = 0;
  for (const view of views) {
    const cam = cameraOf(view);
    let used = false;
    for (const path of paths) {
      for (let k = 0; k + 1 < path.length; k++) {
        const a = path[k] as FitVec3;
        const b = path[k + 1] as FitVec3;
        const axis = sub(b, a);
        const length = norm(axis);
        if (!(length > 0)) continue;
        for (let i = 0; i < SAMPLES_PER_SEGMENT; i++) {
          const t = 0.15 + (0.7 * (i + 0.5)) / SAMPLES_PER_SEGMENT;
          const p = { x: a.x + axis.x * t, y: a.y + axis.y * t, z: a.z + axis.z * t };
          const sight = sub(p, cam.centre);
          const along = Math.abs(dot(sight, axis)) / (norm(sight) * length);
          if (along > Math.cos(MIN_VIEW_ANGLE)) continue;
          const c = project(cam, p);
          const e = project(cam, { x: p.x + (axis.x / length) * 0.01, y: p.y + (axis.y / length) * 0.01, z: p.z + (axis.z / length) * 0.01 });
          if (!c || !e) continue;
          const du = e.u - c.u;
          const dv = e.v - c.v;
          const dl = Math.hypot(du, dv);
          if (!(dl > 0)) continue;
          // Square to the projected axis.
          const nu = -dv / dl;
          const nv = du / dl;
          if (!inside(view, c.u, c.v)) continue;
          const max = (maxRadius * Math.max(cam.fx, cam.fy)) / c.depth + 4;
          const plus = edgeAlong(view, c.u, c.v, nu, nv, max);
          const minus = edgeAlong(view, c.u, c.v, -nu, -nv, max);
          if (plus === null || minus === null) continue;
          if (Math.abs(plus - minus) > 0.5 * (plus + minus)) continue;
          const r1 = lineDistance(cam.centre, ray(cam, c.u + plus * nu, c.v + plus * nv), a, axis);
          const r2 = lineDistance(cam.centre, ray(cam, c.u - minus * nu, c.v - minus * nv), a, axis);
          if (r1 === null || r2 === null) continue;
          samples.push((r1 + r2) / 2);
          used = true;
        }
      }
    }
    if (used) usedViews += 1;
  }
  if (samples.length < SILHOUETTE_MIN_SAMPLES) return null;
  const sorted = [...samples].sort((x, y) => x - y);
  const mid = (v: readonly number[]) => (v.length % 2 ? (v[v.length >> 1] as number) : ((v[(v.length >> 1) - 1] as number) + (v[v.length >> 1] as number)) / 2);
  const radius = mid(sorted);
  const spread = mid([...samples.map((s) => Math.abs(s - radius))].sort((x, y) => x - y));
  return { radius, samples: samples.length, views: usedViews, spread };
}
