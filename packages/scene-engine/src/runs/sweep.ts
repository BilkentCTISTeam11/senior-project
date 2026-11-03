/**
 * CV3-03 §5.3 — exact separating-axis sweep of one convex polygon along a direction past another. Used for every corner
 * offset (valid at any angle; the closed forms of §5.3 are only a test oracle inside ±5° of 90°).
 */
import type { Vec2 } from '@keyif/scene-schema';

const AXIS_EPS = 1e-12;

function axesOf(poly: readonly Vec2[], out: Vec2[]): void {
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i]!;
    const [x2, z2] = poly[(i + 1) % poly.length]!;
    const len = Math.hypot(x2 - x1, z2 - z1);
    if (len < 1e-12) continue;
    out.push([-(z2 - z1) / len, (x2 - x1) / len]);
  }
}

function project(poly: readonly Vec2[], [ax, az]: Vec2): [number, number] {
  let min = Infinity;
  let max = -Infinity;
  for (const [x, z] of poly) {
    const p = x * ax + z * az;
    if (p < min) min = p;
    if (p > max) max = p;
  }
  return [min, max];
}

/**
 * The open interval of `t` in which `moving + t·dir` overlaps `fixed` (both convex, any winding; a 2-point polygon is a
 * segment), and the `|dir·axis|` of the axis that ends it. `null` when they never overlap.
 */
export function sweepInterval(
  fixed: readonly Vec2[],
  moving: readonly Vec2[],
  dir: Vec2,
): { lo: number; hi: number; exitSlope: number } | null {
  const axes: Vec2[] = [];
  axesOf(fixed, axes);
  axesOf(moving, axes);
  let lo = -Infinity;
  let hi = Infinity;
  let exitSlope = 0;
  for (const axis of axes) {
    const [fMin, fMax] = project(fixed, axis);
    const [mMin, mMax] = project(moving, axis);
    const k = dir[0] * axis[0] + dir[1] * axis[1];
    if (Math.abs(k) < AXIS_EPS) {
      if (mMax <= fMin || mMin >= fMax) return null;
      continue;
    }
    // Overlap on this axis while mMax + k·t > fMin and mMin + k·t < fMax.
    const a = (fMin - mMax) / k;
    const b = (fMax - mMin) / k;
    const enter = Math.min(a, b);
    const exit = Math.max(a, b);
    if (enter > lo) lo = enter;
    if (exit < hi) {
      hi = exit;
      exitSlope = Math.abs(k);
    }
  }
  return lo < hi ? { lo, hi, exitSlope } : null;
}

/**
 * The smallest `t ≥ 0` at which `moving + t·dir` no longer overlaps `fixed`: 0 when they do not overlap at `t = 0`, the
 * contact distance when they do, and `+Infinity` when the sweep never clears (a collision whatever the offset).
 */
export function sweepClear(fixed: readonly Vec2[], moving: readonly Vec2[], dir: Vec2): number {
  const interval = sweepInterval(fixed, moving, dir);
  if (!interval || interval.lo >= 0 || interval.hi <= 0) return 0;
  return interval.hi;
}
