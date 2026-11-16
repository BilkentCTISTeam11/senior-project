import { MIN_HEADROOM, HEADROOM_EPSILON } from './headroom';
import {
  type CeilingArea,
  type CeilingFrame,
  type RoomDocument,
  type Vec2,
} from '@keyif/scene-schema';
import { distancePointToSegment, footprintInsidePolygon, polygonsOverlapArea } from './geometry';
import {
  ceilingFrameOpenPolygon,
  frameMaxDrop,
  frameOpenOf,
  frameProfileGeometry,
  frameSlabReason,
  hasFrameEffect,
  hasFrameProfile,
  hasThickness,
  MIN_REGION_AREA,
  SLAB_MIN_WALL_GAP,
  SLAB_REASON_TEXT,
  slabRangeIssue,
  usesCeilingFaces,
  validInset,
  type SlabReason,
} from './frameProfile';
import { offsetPolygonPerEdge } from './offset';
import {
  ensureCounterClockwise,
  pointInPolygon,
  polygonArea,
  validatePolygon,
  wallsOf,
} from './polygon';
import { areaOutline, overlapsRaisedArea, polygonMatchesRegionCm, raisedAreaCorners, validateAreaHoles } from './raisedAreas';
import { regionArea, regionTriangles } from './areaRegion';
import { ceilingAreaRegion, hasCeilingHoles, pointUnderCeilingArea, ringOverlapsRaised } from './ceilingRings';
import { deriveBandRegion } from './bandSplit';
import { CEILING_MAX, CEILING_VERTEX_BUDGET, type AreaCaps } from './areaLimits';
import { firstDuplicateId, validateAreaGroups } from './areaGroups';
import { ceilingAreaPairIssues } from './ceilingAreaPairs';
import { clipConvex } from './structureOpenings';
import { deriveSplitRegion } from './ceilingSplit';
import { ceilingSurfaceFaces, minFaceHeightAt, type CeilingMembersField } from './ceilingSurface';
import { outlineInsideRoomTolerant, wallCoveredIntervals, type WallCapQuad } from './wallCoincidence';

export type CeilingAreaIssueCode =
  | 'TOO_MANY_CEILING_AREAS'
  | 'CEILING_AREA_OUTSIDE'
  | 'CEILING_POLYGON_INVALID'
  | 'CEILING_SPLIT_INVALID'
  | 'CEILING_ELEVATION_RANGE'
  | 'CEILING_HEADROOM'
  | 'CEILING_FLOOR_HEADROOM_CONFLICT'
  | 'CEILING_FRAME_ELEVATION_RANGE'
  | 'CEILING_FRAME_HEADROOM'
  | 'CEILING_FRAME_TOO_WIDE'
  // LV-8d: a frame profile rule; the specific rule is the issue's `reason`
  | 'CEILING_FRAME_PROFILE_INVALID'
  // LV-8d-3: a slab `thickness` rule; the specific rule is the issue's `reason` (`SlabReason`)
  | 'CEILING_SLAB_INVALID'
  | 'CEILING_TRANSITION_INVALID'
  // LV-8a
  | 'CEILING_BAND_INVALID'
  | 'CEILING_BAND_LINES_CROSS'
  | 'CEILING_OVERLAP_CROSSING'
  | 'CEILING_HOLES_UNSUPPORTED'
  // LV-8b step 2
  | 'CEILING_HOLE_INVALID'
  | 'CEILING_SHAPE_CONFLICT'
  | 'AREA_GROUP_INVALID'
  | 'AREA_ID_DUPLICATE'
  | 'AREA_STEP_SHAPE';

export interface CeilingAreaIssue {
  code: CeilingAreaIssueCode;
  message: string;
  areaId?: string;
  /** LV-8a: the second area of a pair issue (crossing slopes). */
  otherAreaId?: string;
  /**
   * LV-8d: the rule behind a `CEILING_FRAME_PROFILE_INVALID` (`FrameProfileReason`) or a profile's `CEILING_FRAME_TOO_WIDE`
   * (`FrameRingReason`), or LV-8d-3 the `SlabReason` of a `CEILING_SLAB_INVALID`. Absent on every other issue, including the legacy
   * `CEILING_FRAME_TOO_WIDE`.
   */
  reason?: string;
}

/** Smallest area (m²) a dropped region, or the piece of the room a step leaves, may have. */
/** Bounding box of an outline. */
function outlineBox(outline: readonly Vec2[]): { minX: number; minZ: number; maxX: number; maxZ: number } {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of outline) {
    if (x < minX) minX = x;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (z > maxZ) maxZ = z;
  }
  return { minX, minZ, maxX, maxZ };
}

/** Shortest allowed step line (metres). */
const MIN_SPLIT_LENGTH = 0.1;

/** LV-5c: a dropped-ceiling area's outline: its polygon, or the rectangle corners. */
export function ceilingAreaOutline(
  area: Pick<CeilingArea, 'x' | 'z' | 'width' | 'depth'> & { polygon?: readonly Vec2[] },
): Vec2[] {
  return areaOutline(area);
}

/**
 * True if the area outline and a raised area overlap with positive area. LV-8a: a raised polygon (a split region, a band, a
 * ring or any free polygon, holes excluded) is compared on its TRUE outline, so a ring or L-shaped platform no longer raises a
 * false headroom conflict through its bounding rectangle.
 */
