/**
 * Floor-plane geometry helpers. Everything is in metres on the XZ plane (CON-07);
 * `y` is height. Footprints are oriented rectangles (OBB) — good enough for furniture.
 */
import { type PlacedItem, type RoomOpening, type Vec2 } from '@keyif/scene-schema';
import earcut from 'earcut';
import { pointInPolygon, segmentsIntersect, wallsOf, type WallSegment } from './polygon';
import { SLIDE_RUN_MARGIN, SLIDE_STRIP_EXTRA, slideSideOf, type SlideMode } from './slidingDoors';

export interface Footprint {
  /** Centre on the floor plane. */
  cx: number;
  cz: number;
  /** Full extents along the item's local X (width) and local Z (depth). */
  width: number;
  depth: number;
  /** Rotation about +Y in radians. */
  rotationY: number;
}

/**
 * A WALL item always faces into the room: its stored `rotationY` is ignored and the wall's inward
 * normal alone decides the angle, so its front can never be turned toward the wall (a model's front
 * is +Z, see the asset contract). Other anchors use their own rotation.
 */
export function placedItemRotationY(
  item: Pick<PlacedItem, 'anchor' | 'rotationY' | 'wallIndex'> & { runId?: string },
  polygon: readonly Vec2[],
): number {
  // CV3-03 §9.2: a run member's rotation is derived from its run frame (server-normalised), on a room wall or a face.
  if (item.anchor !== 'WALL' || item.runId !== undefined) return item.rotationY;
  const wall = item.wallIndex === undefined ? undefined : wallsOf(polygon)[item.wallIndex];
  return wall ? Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]) : 0;
}

/** The four corners of an oriented rectangle, counter-clockwise in (x, z). */
export function footprintCorners(f: Footprint): Vec2[] {
  const hw = f.width / 2;
  const hd = f.depth / 2;
  const c = Math.cos(f.rotationY);
  const s = Math.sin(f.rotationY);
  const local: Vec2[] = [
    [-hw, -hd],
    [hw, -hd],
    [hw, hd],
    [-hw, hd],
  ];
  return local.map(([x, z]) => [f.cx + x * c + z * s, f.cz + -x * s + z * c] as Vec2);
}

/** Axis-aligned bounds of a set of points. */
export function aabbOf(points: readonly Vec2[]): {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
} {
  let minX = Infinity,
    minZ = Infinity,
    maxX = -Infinity,
    maxZ = -Infinity;
  for (const [x, z] of points) {
    if (x < minX) minX = x;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (z > maxZ) maxZ = z;
  }
  return { minX, minZ, maxX, maxZ };
}

/** Separating-axis test for two convex polygons (both CCW or CW, any). */
export function convexPolygonsOverlap(
  a: readonly Vec2[],
  b: readonly Vec2[],
  tolerance = 1e-4,
): boolean {
  const axes: Vec2[] = [];
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const [x1, z1] = poly[i]!;
      const [x2, z2] = poly[(i + 1) % poly.length]!;
      const len = Math.hypot(x2 - x1, z2 - z1);
      if (len < 1e-9) continue;
      axes.push([-(z2 - z1) / len, (x2 - x1) / len]);
    }
  }
  for (const [ax, az] of axes) {
    let aMin = Infinity,
      aMax = -Infinity,
      bMin = Infinity,
      bMax = -Infinity;
    for (const [x, z] of a) {
      const p = x * ax + z * az;
      if (p < aMin) aMin = p;
      if (p > aMax) aMax = p;
    }
    for (const [x, z] of b) {
      const p = x * ax + z * az;
      if (p < bMin) bMin = p;
      if (p > bMax) bMax = p;
    }
    if (aMax < bMin + tolerance || bMax < aMin + tolerance) return false;
  }
  return true;
}

