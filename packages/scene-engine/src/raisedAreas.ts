import { MIN_HEADROOM, HEADROOM_EPSILON } from './headroom';
import { type RaisedArea, type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import {
  convexPolygonsOverlap,
  distanceToBoundary,
  footprintCorners,
  intersectionVertices,
  footprintInsidePolygon,
  polygonsOverlap,
  polygonsOverlapArea,
  type Footprint,
} from './geometry';
import { ensureCounterClockwise, pointInPolygon, polygonArea, segmentsIntersect, validatePolygon } from './polygon';
import { deriveSplitRegion } from './ceilingSplit';
import { deriveBandRegion } from './bandSplit';
import {
  HOLE_MAX_VERTICES,
  HOLE_MIN_VERTICES,
  MIN_EDGE,
  OUTLINE_MAX_VERTICES,
  RAISED_HOLES_LIMIT,
  RAISED_MAX,
  RAISED_MIN_AREA,
  RAISED_VERTEX_BUDGET,
  type AreaCaps,
} from './areaLimits';
import {
  cachedTriangles,
  normalizeHoleWinding,
  regionArea,
  regionBox,
  regionsOverlapDeep,
  sharedEdgeLength,
  strictlyInsideRing,
  type AreaRegion,
} from './areaRegion';
import { firstDuplicateId, validateAreaGroups } from './areaGroups';

export type RaisedAreaIssueCode =
  | 'TOO_MANY_RAISED_AREAS'
  | 'RAISED_AREA_OUTSIDE'
  | 'RAISED_ELEVATION_RANGE'
  | 'RAISED_HEADROOM'
  | 'RAISED_POLYGON_UNSUPPORTED'
  | 'RAISED_SPLIT_INVALID'
  | 'RAISED_POLYGON_INVALID'
  // LV-8a
  | 'RAISED_BAND_INVALID'
  | 'RAISED_BAND_LINES_CROSS'
  | 'RAISED_SHAPE_CONFLICT'
  | 'RAISED_HOLE_INVALID'
  | 'RAISED_AREAS_OVERLAP'
  | 'RAISED_NEIGHBOUR_SAME_HEIGHT'
  | 'RAISED_NO_BASE'
  | 'AREA_GROUP_INVALID'
  | 'AREA_ID_DUPLICATE'
  | 'AREA_STEP_SHAPE';

export interface RaisedAreaIssue {
  code: RaisedAreaIssueCode;
  message: string;
  areaId?: string;
  /** LV-8a: the second area of a pair issue (overlap, same height, crossing). */
  otherAreaId?: string;
}

/** Four corners in counter-clockwise XZ order. */
export function raisedAreaCorners(area: Pick<RaisedArea, 'x' | 'z' | 'width' | 'depth'>): Vec2[] {
  return [
    [area.x, area.z],
    [area.x + area.width, area.z],
    [area.x + area.width, area.z + area.depth],
    [area.x, area.z + area.depth],
  ];
}

/**
 * LV-5c: the outline of a raised or dropped-ceiling area, counter-clockwise: its `polygon` when it
 * has one, otherwise the rectangle corners. The single footprint helper for both area kinds.
 */
export function areaOutline(
  area: Pick<RaisedArea, 'x' | 'z' | 'width' | 'depth'> & { polygon?: readonly Vec2[] },
): Vec2[] {
  return area.polygon ? area.polygon.map(([x, z]) => [x, z] as Vec2) : raisedAreaCorners(area);
}

/** Shortest allowed step line (metres). */
const MIN_SPLIT_LENGTH = 0.1;

/** The stored polygon equals the derived region, shared by raised and ceiling validators (area within 1e-4 m², vertices within 1e-4 m, bounding box within 1 mm). */
export function polygonMatchesRegion(
  area: Pick<RaisedArea, 'x' | 'z' | 'width' | 'depth'> & { polygon?: readonly Vec2[] },
  derived: readonly Vec2[],
): boolean {
  const polygon = area.polygon;
  if (!polygon || validatePolygon(polygon).length > 0) return false;
  if (Math.abs(polygonArea(polygon) - polygonArea(derived)) > 1e-4) return false;
  const near = (p: Vec2, ring: readonly Vec2[]) => distanceToBoundary(p, ring) <= 1e-4;
  if (!polygon.every((p) => near(p, derived)) || !derived.every((p) => near(p, polygon))) return false;
  return boxMatches(area, polygon);
}

/**
 * `polygonMatchesRegion`, or the same match after rounding both polygons (and the rectangle fields) to 1 cm, so documents
 * saved by clients that round every point to a centimetre still validate.
 */
export function polygonMatchesRegionCm(
  area: Pick<RaisedArea, 'x' | 'z' | 'width' | 'depth'> & { polygon?: readonly Vec2[] },
  derived: readonly Vec2[],
): boolean {
  if (polygonMatchesRegion(area, derived)) return true;
  const polygon = area.polygon;
  if (!polygon) return false;
  const cm = (v: number) => Math.round(v * 100) / 100;
  const round = (ring: readonly Vec2[]) => ring.map(([x, z]) => [cm(x), cm(z)] as Vec2);
  const stored = round(polygon);
  const target = round(derived);
  if (validatePolygon(stored).length > 0) return false;
  if (Math.abs(polygonArea(stored) - polygonArea(target)) > 1e-6) return false;
  const near = (p: Vec2, ring: readonly Vec2[]) => distanceToBoundary(p, ring) <= 1e-6;
  if (!stored.every((p) => near(p, target)) || !target.every((p) => near(p, stored))) return false;
  const xs = target.map((p) => p[0]);
  const zs = target.map((p) => p[1]);
  const minX = Math.min(...xs);
  const minZ = Math.min(...zs);
  return (
    Math.abs(cm(area.x) - minX) <= 1e-6 &&
    Math.abs(cm(area.z) - minZ) <= 1e-6 &&
    Math.abs(cm(area.width) - (Math.max(...xs) - minX)) <= 0.011 &&
    Math.abs(cm(area.depth) - (Math.max(...zs) - minZ)) <= 0.011
  );
}

/** The rectangle fields are the polygon's bounding box within 1 mm. */
function boxMatches(
  area: Pick<RaisedArea, 'x' | 'z' | 'width' | 'depth'>,
  polygon: readonly Vec2[],
): boolean {
  const xs = polygon.map(([x]) => x);
  const zs = polygon.map(([, z]) => z);
  const minX = Math.min(...xs);
  const minZ = Math.min(...zs);
  return (
    Math.abs(area.x - minX) <= 0.001 &&
    Math.abs(area.z - minZ) <= 0.001 &&
    Math.abs(area.width - (Math.max(...xs) - minX)) <= 0.001 &&
    Math.abs(area.depth - (Math.max(...zs) - minZ)) <= 0.001
  );
}

/** A raised area as the readers see it. LV-8a: a `polygon` counts with or without a `split` (a free polygon / ring is supported). */
export type RaisedShape = Parameters<typeof areaOutline>[0] & {
  split?: unknown;
  bandSplit?: unknown;
  holes?: readonly (readonly Vec2[])[];
};

/**
 * The outline of a raised area as the readers use it: `areaOutline`, counter-clockwise (the riser and top
 * builders assume it). A rectangle is already counter-clockwise, so rooms without a raised side are unchanged.
 */
export function raisedOutline(area: RaisedShape): Vec2[] {
  const polygon = area.polygon;
  return polygon ? ensureCounterClockwise(areaOutline({ ...area, polygon })) : raisedAreaCorners(area);
}

/** LV-8a: the holes of a raised area, each clockwise (copies; either stored winding is accepted). Empty when none. */
export function raisedHoles(area: Pick<RaisedShape, 'holes'>): Vec2[][] {
  return normalizeHoleWinding(area.holes);
}

/** The outline minus holes of a raised area. */
export function raisedRegion(area: RaisedShape): AreaRegion {
  return { outline: raisedOutline(area), holes: raisedHoles(area) };
}

const hasHoles = (area: RaisedShape) => (area.holes?.length ?? 0) > 0;

/** True when `corners` overlaps the raised area with positive area; concave-safe when the area has a polygon, hole-aware. */
export function overlapsRaisedArea(corners: readonly Vec2[], area: RaisedShape): boolean {
  if (!area.polygon) return convexPolygonsOverlap(corners, raisedAreaCorners(area));
  const outline = raisedOutline(area);
  if (!hasHoles(area)) return polygonsOverlap(corners, outline);
  // Exact: the part of the footprint on the outline minus the part inside the holes.
  let overlap = polygonsOverlapArea(corners, outline);
  for (const hole of raisedHoles(area)) overlap -= polygonsOverlapArea(corners, hole);
  return overlap > 1e-9;
}

type PairRoom = Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight' | 'raisedAreas'>;

interface RaisedMemo {
  floorPolygon: PairRoom['floorPolygon'];
  areas: PairRoom['raisedAreas'];
  height: number;
  max: number;
  allowFree: boolean;
  issues: RaisedAreaIssue[];
}
const validateMemo = new WeakMap<object, RaisedMemo>();

/**
 * Validates the raised areas of a room. `caps.raisedMax` defaults to `RAISED_MAX` (32 since the API step); tests may inject other caps.
 * Result memoised per room object (references of floor polygon, areas and height, and the cap); a copy is returned.
 * A room with 0 or 1 plain area runs today's per-area checks and no pair loop.
 */
export function validateRaisedAreas(room: PairRoom, caps?: AreaCaps): RaisedAreaIssue[] {
  const max = caps?.raisedMax ?? RAISED_MAX;
  const allowFree = caps?.allowFreePolygons ?? max > 1;
  const memo = validateMemo.get(room);
  if (
    memo &&
    memo.floorPolygon === room.floorPolygon &&
    memo.areas === room.raisedAreas &&
    memo.height === room.ceilingHeight &&
    memo.max === max &&
    memo.allowFree === allowFree
  ) {
    return [...memo.issues];
  }
  const issues = computeRaisedIssues(room, max, allowFree);
  validateMemo.set(room, {
    floorPolygon: room.floorPolygon,
    areas: room.raisedAreas,
    height: room.ceilingHeight,
    max,
    allowFree,
    issues,
  });
  return [...issues];
}

function computeRaisedIssues(room: PairRoom, max: number, allowFree: boolean): RaisedAreaIssue[] {
  const issues: RaisedAreaIssue[] = [];
  const areas = room.raisedAreas;
  if (areas.length > max) {
    issues.push({
      code: 'TOO_MANY_RAISED_AREAS',
      message:
        max === 1 ? 'Only one raised floor area is supported.' : `At most ${max} raised floor areas are supported.`,
    });
    return issues; // over the cap: no per-area or pair work
  }
  // O(n) first: the corner total of every stored outline and hole (message says "total corners", not an area limit).
  const corners = areas.reduce(
    (s, a) => s + (a.polygon?.length ?? 4) + (a.holes ?? []).reduce((t, h) => t + h.length, 0),
    0,
  );
  if (corners > RAISED_VERTEX_BUDGET) {
    issues.push({
      code: 'TOO_MANY_RAISED_AREAS',
      message: `The raised areas have ${corners} corners in total; at most ${RAISED_VERTEX_BUDGET} are supported.`,
    });
    return issues;
  }
  const duplicate = firstDuplicateId(areas);
  if (duplicate !== undefined) {
    issues.push({ code: 'AREA_ID_DUPLICATE', message: 'Two raised areas share one id.', areaId: duplicate });
    return issues;
  }
  const regions: { id: string; area: (typeof areas)[number]; region: AreaRegion }[] = [];
  for (const area of areas) {
    const before = issues.length;
    const region = validateOneRaised(room, area, issues, allowFree);
    if (region && issues.length === before) regions.push({ id: area.id, area, region });
  }
  const groupIssues = validateAreaGroups(areas);
  for (const g of groupIssues) issues.push(g);
  if (areas.length > 1) {
    const overlapBefore = issues.length;
    validatePairs(regions, issues);
    if (issues.length === overlapBefore && regions.length === areas.length) {
      const roomArea = polygonArea(room.floorPolygon);
      const sum = regions.reduce((s, r) => s + regionArea(r.region), 0);
      if (sum >= roomArea - 1e-4) {
        issues.push({
          code: 'RAISED_NO_BASE',
          message: 'The raised areas must leave part of the base floor visible.',
          areaId: areas[0]!.id,
        });
      }
    }
  }
  return issues;
}

/** One area's own checks (today's checks plus bands, free polygons, holes). Returns its region when it has a shape. */
function validateOneRaised(
  room: PairRoom,
  area: PairRoom['raisedAreas'][number],
  issues: RaisedAreaIssue[],
  allowFree: boolean,
): AreaRegion | null {
  const push = (code: RaisedAreaIssueCode, message: string) => issues.push({ code, message, areaId: area.id });
  const holes = area.holes ?? [];
  const lineConflict = (area.split ? 1 : 0) + (area.bandSplit ? 1 : 0) > 1;
  if (lineConflict || (holes.length > 0 && (area.split || area.bandSplit || !area.polygon))) {
    push(
      'RAISED_SHAPE_CONFLICT',
      'A raised area is a rectangle, a split, a band or a polygon (with holes); it cannot be several.',
    );
    return null;
  }
  let outline: Vec2[] = raisedAreaCorners(area);
  if (area.split) {
    const length = Math.hypot(area.split.b[0] - area.split.a[0], area.split.b[1] - area.split.a[1]);
    const derived = length < MIN_SPLIT_LENGTH ? null : deriveSplitRegion(room.floorPolygon, area.split);
    if (!derived || !derived.ok) {
      push(
        'RAISED_SPLIT_INVALID',
        derived && !derived.ok ? derived.reason : 'The step line must be at least 0.10 m long.',
      );
      return null;
    }
    if (polygonArea(derived.polygon) < RAISED_MIN_AREA || derived.restArea < RAISED_MIN_AREA) {
      push('RAISED_SPLIT_INVALID', 'Both sides of the step must be at least 0.05 m².');
      return null;
    }
    // With a split the stored polygon must be the derived region; "inside the room" is then true by
    // construction, so a region snapped to 1e-6 is not rejected for sitting a hair outside a wall.
    outline = derived.polygon;
    if (!area.polygon || !polygonMatchesRegion(area, derived.polygon)) {
      push(
        'RAISED_POLYGON_INVALID',
        'The raised outline must be the region of its step line, with a matching bounding rectangle.',
      );
      return null;
    }
  } else if (area.bandSplit) {
    const band = deriveBandRegion(room.floorPolygon, area.bandSplit);
    if (!band.ok) {
      push(band.code === 'BAND_LINES_CROSS' ? 'RAISED_BAND_LINES_CROSS' : 'RAISED_BAND_INVALID', band.reason);
      return null;
    }
    outline = band.polygon;
    if (!area.polygon || !polygonMatchesRegion(area, band.polygon)) {
      push(
        'RAISED_POLYGON_INVALID',
        'The raised outline must be the region of its two step lines, with a matching bounding rectangle.',
      );
      return null;
    }
  } else if (area.polygon) {
    // A free polygon or ring (stored, scanned or imported): simple, big enough, matching its bounding rectangle.
    // With a cap of 1 (injected) a free polygon stays unsupported; the default caps (32/64) allow it.
    if (!allowFree) {
      push('RAISED_POLYGON_UNSUPPORTED', 'A raised floor area must be a rectangle.');
      return null;
    }
    const polygon = area.polygon;
    let edgesOk = true;
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i]!;
      const b = polygon[(i + 1) % polygon.length]!;
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < MIN_EDGE) edgesOk = false;
    }
    if (
      polygon.length > OUTLINE_MAX_VERTICES ||
      validatePolygon(polygon).length > 0 ||
      polygonArea(polygon) < RAISED_MIN_AREA ||
      !edgesOk ||
      !boxMatches(area, polygon)
    ) {
      push(
        'RAISED_POLYGON_INVALID',
        'A raised polygon must be a simple shape of at least 0.05 m² with edges of at least 2 cm that matches its bounding rectangle.',
      );
      return null;
    }
    outline = ensureCounterClockwise(polygon);
  }
  if (!footprintInsidePolygon(outline, room.floorPolygon)) {
    push('RAISED_AREA_OUTSIDE', 'The raised area must lie completely inside the room.');
  }
  if (holes.length > 0 && !validateAreaHoles(outline, holes, push)) return null;
  if (area.elevation < 0.02 || area.elevation > 1) {
    push('RAISED_ELEVATION_RANGE', 'Raised floor elevation must be between 0.02 m and 1.00 m.');
  }
  // Decimal centimetres can subtract to 1.7999999999999998 at the exact limit.
  if (room.ceilingHeight - area.elevation < MIN_HEADROOM - HEADROOM_EPSILON) {
    push('RAISED_HEADROOM', 'At least 1.80 m of headroom is required above the raised area.');
  }
  return { outline: ensureCounterClockwise(outline), holes: normalizeHoleWinding(holes) };
}