function outlineOverlapsRectangle(
  outline: readonly Vec2[],
  rect: Pick<CeilingArea, 'x' | 'z' | 'width' | 'depth'> & {
    polygon?: readonly Vec2[];
    split?: unknown;
    holes?: readonly (readonly Vec2[])[];
  },
): boolean {
  if (rect.polygon) return overlapsRaisedArea(outline, rect);
  const subject = ensureCounterClockwise(outline);
  const clipped = clipConvex(subject, raisedAreaCorners(rect));
  return clipped.length >= 3 && polygonArea(clipped) > 1e-9;
}

/**
 * The open centre left by the room's whole-perimeter ceiling frame (task 15 follow-up, "asma tavan"): `floorPolygon` inset inward
 * by `frame.width`, following the room's actual shape; `null` when there is no positive opening. LV-8d: the implementation moved to
 * `frameProfile.ts` (a leaf module) unchanged and is re-exported here, so every import path keeps working.
 */
export { ceilingFrameOpenPolygon };

/** One outline edge with the sub-intervals (metres along the edge) that do not lie on a room wall. */
export interface FreeEdge {
  start: Vec2;
  /** Unit direction; [0, 0] for a zero-length edge. */
  dir: Vec2;
  length: number;
  free: { from: number; to: number }[];
}

/**
 * LV-5e: per outline edge, the intervals not lying on a room wall (the same rule the dropped-ceiling
 * risers used inline). `poly` is the room's counter-clockwise floor polygon, `outline` the area's
 * counter-clockwise outline. A zero-length edge has no direction and no free interval.
 */
export function freeEdgeIntervals(poly: readonly Vec2[], outline: readonly Vec2[]): FreeEdge[] {
  const walls = wallsOf(poly);
  return outline.map((start, i) => {
    const end = outline[(i + 1) % outline.length]!;
    const dx = end[0] - start[0];
    const dz = end[1] - start[1];
    const length = Math.hypot(dx, dz);
    if (length < 1e-9) return { start, dir: [0, 0] as Vec2, length, free: [] };
    const dir: Vec2 = [dx / length, dz / length];
    const covered = wallCoveredIntervals(walls, start, end);
    const free: { from: number; to: number }[] = [];
    let cursor = 0;
    for (const interval of covered) {
      if (interval.from > cursor + 1e-6) free.push({ from: cursor, to: interval.from });
      cursor = Math.max(cursor, interval.to);
    }
    if (length > cursor + 1e-6) free.push({ from: cursor, to: length });
    return { start, dir, length, free };
  });
}

/**
 * LV-8c: the wall-covered intervals of a free-edge list, as the exact complement of each edge's `free` pieces (so the
 * risers and the wall caps built from them cannot overlap or leave a gap larger than the 1 µm drop tolerance).
 */
function coveredFromFree(edge: FreeEdge): { from: number; to: number }[] {
  const covered: { from: number; to: number }[] = [];
  if (edge.length < 1e-9) return covered;
  let cursor = 0;
  for (const piece of edge.free) {
    if (piece.from > cursor + 1e-6) covered.push({ from: cursor, to: piece.from });
    cursor = Math.max(cursor, piece.to);
  }
  if (edge.length > cursor + 1e-6) covered.push({ from: cursor, to: edge.length });
  return covered;
}

/**
 * LV-8d-3: why an area's `thickness` is refused by the area alone (no room needed): `THICKNESS_RANGE`, `SLAB_ON_SLOPE` (a `transition`),
 * `SLAB_ON_RING` (`holes`), `SLAB_ON_SPLIT` (`split` / `bandSplit`); `null` when there is no thickness or it is fine. The wall gap
 * and the overlap rules need the room and are validator checks only (`validateCeilingAreas`).
 */
export function areaSlabReason(
  area: Pick<CeilingArea, 'elevation'> & { thickness?: unknown; transition?: unknown; holes?: readonly unknown[]; split?: unknown; bandSplit?: unknown },
): SlabReason | null {
  if (!hasThickness(area.thickness)) return null;
  if (slabRangeIssue(area.thickness, area.elevation)) return 'THICKNESS_RANGE';
  if (area.transition) return 'SLAB_ON_SLOPE';
  if (hasCeilingHoles(area)) return 'SLAB_ON_RING';
  if (area.split || area.bandSplit) return 'SLAB_ON_SPLIT';
  return null;
}

/**
 * LV-8d-3: the thickness a mesh reader draws a slab with, or `undefined` for a solid drop: the area has a `thickness` that
 * {@link areaSlabReason} accepts. A refused thickness is drawn as the solid twin (validation reports it), so a slab never lacks a
 * riser. Wall gap and overlap are not part of this predicate: a slab at a wall is still drawn (with a `thickness`-high cap).
 */
export function areaSlabThickness(
  area: Pick<CeilingArea, 'elevation'> & { thickness?: unknown; transition?: unknown; holes?: readonly unknown[]; split?: unknown; bandSplit?: unknown },
): number | undefined {
  return areaSlabReason(area) === null && hasThickness(area.thickness) ? (area.thickness as number) : undefined;
}

/** The smallest distance between two simple polygon outlines that do not cross (area inside the room), measured both ways. */
function outlineDistance(a: readonly Vec2[], b: readonly Vec2[]): number {
  let best = Infinity;
  for (const [p, q] of [[a, b], [b, a]] as const)
    for (const pt of p) for (let i = 0; i < q.length; i++) best = Math.min(best, distancePointToSegment(pt, q[i]!, q[(i + 1) % q.length]!));
  return best;
}