/** Triangles (counter-clockwise) of a simple polygon of any winding and convexity. */
function triangulateCcw(poly: readonly Vec2[]): Vec2[][] {
  const flat: number[] = [];
  for (const [x, z] of poly) flat.push(x, z);
  const idx = earcut(flat, null, 2);
  const out: Vec2[][] = [];
  for (let i = 0; i + 2 < idx.length; i += 3) {
    const a = poly[idx[i]!]!;
    const b = poly[idx[i + 1]!]!;
    const c = poly[idx[i + 2]!]!;
    const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    out.push(cross >= 0 ? [a, b, c] : [a, c, b]);
  }
  return out;
}

/** Sutherland-Hodgman: `subject` clipped by the convex counter-clockwise polygon `clip`. */
function clipRing(subject: readonly Vec2[], clip: readonly Vec2[]): Vec2[] {
  let ring: Vec2[] = subject.map(([x, z]) => [x, z] as Vec2);
  for (let i = 0; i < clip.length && ring.length > 0; i++) {
    const a = clip[i]!;
    const b = clip[(i + 1) % clip.length]!;
    const side = (p: Vec2) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    const next: Vec2[] = [];
    for (let j = 0; j < ring.length; j++) {
      const p = ring[j]!;
      const q = ring[(j + 1) % ring.length]!;
      const sp = side(p);
      const sq = side(q);
      if (sp >= 0) next.push(p);
      if ((sp >= 0) !== (sq >= 0)) {
        const t = sp / (sp - sq);
        next.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
      }
    }
    ring = next;
  }
  return ring;
}

/** Area of the intersection of two counter-clockwise triangles. */
function triangleOverlapArea(subject: readonly Vec2[], clip: readonly Vec2[]): number {
  const ring = clipRing(subject, clip);
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, z1] = ring[i]!;
    const [x2, z2] = ring[(i + 1) % ring.length]!;
    sum += x1 * z2 - x2 * z1;
  }
  return Math.abs(sum) / 2;
}

/**
 * LV-4m: the vertices of `poly` (simple, any winding, concave allowed) intersected with a convex
 * counter-clockwise polygon: the corners of every clipped triangle of `poly`.
 */
export function intersectionVertices(poly: readonly Vec2[], convexCcw: readonly Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  if (poly.length < 3 || convexCcw.length < 3) return out;
  for (const tri of triangulateCcw(poly)) out.push(...clipRing(tri, convexCcw));
  return out;
}

/** Distance from a point to the boundary of a polygon. */
export function distanceToBoundary(p: Vec2, poly: readonly Vec2[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const len2 = dx * dx + dz * dz;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / len2));
    best = Math.min(best, Math.hypot(a[0] + dx * t - p[0], a[1] + dz * t - p[1]));
  }
  return best;
}

/**
 * LV-4m: the area (m²) shared by two simple polygons, either of which may be concave and wound either
 * way. Both are triangulated; the result is the sum over triangle pairs.
 */
export function polygonsOverlapArea(a: readonly Vec2[], b: readonly Vec2[]): number {
  if (a.length < 3 || b.length < 3) return 0;
  const ta = triangulateCcw(a);
  const tb = triangulateCcw(b);
  let total = 0;
  for (const x of ta) for (const y of tb) total += triangleOverlapArea(x, y);
  return total;
}

/** True when two simple polygons (concave allowed, any winding) overlap with positive area; edge contact does not count. */
export function polygonsOverlap(a: readonly Vec2[], b: readonly Vec2[]): boolean {
  if (a.length < 3 || b.length < 3) return false;
  const ta = triangulateCcw(a);
  const tb = triangulateCcw(b);
  for (const x of ta) for (const y of tb) if (triangleOverlapArea(x, y) > 1e-9) return true;
  return false;
}

/** True when every corner of the footprint is inside (or on) the room polygon and no edge crosses a wall. */
export function footprintInsidePolygon(
  corners: readonly Vec2[],
  polygon: readonly Vec2[],
): boolean {
  for (const c of corners) if (!pointInPolygon(c, polygon)) return false;
  // Corners inside but an edge could still cut across a concave notch.
  const n = polygon.length;
  for (let i = 0; i < corners.length; i++) {
    const a = corners[i]!;
    const b = corners[(i + 1) % corners.length]!;
    for (let j = 0; j < n; j++) {
      const p = polygon[j]!;
      const q = polygon[(j + 1) % n]!;
      if (properIntersection(a, b, p, q)) return false;
    }
  }
  return true;
}

