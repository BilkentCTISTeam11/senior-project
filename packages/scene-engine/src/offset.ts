import { type Vec2 } from '@keyif/scene-schema';
import { signedArea } from './polygon';

const EPSILON = 1e-9;

/**
 * Offsets a counter-clockwise simple polygon outwards. Each output vertex corresponds to
 * the input vertex at the same index and is the mitre intersection of its adjacent edges.
 * Mitres are capped at twice the requested distance to avoid spikes at very sharp corners.
 */
export function offsetPolygon(poly: readonly Vec2[], distance: number): Vec2[] {
  if (distance === 0 || poly.length < 3) return poly.map(([x, z]) => [x, z] as Vec2);

  const limit = Math.abs(distance) * 2;
  return poly.map((current, index) => {
    const previous = poly[(index + poly.length - 1) % poly.length]!;
    const next = poly[(index + 1) % poly.length]!;
    const previousDirection = unitDirection(previous, current);
    const nextDirection = unitDirection(current, next);
    const previousOutward: Vec2 = [previousDirection[1], -previousDirection[0]];
    const nextOutward: Vec2 = [nextDirection[1], -nextDirection[0]];
    const previousLine: Vec2 = [
      current[0] + previousOutward[0] * distance,
      current[1] + previousOutward[1] * distance,
    ];
    const nextLine: Vec2 = [
      current[0] + nextOutward[0] * distance,
      current[1] + nextOutward[1] * distance,
    ];
    const denominator = cross(previousDirection, nextDirection);

    let mitre: Vec2;
    if (Math.abs(denominator) < EPSILON) {
      // A straight (or invalid reversing) join has no stable line intersection.
      mitre = [
        current[0] + (previousOutward[0] + nextOutward[0]) * distance * 0.5,
        current[1] + (previousOutward[1] + nextOutward[1]) * distance * 0.5,
      ];
    } else {
      const betweenLines: Vec2 = [nextLine[0] - previousLine[0], nextLine[1] - previousLine[1]];
      const alongPrevious = cross(betweenLines, nextDirection) / denominator;
      mitre = [
        previousLine[0] + previousDirection[0] * alongPrevious,
        previousLine[1] + previousDirection[1] * alongPrevious,
      ];
    }

    const dx = mitre[0] - current[0];
    const dz = mitre[1] - current[1];
    const mitreLength = Math.hypot(dx, dz);
    if (mitreLength <= limit || mitreLength < EPSILON) return mitre;
    const scale = limit / mitreLength;
    return [current[0] + dx * scale, current[1] + dz * scale] as Vec2;
  });
}

function unitDirection(from: Vec2, to: Vec2): Vec2 {
  const dx = to[0] - from[0];
  const dz = to[1] - from[1];
  const length = Math.hypot(dx, dz);
  return length < EPSILON ? [0, 0] : [dx / length, dz / length];
}

function cross(a: Vec2, b: Vec2): number {
  return a[0] * b[1] - a[1] * b[0];
}

export type PerEdgeOffsetResult =
  | { ok: true; polygon: Vec2[] }
  | { ok: false; reason: 'PARALLEL' | 'MITRE_TOO_LONG' | 'DEGENERATE' | 'NOT_CCW' };

/**
 * LV-5e: offsets a counter-clockwise polygon INWARD, edge `i` (vertex `i` to `i + 1`) by its own
 * `distances[i]` (metres, ≥ 0 is inward). Unlike `offsetPolygon` there is no mitre cap: each output
 * vertex is the exact intersection of its two adjacent offset lines, so a face spanned by an edge and
 * its offset counterpart stays planar when it is lifted to two heights. Fails (instead of guessing)
 * when two adjacent offset lines are parallel but not the same line (collinear edges with different
 * distances, or a reversing join) and when a vertex's mitre is longer than either adjacent edge (the
 * inset would then overshoot and fold over itself).
 * COUNTER-CLOCKWISE ONLY: clockwise input returns `NOT_CCW` rather than silently offsetting outward;
 * callers pass `ensureCounterClockwise(...)`.
 */
export function offsetPolygonPerEdge(
  poly: readonly Vec2[],
  distances: readonly number[],
): PerEdgeOffsetResult {
  const n = poly.length;
  if (n < 3 || distances.length !== n) return { ok: false, reason: 'DEGENERATE' };
  if (signedArea(poly) <= 0) return { ok: false, reason: 'NOT_CCW' };
  const dir = poly.map((p, i) => unitDirection(p, poly[(i + 1) % n]!));
  const length = poly.map((p, i) => {
    const q = poly[(i + 1) % n]!;
    return Math.hypot(q[0] - p[0], q[1] - p[1]);
  });
  if (length.some((l) => l < EPSILON)) return { ok: false, reason: 'DEGENERATE' };
  // Interior is to the left of each edge of a CCW polygon.
  const normal = dir.map(([dx, dz]) => [-dz, dx] as Vec2);
  const out: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i + n - 1) % n; // edge ending at vertex i
    const b = i; // edge starting at vertex i
    const v = poly[i]!;
    const da = distances[a]!;
    const db = distances[b]!;
    const det = cross(normal[a]!, normal[b]!);
    if (Math.abs(det) < 1e-9) {
      const same = normal[a]![0] * normal[b]![0] + normal[a]![1] * normal[b]![1] > 0;
      if (!same || Math.abs(da - db) > 1e-9) return { ok: false, reason: 'PARALLEL' };
      out.push([v[0] + normal[a]![0] * da, v[1] + normal[a]![1] * da]);
      continue;
    }
    // n_a·p = n_a·v + da and n_b·p = n_b·v + db, solved with Cramer's rule.
    const ra = normal[a]![0] * v[0] + normal[a]![1] * v[1] + da;
    const rb = normal[b]![0] * v[0] + normal[b]![1] * v[1] + db;
    const p: Vec2 = [
      (ra * normal[b]![1] - rb * normal[a]![1]) / det,
      (normal[a]![0] * rb - normal[b]![0] * ra) / det,
    ];
    if (Math.hypot(p[0] - v[0], p[1] - v[1]) > Math.min(length[a]!, length[b]!) + 1e-9) {
      return { ok: false, reason: 'MITRE_TOO_LONG' };
    }
    out.push(p);
  }
  return { ok: true, polygon: out };
}