/** Positive overlap area of two areas, holes subtracted (a ring only covers its outline minus its holes). */
function areasOverlap(a: CeilingArea, b: CeilingArea): boolean {
  const oa = ceilingAreaOutline(a);
  const ob = ceilingAreaOutline(b);
  if (polygonsOverlapArea(oa, ob) <= 1e-9) return false;
  let covered = polygonsOverlapArea(oa, ob);
  for (const hole of b.holes ?? []) covered -= polygonsOverlapArea(oa, hole);
  for (const hole of a.holes ?? []) covered -= polygonsOverlapArea(ob, hole);
  return covered > 1e-9;
}

/**
 * LV-8c: the faces that close a dropped ceiling area where it meets a wall (the risers omit those edge portions on the
 * assumption the wall hides them, which a faded wall does not). The same branches as `extrudeRoom`: a valid CHAMFER, a
 * valid FULL split (never on the cut), else the vertical step. Each quad lies on the wall's inner face and carries the
 * normal into the room. `poly` is the room's counter-clockwise floor polygon, `h` the full ceiling height.
 */
export function droppedCeilingWallCaps(
  poly: readonly Vec2[],
  area: CeilingArea,
  h: number,
): WallCapQuad[] {
  const caps: WallCapQuad[] = [];
  const droppedY = h - area.elevation;
  const inward = (dir: Vec2): Vec2 => [-dir[1], dir[0]];
  const chamfer =
    area.transition?.kind === 'CHAMFER' ? chamferGeometry(poly, area, area.transition.run) : null;
  if (chamfer?.ok) {
    const { outline, flat, freeEdge } = chamfer;
    const n = outline.length;
    for (let i = 0; i < n; i++) {
      if (freeEdge[i]) continue;
      const a = outline[i]!;
      const b = outline[(i + 1) % n]!;
      const fa = flat[i]!;
      const fb = flat[(i + 1) % n]!;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-9) continue;
      const dir: Vec2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
      // `flat[i]` always lies on this wall edge's own line (its offset is 0), so the face is the trapezoid between the
      // two inclined band ends, in the wall plane.
      caps.push({
        points: [[a[0], h, a[1]], [b[0], h, b[1]], [fb[0], droppedY, fb[1]], [fa[0], droppedY, fa[1]]],
        normal: inward(dir),
      });
    }
    return caps;
  }
  const full = area.transition?.kind === 'FULL' ? fullSplitGeometry(poly, area, h) : null;
  const outline = full?.ok ? full.outline : ensureCounterClockwise(ceilingAreaOutline(area));
  const edges = freeEdgeIntervals(poly, outline);
  // LV-8d-3: a slab (never with a transition or a split, so only on this plain path) meets the wall with a cap of its own thickness,
  // from the soffit to the slab's top; there is no riser to the ceiling above it.
  const slab = areaSlabThickness(area);
  const topY = slab !== undefined ? droppedY + slab : h;
  edges.forEach((edge, i) => {
    if (full?.ok && full.onCut[i]) return;
    const yAt = (t: number) =>
      full?.ok
        ? full.ys[i]! + (full.ys[(i + 1) % outline.length]! - full.ys[i]!) * (t / edge.length)
        : droppedY;
    for (const c of coveredFromFree(edge)) {
      const y0 = yAt(c.from);
      const y1 = yAt(c.to);
      if (topY - y0 < 1e-9 && topY - y1 < 1e-9) continue;
      const p = (t: number, y: number): [number, number, number] => [
        edge.start[0] + edge.dir[0] * t,
        y,
        edge.start[1] + edge.dir[1] * t,
      ];
      caps.push({ points: [p(c.from, topY), p(c.to, topY), p(c.to, y1), p(c.from, y0)], normal: inward(edge.dir) });
    }
  });
  return caps;
}

/** Chamfer face angle limits (degrees) and the shortest run (metres). Exported so the editor can explain them. */
export const CHAMFER_MIN_ANGLE = 5;
export const CHAMFER_MAX_ANGLE = 85;
export const CHAMFER_MIN_RUN = 0.02;

/**
 * Pair `flat[i]` with `outline[i]` of THIS result, never with the stored `area.polygon`: the outline is
 * made counter-clockwise, so the stored polygon may be in the reverse order.
 */
export type ChamferResult =
  | {
      ok: true;
      /** Counter-clockwise area outline, at the full ceiling height. */
      outline: Vec2[];
      /** Flat remainder at full drop; `flat[i]` is the offset counterpart of `outline[i]`. */
      flat: Vec2[];
      /** Per outline edge: true when it is free (gets an inclined band). */
      freeEdge: boolean[];
    }
  | { ok: false; reason: string };

/**
 * LV-5e: the CHAMFER geometry of a dropped area, or why it is invalid. Every wholly free edge gets
 * a band of horizontal width `run`; wall edges get none. Partly-free edges are rejected in v1.
 */