/** Strict crossing (shared endpoints / collinear touching do not count). */
function properIntersection(a1: Vec2, a2: Vec2, b1: Vec2, b2: Vec2): boolean {
  const o = (p: Vec2, q: Vec2, r: Vec2) =>
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(b1, b2, a1);
  const d2 = o(b1, b2, a2);
  const d3 = o(a1, a2, b1);
  const d4 = o(a1, a2, b2);
  const eps = 1e-7;
  return (
    ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) &&
    ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))
  );
}

/** Distance from a point to a segment. */
export function distancePointToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const abx = b[0] - a[0];
  const abz = b[1] - a[1];
  const len2 = abx * abx + abz * abz;
  let t = len2 === 0 ? 0 : ((p[0] - a[0]) * abx + (p[1] - a[1]) * abz) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * abx), p[1] - (a[1] + t * abz));
}

/** Minimum distance between two convex polygons (0 when they overlap). */
export function polygonDistance(a: readonly Vec2[], b: readonly Vec2[]): number {
  if (convexPolygonsOverlap(a, b)) return 0;
  let best = Infinity;
  for (const [p, q] of [
    [a, b],
    [b, a],
  ] as const) {
    for (const pt of p) {
      for (let i = 0; i < q.length; i++) {
        best = Math.min(best, distancePointToSegment(pt, q[i]!, q[(i + 1) % q.length]!));
      }
    }
  }
  return best;
}

/** Clearance from a footprint to each wall (FR-DSN-19); index = wall index. */
export function clearanceToWalls(corners: readonly Vec2[], polygon: readonly Vec2[]): number[] {
  return wallsOf(polygon).map((w) =>
    Math.min(...corners.map((c) => distancePointToSegment(c, w.start, w.end))),
  );
}

/** Floor arc swept by a door (FR-DSN-26 door-swing block): a quarter disc approximated by a polygon. */
export function doorSwingPolygon(
  polygon: readonly Vec2[],
  opening: { wallIndex: number; offset: number; width: number; swing: string },
  segments = 8,
): Vec2[] | null {
  if (opening.swing === 'NONE') return null;
  const wall = wallsOf(polygon)[opening.wallIndex];
  if (!wall) return null;
  if (!opening.swing.startsWith('INWARD')) return null; // outward swings sweep outside the room and cannot block anything inside.
  return swingArc(wall, opening, wall.inwardNormal, segments);
}

/**
 * The floor area a door leaf sweeps, hinged on a wall face at `offset` (LEFT) or
 * `offset + width` (RIGHT) and opening toward `towards`, from shut (along the face) to fully open.
 * 55-C: an interior-wall door's swing uses this on either face.
 */
export function swingArc(
  wall: Pick<WallSegment, 'start' | 'dir'>,
  opening: { offset: number; width: number; swing: string },
  towards: Vec2,
  segments = 8,
): Vec2[] {
  const hingeAtEnd = opening.swing.endsWith('RIGHT');
  const hinge: Vec2 = hingeAtEnd
    ? [
        wall.start[0] + wall.dir[0] * (opening.offset + opening.width),
        wall.start[1] + wall.dir[1] * (opening.offset + opening.width),
      ]
    : [wall.start[0] + wall.dir[0] * opening.offset, wall.start[1] + wall.dir[1] * opening.offset];
  // Sweep from the closed position (along the wall, towards the other jamb) to fully open.
  const closedDir: Vec2 = hingeAtEnd ? [-wall.dir[0], -wall.dir[1]] : [wall.dir[0], wall.dir[1]];
  const pts: Vec2[] = [hinge];
  for (let i = 0; i <= segments; i++) {
    const t = (i / segments) * (Math.PI / 2);
    const dx = closedDir[0] * Math.cos(t) + towards[0] * Math.sin(t);
    const dz = closedDir[1] * Math.cos(t) + towards[1] * Math.sin(t);
    pts.push([hinge[0] + dx * opening.width, hinge[1] + dz * opening.width]);
  }
  return pts;
}

