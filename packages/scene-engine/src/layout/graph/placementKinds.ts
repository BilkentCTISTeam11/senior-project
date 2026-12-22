import type { PlacedItem, Vec2 } from '@keyif/scene-schema';
import { placedItemRotationY, polygonDistance } from '../../geometry';
import { itemDims } from '../../itemDims';
import { wallsOf, type WallSegment } from '../../polygon';
import { SNAP_INSET } from '../../snap';
import { DESIGN_STANDARDS } from '../designStandards';
import { angleError, WALL_ANGLE_RAD } from '../scoring';
import { alongRangeOf, blocksDoor, cornersOf, FRONT_OVERLAP_M, inFrontOfWindow, openingGap, openingGeo, reachesSill, spanOverlap, type OpeningGeo } from './openingTarget';
import type { ObjectiveContext } from './types';
import type { ProductDims } from '../../validation';

/**
 * FIX-01 Part 9: the geometry of the three placement kinds `in_front_of`, `corner` and `opposite`, once, for the verdict (`measureDestination`)
 * and the candidate generators alike. No wording, no category: the same room, items and dims always give the same answer. Constants are local
 * (not in DESIGN_STANDARDS, whose pinned hashes must not move); each one is reused or derived from an existing standard where one exists.
 */

/** Footprint gap (m) of an item "in front of" a reference item: never touching, never farther than "next to" (one hard walkway). Target = the sofa-to-coffee-table target. */
export const IN_FRONT_GAP_M = { min: 0.05, max: DESIGN_STANDARDS.targeted.nextToMaxGapM, target: DESIGN_STANDARDS.coffeeTable.gapM.target } as const;
/** Centre off the reference's front axis before the item no longer counts as "in front of" it (the coffee-table guard of the design standards). */
export const IN_FRONT_LATERAL_M = DESIGN_STANDARDS.coffeeTable.lateralFreeM;
/** Tolerance of an explicit `gapM`. */
export const IN_FRONT_GAP_TOLERANCE_M = 0.045;
/** `opposite`: footprint gap range (m) between the two items (TV / conversation viewing distance), the target the generator tries first, and the lateral tolerance off the reference's front axis. */
export const OPPOSITE_GAP_M = { min: 1.5, max: 3.5, target: 2.5 } as const;
export const OPPOSITE_LATERAL_M = 0.3;
/** `corner`: the footprint's nearest point to each adjacent wall within this (m); the diagonal turn within this of the corner bisector. */
export const CORNER_FLUSH_M = 0.02;
/** A corner against a wall with a window: the largest gap (m) to that wall (clear of the window sill / frame volume). */
export const WINDOW_WALL_CORNER_GAP_M = 0.2;
/** A window on `wall` within `reach` of the corner point (along the wall): only then does the corner keep off the sill. */
const hasWindow = (ctx: ObjectiveContext, wall: WallSegment, corner: Vec2, reach: number) => ctx.room.openings.some((o) => {
  if (o.type !== 'WINDOW' || o.wallIndex !== wall.index) return false;
  const lo = o.offset, hi = o.offset + o.width;
  const at = (corner[0] - wall.start[0]) * wall.dir[0] + (corner[1] - wall.start[1]) * wall.dir[1];
  return at >= lo - reach && at <= hi + reach;
});
export const CORNER_DIAGONAL_TOLERANCE_RAD = 10 * Math.PI / 180;

const frontOf = (rotation: number): Vec2 => [Math.sin(rotation), Math.cos(rotation)];
const rightOf = (rotation: number): Vec2 => [Math.cos(rotation), -Math.sin(rotation)];
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const heading = (n: Vec2) => Math.atan2(n[0], n[1]);
export const wrapRad = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const centreOf = (item: PlacedItem): Vec2 => [item.position.x, item.position.z];

/** A candidate pose: translation of the centre and the RELATIVE turn (radians) about it. */
export interface PlacementPose { offset: Vec2; rotation: number }

// -- in_front_of an item -------------------------------------------------------------------------------------------------------------------