export function chamferGeometry(
  floorPolygon: readonly Vec2[],
  area: Pick<CeilingArea, 'x' | 'z' | 'width' | 'depth' | 'elevation'> & {
    polygon?: readonly Vec2[];
  },
  run: number,
): ChamferResult {
  const fail = (reason: string): ChamferResult => ({ ok: false, reason });
  if (!(run >= CHAMFER_MIN_RUN)) return fail('The slope width must be at least 2 cm.');
  const angle = (Math.atan2(area.elevation, run) * 180) / Math.PI;
  if (angle < CHAMFER_MIN_ANGLE - 1e-9 || angle > CHAMFER_MAX_ANGLE + 1e-9) {
    return fail('The slope angle must be between 5° and 85°.');
  }
  const outline = ensureCounterClockwise(ceilingAreaOutline(area));
  const edges = freeEdgeIntervals(ensureCounterClockwise(floorPolygon), outline);
  const freeEdge: boolean[] = [];
  for (const edge of edges) {
    if (edge.length < 1e-9) return fail('The outline has a zero-length edge.');
    const whole = edge.free.length === 1 && edge.free[0]!.from < 1e-6 && edge.free[0]!.to > edge.length - 1e-6;
    if (edge.free.length > 0 && !whole) return fail('An edge lies partly on a wall; slope not supported.');
    freeEdge.push(whole);
  }
  if (!freeEdge.some(Boolean)) return fail('No free edge to slope.');
  const inset = offsetPolygonPerEdge(
    outline,
    freeEdge.map((f) => (f ? run : 0)),
  );
  if (!inset.ok) {
    return fail(
      inset.reason === 'PARALLEL'
        ? 'The slope cannot follow straight-on edges where one is on a wall and the next is free.'
        : inset.reason === 'MITRE_TOO_LONG'
          ? 'The slope is too wide for a corner of this shape.'
          : 'The slope does not fit this shape.',
    );
  }
  const flat = inset.polygon;
  const n = outline.length;
  for (let i = 0; i < n; i++) {
    const [sx, sz] = outline[(i + 1) % n]!;
    const [px, pz] = outline[i]!;
    const [ox, oz] = flat[(i + 1) % n]!;
    const [ix, iz] = flat[i]!;
    if ((sx - px) * (ox - ix) + (sz - pz) * (oz - iz) <= 1e-9) {
      return fail('The slope is wider than the area.');
    }
  }
  if (
    validatePolygon(flat).length > 0 ||
    polygonArea(flat) < MIN_REGION_AREA ||
    !footprintInsidePolygon(flat, outline)
  ) {
    return fail('The slope leaves no valid flat part.');
  }
  return { ok: true, outline, flat, freeEdge };
}

/** FULL slope limits (metres, degrees). Exported so the editor can explain them. */
export const FULL_MIN_DEPTH = 0.1;
export const FULL_MIN_ANGLE = 2;
/** Tolerance (metres) for a vertex on the step line / behind it. */
const FULL_SIGN_EPS = 1e-5;

export type FullSplitResult =
  | {
      ok: true;
      /** Counter-clockwise region outline. */
      outline: Vec2[];
      /** Per vertex: signed distance to the step line, positive on `side` (0 on the cut). */
      d: number[];
      dMax: number;
      /** Ceiling height of each outline vertex: `h - elevation * d / dMax`. */
      ys: number[];
      /** Per outline edge: true when the edge lies on the step line (no riser there). */
      onCut: boolean[];
    }
  | { ok: false; reason: string };

/**
 * LV-5e-m1c: the FULL slope of a split area, one plane from the cut (full height) to the farthest
 * vertex of the region (full drop), or why it is invalid. `d` is the signed perpendicular distance
 * to the infinite line a-b, positive on `split.side` (the sign convention of `deriveSplitRegion`).
 */
export function fullSplitGeometry(
  floorPolygon: readonly Vec2[],
  area: Pick<CeilingArea, 'x' | 'z' | 'width' | 'depth' | 'elevation' | 'split'> & {
    polygon?: readonly Vec2[];
  },
  ceilingHeight: number,
): FullSplitResult {
  const fail = (reason: string): FullSplitResult => ({ ok: false, reason });
  const split = area.split;
  if (!split) return fail('A fully sloped ceiling needs a straight step line.');
  const length = Math.hypot(split.b[0] - split.a[0], split.b[1] - split.a[1]);
  if (length < MIN_SPLIT_LENGTH) return fail('The ceiling step line must be at least 0.10 m long.');
  const derived = deriveSplitRegion(floorPolygon, split);
  if (!derived.ok) return fail(derived.reason);
  // The derived region, never the stored polygon, so a stale polygon cannot render FULL on the wrong region.
  const outline = ensureCounterClockwise(derived.polygon);
  const dx = split.b[0] - split.a[0];
  const dz = split.b[1] - split.a[1];
  const d = outline.map(
    (p) => (split.side * (dx * (p[1] - split.a[1]) - dz * (p[0] - split.a[0]))) / length,
  );
  if (d.some((v) => v < -FULL_SIGN_EPS)) {
    return fail('Part of this region lies behind the step line; a full slope does not fit this shape.');
  }
  const dMax = Math.max(...d);
  if (dMax < FULL_MIN_DEPTH) return fail('The sloped part must be at least 0.10 m deep.');
  const angle = (Math.atan2(area.elevation, dMax) * 180) / Math.PI;
  if (angle < FULL_MIN_ANGLE - 1e-9) {
    return fail('The slope angle must be at least 2°; use a smaller area or a bigger drop.');
  }
  const n = outline.length;
  const onCut = outline.map(
    (_, i) => Math.abs(d[i]!) <= FULL_SIGN_EPS && Math.abs(d[(i + 1) % n]!) <= FULL_SIGN_EPS,
  );
  return {
    ok: true,
    outline,
    d,
    dMax,
    ys: d.map((v) => ceilingHeight - (area.elevation * Math.max(0, v)) / dMax),
    onCut,
  };
}

export type FrameTransitionResult =
  | {
      ok: true;
      kind: 'FULL' | 'CHAMFER';
      /** Counter-clockwise room polygon. */
      poly: Vec2[];
      /** Open centre (exact inset by `width`); `open[i]` is the counterpart of `poly[i]`. */
      open: Vec2[];
      /** CHAMFER only: the inset by `width - run`, where the flat ring ends. */
      mid?: Vec2[];
    }
  | { ok: false; reason: string };

