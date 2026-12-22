import type { PlacedItem, Vec2 } from '@keyif/scene-schema';
import { effectiveCapturedObjects } from '../capturedEdits';
import { convexPolygonsOverlap, doorSwingPolygon, footprintCorners, footprintInsidePolygon, polygonDistance } from '../geometry';
import { signedArea, validatePolygon, wallsOf } from '../polygon';
import { structureCorners } from '../structures';
import { footprintOf, isCapturedFloorObstacle, slidingDoorIds, validateScene, type ProductDims } from '../validation';
import { createWalkwayGrid } from '../walkway';
import { pathWidth, windowBlockCost } from './seatingArchetypes';
import type { LayoutInput } from './types';
import { DESIGN_STANDARDS as DS } from './designStandards';

/*
 * AI-29 step 3c: pure bedroom SCORING (no generator). It judges a whole layout (the input scene, or what today's solver made of it) so
 * the pipeline can keep a valid input layout when the solver result is not better (input-vs-result gate, like the dining gate).
 *
 * Hard gates (`valid`): the real `validateScene` (walls, door swing, opening frames), every solid inside the room and overlapping nothing
 * (the validator tolerates overlaps), and a walkway raster >= 0.6 m.
 *
 * Cost (additive, lower is better, points; 1 mild, >= 5 serious). The per-term breakdown goes to the trace.
 *   headboard      bed head edge away from a wall (> 5 cm, 10 pts/m, <= 8); headboard span in front of a door (6 x share) or window (2 x share)
 *   nightstand     per nightstand: gap to the bed side beyond 10 cm (10 pts/m, <= 4) + head end more than 15 cm off the bed head (4 pts/m, <= 2);
 *                  all nightstands on one side of the bed (1)
 *   symmetry       two nightstands at different distances from the bed axis (> 6 cm, 8 pts/m, <= 3); bed off the middle of its headboard
 *                  wall (> 25 cm, 2 pts/m, <= 4; shifted for a door or window it is still a cost, not a rule)
 *   sideAccess     0.6 m x 0.9 m free strip beside the foot half of the bed: both sides free 0, one side 1.5 (small rooms), none 8
 *   wardrobeFront  free depth in front of a wardrobe below 0.6 m (10 pts/m, <= 5 each)
 *   windowBlock    window front covered by tall items (shared with the seating generator)
 *   doorCrowd      a solid bedroom item closer than 0.3 m to the (enlarged) door swing (10 pts/m, <= 3 each)
 */

// B2 kept (not a registry population): exported bedroom slugs; scoring needs exactly a yatak (sleeping anchors also hold ranza, besik, ...).
export const BEDROOM_BED = 'yatak', BEDROOM_NIGHTSTAND = 'komodin', BEDROOM_WARDROBE = 'gardirop';
export interface BedroomEvaluation {
  valid: boolean; score: number; costs: Record<string, number>; metrics: Record<string, number>; walkwayWidthM: number;
}
const WIDTHS = [...DS.circulation.walkwayLadderM];
const sum = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0);
const cap = (v: number, max: number) => Math.min(max, Math.max(0, v));
const toLocal = (c: Vec2, theta: number, p: Vec2): Vec2 => [(p[0] - c[0]) * Math.cos(theta) - (p[1] - c[1]) * Math.sin(theta), (p[0] - c[0]) * Math.sin(theta) + (p[1] - c[1]) * Math.cos(theta)];

/** Side-access region in the bed frame, using the side and front axes of the scorer. */
export function bedSideAccessStrip(centre: Vec2, rotationY: number, dims: Pick<ProductDims, 'width' | 'depth'>,
  side: Vec2, front: Vec2, sign: number): Vec2[] {
  const cx = centre[0] + side[0] * sign * (dims.width / 2 + 0.3) + front[0] * (dims.depth / 2 - 0.45);
  const cz = centre[1] + side[1] * sign * (dims.width / 2 + 0.3) + front[1] * (dims.depth / 2 - 0.45);
  return footprintCorners({ cx, cz, width: DS.bed.sideAccessM.stripWidthM, depth: DS.bed.sideAccessM.length, rotationY });
}

/** True when the scene holds exactly one bed (the only layouts this scoring judges). */
export function hasBedroomBed(input: LayoutInput, items: readonly PlacedItem[]): boolean {
  return items.filter((i) => input.products.get(i.productId)?.categorySlug === BEDROOM_BED).length === 1;
}