/** True when the item stands in the reference's front zone: past its front edge, on its front axis, at the (named or default) footprint gap. */
export function inFrontOfItem(ctx: ObjectiveContext, item: PlacedItem, dims: ProductDims, reference: PlacedItem, referenceDims: ProductDims, gapM?: number): boolean {
  const poly = ctx.room.floorPolygon, rotation = placedItemRotationY(reference, poly);
  const rel: Vec2 = [item.position.x - reference.position.x, item.position.z - reference.position.z];
  const along = dot(rel, frontOf(rotation)), lateral = Math.abs(dot(rel, rightOf(rotation)));
  if (along <= referenceDims.depth / 2 - 1e-6 || lateral > IN_FRONT_LATERAL_M) return false;
  const gap = polygonDistance(cornersOf(ctx, item, dims), cornersOf(ctx, reference, referenceDims));
  return gapM === undefined ? gap >= IN_FRONT_GAP_M.min - 1e-6 && gap <= IN_FRONT_GAP_M.max + 1e-6 : Math.abs(gap - gapM) <= IN_FRONT_GAP_TOLERANCE_M;
}

/**
 * Poses in the reference's front zone: on its front axis, at the target gap (and a few around it), the item turned like the reference
 * (its back toward the reference's front) and, second, turned to face the reference. The executor validates the whole scene and ranks them.
 */
export function inFrontOfItemPoses(ctx: ObjectiveContext, item: PlacedItem, reference: PlacedItem, gapM?: number): PlacementPose[] {
  const own = itemDims(item, ctx.products), refDims = itemDims(reference, ctx.products);
  if (!own || !refDims) return [];
  const poly = ctx.room.floorPolygon, refRotation = placedItemRotationY(reference, poly), current = placedItemRotationY(item, poly);
  const front = frontOf(refRotation);
  const gaps = gapM !== undefined ? [gapM] : [IN_FRONT_GAP_M.target, 0.40, 0.35, 0.50, 0.30, 0.55];
  const out: PlacementPose[] = [];
  for (const turnTo of [refRotation, refRotation + Math.PI]) for (const gap of gaps) {
    const distance = refDims.depth / 2 + gap + own.depth / 2;
    out.push({ offset: [reference.position.x + front[0] * distance - item.position.x, reference.position.z + front[1] * distance - item.position.z], rotation: wrapRad(turnTo - current) });
  }
  return out;
}

// -- in_front_of a wall opening ------------------------------------------------------------------------------------------------------------

/**
 * "In front of" a window: only an item that stays below the sill (+ tolerance) may stand there, inside the room, over the span.
 * A door is never "in front of" (it blocks the passage): always false, so the chat can explain.
 */
export function inFrontOfOpening(ctx: ObjectiveContext, item: PlacedItem, dims: ProductDims, geo: OpeningGeo): boolean {
  if (geo.type !== 'WINDOW') return false;
  const corners = cornersOf(ctx, item, dims);
  if (reachesSill(item, dims, geo)) return false;
  // Over the glass, not beside it: the item centre is inside the span, or at least half of the narrower of the item and the window overlaps it.
  const [lo, hi] = alongRangeOf(corners, geo), overlap = spanOverlap(corners, geo), centreAlong = (lo + hi) / 2;
  const centred = centreAlong >= geo.offset && centreAlong <= geo.offset + geo.width;
  if (overlap <= FRONT_OVERLAP_M || !(centred || overlap >= 0.5 * Math.min(hi - lo, geo.width) - 1e-6)) return false;
  const inside = dot([item.position.x - geo.centre[0], item.position.z - geo.centre[1]], geo.wall.inwardNormal) > 0;
  return inside && openingGap(corners, geo) <= DESIGN_STANDARDS.targeted.nextToMaxGapM + 1e-6;
}