/**
 * LV-5e-m1c: the exact (uncapped) geometry of a ceiling frame with a transition, or why it is
 * invalid. Uses `offsetPolygonPerEdge`, so every ring quad is planar; a room with a corner sharper
 * than about 60° (exact mitre longer than its edges) is rejected here while the legacy frame
 * (`ceilingFrameOpenPolygon`) keeps working.
 */
export function ceilingFrameTransitionGeometry(
  floorPolygon: readonly Vec2[],
  frame: Pick<CeilingFrame, 'width' | 'elevation' | 'transition'>,
): FrameTransitionResult {
  const fail = (reason: string): FrameTransitionResult => ({ ok: false, reason });
  const transition = frame.transition;
  if (!transition) return fail('The ceiling frame has no transition.');
  if (!(frame.width > 0)) return fail('The ceiling frame border must leave an open centre.');
  const poly = ensureCounterClockwise(floorPolygon);
  const insetBy = (distance: number) =>
    offsetPolygonPerEdge(poly, poly.map(() => distance));
  const shapeReason = (reason: string) =>
    reason === 'MITRE_TOO_LONG'
      ? 'The slope is too wide for a sharp corner of this room.'
      : 'The slope does not fit this room shape.';
  let run = frame.width;
  if (transition.kind === 'CHAMFER') {
    run = transition.run;
    if (!(run >= CHAMFER_MIN_RUN)) return fail('The slope width must be at least 2 cm.');
    if (!(run < frame.width)) return fail('The slope must be narrower than the ceiling frame border.');
    const angle = (Math.atan2(frame.elevation, run) * 180) / Math.PI;
    if (angle < CHAMFER_MIN_ANGLE - 1e-9 || angle > CHAMFER_MAX_ANGLE + 1e-9) {
      return fail('The slope angle must be between 5° and 85°.');
    }
  }
  const open = insetBy(frame.width);
  if (!open.ok) return fail(shapeReason(open.reason));
  if (!validInset(poly, open.polygon)) return fail('The ceiling frame border must leave an open centre.');
  if (transition.kind === 'FULL') {
    if ((Math.atan2(frame.elevation, frame.width) * 180) / Math.PI < FULL_MIN_ANGLE - 1e-9) {
      return fail('The slope angle must be at least 2°; use a narrower border or a bigger drop.');
    }
    return { ok: true, kind: 'FULL', poly, open: open.polygon };
  }
  const mid = insetBy(frame.width - run);
  if (!mid.ok) return fail(shapeReason(mid.reason));
  if (!validInset(poly, mid.polygon)) return fail('The slope does not fit this room shape.');
  return { ok: true, kind: 'CHAMFER', poly, open: open.polygon, mid: mid.polygon };
}

/**
 * Symmetric to `validateRaisedAreas` (task 03/13): at most one dropped-ceiling rectangle, inside the
 * room, `elevation` (how far it drops) in [0.02, 1.00] m, and at least 1.80 m of headroom under it —
 * against the flat floor, same as a raised floor area's headroom is checked against the flat
 * ceiling. A dropped ceiling area may sit independently of any raised floor area (task 15, decision
 * 3); where the two overlap in plan, though, headroom is checked between them directly (decision 2)
 * rather than each against the room's own flat opposite surface, since that is the real gap there.
 * The whole-room ceiling frame (task 15 follow-up) is validated separately, since it is not one of
 * `room.ceilingAreas` — it has no position/size of its own, only a border width and a drop.
 */
type CeilingValidateRoom = Pick<
  RoomDocument,
  'floorPolygon' | 'ceilingHeight' | 'ceilingAreas' | 'raisedAreas' | 'ceilingFrame'
>;

const ceilingMemo = new WeakMap<
  object,
  {
    floorPolygon: CeilingValidateRoom['floorPolygon'];
    areas: CeilingValidateRoom['ceilingAreas'];
    raised: CeilingValidateRoom['raisedAreas'];
    frame: CeilingValidateRoom['ceilingFrame'];
    height: number;
    max: number;
    allowHoles: boolean;
    issues: CeilingAreaIssue[];
  }
>();

/**
 * LV-8a: `caps.ceilingMax` defaults to `CEILING_MAX` (64); tests may inject another cap. The result is memoised per room object
 * (a copy is returned). With two or more areas, bands, the slope pair rule (`ceilingAreaPairIssues`) and the ceiling-vs-raised
 * headroom loop (AABB prefilter) apply; a room with 0 or 1 area takes today's path.
 */
export function validateCeilingAreas(room: CeilingValidateRoom, caps?: AreaCaps): CeilingAreaIssue[] {
  const max = caps?.ceilingMax ?? CEILING_MAX;
  const allowHoles = caps?.allowCeilingHoles ?? max > 1;
  const memo = ceilingMemo.get(room);
  if (
    memo &&
    memo.floorPolygon === room.floorPolygon &&
    memo.areas === room.ceilingAreas &&
    memo.raised === room.raisedAreas &&
    memo.frame === room.ceilingFrame &&
    memo.height === room.ceilingHeight &&
    memo.max === max &&
    memo.allowHoles === allowHoles
  ) {
    return [...memo.issues];
  }
  const issues = computeCeilingIssues(room, max, allowHoles);
  ceilingMemo.set(room, {
    floorPolygon: room.floorPolygon,
    areas: room.ceilingAreas,
    raised: room.raisedAreas,
    frame: room.ceilingFrame,
    height: room.ceilingHeight,
    max,
    allowHoles,
    issues,
  });
  return [...issues];
}

