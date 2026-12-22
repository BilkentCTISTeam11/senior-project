import { bounds, type Points } from './geometry-metrics.js';
import { invertRigid, type Mat4, type MeasuredBox, transformPoints } from './gen-align.js';

/**
 * RS-03 (PR-2): visual hull + LiDAR free-space carving inside the measured box, on the CPU (no GPU, no model).
 *
 * Two jobs:
 *  1. the MEASURED points that `alignMeasured` fits the generated mesh to (yaw choice and QA residual);
 *  2. the cheap geometry fallback when the generator fails or QA rejects its mesh (before the box/template).
 * A voxel grid in the box frame (box x 1.3, floor clipped 2 cm under the box bottom) is carved by every posed GEN mask: a voxel that
 * projects into the crop but outside the mask is empty; outside the crop it is unknown and kept. With depth, voxels more than 3 cm in
 * front of the measured surface are free space and carved too. The surface voxels (an empty 26-neighbour) are the output.
 * Port of the benchmark's `rsb.py stage_geometry` (torch) with the same rules. Benchmark (synthetic, 20 objects, clean, metric Chamfer):
 * hull 4 GEN with SAM 2.1 masks 5.8 cm; hull + LiDAR free-space 3.5 cm with oracle masks, 4.5 cm with SAM 2.1 masks; box proxy 9.7 cm.
 * With SAM 2.1 masks the hull is WORSE than the box for thin objects (lamps 8.6 vs 5.2 cm, decor 6.0 vs 2.3 cm: carving removes them),
 * hence `hullQa` below. Depth (`sceneDepth`) is not captured in production yet (issue #186): every depth input here is optional.
 *
 * Camera convention (GEN metadata, `multiview.py`): camera looks along -Z, +Y up; u = cx + fx * x / -z, v = cy - fy * y / -z, in the
 * pixels of `intrinsics.width x intrinsics.height`; a mask of another resolution is sampled proportionally.
 */
export interface Intrinsics { fx: number; fy: number; cx: number; cy: number; width: number; height: number }

export interface BinaryMask { width: number; height: number; /** Row-major, non-zero = object. */ data: Uint8Array }

export interface DepthMap {
  width: number;
  height: number;
  /** Metres along the camera's -Z, row-major; 0 = unknown. */
  depth: Float32Array;
  /** ARKit confidence 0..2 per pixel (absent = all high). */
  confidence?: Uint8Array;
  /** Intrinsics of the full camera frame the depth map covers (it is resampled by width). */
  intrinsics: Intrinsics;
}

export interface PosedView {
  cameraToWorld: Mat4;
  /** Intrinsics of the crop the mask belongs to. */
  intrinsics: Intrinsics;
  mask: BinaryMask;
  depth?: DepthMap;
}

export interface HullOptions {
  /** Cells along the longest grid axis (bench: 128). */
  cells?: number;
  pad?: number;
  /** Free-space margin in front of the measured depth (m). */
  freeMargin?: number;
  minConfidence?: number;
}

export interface HullResult {
  /** Surface voxel centres in ARKit world. */
  points: Points;
  occupied: number;
  voxel: number;
  usedDepth: boolean;
  /** Views whose crop saw at least one voxel (only they carve). */
  carvingViews: number;
  /** Occupied voxels / grid voxels: near 1 means nothing was carved (a failed or all-object mask). */
  fill: number;
}

function project(m: Mat4, x: number, y: number, z: number): [number, number, number] {
  return [m[0]! * x + m[4]! * y + m[8]! * z + m[12]!, m[1]! * x + m[5]! * y + m[9]! * z + m[13]!, m[2]! * x + m[6]! * y + m[10]! * z + m[14]!];
}