/** Poses centred on the window span, back to the glass, clear of the sill / frame volume (about 12 cm off the wall); none for a door or an item that would reach the sill. */
export function inFrontOfOpeningPoses(ctx: ObjectiveContext, item: PlacedItem, geo: OpeningGeo, gaps: readonly number[] = [0.15, 0.3]): PlacementPose[] {
  const own = itemDims(item, ctx.products);
  if (!own || geo.type !== 'WINDOW' || reachesSill(item, own, geo)) return [];
  const rotation = wrapRad(heading(geo.wall.inwardNormal) - placedItemRotationY(item, ctx.room.floorPolygon));
  // Centred on the span first; then flush with either end of the span (the other end stays open: a window must stay reachable, validated by the executor).
  const alongs = [geo.offset + geo.width / 2, geo.offset + own.width / 2, geo.offset + geo.width - own.width / 2]
    .filter((along) => along - own.width / 2 > -1e-6 && along + own.width / 2 < geo.wall.length + 1e-6);
  return alongs.flatMap((along) => gaps.map((gap) => {
    const reach = own.depth / 2 + gap;
    const x = geo.wall.start[0] + geo.wall.dir[0] * along + geo.wall.inwardNormal[0] * reach, z = geo.wall.start[1] + geo.wall.dir[1] * along + geo.wall.inwardNormal[1] * reach;
    return { offset: [x - item.position.x, z - item.position.z] as Vec2, rotation };
  }));
}

// -- opposite ------------------------------------------------------------------------------------------------------------------------------

/** True when the item is on the far side of the reference's front axis, at viewing distance, and faces the reference (within `facingRad`). */
export function oppositeOf(ctx: ObjectiveContext, item: PlacedItem, dims: ProductDims, reference: PlacedItem, referenceDims: ProductDims, facingRad: number): boolean {
  const poly = ctx.room.floorPolygon, rotation = placedItemRotationY(reference, poly);
  const rel: Vec2 = [item.position.x - reference.position.x, item.position.z - reference.position.z];
  if (dot(rel, frontOf(rotation)) <= referenceDims.depth / 2 || Math.abs(dot(rel, rightOf(rotation))) > OPPOSITE_LATERAL_M) return false;
  const toReference = Math.atan2(reference.position.x - item.position.x, reference.position.z - item.position.z);
  if (angleError(placedItemRotationY(item, poly), toReference) > facingRad) return false;
  const gap = polygonDistance(cornersOf(ctx, item, dims), cornersOf(ctx, reference, referenceDims));
  return gap >= OPPOSITE_GAP_M.min - 1e-6 && gap <= OPPOSITE_GAP_M.max + 1e-6;
}

/** Poses on the reference's front axis at viewing distance, turned to face it. */
export function oppositePoses(ctx: ObjectiveContext, item: PlacedItem, reference: PlacedItem, gaps: readonly number[] = [OPPOSITE_GAP_M.target, 2.0, 3.0, 1.5, 3.5], laterals: readonly number[] = [0]): PlacementPose[] {
  const own = itemDims(item, ctx.products), refDims = itemDims(reference, ctx.products);
  if (!own || !refDims) return [];
  const poly = ctx.room.floorPolygon, front = frontOf(placedItemRotationY(reference, poly)), current = placedItemRotationY(item, poly);
  const right = rightOf(placedItemRotationY(reference, poly));
  return laterals.flatMap((lateral) => gaps.map((gap) => {
    const distance = refDims.depth / 2 + gap + own.depth / 2;
    const x = reference.position.x + front[0] * distance + right[0] * lateral, z = reference.position.z + front[1] * distance + right[1] * lateral;
    return { offset: [x - item.position.x, z - item.position.z] as Vec2, rotation: wrapRad(Math.atan2(reference.position.x - x, reference.position.z - z) - current) };
  }));
}

// -- corner --------------------------------------------------------------------------------------------------------------------------------