function computeCeilingIssues(room: CeilingValidateRoom, max: number, allowHoles: boolean): CeilingAreaIssue[] {
  const issues: CeilingAreaIssue[] = [];
  if (room.ceilingAreas.length > max) {
    issues.push({
      code: 'TOO_MANY_CEILING_AREAS',
      message:
        max === 1
          ? 'Only one dropped ceiling area is supported.'
          : `At most ${max} dropped ceiling areas are supported.`,
    });
    return issues; // over the cap: no per-area or pair work
  }
  // O(n) first: the corner total of every stored outline and hole (LV-8b: a ring's holes count).
  const corners = room.ceilingAreas.reduce(
    (sum, a) => sum + (a.polygon?.length ?? 4) + (a.holes ?? []).reduce((t, h) => t + h.length, 0),
    0,
  );
  if (corners > CEILING_VERTEX_BUDGET) {
    issues.push({
      code: 'TOO_MANY_CEILING_AREAS',
      message: `The dropped ceiling areas have ${corners} corners in total; at most ${CEILING_VERTEX_BUDGET} are supported.`,
    });
    return issues;
  }
  const duplicate = firstDuplicateId(room.ceilingAreas);
  if (duplicate !== undefined) {
    issues.push({ code: 'AREA_ID_DUPLICATE', message: 'Two dropped ceiling areas share one id.', areaId: duplicate });
    return issues;
  }
  for (const area of room.ceilingAreas) {
    const issuesBefore = issues.length;
    const outline = ceilingAreaOutline(area);
    if (area.polygon) {
      const shape = validatePolygon(area.polygon);
      const xs = area.polygon.map(([x]) => x);
      const zs = area.polygon.map(([, z]) => z);
      const minX = Math.min(...xs);
      const minZ = Math.min(...zs);
      // The rectangle fields must be the polygon's bounding box (within 1 mm).
      const boxMismatch =
        Math.abs(area.x - minX) > 0.001 ||
        Math.abs(area.z - minZ) > 0.001 ||
        Math.abs(area.width - (Math.max(...xs) - minX)) > 0.001 ||
        Math.abs(area.depth - (Math.max(...zs) - minZ)) > 0.001;
      if (shape.length > 0 || polygonArea(area.polygon) < MIN_REGION_AREA || boxMismatch) {
        issues.push({
          code: 'CEILING_POLYGON_INVALID',
          message: 'The dropped ceiling outline must be a simple shape of at least 0.05 m² that matches its bounding rectangle.',
          areaId: area.id,
        });
      }
    }
    if (area.split) {
      const length = Math.hypot(area.split.b[0] - area.split.a[0], area.split.b[1] - area.split.a[1]);
      const derived = length < MIN_SPLIT_LENGTH ? null : deriveSplitRegion(room.floorPolygon, area.split);
      if (!derived || !derived.ok) {
        issues.push({
          code: 'CEILING_SPLIT_INVALID',
          message:
            derived && !derived.ok
              ? derived.reason
              : 'The ceiling step line must be at least 0.10 m long.',
          areaId: area.id,
        });
      } else if (
        polygonArea(derived.polygon) < MIN_REGION_AREA ||
        derived.restArea < MIN_REGION_AREA
      ) {
        issues.push({
          code: 'CEILING_SPLIT_INVALID',
          message: 'Both sides of the ceiling step must be at least 0.05 m².',
          areaId: area.id,
        });
      } else if (
        // LV-8a: the stored polygon must be the derived region (raised does this today; ceilings did not).
        !issues.some((i) => i.areaId === area.id && i.code === 'CEILING_POLYGON_INVALID') &&
        (!area.polygon || !polygonMatchesRegionCm(area, derived.polygon))
      ) {
        issues.push({
          code: 'CEILING_POLYGON_INVALID',
          message: 'The dropped ceiling outline must be the region of its step line, with a matching bounding rectangle.',
          areaId: area.id,
        });
      }
    }
    if (hasCeilingHoles(area)) {
      if (!allowHoles) {
        issues.push({
          code: 'CEILING_HOLES_UNSUPPORTED',
          message: 'A dropped ceiling area cannot have holes yet; use an overlapping border and panel instead.',
          areaId: area.id,
        });
      } else if (area.split || area.bandSplit || !area.polygon) {
        // A ring is a free polygon (a rectangle ring is its corners as `polygon`) with holes; never a step zone.
        issues.push({
          code: 'CEILING_SHAPE_CONFLICT',
          message: 'A dropped ceiling area is a rectangle, a split, a band or a polygon (with holes); it cannot be several.',
          areaId: area.id,
        });
      } else if (area.transition) {
        // A ring is flat: a slope along its outline and around the holes is not defined.
        issues.push({
          code: 'CEILING_TRANSITION_INVALID',
          message: 'A dropped ceiling area with holes cannot have a sloped edge.',
          areaId: area.id,
        });
      } else if (!issues.some((i) => i.areaId === area.id && i.code === 'CEILING_POLYGON_INVALID')) {
        // Outline simple and inside the room are judged by the checks below; the holes need a valid outline to be judged against.
        const holeIssue = (code: CeilingAreaIssueCode, message: string) => issues.push({ code, message, areaId: area.id });
        const outer = ensureCounterClockwise(area.polygon);
        if (validateAreaHoles(outer, area.holes!, holeIssue, 'CEILING_HOLE_INVALID')) {
          const region = ceilingAreaRegion(area);
          if (regionArea(region) < MIN_REGION_AREA) {
            holeIssue('CEILING_HOLE_INVALID', 'The dropped ceiling area minus its holes must be at least 0.05 m².');
          } else if (Math.abs(regionTriangles(region).reduce((sum, t) => sum + polygonArea(t), 0) - regionArea(region)) > 1e-6) {
            // Self-check: the triangulation must cover exactly the region (else the ceiling would be drawn wrong).
            holeIssue('CEILING_HOLE_INVALID', 'The ring cannot be drawn from these holes; adjust them.');
          }
        }
      }
    }
    if (area.split && area.bandSplit) {
      issues.push({
        code: 'CEILING_BAND_INVALID',
        message: 'A dropped ceiling area is either a split or a band, not both.',
        areaId: area.id,
      });
    } else if (area.bandSplit) {
      const band = deriveBandRegion(room.floorPolygon, area.bandSplit);
      if (!band.ok) {
        issues.push({
          code: band.code === 'BAND_LINES_CROSS' ? 'CEILING_BAND_LINES_CROSS' : 'CEILING_BAND_INVALID',
          message: band.reason,
          areaId: area.id,
        });
      } else if (!area.polygon || !polygonMatchesRegionCm(area, band.polygon)) {
        issues.push({
          code: 'CEILING_POLYGON_INVALID',
          message: 'The dropped ceiling outline must be the region of its two step lines, with a matching bounding rectangle.',
          areaId: area.id,
        });
      }
    }
    // A derived region snapped to 1e-6 may sit a hair outside the room: those areas get a 1e-5 m tolerance.
    const inside =
      area.polygon || area.split || area.bandSplit
        ? outlineInsideRoomTolerant(outline, room.floorPolygon)
        : footprintInsidePolygon(outline, room.floorPolygon);
    if (!inside) {
      issues.push({
        code: 'CEILING_AREA_OUTSIDE',
        message: 'The dropped ceiling area must lie completely inside the room.',
        areaId: area.id,
      });
    }
    if (area.elevation < 0.02 || area.elevation > 1) {
      issues.push({
        code: 'CEILING_ELEVATION_RANGE',
        message: 'The ceiling drop must be between 0.02 m and 1.00 m.',
        areaId: area.id,
      });
    }
    if (room.ceilingHeight - area.elevation < MIN_HEADROOM - HEADROOM_EPSILON) {
      issues.push({
        code: 'CEILING_HEADROOM',
        message: 'At least 1.80 m of headroom is required under the dropped ceiling.',
        areaId: area.id,
      });
    }
    const box = outlineBox(outline);
    for (const floor of room.raisedAreas) {
      // AABB prefilter: the 64 x 32 headroom loop only runs the exact overlap where the boxes meet.
      if (
        box.maxX < floor.x ||
        box.minX > floor.x + floor.width ||
        box.maxZ < floor.z ||
        box.minZ > floor.z + floor.depth
      ) {
        continue;
      }
      if (!(hasCeilingHoles(area) && area.polygon ? ringOverlapsRaised(area, floor) : outlineOverlapsRectangle(outline, floor))) continue;
      if (room.ceilingHeight - area.elevation - floor.elevation < MIN_HEADROOM - HEADROOM_EPSILON) {
        issues.push({
          code: 'CEILING_FLOOR_HEADROOM_CONFLICT',
          message:
            'The raised floor and the dropped ceiling leave less than 1.80 m of headroom where they overlap.',
          areaId: area.id,
        });
      }
    }
    // LV-8d-3: a slab `thickness` (the area's own rules, then the wall gap; the overlap rule runs after the loop).
    if (hasThickness(area.thickness)) {
      let slab = areaSlabReason(area);
      if (slab === null && inside && outlineDistance(outline, room.floorPolygon) < SLAB_MIN_WALL_GAP - 1e-9) slab = 'SLAB_AT_WALL';
      if (slab !== null) issues.push({ code: 'CEILING_SLAB_INVALID', message: SLAB_REASON_TEXT[slab], areaId: area.id, reason: slab });
    }
    // Only when nothing earlier is wrong with the area, so one mistake gives one issue.
    if (issues.length > issuesBefore) continue;
    if (area.transition?.kind === 'CHAMFER') {
      const chamfer = chamferGeometry(room.floorPolygon, area, area.transition.run);
      if (!chamfer.ok) {
        issues.push({ code: 'CEILING_TRANSITION_INVALID', message: chamfer.reason, areaId: area.id });
      }
    } else if (area.transition?.kind === 'FULL' && area.bandSplit) {
      issues.push({
        code: 'CEILING_TRANSITION_INVALID',
        message: 'A two-line step cannot slope fully; it needs a free edge. Use a chamfer or a vertical step.',
        areaId: area.id,
      });
    } else if (area.transition?.kind === 'FULL') {
      const full = fullSplitGeometry(room.floorPolygon, area, room.ceilingHeight);
      if (!full.ok) {
        issues.push({ code: 'CEILING_TRANSITION_INVALID', message: full.reason, areaId: area.id });
      }
    }
  }
  for (const g of validateAreaGroups(room.ceilingAreas)) issues.push(g);
  // LV-8d-3: a slab area overlapping another area or a frame band (the area lies inside the frame's open centre, or it overlaps).
  if (room.ceilingAreas.some((a) => hasThickness(a.thickness))) {
    const open = room.ceilingFrame && hasFrameEffect(room.ceilingFrame) ? frameOpenOf(room.floorPolygon, room.ceilingFrame) : undefined;
    for (const a of room.ceilingAreas) {
      if (!hasThickness(a.thickness) || issues.some((i) => i.code === 'CEILING_SLAB_INVALID' && i.areaId === a.id)) continue;
      const hitsFrame = open !== undefined && (open === null || !footprintInsidePolygon(ceilingAreaOutline(a), open));
      if (hitsFrame || room.ceilingAreas.some((b) => b !== a && areasOverlap(a, b))) {
        issues.push({ code: 'CEILING_SLAB_INVALID', message: SLAB_REASON_TEXT.SLAB_OVERLAP, areaId: a.id, reason: 'SLAB_OVERLAP' });
      }
    }
  }
  // LV-8a §4: slope pairs. Only where a transition is involved, and only when nothing earlier is wrong (the faces of an
  // invalid area are a fallback). Frame pairs keep LV-5e behaviour.
  if (room.ceilingAreas.length > 1 && issues.length === 0 && room.ceilingAreas.some((a) => a.transition)) {
    for (const p of ceilingAreaPairIssues(room)) issues.push(p);
  }
  if (room.ceilingFrame && hasFrameProfile(room.ceilingFrame)) {
    // LV-8d: a profile frame. Its `width` / `elevation` are server-derived and never read here; the max drop and the total run
    // come from the entries. A profile failure is reported once; the readers fall back to the flat band (`legacyFrameOf`).
    const frame = room.ceilingFrame;
    const geo = frameProfileGeometry(room.floorPolygon, frame);
    if (!geo.ok && geo.code === 'CEILING_FRAME_PROFILE_INVALID') {
      issues.push({ code: geo.code, message: geo.message, reason: geo.reason });
      return issues;
    }
    const drop = frameMaxDrop(frame);
    if (drop < 0.02 || drop > 1) {
      issues.push({
        code: 'CEILING_FRAME_ELEVATION_RANGE',
        message: 'The ceiling frame drop must be between 0.02 m and 1.00 m.',
      });
    }
    if (room.ceilingHeight - drop < MIN_HEADROOM - HEADROOM_EPSILON) {
      issues.push({
        code: 'CEILING_FRAME_HEADROOM',
        message: 'At least 1.80 m of headroom is required under the ceiling frame.',
      });
    }
    if (!geo.ok) issues.push({ code: geo.code, message: geo.message, reason: geo.reason });
    // LV-8d-3: the cove lip (the last entry's `thickness`); a refused one is drawn as its solid twin.
    const slab = frameSlabReason(frame);
    if (slab !== null) issues.push({ code: 'CEILING_SLAB_INVALID', message: SLAB_REASON_TEXT[slab], reason: slab });
    return issues;
  }
  if (room.ceilingFrame) {
    const framePrior = issues.length;
    const { width, elevation } = room.ceilingFrame;
    if (elevation < 0.02 || elevation > 1) {
      issues.push({
        code: 'CEILING_FRAME_ELEVATION_RANGE',
        message: 'The ceiling frame drop must be between 0.02 m and 1.00 m.',
      });
    }
    if (room.ceilingHeight - elevation < MIN_HEADROOM - HEADROOM_EPSILON) {
      issues.push({
        code: 'CEILING_FRAME_HEADROOM',
        message: 'At least 1.80 m of headroom is required under the ceiling frame.',
      });
    }
    if (width > 0 && !ceilingFrameOpenPolygon(room.floorPolygon, room.ceilingFrame)) {
      issues.push({
        code: 'CEILING_FRAME_TOO_WIDE',
        message: 'The ceiling frame border must leave an open centre.',
      });
    }
    if (issues.length === framePrior && room.ceilingFrame.transition) {
      const exact = ceilingFrameTransitionGeometry(room.floorPolygon, room.ceilingFrame);
      if (!exact.ok) {
        issues.push({ code: 'CEILING_TRANSITION_INVALID', message: exact.reason });
      }
    }
  }
  return issues;
}

