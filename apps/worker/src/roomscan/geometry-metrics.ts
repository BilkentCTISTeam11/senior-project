/**
 * RS-01: geometry metrics for the room-scan 3D evaluation, in the two pre-registered alignment modes.
 *  - metric: the prediction is compared where the pipeline placed it (ARKit world, metres). Nothing is fitted: scale, yaw and position
 *    errors all count. This is what the user sees in the editor.
 *  - shape: the prediction is first brought to the ground truth with a gravity-aligned similarity (uniform scale from the RMS radii about
 *    the centroids, translation from the centroids, yaw from 4 starts refined by point-to-point ICP about +Y; all rotation-invariant
 *    starts, so a turned prediction gets the same scale). This isolates the shape
 *    quality from the placement. Objects are upright (ARKit gravity), so roll and pitch are not searched.
 * Point sets are flat [x, y, z, x, y, z, ...] arrays in metres. Nearest neighbours use a uniform hash grid (exact within the search
 * radius, brute force beyond it), fine for the evaluation's ~10^4 points per set.
 */
export type Points = Float64Array;

export interface PointMetrics {
  /** Mean of the two directed mean nearest-neighbour distances (metres). */
  chamfer: number;
  /** pred -> gt mean distance (accuracy) and gt -> pred (completeness). */
  accuracy: number;
  completeness: number;
  /** F-score per threshold (metres -> 0..1). */
  fscore: Record<string, number>;
}

export const DEFAULT_TAUS = [0.02, 0.05] as const;

export function pointsFrom(rows: ReadonlyArray<readonly [number, number, number]>): Points {
  const out = new Float64Array(rows.length * 3);
  rows.forEach((r, i) => { out[i * 3] = r[0]; out[i * 3 + 1] = r[1]; out[i * 3 + 2] = r[2]; });
  return out;
}

const count = (p: Points) => p.length / 3;

/** Distance from each point of `from` to its nearest point of `to`. */
export function nearestDistances(from: Points, to: Points, cell = 0.05): Float64Array {
  const n = count(to);
  if (!n) throw new Error('empty target point set');
  const key = (x: number, y: number, z: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  const grid = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    const k = key(to[i * 3]!, to[i * 3 + 1]!, to[i * 3 + 2]!);
    let bucket = grid.get(k);
    if (!bucket) grid.set(k, (bucket = []));
    bucket.push(i);
  }
  const out = new Float64Array(count(from));
  for (let j = 0; j < out.length; j++) {
    const x = from[j * 3]!, y = from[j * 3 + 1]!, z = from[j * 3 + 2]!;
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    let best = Infinity;
    // Ring 1 covers every point within `cell`; a hit there is exact only if it is within `cell`.
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const bucket = grid.get(`${cx + dx},${cy + dy},${cz + dz}`);
      if (!bucket) continue;
      for (const i of bucket) {
        const ex = to[i * 3]! - x, ey = to[i * 3 + 1]! - y, ez = to[i * 3 + 2]! - z;
        const d = ex * ex + ey * ey + ez * ez;
        if (d < best) best = d;
      }
    }
    if (best > cell * cell) {
      for (let i = 0; i < n; i++) {
        const ex = to[i * 3]! - x, ey = to[i * 3 + 1]! - y, ez = to[i * 3 + 2]! - z;
        const d = ex * ex + ey * ey + ez * ez;
        if (d < best) best = d;
      }
    }
    out[j] = Math.sqrt(best);
  }
  return out;
}

const mean = (a: Float64Array) => a.reduce((s, v) => s + v, 0) / Math.max(1, a.length);

export function pointMetrics(pred: Points, gt: Points, taus: readonly number[] = DEFAULT_TAUS): PointMetrics {
  const dp = nearestDistances(pred, gt);
  const dg = nearestDistances(gt, pred);
  const fscore: Record<string, number> = {};
  for (const t of taus) {
    const precision = dp.filter((d) => d <= t).length / dp.length;
    const recall = dg.filter((d) => d <= t).length / dg.length;
    fscore[String(t)] = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  }
  const accuracy = mean(dp), completeness = mean(dg);
  return { chamfer: (accuracy + completeness) / 2, accuracy, completeness, fscore };
}

export interface Bounds { min: [number, number, number]; max: [number, number, number] }

export function bounds(p: Points): Bounds {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k]!, p[i + k]!); max[k] = Math.max(max[k]!, p[i + k]!); }
  return { min, max };
}


/** p' = s * Ry(yaw) * (p - c) + t */
export function similarityTransform(p: Points, s: number, yaw: number, c: readonly number[], t: readonly number[]): Points {
  const out = new Float64Array(p.length);
  const co = Math.cos(yaw), si = Math.sin(yaw);
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i]! - c[0]!, y = p[i + 1]! - c[1]!, z = p[i + 2]! - c[2]!;
    out[i] = s * (co * x + si * z) + t[0]!;
    out[i + 1] = s * y + t[1]!;
    out[i + 2] = s * (-si * x + co * z) + t[2]!;
  }
  return out;
}

/** Best yaw (and translation) about +Y mapping `src` onto `dst` for paired points (closed form in the XZ plane). */
function yawProcrustes(src: Points, dst: Points): { yaw: number; t: [number, number, number] } {
  const n = count(src);
  const ms = [0, 0, 0], md = [0, 0, 0];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { ms[k]! += src[i * 3 + k]! / n; md[k]! += dst[i * 3 + k]! / n; }
  let a = 0, b = 0;
  for (let i = 0; i < n; i++) {
    const sx = src[i * 3]! - ms[0]!, sz = src[i * 3 + 2]! - ms[2]!;
    const dx = dst[i * 3]! - md[0]!, dz = dst[i * 3 + 2]! - md[2]!;
    // Ry(yaw): x' = c x + s z, z' = -s x + c z. Maximise sum(dx x' + dz z') = c (dx sx + dz sz) + s (dx sz - dz sx).
    a += dx * sx + dz * sz;
    b += dx * sz - dz * sx;
  }
  const yaw = Math.atan2(b, a);
  const co = Math.cos(yaw), si = Math.sin(yaw);
  return { yaw, t: [md[0]! - (co * ms[0]! + si * ms[2]!), md[1]! - ms[1]!, md[2]! - (-si * ms[0]! + co * ms[2]!)] };
}