/** Holes: at most 8, 3-32 vertices, simple, edges >= 2 cm, >= 2 cm inside the outline, not touching each other. LV-8b: exported for the live checks of `areaEdit`. */
export function validateAreaHoles<C extends string = RaisedAreaIssueCode>(
  outline: readonly Vec2[],
  holes: readonly (readonly Vec2[])[],
  push: (code: C, message: string) => void,
  /** LV-8b: the code pushed for a failed rule; `RAISED_HOLE_INVALID` unless a ceiling area is checked. */
  holeCode: C = 'RAISED_HOLE_INVALID' as C,
): boolean {
  const bad = (message: string) => {
    push(holeCode, message);
    return false;
  };
  if (holes.length > RAISED_HOLES_LIMIT) return bad(`A ${holeCode === 'RAISED_HOLE_INVALID' ? 'raised' : 'dropped ceiling'} area can have at most ${RAISED_HOLES_LIMIT} holes.`);
  for (const h of holes) {
    if (h.length < HOLE_MIN_VERTICES || h.length > HOLE_MAX_VERTICES) {
      return bad(`A hole needs ${HOLE_MIN_VERTICES} to ${HOLE_MAX_VERTICES} corners.`);
    }
    if (validatePolygon(h).length > 0) return bad('A hole must be a simple shape.');
    for (let i = 0; i < h.length; i++) {
      const a = h[i]!;
      const b = h[(i + 1) % h.length]!;
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < MIN_EDGE) return bad('A hole has an edge shorter than 2 cm.');
    }
    for (const v of h) {
      if (!pointInPolygon(v, outline) || distanceToBoundary(v, outline) < MIN_EDGE - 1e-9) {
        return bad('A hole must lie at least 2 cm inside the outline of its area.');
      }
    }
    for (let i = 0; i < h.length; i++) {
      for (let j = 0; j < outline.length; j++) {
        if (segmentsIntersect(h[i]!, h[(i + 1) % h.length]!, outline[j]!, outline[(j + 1) % outline.length]!)) {
          return bad('A hole must lie at least 2 cm inside the outline of its area.');
        }
      }
    }
  }
  for (let a = 0; a < holes.length; a++) {
    for (let b = a + 1; b < holes.length; b++) {
      const ha = holes[a]!;
      const hb = holes[b]!;
      const touch =
        ha.some((v) => pointInPolygon(v, hb)) ||
        hb.some((v) => pointInPolygon(v, ha)) ||
        ha.some((v, i) =>
          hb.some((w, j) => segmentsIntersect(v, ha[(i + 1) % ha.length]!, w, hb[(j + 1) % hb.length]!)),
        );
      if (touch) return bad('Holes must not touch or overlap each other.');
      // Clear of each other: at least 2 cm between two holes (a ring's bar must be a real bar).
      const gap = Math.min(...ha.map((v) => distanceToBoundary(v, hb)), ...hb.map((w) => distanceToBoundary(w, ha)));
      if (gap < MIN_EDGE - 1e-9) return bad('Holes must be at least 2 cm apart.');
    }
  }
  return true;
}