/**
 * The local ceiling height at a point: `ceilingHeight` everywhere except under a dropped ceiling
 * area, or under the whole-room ceiling frame's own border — its open centre, the room's
 * `floorPolygon` inset by the frame's width, stays at the full ceiling height (e.g. for a chandelier
 * hung there).
 *
 * LV-5e-m1b behaviour change: where an area overlaps the frame the result is the LOWER of the two
 * (both meshes are drawn, so the visible ceiling is the lower one). It used to be "area wins".
 *
 * A room with no transition on any area or the frame keeps the legacy point test, boundary behaviour
 * included (inclusive rectangle test, `pointInPolygon` for outlines). With a transition the result is
 * the minimum over the faces containing the point (`ceilingSurfaceFaces`: faces plus ceiling members), each evaluated on its own plane.
 */
export function ceilingElevationAt(
  room: Pick<RoomDocument, 'ceilingHeight' | 'ceilingAreas' | 'floorPolygon' | 'ceilingFrame'> & CeilingMembersField,
  x: number,
  z: number,
): number {
  // CV2-23 C0b: a room with a transition or with ceiling members reads the height surface; a room with neither keeps
  // the legacy loop below untouched (same results, same cost).
  // LV-8d: usesCeilingFaces adds the frame profile to that gate.
  if (usesCeilingFaces(room)) {
    return minFaceHeightAt(ceilingSurfaceFaces(room), x, z) ?? room.ceilingHeight;
  }
  let result = room.ceilingHeight;
  for (const area of room.ceilingAreas) {
    // With a polygon the outline alone decides; the rectangle is only its bounding box. LV-8b: a ring excludes its holes.
    if (pointUnderCeilingArea(area, x, z)) result = Math.min(result, room.ceilingHeight - area.elevation);
  }
  if (room.ceilingFrame) {
    const open = ceilingFrameOpenPolygon(room.floorPolygon, room.ceilingFrame);
    if (!open || !pointInPolygon([x, z], open)) {
      result = Math.min(result, room.ceilingHeight - room.ceilingFrame.elevation);
    }
  }
  return result;
}