/** What `effectiveDoorClearance` needs of a door product's opening spec (`ProductOpeningSpec`, CV2-16d0a). */
export interface DoorClearanceSpec {
  operation: 'SINGLE_LEAF' | 'DOUBLE_LEAF' | 'SLIDING' | 'FIXED' | 'TILT_TURN';
  slideDepth?: number | null;
  stackHint?: 'LEFT' | 'RIGHT' | null;
  /** CV2-16g1b: how a SLIDING product moves (null/absent = the in-frame half-opening rectangle, as before). */
  slideMode?: SlideMode | null;
  /** CV2-16g1b: the product's outer (leaf) width (m), which a SURFACE strip is sized by; absent = the opening's width (no overhang). */
  width?: number | null;
}

type ClearanceWall = Pick<WallSegment, 'start' | 'dir' | 'inwardNormal'>;

const alongWall = (wall: ClearanceWall, at: number): Vec2 => [wall.start[0] + wall.dir[0] * at, wall.start[1] + wall.dir[1] * at];

/** A rectangle on a wall face: `length` metres along it from `from`, `depth` metres into the room. */
function stripOnWall(wall: ClearanceWall, from: number, length: number, depth: number): Vec2[] {
  const n = wall.inwardNormal;
  const a = alongWall(wall, from);
  const b: Vec2 = [a[0] + wall.dir[0] * length, a[1] + wall.dir[1] * length];
  return [a, b, [b[0] + n[0] * depth, b[1] + n[1] * depth], [a[0] + n[0] * depth, a[1] + n[1] * depth]];
}

/**
 * CV2-16d0c (spec §2.2), CV2-16g1b (spec §2.7, §9.9): the floor areas a door keeps free on one wall FACE (an outer wall, or one face of an
 * interior wall: `WallSegment`-like, `inwardNormal` pointing into the room that face looks at), by its product's operation. Without a
 * spec, or for a hinged single leaf, it is today's swing arc. `DOUBLE_LEAF` sweeps two quarter arcs of radius `width / 2`, one per leaf.
 * `SLIDING`, by `spec.slideMode`:
 * - SURFACE (barn): one strip on the face, `slideDepth + SLIDE_STRIP_EXTRA` deep, along the union of the shut and the open leaf. The leaf
 *   (outer width W) overhangs the hole (C) by `(W - C) / 2` per side; stacked, its far edge stands W beyond the hole edge. So it spans
 *   from `(W - C) / 2` beyond the non-stack hole edge to W beyond the stack edge.
 * - POCKET: nothing in the room (the leaf runs inside the wall; see `pocketRunZones`).
 * - IN_FRAME or no mode: a rectangle `slideDepth` deep over the half of the opening the panel stacks to.
 * INWARD/OUTWARD_LEFT/RIGHT stand for "stacks left/right" (seen from face 0, whichever face the leaf hangs on; the caller picks the face: a SURFACE door on an
 * interior wall hangs on face 1 for OUTWARD, `slideFaceOf`, CV2-16g1b-1c); with no side set,
 * the product's `stackHint` (a barn or pocket: else LEFT, as every g1b model is authored; in-frame: else the whole width). Outward and unset
 * hinged swings sweep nothing inside the room, as before.
 */
