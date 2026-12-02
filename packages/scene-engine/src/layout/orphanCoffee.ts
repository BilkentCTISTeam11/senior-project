import type { PlacedItem, RoomDocument, RoomType, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { previousAnchorsOf } from '../anchors';
import { convexPolygonsOverlap, doorSwingPolygon, footprintCorners, placedItemRotationY } from '../geometry';
import { itemDims } from '../itemDims';
import { pointInPolygon } from '../polygon';
import { footprintOf, productKind, validateScene, type ProductDims } from '../validation';
import { walkwayClearance } from '../walkway';
import type { FixtureDims } from '../lighting';
import { layoutFloorObstacles, layoutUnreachableOpenings } from './solve';
import { POPULATION_SETS } from './graph/registry';

/*
 * AI-31 C1 (spec docs/tasks/ai/AI-31-C-rules-spec.md): the orphan coffee table post-pass (rule `seating.orphanCoffee`).
 *
 * A room with a TV and a dining group but no seat has a `sehpa` the solver puts anywhere (s31-3: 7 cm from a dining chair). This pure
 * step moves it onto the TV's axis, long side parallel to the TV wall, at the middle of the free interval between the TV unit and
 * the first foreign footprint (dining table and chairs, each inflated by 0.1 m, any other floor item in the lane). `placeAccents` is the
 * precedent: the real validator with a baseline no-new-issue check, the walkway reachability, no new solid overlap.
 * Fixed grid and fixed candidate order, so the same scene always gives the same pose. The caller (the pipeline) runs it only when the
 * rule's mode is `active`; shadow only reports.
 */

const SEAT_SLUGS: ReadonlySet<string> = POPULATION_SETS.seatingAll; // AI-33 B2: role registry population (parity in graph/roles.parity.test.ts)
// AI-33 B2: the pass moves members of the coffee-table population; COFFEE_SLUG stays as the exported single-slug alias (= POPULATIONS.coffee).
const COFFEE_TABLES = POPULATION_SETS.coffee;
export const COFFEE_SLUG = 'sehpa';
// B2 kept (not a registry population): the TV and the unit play different parts (the unit carries the TV); POPULATIONS.tvAny merges them.
export const TV_SLUG = 'televizyon';
export const TV_UNIT_SLUG = 'tv-unitesi';
// B2 kept (not a registry population): s31-3 inflates only the sandalye and the yemek-masasi (diningSeatApi / diningTable are wider).
const CHAIR_SLUG = 'sandalye';
const DINING_TABLE_SLUG = 'yemek-masasi';
/** Dining table and chairs count inflated: pulled-out chairs and a person at the table need the air. */
const INFLATED = new Set([CHAIR_SLUG, DINING_TABLE_SLUG]);
// B2 kept (not a registry population): a hali by slug (other rugs fall to productKind 'rug' at the use site).
const RUG_SLUG = 'hali';

/** Near-edge gap from the table to the TV unit's front, and gap from the table's far edge to the foreign footprint (m). */
export const ORPHAN_TV_GAP_M = 0.6;
export const ORPHAN_FOREIGN_GAP_M = 0.6;
/** The dining table and the chairs are inflated by this much before they count as foreign. */
export const ORPHAN_CHAIR_INFLATE_M = 0.1;
export const ORPHAN_GRID_M = 0.05;
/** Lateral offsets of the table from the TV axis: 0, +0.05, -0.05, +0.1, ... up to +-0.3. */
export const ORPHAN_LATERAL_MAX_M = 0.3;
/** The walkway width the pose must keep connected (m). */
export const ORPHAN_WALKWAY_M = 0.8;
export const ORPHAN_NO_SPOT = 'ORPHAN_COFFEE_NO_SPOT';
export const ORPHAN_NOT_APPLICABLE = 'ORPHAN_COFFEE_NOT_APPLICABLE';

const UNSAFE = new Set(['DOOR_SWING', 'DOOR_CLEARANCE', 'ITEM_OVERLAP', 'CAPTURED_OVERLAP', 'WALKWAY_CLEARANCE', 'WALL_TOO_SHORT']);
const round3 = (v: number) => Math.round(v * 1000) / 1000;
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const byId = (a: OrphanSized, b: OrphanSized) => (a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0);
const issueKey = (i: { code: string; itemIds: readonly string[]; details?: Record<string, unknown> }) => JSON.stringify([i.code, [...i.itemIds].sort(), i.details?.kind]);

export interface OrphanSized { item: PlacedItem; slug: string; dims: ProductDims; corners: Vec2[] }

function sizedItems(room: RoomDocument, scene: SceneDocument, products: ReadonlyMap<string, ProductDims>): OrphanSized[] {
  return scene.items.flatMap((item) => {
    const dims = itemDims(item, products);
    if (!dims) return [];
    return [{ item, slug: dims.categorySlug ?? '', dims, corners: footprintCorners(footprintOf(item, dims, room.floorPolygon)) }];
  });
}

/** The TV reference piece: the unit carrying the lowest-id TV, or the lowest-id wall TV. `null` when the scene has neither. */
export function tvReferenceOf(sized: readonly OrphanSized[]): OrphanSized | null {
  const tvs = sized.filter((s) => s.slug === TV_SLUG).sort(byId);
  for (const tv of tvs) {
    if (tv.item.parentItemId) {
      const unit = sized.find((s) => s.item.id === tv.item.parentItemId && s.slug === TV_UNIT_SLUG);
      if (unit) return unit;
    } else if (tv.item.anchor === 'WALL') return tv;
    // A free-standing TV with no unit is not a TV wall: the next one is tried.
  }
  return null;
}

/** The frame of the TV reference piece: origin at its centre, `n` its front normal, `d` along its face, `front` the front face distance. */
export interface TvAxis { origin: Vec2; n: Vec2; d: Vec2; front: number; rotation: number }

export function tvAxisOf(ref: OrphanSized, polygon: readonly Vec2[]): TvAxis {
  const rotation = placedItemRotationY(ref.item, polygon);
  const n: Vec2 = [Math.sin(rotation), Math.cos(rotation)];
  return { origin: [ref.item.position.x, ref.item.position.z], n, d: [n[1], -n[0]], front: ref.dims.depth / 2, rotation };
}

const inflated = (s: OrphanSized, by: number, polygon: readonly Vec2[]): Vec2[] => footprintCorners({
  cx: s.item.position.x, cz: s.item.position.z, width: s.dims.width + 2 * by, depth: s.dims.depth + 2 * by, rotationY: placedItemRotationY(s.item, polygon),
});

/** A wall item hanging lower than the table top plus this margin stands where the table would (a low shelf or cabinet). */
export const ORPHAN_WALL_UNDERSIDE_MARGIN_M = 0.1;

/** Does this item physically occupy the space of a coffee table `tableHeight` tall: a floor solid, or a wall item whose underside is below the table top + margin? Rugs never. */
export function occupiesTableSpace(s: OrphanSized, tableHeight: number): boolean {
  if (s.slug === RUG_SLUG || productKind(s.dims, s.item.anchor) === 'rug') return false;
  if (s.item.anchor === 'FLOOR') return true;
  return s.item.anchor === 'WALL' && s.item.position.y < tableHeight + ORPHAN_WALL_UNDERSIDE_MARGIN_M;
}

/** What stands in the lane in front of the TV at one lateral position of the table. */
export interface OrphanLane {
  /** Distance along the axis (from the TV reference centre) to the front of the TV wall furniture. */
  front: number;
  /** Nearest foreign near edge along the axis (`Infinity` when none). */
  nearestForeign: number;
  /** The limit of the free interval: the nearer of the foreign edge and the room wall. */
  farEdge: number;
}

/**
 * The lane of a table of lateral half-width `half` centred `lateral` off the TV axis. Foreign footprints are every item that occupies
 * table space (floor solids and low wall items) except the ignored ids; the dining table and chairs are inflated. Under a WALL TV the
 * furniture that touches the TV wall (a sideboard, a low cabinet) is part of the TV wall: it is no foreign item and its depth pushes the TV
 * front out, so the 0.6 m gap is measured from it. Called again for every lateral offset: the lane moves with the table.
 */
export function laneAt(
  sized: readonly OrphanSized[], axis: TvAxis, wallTv: boolean, ignoreIds: ReadonlySet<string>, half: number, lateral: number, tableHeight: number, polygon: readonly Vec2[],
): OrphanLane {
  const inLane: { ts: number[]; inflatedItem: boolean }[] = [];
  for (const s of sized) {
    if (ignoreIds.has(s.item.id) || !occupiesTableSpace(s, tableHeight)) continue;
    const corners = INFLATED.has(s.slug) ? inflated(s, ORPHAN_CHAIR_INFLATE_M, polygon) : s.corners;
    const ts = corners.map((c) => dot([c[0] - axis.origin[0], c[1] - axis.origin[1]], axis.n));
    const ls = corners.map((c) => dot([c[0] - axis.origin[0], c[1] - axis.origin[1]], axis.d));
    if (Math.min(...ls) >= lateral + half - 1e-9 || Math.max(...ls) <= lateral - half + 1e-9) continue; // outside the lane
    inLane.push({ ts, inflatedItem: INFLATED.has(s.slug) });
  }
  let front = axis.front;
  if (wallTv) for (const it of inLane) if (!it.inflatedItem && Math.min(...it.ts) <= axis.front + 1e-9) front = Math.max(front, Math.max(...it.ts));
  const edges = inLane
    .filter((it) => Math.max(...it.ts) > front + 1e-9 && !(wallTv && !it.inflatedItem && Math.min(...it.ts) <= axis.front + 1e-9))
    .map((it) => Math.min(...it.ts));
  const nearestForeign = Math.min(Infinity, ...edges);
  return { front, nearestForeign, farEdge: Math.min(wallDistance(axis, front, half, lateral, polygon), nearestForeign) };
}

/** Distance along the axis to the room wall, over the lane's centre and two edges (the nearest wins). */
function wallDistance(axis: TvAxis, front: number, half: number, lateral: number, polygon: readonly Vec2[]): number {
  let best = Infinity;
  for (const l of [lateral - half, lateral, lateral + half]) {
    const o: Vec2 = [axis.origin[0] + axis.n[0] * front + axis.d[0] * l, axis.origin[1] + axis.n[1] * front + axis.d[1] * l];
    best = Math.min(best, rayDistance(polygon, o, axis.n));
  }
  return front + best;
}

function rayDistance(poly: readonly Vec2[], o: Vec2, d: Vec2): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    const ex = b[0] - a[0], ez = b[1] - a[1], denom = d[0] * ez - d[1] * ex;
    if (Math.abs(denom) < 1e-9) continue;
    const t = ((a[0] - o[0]) * ez - (a[1] - o[1]) * ex) / denom;
    const s = ((a[0] - o[0]) * d[1] - (a[1] - o[1]) * d[0]) / denom;
    if (t > 1e-9 && s >= -1e-9 && s <= 1 + 1e-9 && t < best) best = t;
  }
  return best;
}