export function carveHull(box: MeasuredBox, views: readonly PosedView[], opts: HullOptions = {}): HullResult {
  const cells = opts.cells ?? 128, pad = opts.pad ?? 1.3, margin = opts.freeMargin ?? 0.03, minConf = opts.minConfidence ?? 2;
  const ext = box.size.map((s) => s * pad) as [number, number, number];
  const voxel = Math.max(...ext) / cells;
  const n = ext.map((e) => Math.max(1, Math.ceil(e / voxel))) as [number, number, number];
  const total = n[0] * n[1] * n[2];
  const occ = new Uint8Array(total);
  const world = new Float64Array(total * 3);
  const floor = -box.size[1] / 2 - 0.02;
  const b2w = box.boxToWorld;
  let idx = 0;
  for (let i = 0; i < n[0]; i++) for (let j = 0; j < n[1]; j++) for (let k = 0; k < n[2]; k++, idx++) {
    const lx = (i + 0.5) * voxel - ext[0] / 2, ly = (j + 0.5) * voxel - ext[1] / 2, lz = (k + 0.5) * voxel - ext[2] / 2;
    const [wx, wy, wz] = project(b2w, lx, ly, lz);
    world[idx * 3] = wx; world[idx * 3 + 1] = wy; world[idx * 3 + 2] = wz;
    occ[idx] = ly >= floor ? 1 : 0;
  }
  let usedDepth = false;
  let carvingViews = 0;
  for (const v of views) {
    const w2c = invertRigid(v.cameraToWorld);
    const K = v.intrinsics, m = v.mask;
    const mx = m.width / K.width, my = m.height / K.height;
    const d = v.depth;
    const dsx = d ? d.width / d.intrinsics.width : 0, dsy = d ? d.height / d.intrinsics.height : 0;
    let inCrop = false;
    for (let t = 0; t < total; t++) {
      if (!occ[t]) continue;
      const [x, y, z] = project(w2c, world[t * 3]!, world[t * 3 + 1]!, world[t * 3 + 2]!);
      const zf = -z;
      if (zf <= 0) continue;
      const u = K.cx + (K.fx * x) / zf, vv = K.cy - (K.fy * y) / zf;
      if (u >= 0 && u < K.width && vv >= 0 && vv < K.height) {
        inCrop = true;
        const mu = Math.min(m.width - 1, Math.floor(u * mx)), mv = Math.min(m.height - 1, Math.floor(vv * my));
        if (!m.data[mv * m.width + mu]) { occ[t] = 0; continue; }
      }
      if (d) {
        const fu = (d.intrinsics.cx + (d.intrinsics.fx * x) / zf) * dsx, fv = (d.intrinsics.cy - (d.intrinsics.fy * y) / zf) * dsy;
        if (fu >= 0 && fu < d.width && fv >= 0 && fv < d.height) {
          const p = Math.floor(fv) * d.width + Math.floor(fu);
          const dz = d.depth[p]!;
          if (dz > 0 && (d.confidence ? d.confidence[p]! >= minConf : true)) {
            // Depth counts as used only when a valid pixel was actually compared (an empty map must not pass as "hull+depth").
            usedDepth = true;
            if (zf < dz - margin) occ[t] = 0;
          }
        }
      }
    }
    if (inCrop) carvingViews++;
  }
  const at = (i: number, j: number, k: number) => (i < 0 || j < 0 || k < 0 || i >= n[0] || j >= n[1] || k >= n[2] ? 0 : occ[(i * n[1] + j) * n[2] + k]!);
  const out: number[] = [];
  let occupied = 0;
  for (let i = 0; i < n[0]; i++) for (let j = 0; j < n[1]; j++) for (let k = 0; k < n[2]; k++) {
    const t = (i * n[1] + j) * n[2] + k;
    if (!occ[t]) continue;
    occupied++;
    let surface = false;
    for (let a = -1; a <= 1 && !surface; a++) for (let b = -1; b <= 1 && !surface; b++) for (let c = -1; c <= 1 && !surface; c++) if (!at(i + a, j + b, k + c)) surface = true;
    if (surface) out.push(world[t * 3]!, world[t * 3 + 1]!, world[t * 3 + 2]!);
  }
  return { points: Float64Array.from(out), occupied, voxel, usedDepth, carvingViews, fill: occupied / total };
}