/** Pairs each point of `p` with its nearest point of `q` (brute force on the given, already subsampled, sets). */
function nearestPairs(p: Points, q: Points): Points {
  const out = new Float64Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    let best = Infinity, bi = 0;
    for (let j = 0; j < q.length; j += 3) {
      const ex = q[j]! - p[i]!, ey = q[j + 1]! - p[i + 1]!, ez = q[j + 2]! - p[i + 2]!;
      const d = ex * ex + ey * ey + ez * ez;
      if (d < best) { best = d; bi = j; }
    }
    out[i] = q[bi]!; out[i + 1] = q[bi + 1]!; out[i + 2] = q[bi + 2]!;
  }
  return out;
}

export function subsample(p: Points, max: number): Points {
  const n = count(p);
  if (n <= max) return p;
  const out = new Float64Array(max * 3);
  for (let i = 0; i < max; i++) {
    const j = Math.floor((i * n) / max);
    out[i * 3] = p[j * 3]!; out[i * 3 + 1] = p[j * 3 + 1]!; out[i * 3 + 2] = p[j * 3 + 2]!;
  }
  return out;
}

export interface ShapeAlignment { scale: number; yaw: number; aligned: Points }

function centroid(p: Points): [number, number, number] {
  const c: [number, number, number] = [0, 0, 0];
  const n = count(p);
  for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) c[k] = c[k]! + p[i + k]! / n;
  return c;
}

function rmsRadius(p: Points, c: readonly number[]): number {
  let s = 0;
  for (let i = 0; i < p.length; i += 3) s += (p[i]! - c[0]!) ** 2 + (p[i + 1]! - c[1]!) ** 2 + (p[i + 2]! - c[2]!) ** 2;
  return Math.sqrt(s / Math.max(1, count(p)));
}

/** Shape mode: uniform scale by the RMS radii, centroid on centroid, best of 4 yaw starts refined by yaw-only ICP. */
export function alignShape(pred: Points, gt: Points, iterations = 20, sample = 1500): ShapeAlignment {
  const cp = centroid(pred), cg = centroid(gt);
  const scale = rmsRadius(gt, cg) / Math.max(rmsRadius(pred, cp), 1e-9);
  const gtS = subsample(gt, sample);
  let best: { err: number; yaw: number; t: [number, number, number] } | undefined;
  for (const start of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) {
    let yaw = start;
    let t: [number, number, number] = [cg[0], cg[1], cg[2]];
    const base = subsample(pred, sample);
    for (let it = 0; it < iterations; it++) {
      const moved = similarityTransform(base, scale, yaw, cp, t);
      const pairs = nearestPairs(moved, gtS);
      // Solve for the yaw/translation that maps the scaled, centred source onto the pairs.
      const src = similarityTransform(base, scale, 0, cp, [0, 0, 0]);
      const fit = yawProcrustes(src, pairs);
      yaw = fit.yaw; t = fit.t;
    }
    const err = mean(nearestDistances(similarityTransform(base, scale, yaw, cp, t), gtS));
    if (!best || err < best.err) best = { err, yaw, t };
  }
  return { scale, yaw: best!.yaw, aligned: similarityTransform(pred, scale, best!.yaw, cp, best!.t) };
}

export type AlignmentMode = 'metric' | 'shape';

export interface AlignmentResult extends PointMetrics {
  mode: AlignmentMode;
  /** Shape mode only: the fitted uniform scale and yaw (radians). */
  scale?: number;
  yaw?: number;
}

/** The metrics hook of the evaluation: the same call for both pre-registered modes. */
export function evaluateAlignment(pred: Points, gt: Points, mode: AlignmentMode, taus: readonly number[] = DEFAULT_TAUS): AlignmentResult {
  if (mode === 'metric') return { mode, ...pointMetrics(pred, gt, taus) };
  const a = alignShape(pred, gt);
  return { mode, scale: a.scale, yaw: a.yaw, ...pointMetrics(a.aligned, gt, taus) };
}

/**
 * Dimension error against the tape-measured size: the prediction is expressed in the object's frame (`worldToObject`, column-major 4x4,
 * the inverse of the ground-truth box pose) and its axis-aligned extents are compared per axis (relative error, w/h/d).
 */
export function dimensionError(pred: Points, worldToObject: readonly number[], tape: readonly [number, number, number]): { perAxis: [number, number, number]; mape: number } {
  if (worldToObject.length !== 16) throw new Error('worldToObject must be 16 numbers (column-major)');
  const m = worldToObject;
  const local = new Float64Array(pred.length);
  for (let i = 0; i < pred.length; i += 3) {
    const x = pred[i]!, y = pred[i + 1]!, z = pred[i + 2]!;
    for (let r = 0; r < 3; r++) local[i + r] = m[r]! * x + m[4 + r]! * y + m[8 + r]! * z + m[12 + r]!;
  }
  const b = bounds(local);
  const ext = [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
  const perAxis = [0, 1, 2].map((k) => Math.abs(ext[k]! - tape[k]!) / tape[k]!) as [number, number, number];
  return { perAxis, mape: (perAxis[0] + perAxis[1] + perAxis[2]) / 3 };
}