export interface OrphanCoffeeInput {
  room: RoomDocument;
  scene: SceneDocument;
  products: ReadonlyMap<string, ProductDims>;
  fixtures?: ReadonlyMap<string, FixtureDims>;
  /** Items placed or moved in THIS request: only a `sehpa` named here may move (a fixed item of the request never does, whatever its origin). */
  ids: readonly string[];
  /** False (default true): a MANUAL sehpa is never moved. */
  allowMoveManual?: boolean;
  /** The room's type when known. Only a living room, an open-plan room (type LIVING) or an unknown one runs the pass; bedroom, office and the rest do not. */
  roomType?: RoomType | null;
}
export type OrphanCoffeeResult = { item: PlacedItem } | { reason: string };

/** Room types the coffee table pass and its rule apply to: the living room (open plan is a LIVING room with zones) or no type at all. */
export const ORPHAN_ROOM_TYPES: readonly RoomType[] = ['LIVING'];
export const orphanRoomTypeOk = (roomType: RoomType | null | undefined): boolean => roomType == null || ORPHAN_ROOM_TYPES.includes(roomType);

/**
 * The one guard shared by the pass and the rule: a floor `sehpa` with no child on it, not a MANUAL item that may not move.
 * The pass also names the ids of the request (`ids`); the rule has no request, so it passes `ids = null` and judges on scene facts
 * with `allowMoveManual = false` (every MANUAL sehpa is left out). The remaining difference: a MANUAL sehpa the user moved in this
 * request is movable for the pass and not counted by the rule, and a non-MANUAL sehpa that the request left fixed is counted by the
 * rule and never moved by the pass.
 */