/** The polygon vertices whose interior angle is below 180 degrees (the room polygon is counter-clockwise: the interior is left of every edge). */
export function convexCorners(polygon: readonly Vec2[]): number[] {
  const walls = wallsOf(polygon), n = walls.length;
  return walls.flatMap((next, i) => {
    const prev = walls[(i - 1 + n) % n]!;
    return prev.dir[0] * next.dir[1] - prev.dir[1] * next.dir[0] > 1e-9 ? [i] : [];
  });
}
/** The two walls meeting at vertex `index`: the one ending there and the one starting there. */
export const cornerWalls = (polygon: readonly Vec2[], index: number): [WallSegment, WallSegment] | undefined => {
  const walls = wallsOf(polygon);
  return walls.length >= 3 && index >= 0 && index < walls.length ? [walls[(index - 1 + walls.length) % walls.length]!, walls[index]!] : undefined;
};
/** The three turns a corner item may have: back to wall A, back to wall B, or facing the corner bisector (the room diagonal). */
const cornerHeadings = ([a, b]: [WallSegment, WallSegment]): number[] => {
  const bisector: Vec2 = [a.inwardNormal[0] + b.inwardNormal[0], a.inwardNormal[1] + b.inwardNormal[1]];
  return [heading(a.inwardNormal), heading(b.inwardNormal), heading(bisector)];
};
const supportToward = (dims: ProductDims, rotation: number, n: Vec2): number => {
  const r = rightOf(rotation), f = frontOf(rotation), hw = dims.width / 2, hd = dims.depth / 2;
  return Math.max(...[[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([a, b]) => -(a! * hw * dot(r, n) + b! * hd * dot(f, n))));
};

/** Whether the footprint stands flush in the corner `index` (both adjacent walls within CORNER_FLUSH_M, back to one wall or on the diagonal) and not in a door / window rule. */
export function inCorner(ctx: ObjectiveContext, item: PlacedItem, dims: ProductDims, index: number): boolean {
  const poly = ctx.room.floorPolygon, walls = cornerWalls(poly, index);
  if (!walls || !convexCorners(poly).includes(index)) return false;
  const corners = cornersOf(ctx, item, dims);
  // A wall that carries a window keeps the item off the sill / frame volume (about 12 cm), so a corner beside a window is flush within WINDOW_WALL_CORNER_GAP_M.
  const flush = walls.every((w) => { const d = Math.min(...corners.map((c) => dot([c[0] - w.start[0], c[1] - w.start[1]], w.inwardNormal))); return d >= -0.005 && d <= (hasWindow(ctx, w, poly[index]!, dims.width + 0.5) ? WINDOW_WALL_CORNER_GAP_M : CORNER_FLUSH_M); });
  if (!flush) return false;
  const turn = placedItemRotationY(item, poly), [a, b, diagonal] = cornerHeadings(walls) as [number, number, number];
  if (!(angleError(turn, a) <= WALL_ANGLE_RAD || angleError(turn, b) <= WALL_ANGLE_RAD || angleError(turn, diagonal) <= CORNER_DIAGONAL_TOLERANCE_RAD)) return false;
  return cornerClear(ctx, item, dims, corners, walls);
}
/** The door and window rules of Part 7 at a corner: not in a door's swing / walkway, not in front of a window of the two walls the item reaches. */
function cornerClear(ctx: ObjectiveContext, item: PlacedItem, dims: ProductDims, corners: Vec2[], walls: [WallSegment, WallSegment]): boolean {
  for (const opening of ctx.room.openings) {
    const geo = openingGeo(ctx.room, opening.id);
    if (!geo) continue;
    if (blocksDoor(item, corners, geo)) return false;
    if (walls.some((w) => w.index === opening.wallIndex) && inFrontOfWindow(item, dims, corners, geo)) return false;
  }
  return true;
}

/** Corner index the item is flush in, if any. */
export function cornerOfItem(ctx: ObjectiveContext, item: PlacedItem, dims: ProductDims): number | undefined {
  return convexCorners(ctx.room.floorPolygon).find((index) => inCorner(ctx, item, dims, index));
}

/** Flush poses in one corner: one per turn (back to wall A, back to wall B, the diagonal), solved so the nearest footprint point sits `SNAP_INSET` off each wall. */
export function cornerPoses(ctx: ObjectiveContext, item: PlacedItem, index: number): PlacementPose[] {
  const own = itemDims(item, ctx.products), poly = ctx.room.floorPolygon, walls = cornerWalls(poly, index);
  if (!own || !walls || !convexCorners(poly).includes(index)) return [];
  const [a, b] = walls, current = placedItemRotationY(item, poly), out: PlacementPose[] = [];
  const det = a.inwardNormal[0] * b.inwardNormal[1] - a.inwardNormal[1] * b.inwardNormal[0];
  if (Math.abs(det) < 1e-6) return [];
  // Per heading: flush to both walls, and (a wall with a window) clear of the window sill by 15 cm.
  const insetsOf = (w: WallSegment) => hasWindow(ctx, w, poly[index]!, own.width + 0.5) ? [0.15, SNAP_INSET] : [SNAP_INSET];
  for (const rotation of cornerHeadings(walls)) for (const ia of insetsOf(a)) for (const ib of insetsOf(b)) {
    const ra = supportToward(own, rotation, a.inwardNormal) + ia + dot(a.start, a.inwardNormal);
    const rb = supportToward(own, rotation, b.inwardNormal) + ib + dot(b.start, b.inwardNormal);
    const x = (ra * b.inwardNormal[1] - rb * a.inwardNormal[1]) / det, z = (a.inwardNormal[0] * rb - b.inwardNormal[0] * ra) / det;
    out.push({ offset: [x - item.position.x, z - item.position.z], rotation: wrapRad(rotation - current) });
  }
  return out;
}

/** Convex corners nearest the item first (a request without an index tries the nearest free one first). */
export function cornersByDistance(ctx: ObjectiveContext, item: PlacedItem): number[] {
  const poly = ctx.room.floorPolygon, at = centreOf(item);
  return convexCorners(poly).sort((x, y) => Math.hypot(poly[x]![0] - at[0], poly[x]![1] - at[1]) - Math.hypot(poly[y]![0] - at[0], poly[y]![1] - at[1]) || x - y);
}

/** FIX-02: the free gap (m) between the item's BACK edge and the first wall straight behind it; Infinity when no wall is hit. */
export function wallBehindGapM(polygon: readonly Vec2[], item: PlacedItem, dims: ProductDims, rotation: number): number {
  const back: Vec2 = [-Math.sin(rotation), -Math.cos(rotation)], origin = centreOf(item);
  let nearest = Infinity;
  for (const w of wallsOf(polygon)) {
    const denom = back[0] * w.dir[1] - back[1] * w.dir[0];
    if (Math.abs(denom) < 1e-9) continue;
    const dx = w.start[0] - origin[0], dz = w.start[1] - origin[1];
    const t = (dx * w.dir[1] - dz * w.dir[0]) / denom, along = (dx * back[1] - dz * back[0]) / denom;
    if (t > 1e-9 && along >= -1e-9 && along <= w.length + 1e-9) nearest = Math.min(nearest, t);
  }
  return nearest - dims.depth / 2;
}

/**
 * FIX-01 Part 9: whether an `opposite` request can be met at all: the room's free length along the reference's front axis (from its front edge to the
 * first wall) must hold the minimum viewing gap plus the item's depth. False = the chat refuses (DESTINATION_INFEASIBLE) instead of a card that could only fail.
 */
export function oppositeFeasible(polygon: readonly Vec2[], reference: PlacedItem, referenceDims: ProductDims, ownDepth: number, referenceRotation: number): boolean {
  const front = frontOf(referenceRotation), origin = centreOf(reference);
  let nearest = Infinity;
  for (const w of wallsOf(polygon)) {
    const denom = front[0] * w.dir[1] - front[1] * w.dir[0];
    if (Math.abs(denom) < 1e-9) continue;
    const dx = w.start[0] - origin[0], dz = w.start[1] - origin[1];
    const t = (dx * w.dir[1] - dz * w.dir[0]) / denom, along = (dx * front[1] - dz * front[0]) / denom;
    if (t > 1e-9 && along >= -1e-9 && along <= w.length + 1e-9) nearest = Math.min(nearest, t);
  }
  return Number.isFinite(nearest) && nearest - referenceDims.depth / 2 >= OPPOSITE_GAP_M.min + ownDepth - 1e-9;
}
