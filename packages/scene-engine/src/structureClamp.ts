/**
 * Task 64: columns and interior walls stop a dragged item the way a room wall does. One clamp for the room outline and for the
 * structures (`room.structures`), plus the spans of a room wall that a structure blocks for a wall item.
 */
import { type RoomStructure, type Vec2 } from '@keyif/scene-schema';
import {
  convexPolygonsOverlap,
  distancePointToSegment,
  clampFootprintToPolygon,
  footprintContactSegments,
  footprintCorners,
  footprintInsidePolygon,
  nearestFeasibleCentre,
  type Footprint,
} from './geometry';
import { ensureCounterClockwise, type WallSegment } from './polygon';
import { SNAP_INSET } from './snap';
import { structureCorners } from './structures';

export interface ClearCentreOptions {
  /** Convex obstacle outlines (any winding), normally `room.structures.map((s) => structureCorners(s))`. */
  obstacles?: readonly (readonly Vec2[])[];
  /** Where the item is now. Given and valid: the result is reached by sliding from here, so it stays on this side (B2). */
  from?: { cx: number; cz: number };
}

type Centre = { cx: number; cz: number };
type Seg = readonly [Vec2, Vec2];

/** Footprint centre moves smaller than this (m) count as no move. */
const SAME = 1e-9;
/** Candidate search radius beyond the footprint's diagonal (m); a farther best result triggers a search over everything. */
const SEARCH_MARGIN = 0.5;
const MAX_SLIDES = 3;

/** A convex outline grown outward by `d` (mitred corners). */
function growConvex(outline: readonly Vec2[], d: number): Vec2[] {
  const ccw = ensureCounterClockwise(outline);
  const poly = ccw.filter((p, i) => {
    const q = ccw[(i + 1) % ccw.length]!;
    return Math.hypot(q[0] - p[0], q[1] - p[1]) > 1e-12;
  });
  if (d === 0 || poly.length < 3) return poly;
  const n = poly.length;
  const normal = (a: Vec2, b: Vec2): Vec2 => {
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    return [dz / len, -dx / len];
  };
  return poly.map((cur, i) => {
    const n1 = normal(poly[(i + n - 1) % n]!, cur);
    const n2 = normal(cur, poly[(i + 1) % n]!);
    const k = 1 + n1[0] * n2[0] + n1[1] * n2[1];
    if (k < 1e-6) return [cur[0] + n1[0] * d, cur[1] + n1[1] * d] as Vec2;
    return [cur[0] + ((n1[0] + n2[0]) * d) / k, cur[1] + ((n1[1] + n2[1]) * d) / k] as Vec2;
  });
}

interface Box {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

const boxOf = (points: readonly Vec2[], grow = 0): Box => {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const [x, z] of points) {
    if (x < minX) minX = x;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (z > maxZ) maxZ = z;
  }
  return { minX: minX - grow, minZ: minZ - grow, maxX: maxX + grow, maxZ: maxZ + grow };
};

const boxesTouch = (a: Box, b: Box) =>
  a.minX <= b.maxX && b.minX <= a.maxX && a.minZ <= b.maxZ && b.minZ <= a.maxZ;

/**
 * The nearest centre to `footprint`'s own centre whose footprint is inside `polygon` and clear of every obstacle, for a floor or
 * ceiling item being dragged.
 *
 * 1. The target itself is valid (inside the room, overlapping no obstacle outline): returned as is. This is the only way an item
 *    crosses a structure: the pointer must reach a fully free position on the other side (B2).
 * 2. The target is invalid, `from` is given and valid: collide and slide. The footprint sweeps from `from` toward the target and
 *    stops at the first contact with an obstacle (grown by `SNAP_INSET`, the clearance a room wall gets) or the room boundary, then
 *    slides along the contact edge, at most {@link MAX_SLIDES} sweeps in all. The result is reachable from `from` without entering
 *    a structure: no tunnelling through a thin wall, no jump to its far face.
 * 3. No `from`, or `from` itself invalid: the plain nearest valid candidate.
 * 4. Nothing valid: `from` if given, else the `clampFootprintToPolygon` result (validation then shows the BLOCK).
 *
 * Legacy overlap (B5): the target equals `from` and `from` is invalid: returned unchanged, so a height edit or a drop that does not
 * move the item never relocates an older design's overlapping item.
 */