export function movableCoffee(s: OrphanSized, scene: { items: readonly PlacedItem[] }, ids: ReadonlySet<string> | null, allowMoveManual: boolean): boolean {
  return COFFEE_TABLES.has(s.slug) && s.item.anchor === 'FLOOR'
    && (ids === null || ids.has(s.item.id))
    && !(s.item.origin === 'MANUAL' && !allowMoveManual)
    && !scene.items.some((i) => i.parentItemId === s.item.id);
}

/** The `sehpa` the post-pass may move (lowest id first), or null. */
export function orphanCandidate(scene: { items: readonly PlacedItem[] }, sized: readonly OrphanSized[], ids: ReadonlySet<string> | null, allowMoveManual: boolean): OrphanSized | null {
  return sized.filter((s) => movableCoffee(s, scene, ids, allowMoveManual)).sort(byId)[0] ?? null;
}

/** True when the scene has a seat on the floor (the coffee table then belongs to a seating group, not to this pass). */
export const hasSeat = (sized: readonly OrphanSized[]): boolean => sized.some((s) => s.item.anchor === 'FLOOR' && SEAT_SLUGS.has(s.slug));

export function placeOrphanCoffee(input: OrphanCoffeeInput): OrphanCoffeeResult {
  const { room, scene, products } = input;
  const polygon = room.floorPolygon;
  if (!orphanRoomTypeOk(input.roomType)) return { reason: ORPHAN_NOT_APPLICABLE };
  const sized = sizedItems(room, scene, products);
  if (hasSeat(sized)) return { reason: ORPHAN_NOT_APPLICABLE };
  const table = orphanCandidate(scene, sized, new Set(input.ids), input.allowMoveManual ?? true);
  const ref = tvReferenceOf(sized);
  if (!table || !ref) return { reason: ORPHAN_NOT_APPLICABLE };

  const axis = tvAxisOf(ref, polygon);
  const wallTv = ref.item.anchor === 'WALL';
  const long = Math.max(table.dims.width, table.dims.depth), short = Math.min(table.dims.width, table.dims.depth);
  // Long side along the TV face: the catalogue width is along the face at the TV's own rotation; a table deeper than wide is turned a quarter.
  const rotationY = table.dims.width >= table.dims.depth ? axis.rotation : axis.rotation + Math.PI / 2;
  const half = long / 2;
  const ignore = new Set([table.item.id, ref.item.id, ...scene.items.filter((i) => i.parentItemId === ref.item.id || i.parentItemId === table.item.id).map((i) => i.id)]);

  const baseline = new Set(validateScene(room, scene, products, { previousAnchors: previousAnchorsOf(scene), walkwayWidth: 0.6, skipWalkway: true }).issues.map(issueKey));
  const swings = room.openings.flatMap((o) => { const arc = o.type === 'DOOR' ? doorSwingPolygon(polygon, o, 16) : null; return arc ? [arc] : []; });
  const solids = sized.filter((s) => s.item.id !== table.item.id && occupiesTableSpace(s, table.dims.height));

  const offsets: number[] = [0];
  for (let k = 1; k * ORPHAN_GRID_M <= ORPHAN_LATERAL_MAX_M + 1e-9; k++) offsets.push(k * ORPHAN_GRID_M, -k * ORPHAN_GRID_M);
  for (const lateral of offsets) {
    // The lane, the 0.6 m gaps and the inflated dining footprints are judged again for every offset: the table's lane moves with it.
    const lane = laneAt(sized, axis, wallTv, ignore, half, lateral, table.dims.height, polygon);
    const lo = lane.front + ORPHAN_TV_GAP_M + short / 2, hi = lane.farEdge - ORPHAN_FOREIGN_GAP_M - short / 2;
    if (hi < lo - 1e-9) continue;
    const mid = (lo + hi) / 2, snapped = Math.round(mid / ORPHAN_GRID_M) * ORPHAN_GRID_M;
    const t = snapped >= lo - 1e-9 && snapped <= hi + 1e-9 ? snapped : mid;
    const x = round3(axis.origin[0] + axis.n[0] * t + axis.d[0] * lateral), z = round3(axis.origin[1] + axis.n[1] * t + axis.d[1] * lateral);
    const next: PlacedItem = { ...table.item, position: { ...table.item.position, x, z }, rotationY: round3(rotationY) };
    const corners = footprintCorners({ cx: x, cz: z, width: table.dims.width, depth: table.dims.depth, rotationY: next.rotationY });
    if (!corners.every((c) => pointInPolygon(c, polygon))) continue;
    if (solids.some((s) => convexPolygonsOverlap(corners, s.corners))) continue;
    if (swings.some((arc) => convexPolygonsOverlap(corners, arc))) continue;
    const trial: SceneDocument = { ...scene, items: scene.items.map((i) => (i.id === next.id ? next : i)) };
    const v = validateScene(room, trial, products, { previousAnchors: previousAnchorsOf(scene), walkwayWidth: 0.6, skipWalkway: true });
    if (v.issues.some((i) => (i.severity === 'BLOCK' || UNSAFE.has(i.code)) && !baseline.has(issueKey(i)))) continue;
    if (layoutUnreachableOpenings({ room, products }, trial).length) continue;
    if (walkwayClearance(polygon, room.openings, layoutFloorObstacles({ room, products }, trial), ORPHAN_WALKWAY_M).length) continue;
    return { item: next };
  }
  return { reason: ORPHAN_NO_SPOT };
}