const aabbOverlap = (a: ReturnType<typeof regionBox>, b: ReturnType<typeof regionBox>) =>
  a.minX < b.maxX + 0.01 && b.minX < a.maxX + 0.01 && a.minZ < b.maxZ + 0.01 && b.minZ < a.maxZ + 0.01;

/** Pair rules: overlap with positive area, and neighbours sharing an edge differing by less than 2 cm. AABB prefilter first. */
function validatePairs(
  regions: readonly { id: string; area: PairRoom['raisedAreas'][number]; region: AreaRegion }[],
  issues: RaisedAreaIssue[],
): void {
  const boxes = regions.map((r) => regionBox(r.region));
  for (let i = 0; i < regions.length; i++) {
    for (let j = i + 1; j < regions.length; j++) {
      if (!aabbOverlap(boxes[i]!, boxes[j]!)) continue;
      const a = regions[i]!;
      const b = regions[j]!;
      const ta = cachedTriangles(a.area, () => a.region);
      const tb = cachedTriangles(b.area, () => b.region);
      if (regionsOverlapDeep(a.region, ta, b.region, tb)) {
        issues.push({
          code: 'RAISED_AREAS_OVERLAP',
          message: 'Two raised areas overlap; a platform on a step needs a ring area (later).',
          areaId: a.id,
          otherAreaId: b.id,
        });
        continue;
      }
      if (Math.abs(a.area.elevation - b.area.elevation) < 0.02 - 1e-9 && sharedEdgeLength(a.region, b.region) >= 0.01) {
        issues.push({
          code: 'RAISED_NEIGHBOUR_SAME_HEIGHT',
          message: 'Two raised areas that share an edge must differ in height by at least 2 cm.',
          areaId: a.id,
          otherAreaId: b.id,
        });
      }
    }
  }
}