export function clampFootprintClear(
  footprint: Footprint,
  polygon: readonly Vec2[],
  options: ClearCentreOptions = {},
): Centre {
  const target: Centre = { cx: footprint.cx, cz: footprint.cz };
  const raw = options.obstacles ?? [];
  // Nothing to avoid: exactly the room clamp.
  if (raw.length === 0) return clampFootprintToPolygon(footprint, polygon);

  const trueOutlines = raw.map((o) => ensureCounterClockwise(o));
  const at = (cx: number, cz: number) => footprintCorners({ ...footprint, cx, cz });
  const validAgainst = (outlines: readonly (readonly Vec2[])[]) => (cx: number, cz: number) => {
    const corners = at(cx, cz);
    if (!footprintInsidePolygon(corners, polygon)) return false;
    for (const o of outlines) if (convexPolygonsOverlap(corners, o)) return false;
    return true;
  };
  const validTrue = validAgainst(trueOutlines);
  if (validTrue(target.cx, target.cz)) return target;

  const from = options.from;
  if (from && Math.hypot(from.cx - target.cx, from.cz - target.cz) < SAME && !validTrue(from.cx, from.cz)) {
    return { cx: from.cx, cz: from.cz };
  }

  const origin = footprintCorners({ ...footprint, cx: 0, cz: 0 });
  const radius = Math.max(...origin.map(([x, z]) => Math.hypot(x, z)));
  const grownAt = (d: number) => trueOutlines.map((o) => growConvex(o, d));

  if (from && validTrue(from.cx, from.cz)) {
    // The clearance applies unless `from` already sits inside it (a free target landed within 0.5 mm of a face earlier).
    let outlines = grownAt(SNAP_INSET);
    if (!validAgainst(outlines)(from.cx, from.cz)) outlines = trueOutlines;
    const slid = slide(from, target, polygon, outlines, origin, radius, validAgainst(outlines));
    if (slid && validTrue(slid.cx, slid.cz)) return slid;
  }

  // Rule 3: plain nearest valid candidate.
  const grown = grownAt(SNAP_INSET);
  const validGrown = validAgainst(grown);
  const diag = Math.hypot(footprint.width, footprint.depth);
  const reach = diag + SEARCH_MARGIN;
  const centres: Centre[] = from ? [target, from] : [target];
  const nearest = (accept: (cx: number, cz: number) => boolean): Centre | null => {
    // Segments within `reach` of the target (or `from`) hold every candidate nearer than `reach`; a farther best result is searched
    // again over everything.
    const near = (s: Seg) => centres.some((c) => distancePointToSegment([c.cx, c.cz], s[0], s[1]) <= reach);
    const allSegments = (outlines: readonly (readonly Vec2[])[]): Seg[] => {
      const box = (c: Centre) => ({ minX: c.cx - reach, minZ: c.cz - reach, maxX: c.cx + reach, maxZ: c.cz + reach });
      const out: Seg[] = [];
      for (const poly of [polygon, ...outlines]) {
        const polyBox = boxOf(poly, radius);
        if (poly !== polygon && !centres.some((c) => boxesTouch(polyBox, box(c)))) continue;
        out.push(...footprintContactSegments(origin, poly));
      }
      return out;
    };
    const culled = allSegments(grown).filter(near);
    const first = nearestFeasibleCentre(culled, target, accept);
    if (first && Math.hypot(first.cx - target.cx, first.cz - target.cz) <= reach) return first;
    const everything = [...footprintContactSegments(origin, polygon), ...grown.flatMap((o) => footprintContactSegments(origin, o))];
    return nearestFeasibleCentre(everything, target, accept);
  };
  const found = nearest(validGrown) ?? nearest(validTrue);
  if (found) return found;
  return from ? { cx: from.cx, cz: from.cz } : clampFootprintToPolygon(footprint, polygon);
}

/**
 * Collide and slide (rule 2). Sweeps the footprint centre from `from` toward `target` against the contact segments of the room and
 * of the grown obstacles, stops at the first invalid stretch, then slides along the best contact edge, `MAX_SLIDES` sweeps at most.
 */