/** LiDAR fusion: high-confidence depth pixels back-projected to world, kept inside the box (+5 cm) and above its floor (+1.5 cm). */
export function depthPoints(box: MeasuredBox, views: readonly PosedView[], minConfidence = 2): Points {
  const inv = invertRigid(box.boxToWorld);
  const out: number[] = [];
  for (const v of views) {
    const d = v.depth;
    if (!d) continue;
    const sx = d.width / d.intrinsics.width, sy = d.height / d.intrinsics.height, K = d.intrinsics;
    for (let j = 0; j < d.height; j++) for (let i = 0; i < d.width; i++) {
      const p = j * d.width + i;
      const z = d.depth[p]!;
      if (!(z > 0) || (d.confidence && d.confidence[p]! < minConfidence)) continue;
      const x = (((i + 0.5) / sx - K.cx) / K.fx) * z, y = -(((j + 0.5) / sy - K.cy) / K.fy) * z;
      const [wx, wy, wz] = project(v.cameraToWorld, x, y, -z);
      const [lx, ly, lz] = transformPoints(inv, new Float64Array([wx, wy, wz]));
      if (Math.abs(lx!) <= box.size[0] / 2 + 0.05 && Math.abs(ly!) <= box.size[1] / 2 + 0.05 && Math.abs(lz!) <= box.size[2] / 2 + 0.05 && ly! > -box.size[1] / 2 + 0.015) out.push(wx, wy, wz);
    }
  }
  return Float64Array.from(out);
}

export type MeasuredSource = 'hull+depth' | 'depth' | 'hull';

/**
 * The measured points for the alignment: hull + free-space when depth exists (the bench's signal), the hull alone without depth, LiDAR
 * points alone when the carving left < 30 points or was not really carved (< 2 views, or > 80 % of the grid still full); else none.
 */
export function measuredPoints(box: MeasuredBox, views: readonly PosedView[], opts: HullOptions & Pick<HullQaOptions, 'minViews' | 'maxFill'> = {}): { points: Points; source: MeasuredSource; hull: HullResult } | null {
  if (!views.length) return null;
  const hull = carveHull(box, views, opts);
  // An uncarved block (one view, or a failed all-object mask) carries no shape: it must not pick the turn of the generated mesh.
  const carved = hull.carvingViews >= (opts.minViews ?? 2) && hull.fill <= (opts.maxFill ?? 0.8);
  if (carved && hull.points.length / 3 >= 30) return { points: hull.points, source: hull.usedDepth ? 'hull+depth' : 'hull', hull };
  const dp = depthPoints(box, views, opts.minConfidence);
  if (dp.length / 3 >= 30) return { points: dp, source: 'depth', hull };
  return null;
}

export interface HullQaOptions {
  /** Fewer surface points than this: carving failed. */
  minPoints?: number;
  /** Every axis of the hull must reach this share of the box (thin parts carved away otherwise). Provisional. */
  minExtentRatio?: number;
  /** Categories where the bench's hull lost to the plain box (thin lamps, decor). */
  unsafeCategory?: (category: string) => boolean;
  /** At least this many views must have carved (default 2). */
  minViews?: number;
  /** More than this share of the padded grid still occupied: nothing was really carved (default 0.8). Provisional. */
  maxFill?: number;
}

export const HULL_UNSAFE = /lamp|lighting|decor|vase|plant|sculpture|candle/i;

/** Whether the hull may replace the box for this object; the reason when not. Thresholds are provisional (synthetic bench only). */
export function hullQa(box: MeasuredBox, hull: HullResult, category: string, opts: HullQaOptions = {}): { ok: true } | { ok: false; reason: 'HULL_EMPTY' | 'HULL_THIN' | 'HULL_UNCARVED' | 'HULL_UNSAFE_CATEGORY' } {
  const unsafe = opts.unsafeCategory ?? ((c: string) => HULL_UNSAFE.test(c));
  if (unsafe(category)) return { ok: false, reason: 'HULL_UNSAFE_CATEGORY' };
  if (hull.points.length / 3 < (opts.minPoints ?? 200)) return { ok: false, reason: 'HULL_EMPTY' };
  // A failed segmentation (all-object mask) or too few views leaves the padded block: that is the box, only bigger.
  if (hull.carvingViews < (opts.minViews ?? 2) || hull.fill > (opts.maxFill ?? 0.8)) return { ok: false, reason: 'HULL_UNCARVED' };
  const local = transformPoints(invertRigid(box.boxToWorld), hull.points);
  const b = bounds(local);
  const ratio = opts.minExtentRatio ?? 0.5;
  for (let k = 0; k < 3; k++) if (b.max[k]! - b.min[k]! < ratio * box.size[k]!) return { ok: false, reason: 'HULL_THIN' };
  return { ok: true };
}