/**
 * LV-8h: the raised area that `floorElevationAt` reads at a point (null: the room floor). With several areas the highest
 * level wins; ties at one height go to the lexically smallest id, so the answer never depends on list order.
 */
export function raisedAreaAt<T extends RaisedArea>(areas: readonly T[], x: number, z: number): T | null {
  let best: T | null = null;
  for (const area of areas) {
    if (area.elevation <= 0) continue;
    if (best && (area.elevation < best.elevation || (area.elevation === best.elevation && area.id >= best.id))) continue;
    const polygon = area.polygon;
    if (polygon) {
      if (!pointInPolygon([x, z], polygon)) continue;
      if (area.holes && area.holes.some((h) => strictlyInsideRing([x, z], h))) continue;
      best = area;
      continue;
    }
    if (x >= area.x && x <= area.x + area.width && z >= area.z && z <= area.z + area.depth) {
      best = area;
    }
  }
  return best;
}

/** A point on an edge belongs to the raised level. With several areas the highest level wins; holes are not part of an area. */
export function floorElevationAt(
  room: Pick<RoomDocument, 'raisedAreas'>,
  x: number,
  z: number,
): number {
  let best = 0;
  for (const area of room.raisedAreas) {
    if (area.elevation <= best) continue;
    const polygon = area.polygon;
    if (polygon) {
      if (!pointInPolygon([x, z], polygon)) continue;
      if (area.holes && area.holes.some((h) => strictlyInsideRing([x, z], h))) continue;
      best = area.elevation;
      continue;
    }
    if (x >= area.x && x <= area.x + area.width && z >= area.z && z <= area.z + area.depth) {
      best = area.elevation;
    }
  }
  return best;
}