/** Score a whole layout (`items` replaces the scene items). `null` when the scene has no single bed or cannot be judged. */
export function evaluateBedroomLayout(input: LayoutInput, items: PlacedItem[]): BedroomEvaluation | null {
  const polygon = input.room.floorPolygon as Vec2[];
  if (polygon.length > 64 || validatePolygon(polygon).length || signedArea(polygon) <= 0) return null;
  if (items.some((i) => !input.products.has(i.productId))) return null;
  const slug = (i: PlacedItem) => input.products.get(i.productId)?.categorySlug ?? '';
  const beds = items.filter((i) => slug(i) === BEDROOM_BED);
  if (beds.length !== 1) return null;
  const bed = beds[0]!;
  const judged: LayoutInput = { ...input, scene: { ...input.scene, items } };
  const shapeOf = (item: PlacedItem): Vec2[] => footprintCorners(footprintOf(item, input.products.get(item.productId)!, polygon));
  const isSolid = (item: PlacedItem) => item.anchor === 'FLOOR' && !['hali', 'perde'].includes(slug(item));
  const walls = wallsOf(polygon);
  const stationary = [
    ...effectiveCapturedObjects(input.room, input.scene).filter(isCapturedFloorObstacle).map((c) => footprintCorners({ cx: c.position.x, cz: c.position.z, width: c.width, depth: c.depth, rotationY: c.rotationY })),
    ...(input.room.structures ?? []).map(structureCorners),
  ];
  const solids = items.filter(isSolid);
  const width = pathWidth({ input: judged, stationary, isSolid, shapeOf, widths: WIDTHS, grids: WIDTHS.map((w) => createWalkwayGrid(polygon, input.room.openings, w)) }, items, WIDTHS.map(() => new Map()));
  // The validator tolerates overlapping furniture (the owner rated it a defect), so the gate adds: inside the room, no solid overlap.
  const shapes = solids.map(shapeOf);
  const clean = shapes.every((a, i) => footprintInsidePolygon(a, polygon) && !stationary.some((o) => convexPolygonsOverlap(a, o)) && !shapes.slice(i + 1).some((o) => convexPolygonsOverlap(a, o)));
  const valid = clean && width !== undefined && validateScene(input.room, judged.scene, input.products, { skipWalkway: true }).ok;

  const bd = input.products.get(bed.productId)!, r = bed.rotationY, bc: Vec2 = [bed.position.x, bed.position.z];
  const front: Vec2 = [Math.sin(r), Math.cos(r)], side: Vec2 = [Math.cos(r), -Math.sin(r)], back: Vec2 = [-front[0], -front[1]];
  const blockersFor = (self: PlacedItem) => [...stationary, ...solids.filter((o) => o.id !== self.id).map(shapeOf)];
  const metrics: Record<string, number> = {};

  // headboard: ray from the head edge centre along the back direction to the nearest wall.
  const head: Vec2 = [bc[0] + back[0] * bd.depth / 2, bc[1] + back[1] * bd.depth / 2];
  let gap = Infinity, hitWall = -1, hitT = 0;
  for (const w of walls) {
    const den = back[0] * w.dir[1] - back[1] * w.dir[0];
    if (Math.abs(den) < 1e-9) continue;
    const dx = w.start[0] - head[0], dz = w.start[1] - head[1];
    const t = (dx * w.dir[1] - dz * w.dir[0]) / den, s = (dx * back[1] - dz * back[0]) / den;
    if (t >= -0.02 && s >= -1e-6 && s <= w.length + 1e-6 && t < gap) { gap = Math.max(0, t); hitWall = w.index; hitT = s; }
  }
  let headboard = gap === Infinity ? 8 : cap((gap - 0.05) * 10, 8);
  if (gap <= 0.3 && hitWall >= 0) {
    const lo = hitT - bd.width / 2, hi = hitT + bd.width / 2;
    for (const o of input.room.openings.filter((x) => x.wallIndex === hitWall && (x.type === 'DOOR' || x.type === 'WINDOW'))) {
      const share = cap(Math.min(hi, o.offset + o.width) - Math.max(lo, o.offset), bd.width) / bd.width;
      headboard += (o.type === 'DOOR' ? 6 : 2) * share;
    }
  }
  metrics.headGapM = gap === Infinity ? -1 : gap;

  // nightstands (bed frame: u across, v along the front; head edge at v = -depth / 2).
  const stands = items.filter((i) => slug(i) === BEDROOM_NIGHTSTAND);
  let nightstand = 0, minGap = Infinity;
  const offsets: { sign: number; dist: number }[] = [];
  for (const ns of stands) {
    const local = shapeOf(ns).map((p) => toLocal(bc, r, p));
    const us = local.map((p) => p[0]), vs = local.map((p) => p[1]);
    const centre = (Math.min(...us) + Math.max(...us)) / 2, sign = centre < 0 ? -1 : 1;
    const g = sign < 0 ? -Math.max(...us) - bd.width / 2 : Math.min(...us) - bd.width / 2;
    const headOff = Math.min(...vs) + bd.depth / 2;
    minGap = Math.min(minGap, g);
    nightstand += cap((g - DS.bed.nightstandGapM.preferredMax) * 10, 4) + cap((Math.abs(headOff) - 0.15) * 4, 2);
    offsets.push({ sign, dist: Math.abs(centre) });
  }
  if (stands.length >= 2 && offsets.every((o) => o.sign === offsets[0]!.sign)) nightstand += 1;
  metrics.nightstandGapM = minGap === Infinity ? -1 : minGap;

  // symmetry about the bed axis.
  let symmetry = 0;
  const left = offsets.filter((o) => o.sign < 0), right = offsets.filter((o) => o.sign > 0);
  if (left.length === 1 && right.length === 1) symmetry += cap((Math.abs(left[0]!.dist - right[0]!.dist) - 0.06) * 8, 3);
  if (gap <= 0.3 && hitWall >= 0) symmetry += cap((Math.abs(hitT - walls[hitWall]!.length / 2) - 0.25) * 2, 4);

  // side access: free 0.6 x 0.9 m strips (2 cm tolerance) beside the foot half of the bed.
  const bedBlockers = blockersFor(bed);
  let open = 0;
  for (const sign of [-1, 1]) {
    const strip = bedSideAccessStrip(bc, r, bd, side, front, sign);
    if (footprintInsidePolygon(strip, polygon) && !bedBlockers.some((b) => convexPolygonsOverlap(strip, b))) open++;
  }
  const sideAccess = open === 2 ? 0 : open === 1 ? 1.5 : 8;
  metrics.sideOpen = open;

  // wardrobe front clearance: longest free depth (<= 0.9 m, 2 cm steps) in front of the wardrobe.
  let wardrobeFront = 0, minFront = Infinity;
  for (const w of items.filter((i) => slug(i) === BEDROOM_WARDROBE)) {
    const d = input.products.get(w.productId)!, f: Vec2 = [Math.sin(w.rotationY), Math.cos(w.rotationY)];
    const blockers = blockersFor(w);
    let clear = 0;
    for (let len = 0.9; len >= 0.02; len -= 0.02) {
      const strip = footprintCorners({ cx: w.position.x + f[0] * (d.depth / 2 + len / 2), cz: w.position.z + f[1] * (d.depth / 2 + len / 2), width: d.width * 0.9, depth: len, rotationY: w.rotationY });
      if (footprintInsidePolygon(strip, polygon) && !blockers.some((b) => convexPolygonsOverlap(strip, b))) { clear = Math.round(len * 100) / 100; break; }
    }
    minFront = Math.min(minFront, clear);
    wardrobeFront += cap((DS.bed.wardrobeFrontMinM - clear) * 10, 5);
  }
  metrics.wardrobeFrontM = minFront === Infinity ? -1 : minFront;

  // door crowd: bedroom items next to the door swing.
  const sliding = slidingDoorIds(input.room, input.scene, input.products);
  const arcs = input.room.openings.filter((o) => o.type === 'DOOR' && !sliding.has(o.id)).flatMap((o) => {
    const arc = doorSwingPolygon(polygon, o, 16);
    if (!arc) return [];
    const hinge = arc[0]!, k = (o.width + 0.05) / o.width;
    return [arc.map((p): Vec2 => [hinge[0] + (p[0] - hinge[0]) * k, hinge[1] + (p[1] - hinge[1]) * k])];
  });
  let doorCrowd = 0, minDoor = Infinity;
  for (const m of items.filter((i) => [BEDROOM_BED, BEDROOM_NIGHTSTAND, BEDROOM_WARDROBE].includes(slug(i)))) {
    for (const arc of arcs) {
      const g = polygonDistance(shapeOf(m), arc);
      minDoor = Math.min(minDoor, g);
      doorCrowd += cap((0.3 - g) * 10, 3);
    }
  }
  metrics.doorGapM = minDoor === Infinity ? -1 : minDoor;

  const costs: Record<string, number> = {
    headboard, nightstand, symmetry, sideAccess, wardrobeFront,
    windowBlock: windowBlockCost({ input: judged, walls, isSolid, shapeOf }, solids), doorCrowd,
  };
  return { valid, score: sum(costs), costs, metrics, walkwayWidthM: width ?? 0 };
}