export function effectiveDoorClearanceOnWall(
  wall: ClearanceWall,
  opening: { offset: number; width: number; swing: string },
  spec?: DoorClearanceSpec | null,
  segments = 8,
): Vec2[][] {
  if (!spec || spec.operation === 'SINGLE_LEAF' || spec.operation === 'TILT_TURN' || spec.operation === 'FIXED') {
    if (opening.swing === 'NONE' || !opening.swing.startsWith('INWARD')) return [];
    return [swingArc(wall, opening, wall.inwardNormal, segments)];
  }
  if (spec.operation === 'DOUBLE_LEAF') {
    if (!opening.swing.startsWith('INWARD')) return [];
    const half = opening.width / 2;
    return [
      swingArc(wall, { offset: opening.offset, width: half, swing: 'INWARD_LEFT' }, wall.inwardNormal, segments),
      swingArc(wall, { offset: opening.offset + half, width: half, swing: 'INWARD_RIGHT' }, wall.inwardNormal, segments),
    ];
  }
  const depth = spec.slideDepth ?? 0;
  if (!(depth > 0)) return [];
  if (spec.slideMode === 'POCKET') return [];
  if (spec.slideMode === 'SURFACE') {
    const side = slideSideOf(opening.swing, spec.stackHint);
    const leaf = Math.max(opening.width, spec.width ?? opening.width);
    const overhang = (leaf - opening.width) / 2;
    const [from, to] =
      side === 'LEFT'
        ? [opening.offset - leaf, opening.offset + opening.width + overhang]
        : [opening.offset - overhang, opening.offset + opening.width + leaf];
    return [stripOnWall(wall, from, to - from, depth + SLIDE_STRIP_EXTRA)];
  }
  const side = opening.swing.endsWith('RIGHT') ? 'RIGHT' : opening.swing.endsWith('LEFT') ? 'LEFT' : (spec.stackHint ?? null);
  const half = opening.width / 2;
  const from = side === 'RIGHT' ? opening.offset + half : opening.offset;
  const length = side === null ? opening.width : half;
  return [stripOnWall(wall, from, length, depth)];
}

/** The polygon form of `effectiveDoorClearanceOnWall`: the opening's room wall is looked up in `polygon` (no wall: nothing). */
export function effectiveDoorClearance(
  polygon: readonly Vec2[],
  opening: { wallIndex: number; offset: number; width: number; swing: string },
  spec?: DoorClearanceSpec | null,
  segments = 8,
): Vec2[][] {
  const wall = wallsOf(polygon)[opening.wallIndex];
  return wall ? effectiveDoorClearanceOnWall(wall, opening, spec, segments) : [];
}

/** How far into the room (m) a pocket run's strip reaches, so an item hanging on the face overlaps it. */
export const POCKET_RUN_STRIP = 0.02;

/**
 * CV2-16g1b (spec §9.8): the wall a POCKET door's leaf runs into: beside the hole on its stack side, `outer.w + SLIDE_RUN_MARGIN` long (the
 * cassette), as a thin strip on a face (`POCKET_RUN_STRIP` deep into the room) so an item hanging on that face overlaps it. The cassette wall
 * cannot take fixings: a WALL item there only warns. Empty for every other mode. Pass both faces of an interior wall.
 */
export function pocketRunZones(
  wall: ClearanceWall,
  opening: { offset: number; width: number; swing: string },
  spec: DoorClearanceSpec | null | undefined,
): Vec2[][] {
  if (!spec || spec.operation !== 'SLIDING' || spec.slideMode !== 'POCKET') return [];
  const side = slideSideOf(opening.swing, spec.stackHint);
  const run = Math.max(opening.width, spec.width ?? opening.width) + SLIDE_RUN_MARGIN;
  const [from, to] =
    side === 'LEFT' ? [opening.offset - run, opening.offset] : [opening.offset + opening.width, opening.offset + opening.width + run];
  return [stripOnWall(wall, from, to - from, POCKET_RUN_STRIP)];
}

/** Protrusion of a door/window frame into the room from the wall plane (metres); mirrors
 *  `OpeningMesh`'s frame depth constant `D` in the 3D scene. */
export const OPENING_FRAME_DEPTH = 0.06;
/** Interior window sill: its box is centred 5 cm inward and extends 7 cm either side. */
export const WINDOW_SILL_DEPTH = 0.14;
export const WINDOW_SILL_WIDTH_OVERHANG = 0.08;
export const WINDOW_SILL_HEIGHT = 0.03;
export const WINDOW_SILL_CENTER_INSET = 0.05;
export const WINDOW_SILL_INWARD_REACH = WINDOW_SILL_CENTER_INSET + WINDOW_SILL_DEPTH / 2;

/**
 * A window has its interior sill ledge only when the ledge fits under the opening. Below that the
 * window reaches the floor (sill 0 = floor-to-ceiling window / balcony door) and has no ledge, so
 * nothing is drawn into the floor and the ledge is not a collision volume.
 */
