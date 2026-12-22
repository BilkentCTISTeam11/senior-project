import { describe, expect, it } from 'vitest';
import { alignShape, dimensionError, evaluateAlignment, nearestDistances, pointMetrics, type Points, similarityTransform } from './geometry-metrics';

/** Points on the surface of an axis-aligned box (w, h, d) standing on y = 0, centred in x/z: a deterministic grid on the 6 faces. */
function boxSurface(w: number, h: number, d: number, n = 12): Points {
  const rows: number[] = [];
  for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) {
    const a = i / n, b = j / n;
    rows.push((a - 0.5) * w, b * h, -d / 2, (a - 0.5) * w, b * h, d / 2); // front/back
    rows.push(-w / 2, b * h, (a - 0.5) * d, w / 2, b * h, (a - 0.5) * d); // sides
    rows.push((a - 0.5) * w, 0, (b - 0.5) * d, (a - 0.5) * w, h, (b - 0.5) * d); // bottom/top
  }
  return Float64Array.from(rows);
}

/** An L-shaped (asymmetric) object so that the yaw is identifiable. */
function lShape(): Points {
  const a = boxSurface(1.6, 0.4, 0.8, 10);
  const b = similarityTransform(boxSurface(0.6, 0.9, 0.8, 10), 1, 0, [0, 0, 0], [0.5, 0, 0]);
  const out = new Float64Array(a.length + b.length);
  out.set(a); out.set(b, a.length);
  return out;
}

describe('RS-01 geometry metrics', () => {
  it('identical sets: chamfer 0, F-score 1 (the GT vs GT self-check)', () => {
    const p = boxSurface(1, 1, 1);
    const m = pointMetrics(p, p);
    expect(m.chamfer).toBe(0);
    expect(m.fscore['0.02']).toBe(1);
    expect(m.fscore['0.05']).toBe(1);
  });

  it('a 3 cm shift: every distance is at most 3 cm, F@2cm drops, F@5cm stays 1; the hash grid agrees with brute force', () => {
    const p = boxSurface(1, 0.8, 0.6);
    const q = similarityTransform(p, 1, 0, [0, 0, 0], [0.03, 0, 0]);
    const m = pointMetrics(q, p);
    expect(m.chamfer).toBeGreaterThan(0);
    expect(m.chamfer).toBeLessThanOrEqual(0.03 + 1e-12);
    expect(m.fscore['0.05']).toBe(1);
    expect(m.fscore['0.02']).toBeLessThan(1);
    const far = similarityTransform(p, 1, 0, [0, 0, 0], [3, 0, 0]); // beyond the grid ring: brute-force fallback
    expect(Math.min(...nearestDistances(far, p))).toBeCloseTo(2, 6);
  });

  it('metric mode counts scale and yaw errors; shape mode removes them (scale by the bbox diagonal, yaw by ICP)', () => {
    const gt = lShape();
    const pred = similarityTransform(gt, 1.25, 0.6, [0, 0, 0], [0.2, 0, -0.1]);
    const metric = evaluateAlignment(pred, gt, 'metric');
    const shape = evaluateAlignment(pred, gt, 'shape');
    expect(metric.chamfer).toBeGreaterThan(0.1);
    expect(shape.chamfer).toBeLessThan(0.01);
    expect(shape.fscore['0.02']).toBeGreaterThan(0.95);
    expect(shape.scale).toBeCloseTo(1 / 1.25, 2);
    const a = alignShape(pred, gt);
    expect(Math.abs(Math.atan2(Math.sin(a.yaw + 0.6), Math.cos(a.yaw + 0.6)))).toBeLessThan(0.03);
  });

  it('the GT scaled by 1.1 has the known dimension error, measured in the object frame', () => {
    const gt = boxSurface(2, 0.9, 1);
    const yaw = 0.7;
    const placed = similarityTransform(gt, 1.1, yaw, [0, 0, 0], [1, 0, 2]);
    // worldToObject = inverse of (Ry(yaw), t = (1, 0, 2)), column-major.
    const c = Math.cos(yaw), s = Math.sin(yaw);
    // Ry(yaw) here maps x' = c x + s z, z' = -s x + c z, so its inverse rows are (c, 0, -s) and (s, 0, c).
    const inv = [c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0, -(c * 1 - s * 2), 0, -(s * 1 + c * 2), 1];
    const e = dimensionError(placed, inv, [2, 0.9, 1]);
    for (const v of e.perAxis) expect(v).toBeCloseTo(0.1, 6);
    expect(e.mape).toBeCloseTo(0.1, 6);
    expect(() => dimensionError(placed, [1, 2, 3], [1, 1, 1])).toThrow();
  });
});