/** Items snapped flush against the step edge (within 2 mm) must not count as straddling it. */
const STEP_EDGE_TOLERANCE = 0.002;
/** LV-8h: the same 2 mm, exported for the placement engine (`FLOOR_PLACEMENT.EDGE_TOL`). */
export const EDGE_TOL = STEP_EDGE_TOLERANCE;

/**
 * LV-4m: the polygon version, a 2 mm depth rule like the rectangle path. A footprint straddles when it
 * is not wholly on the raised level within 2 mm (a corner more than 2 mm outside the region, or a region
 * vertex more than 2 mm inside the footprint: a notch) AND it reaches into the region deeper than 2 mm
 * (some vertex of footprint ∩ region lies more than 2 mm from the region's boundary). The region is
 * never offset (mitre offsets are fragile on concave outlines).
 */
const perimeterOf = (c: readonly Vec2[]) =>
  c.reduce((s, p, i) => {
    const q = c[(i + 1) % c.length]!;
    return s + Math.hypot(q[0] - p[0], q[1] - p[1]);
  }, 0);
const polygonAreaOf = (c: readonly Vec2[]) => Math.abs(polygonArea(c));

function regionNotWhollyOn(corners: readonly Vec2[], region: readonly Vec2[]): boolean {
  const tol = STEP_EDGE_TOLERANCE;
  const outside = corners.some((c) => !pointInPolygon(c, region) && distanceToBoundary(c, region) > tol);
  const notch = region.some((v) => pointInPolygon(v, corners) && distanceToBoundary(v, corners) > tol);
  if (outside || notch) return true;
  // A through-slit notch crosses the footprint with no vertex inside it: the footprint is not covered by the region.
  const footprint = ensureCounterClockwise(corners);
  return polygonsOverlapArea(footprint, region) < polygonAreaOf(footprint) - tol * perimeterOf(footprint);
}