export function windowHasSillLedge(opening: Pick<RoomOpening, 'type' | 'sillHeight'>): boolean {
  return opening.type === 'WINDOW' && opening.sillHeight >= WINDOW_SILL_HEIGHT - 1e-9;
}

/**
 * World-space footprint of a door/window frame: the opening's full width along the wall,
 * protruding `frameDepth` into the room from the wall plane. v1 simplification — the whole
 * frame (glass included) as one rectangle, not just the jamb strip; see the opening-frame-
 * collision task for the rationale.
 */
export function openingFrameFootprint(
  wall: WallSegment,
  opening: Pick<RoomOpening, 'offset' | 'width' | 'sillHeight' | 'height'>,
  frameDepth = OPENING_FRAME_DEPTH,
): { corners: Vec2[]; vMin: number; vMax: number } {
  const p1: Vec2 = [
    wall.start[0] + wall.dir[0] * opening.offset,
    wall.start[1] + wall.dir[1] * opening.offset,
  ];
  const p2: Vec2 = [p1[0] + wall.dir[0] * opening.width, p1[1] + wall.dir[1] * opening.width];
  const p3: Vec2 = [
    p2[0] + wall.inwardNormal[0] * frameDepth,
    p2[1] + wall.inwardNormal[1] * frameDepth,
  ];
  const p4: Vec2 = [
    p1[0] + wall.inwardNormal[0] * frameDepth,
    p1[1] + wall.inwardNormal[1] * frameDepth,
  ];
  return {
    corners: [p1, p2, p3, p4],
    vMin: opening.sillHeight,
    vMax: opening.sillHeight + opening.height,
  };
}

/** The two solid regions drawn by OpeningMesh, with their vertical bands. */
export function openingCollisionVolumes(
  wall: WallSegment,
  opening: Pick<RoomOpening, 'type' | 'offset' | 'width' | 'sillHeight' | 'height'>,
) {
  const frame = openingFrameFootprint(wall, opening);
  if (!windowHasSillLedge(opening)) return [frame];
  const inwardStart = WINDOW_SILL_CENTER_INSET - WINDOW_SILL_DEPTH / 2;
  const sill = openingFrameFootprint(
    wall,
    { ...opening, offset: opening.offset - WINDOW_SILL_WIDTH_OVERHANG / 2, width: opening.width + WINDOW_SILL_WIDTH_OVERHANG },
    WINDOW_SILL_DEPTH,
  );
  sill.corners = sill.corners.map(([x, z]) => [x + wall.inwardNormal[0] * inwardStart, z + wall.inwardNormal[1] * inwardStart]);
  sill.vMin = opening.sillHeight - WINDOW_SILL_HEIGHT;
  sill.vMax = opening.sillHeight;
  return [frame, sill];
}

/**
 * Contact segments in centre space: the polygon's edges translated by the footprint's corners (`corners`: the footprint at the
 * origin), and its vertices translated along the footprint's edges. The boundary of the centres whose footprint is inside the
 * polygon (or, for an obstacle outline, outside it) is made of these segments. The same construction serves a room outline and a
 * column or interior wall; `clampFootprintToPolygon` and `clampFootprintClear` share it. Eight segments per polygon edge.
 */
export function footprintContactSegments(
  corners: readonly Vec2[],
  polygon: readonly Vec2[],
): [Vec2, Vec2][] {
  const segments: [Vec2, Vec2][] = [];
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!;
    const b = polygon[(i + 1) % polygon.length]!;
    for (let j = 0; j < corners.length; j++) {
      const c = corners[j]!;
      const d = corners[(j + 1) % corners.length]!;
      segments.push([[a[0] - c[0], a[1] - c[1]], [b[0] - c[0], b[1] - c[1]]]);
      segments.push([[a[0] - c[0], a[1] - c[1]], [a[0] - d[0], a[1] - d[1]]]);
    }
  }
  return segments;
}