function slide(
  from: Centre,
  target: Centre,
  polygon: readonly Vec2[],
  outlines: readonly (readonly Vec2[])[],
  origin: readonly Vec2[],
  radius: number,
  valid: (cx: number, cz: number) => boolean,
): Centre | null {
  const travel = Math.hypot(target.cx - from.cx, target.cz - from.cz);
  const reach = travel + 0.25;
  const area: Box = { minX: target.cx - reach, minZ: target.cz - reach, maxX: target.cx + reach, maxZ: target.cz + reach };
  // Every contact segment the sweeps can meet: the slides stay within `travel` of the target.
  const segments: Seg[] = [];
  for (const poly of [polygon, ...outlines]) {
    if (poly === polygon) {
      for (let i = 0; i < poly.length; i++) {
        const edge = [poly[i]!, poly[(i + 1) % poly.length]!];
        if (boxesTouch(boxOf(edge, radius), area)) segments.push(...footprintContactSegments(origin, edge));
      }
    } else if (boxesTouch(boxOf(poly, radius), area)) {
      segments.push(...footprintContactSegments(origin, poly));
    }
  }
  const boxed = segments.map((s) => ({ s, box: boxOf(s) }));

  const sweep = (p0: Centre, p1: Centre): { t: number; point: Centre } => {
    const dx = p1.cx - p0.cx, dz = p1.cz - p0.cz;
    const length = Math.hypot(dx, dz);
    if (length < SAME) return { t: 1, point: p1 };
    const pathBox: Box = {
      minX: Math.min(p0.cx, p1.cx) - 1e-7, minZ: Math.min(p0.cz, p1.cz) - 1e-7,
      maxX: Math.max(p0.cx, p1.cx) + 1e-7, maxZ: Math.max(p0.cz, p1.cz) + 1e-7,
    };
    const ts: number[] = [0, 1];
    for (const { s, box } of boxed) {
      if (!boxesTouch(box, pathBox)) continue;
      const [a, b] = s;
      const ex = b[0] - a[0], ez = b[1] - a[1];
      const qx = a[0] - p0.cx, qz = a[1] - p0.cz;
      const cross = dx * ez - dz * ex;
      if (Math.abs(cross) < 1e-12) {
        // Parallel: only a collinear segment matters, by its two ends.
        if (Math.abs(qx * dz - qz * dx) / length > 1e-9) continue;
        for (const e of [a, b]) {
          const t = ((e[0] - p0.cx) * dx + (e[1] - p0.cz) * dz) / (length * length);
          if (t > 0 && t < 1) ts.push(t);
        }
        continue;
      }
      const t = (qx * ez - qz * ex) / cross;
      const u = (qx * dz - qz * dx) / cross;
      if (t > 0 && t < 1 && u >= -1e-9 && u <= 1 + 1e-9) ts.push(t);
    }
    ts.sort((x, y) => x - y);
    for (let i = 0; i + 1 < ts.length; i++) {
      const a = ts[i]!, b = ts[i + 1]!;
      if ((b - a) * length < 1e-9) continue;
      const m = (a + b) / 2;
      if (!valid(p0.cx + dx * m, p0.cz + dz * m)) {
        return { t: a, point: { cx: p0.cx + dx * a, cz: p0.cz + dz * a } };
      }
    }
    return { t: 1, point: p1 };
  };

  let at = from;
  for (let step = 0; step < MAX_SLIDES; step++) {
    const swept = sweep(at, target);
    at = swept.point;
    if (swept.t >= 1 || step === MAX_SLIDES - 1) break;
    // Slide along the contact edge that brings the centre nearest to the target.
    const rx = target.cx - at.cx, rz = target.cz - at.cz;
    const gap = Math.hypot(rx, rz);
    let best: Centre | null = null;
    let bestGap = gap - 1e-9;
    for (const { s } of boxed) {
      const [a, b] = s;
      if (distancePointToSegment([at.cx, at.cz], a, b) > 1e-7) continue;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-12) continue;
      const ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len;
      const along = rx * ux + rz * uz;
      if (Math.abs(along) < SAME) continue;
      const slid = sweep(at, { cx: at.cx + ux * along, cz: at.cz + uz * along }).point;
      const slidGap = Math.hypot(target.cx - slid.cx, target.cz - slid.cz);
      if (slidGap < bestGap) {
        best = slid;
        bestGap = slidGap;
      }
    }
    if (!best) break;
    // The sweep to the slid point already validated the path; the next iteration continues toward the target from there.
    at = best;
  }
  return { cx: at.cx, cz: at.cz };
}

/** Sutherland-Hodgman: a convex polygon clipped to the half plane `dot(p, n) >= c`. */
function clipHalfPlane(poly: readonly Vec2[], n: Vec2, c: number): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const da = a[0] * n[0] + a[1] * n[1] - c;
    const db = b[0] * n[0] + b[1] * n[1] - c;
    if (da >= 0) out.push(a);
    if ((da > 0 && db < 0) || (da < 0 && db > 0)) {
      const t = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

/** A structure that reaches into the strip by less than this (m) only touches it (the tolerance of `convexPolygonsOverlap`). */
const TOUCH = 1e-4;

/**
 * Part B (B7): the along-wall ranges (metres from the wall's start) where the centre of a wall item `itemWidth` wide and `depth`
 * deep cannot be, because a column or interior wall stands in the strip between the wall line and `depth` into the room. Each
 * structure's outline is clipped exactly to that strip; the blocked range is the clipped along-wall extent grown by half the item
 * width on both sides. Ranges are merged and sorted; a structure that only touches the strip blocks nothing.
 */
export function blockedWallSpans(
  wall: Pick<WallSegment, 'start' | 'dir' | 'inwardNormal'>,
  structures: readonly RoomStructure[],
  depth: number,
  itemWidth: number,
): [number, number][] {
  const n = wall.inwardNormal;
  const base = wall.start[0] * n[0] + wall.start[1] * n[1];
  const spans: [number, number][] = [];
  for (const s of structures) {
    let poly: Vec2[] = structureCorners(s);
    poly = clipHalfPlane(poly, n, base);
    if (poly.length < 3) continue;
    poly = clipHalfPlane(poly, [-n[0], -n[1]], -(base + depth));
    if (poly.length < 3) continue;
    let lo = Infinity, hi = -Infinity, near = Infinity, far = -Infinity;
    for (const p of poly) {
      const along = (p[0] - wall.start[0]) * wall.dir[0] + (p[1] - wall.start[1]) * wall.dir[1];
      const out = p[0] * n[0] + p[1] * n[1] - base;
      if (along < lo) lo = along;
      if (along > hi) hi = along;
      if (out < near) near = out;
      if (out > far) far = out;
    }
    if (hi - lo < 1e-9 || far - near < TOUCH) continue;
    spans.push([lo - itemWidth / 2, hi + itemWidth / 2]);
  }
  spans.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
    else merged.push([span[0], span[1]]);
  }
  return merged;
}