function regionReachesInto(corners: readonly Vec2[], region: readonly Vec2[]): boolean {
  const tol = STEP_EDGE_TOLERANCE;
  return intersectionVertices(region, ensureCounterClockwise(corners)).some(
    (v) => distanceToBoundary(v, region) > tol,
  );
}

function footprintStraddlesRegion(corners: readonly Vec2[], region: readonly Vec2[]): boolean {
  return regionNotWhollyOn(corners, region) && regionReachesInto(corners, region);
}

/**
 * LV-8a: the region version for an area with holes. Same 2 mm rule as the polygon path: the footprint is not wholly on the
 * region (a corner more than 2 mm outside it, i.e. off the outline or inside a hole, or a region vertex more than 2 mm
 * inside the footprint: a notch) AND it reaches into the region deeper than 2 mm (a vertex of footprint ∩ outline more
 * than 2 mm from every ring, or an overlap area beyond the 2 mm strip around the footprint). No sampling.
 */
function holesNotWhollyOn(corners: readonly Vec2[], region: AreaRegion): boolean {
  const tol = STEP_EDGE_TOLERANCE;
  const rings = [region.outline, ...region.holes];
  const inRegion = (p: Vec2) =>
    pointInPolygon(p, region.outline) && !region.holes.some((h) => strictlyInsideRing(p, h));
  const ringDistance = (p: Vec2) => Math.min(...rings.map((r) => distanceToBoundary(p, r)));
  const outside = corners.some((c) => !inRegion(c) && ringDistance(c) > tol);
  const notch = rings.some((r) => r.some((v) => pointInPolygon(v, corners) && distanceToBoundary(v, corners) > tol));
  if (outside || notch) return true;
  // A slot hole crossing the footprint with no vertex inside it: part of the footprint is over a hole.
  const footprint = ensureCounterClockwise(corners);
  return region.holes.some((h) => polygonsOverlapArea(footprint, h) > tol * perimeterOf(footprint));
}