/**
 * The nearest centre to `target` among the candidates of a contact-segment list that pass `valid`: the projection of the target on
 * each segment, each segment end, and each pairwise segment intersection. Null when no candidate is valid.
 */
export function nearestFeasibleCentre(
  segments: readonly (readonly [Vec2, Vec2])[],
  target: { cx: number; cz: number },
  valid: (cx: number, cz: number) => boolean,
): { cx: number; cz: number } | null {
  let best: { cx: number; cz: number } | null = null;
  let distance = Infinity;
  const consider = (cx: number, cz: number) => {
    const dd = (cx - target.cx) ** 2 + (cz - target.cz) ** 2;
    if (dd < distance && valid(cx, cz)) {
      best = { cx, cz };
      distance = dd;
    }
  };
  for (let i = 0; i < segments.length; i++) {
    const [a, b] = segments[i]!;
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const length2 = dx * dx + dz * dz;
    const t = length2 ? Math.max(0, Math.min(1,
      ((target.cx - a[0]) * dx + (target.cz - a[1]) * dz) / length2)) : 0;
    consider(a[0] + t * dx, a[1] + t * dz);
    consider(a[0], a[1]);
    consider(b[0], b[1]);
    for (let j = 0; j < i; j++) {
      const [c, d] = segments[j]!;
      const ex = d[0] - c[0], ez = d[1] - c[1];
      const cross = dx * ez - dz * ex;
      if (Math.abs(cross) < 1e-12) continue;
      const qx = c[0] - a[0], qz = c[1] - a[1];
      const u = (qx * ez - qz * ex) / cross;
      const v = (qx * dz - qz * dx) / cross;
      if (u >= 0 && u <= 1 && v >= 0 && v <= 1) consider(a[0] + u * dx, a[1] + u * dz);
    }
  }
  return best;
}

/** Nearest feasible centre, including concave rooms (see `footprintContactSegments`). */
export function clampFootprintToPolygon(
  footprint: Footprint,
  polygon: readonly Vec2[],
): { cx: number; cz: number } {
  const valid = (cx: number, cz: number) =>
    footprintInsidePolygon(footprintCorners({ ...footprint, cx, cz }), polygon);
  if (valid(footprint.cx, footprint.cz)) return { cx: footprint.cx, cz: footprint.cz };
  const segments = footprintContactSegments(footprintCorners({ ...footprint, cx: 0, cz: 0 }), polygon);
  // An oversized item may have no feasible placement; preserve it for validation to report.
  return nearestFeasibleCentre(segments, footprint, valid) ?? { cx: footprint.cx, cz: footprint.cz };
}

/** Convenience: does any polygon edge intersect the segment? */
export function segmentCrossesPolygon(a: Vec2, b: Vec2, polygon: readonly Vec2[]): boolean {
  const n = polygon.length;
  for (let i = 0; i < n; i++)
    if (segmentsIntersect(a, b, polygon[i]!, polygon[(i + 1) % n]!)) return true;
  return false;
}

/**
 * Segment p-q meets the convex polygon `poly` (inside or crossing an edge); either winding. Moved unchanged from the API living guard
 * (AI-32 Phase 1) so the engine's functional quality gate and the guard share one sight-line test.
 */
export function segmentHitsConvex(p: Vec2, q: Vec2, poly: readonly Vec2[]): boolean {
  let area = 0;
  for (let i = 0; i < poly.length; i++) { const a = poly[i]!, b = poly[(i + 1) % poly.length]!; area += a[0] * b[1] - b[0] * a[1]; }
  const sign = area >= 0 ? 1 : -1;
  let t0 = 0, t1 = 1;
  const d: Vec2 = [q[0] - p[0], q[1] - p[1]];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    const n: Vec2 = [-(b[1] - a[1]) * sign, (b[0] - a[0]) * sign];
    const num = n[0] * (p[0] - a[0]) + n[1] * (p[1] - a[1]), den = n[0] * d[0] + n[1] * d[1];
    if (Math.abs(den) < 1e-12) { if (num < 0) return false; continue; }
    const t = -num / den;
    if (den > 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
    if (t0 > t1) return false;
  }
  return true;
}