function holesReachesInto(corners: readonly Vec2[], region: AreaRegion): boolean {
  const tol = STEP_EDGE_TOLERANCE;
  const rings = [region.outline, ...region.holes];
  const inRegion = (p: Vec2) =>
    pointInPolygon(p, region.outline) && !region.holes.some((h) => strictlyInsideRing(p, h));
  const ringDistance = (p: Vec2) => Math.min(...rings.map((r) => distanceToBoundary(p, r)));
  const footprint = ensureCounterClockwise(corners);
  if (
    intersectionVertices(region.outline, footprint).some((v) => inRegion(v) && ringDistance(v) > tol)
  ) {
    return true;
  }
  let overlap = polygonsOverlapArea(footprint, region.outline);
  for (const h of region.holes) overlap -= polygonsOverlapArea(footprint, h);
  const perimeter = footprint.reduce((s, p, i) => {
    const q = footprint[(i + 1) % footprint.length]!;
    return s + Math.hypot(q[0] - p[0], q[1] - p[1]);
  }, 0);
  return overlap > tol * perimeter;
}

function footprintStraddlesRegionWithHoles(corners: readonly Vec2[], region: AreaRegion): boolean {
  return holesNotWhollyOn(corners, region) && holesReachesInto(corners, region);
}

/**
 * LV-8h: the first half of the straddle test: the footprint is NOT wholly on the area (a corner outside beyond 2 mm, or a ring
 * vertex inside the footprint beyond 2 mm; rectangles: the 2 mm `wholly` test). `fullyOn = !notWhollyOn`.
 */
export function notWhollyOn(corners: readonly Vec2[], area: RaisedShape): boolean {
  const tol = STEP_EDGE_TOLERANCE;
  if (area.polygon) {
    return hasHoles(area)
      ? holesNotWhollyOn(corners, raisedRegion(area))
      : regionNotWhollyOn(corners, raisedOutline(area));
  }
  const wholly = corners.every(
    ([x, z]) =>
      x >= area.x - tol &&
      x <= area.x + area.width + tol &&
      z >= area.z - tol &&
      z <= area.z + area.depth + tol,
  );
  return !wholly;
}

/**
 * LV-8h: the second half of the straddle test: the footprint reaches deeper than 2 mm into the area (rectangles: the 2 mm core
 * intersection; polygons and rings: intersection vertices and the strip-area test). `fullyOff = !reachesInto`.
 */
export function reachesInto(corners: readonly Vec2[], area: RaisedShape): boolean {
  const tol = STEP_EDGE_TOLERANCE;
  if (area.polygon) {
    return hasHoles(area)
      ? holesReachesInto(corners, raisedRegion(area))
      : regionReachesInto(corners, raisedOutline(area));
  }
  const core = raisedAreaCorners({
    ...area,
    x: area.x + tol,
    z: area.z + tol,
    width: Math.max(1e-6, area.width - 2 * tol),
    depth: Math.max(1e-6, area.depth - 2 * tol),
  });
  if (corners.some((corner) => pointInPolygon(corner, core))) return true;
  if (core.some((corner) => pointInPolygon(corner, corners))) return true;
  for (let i = 0; i < corners.length; i++) {
    for (let j = 0; j < core.length; j++) {
      if (
        segmentsIntersect(
          corners[i]!,
          corners[(i + 1) % corners.length]!,
          core[j]!,
          core[(j + 1) % core.length]!,
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

/** One raised area's straddle test: `notWhollyOn && reachesInto` (the short-circuit keeps today's cost). */
function straddlesArea(corners: readonly Vec2[], area: RaisedShape): boolean {
  return notWhollyOn(corners, area) && reachesInto(corners, area);
}

/**
 * True if the footprint overlaps a raised area's interior and is not wholly on it. Edge contact within
 * STEP_EDGE_TOLERANCE is not an overlap, from either side, so furniture can sit flush to the step. LV-8a: every area is
 * checked (not only the first), polygons and holes with exact polygon tests; a footprint spanning two neighbouring
 * levels straddles both.
 */
export function footprintTouchesBothLevels(
  room: Pick<RoomDocument, 'raisedAreas'>,
  footprint: Footprint,
): boolean {
  if (room.raisedAreas.length === 0) return false;
  const corners = footprintCorners(footprint);
  for (const area of room.raisedAreas) if (straddlesArea(corners, area)) return true;
  return false;
}
