import type { PlacedItem, RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { effectiveCapturedObjects } from '../../capturedEdits';
import { footprintCorners, placedItemRotationY, polygonDistance, segmentHitsConvex } from '../../geometry';
import { itemDims } from '../../itemDims';
import { structureCorners } from '../../structures';
import { footprintOf, isCapturedFloorObstacle, productKind, type ProductDims } from '../../validation';
import { evaluateBedroomLayout } from '../bedroomScoring';
import { DESIGN_STANDARDS as DS, tvScreenWidthM, tvViewingDistance, type Range, type TvViewingDistance } from '../designStandards';
import { chairPulloutM } from '../diningArchetypes';
import { diningChairFacingRad } from '../diningMeasure';
import { diningSeatPair, preferredFacingAngle } from '../effective';
import type { QualitySeverity, QualityUnit, QualityViolation } from '../functionalQuality';
import { angleError } from '../scoring';
import { tvAvailableDepthM } from '../seatingArchetypes';
import type { LayoutInput } from '../types';

/**
 * AI-33 Phase 2, agent A (design 2.5): the PURE measures of the functional quality gate, extracted from functionalQuality.ts without any
 * behaviour change. FQ (the legacy oracle) and the graph evaluator (./evaluate.ts) both call these, so a number is taken the same way in
 * both. Every function takes pieces / numbers / polygons; none groups items or reads a binding (FQ keeps its own grouping).
 *
 * Gate parameters that are NOT design standards (local on purpose, as in FQ): the worse-than-baseline epsilons (5 cm, 5 deg), the focal
 * search radius (6 m) and the floor-excess normalisation (0.5 m, 30 deg).
 */

export const FOCAL_SEARCH_M = 6;
export const WORSE_EPS: Readonly<Record<QualityUnit, number>> = { m: 0.05, deg: 5, count: 0, bool: Infinity };
export const EXCESS_UNIT: Readonly<Record<QualityUnit, number>> = { m: 0.5, deg: 30, count: 1, bool: 1 };
export const RANK: Readonly<Record<QualitySeverity, number>> = { aesthetic: 1, comfort: 2, floor: 3 };
export const POSE_EPS = 1e-6, EPS = 1e-6;
/**
 * The two TV slugs the focal measures need. Passed in, never declared here: FQ (the parity oracle) keeps its own literal (FQ TV_UNIT / TV,
 * design 1.5 risk 2) and the graph evaluator derives them from the role registry (focalKind 'tv', supportClass 'unit').
 */
export interface TvSlugs { unit: string; tv: string }
export const deg = (rad: number) => (rad * 180) / Math.PI;
export const outside = (v: number, [lo, hi]: Range) => v < lo - EPS || v > hi + EPS;

/** One scene item as the gate sees it (footprint, facing, centre). `floor` = FLOOR and not standing on a host. */
export interface Piece {
  item: PlacedItem; dims: ProductDims; slug: string; floor: boolean; rug: boolean;
  shape: Vec2[]; rot: number; face: Vec2; c: Vec2;
}

/** The pieces of `scene` in scene order (items without dims are skipped). Dims via `itemDims` (config / params honoured). */
export function buildPieces(scene: SceneDocument, room: RoomDocument, products: ReadonlyMap<string, ProductDims>): Map<string, Piece> {
  const polygon = room.floorPolygon;
  const pieces = new Map<string, Piece>();
  for (const item of scene.items) {
    const dims = itemDims(item, products);
    if (!dims) continue;
    const rot = placedItemRotationY(item, polygon);
    pieces.set(item.id, {
      item, dims, slug: dims.categorySlug ?? '', floor: item.anchor === 'FLOOR' && !item.parentItemId,
      rug: item.anchor === 'FLOOR' && productKind(dims, 'FLOOR') === 'rug',
      shape: footprintCorners(footprintOf(item, dims, polygon)), rot, face: [Math.sin(rot), Math.cos(rot)], c: [item.position.x, item.position.z],
    });
  }
  return pieces;
}

/** Angle (deg) between `p`'s facing and the direction from its centre to `target` (centreAngle). */
export const towardsDeg = (p: Piece, target: Vec2) => deg(angleError(p.rot, Math.atan2(target[0] - p.c[0], target[1] - p.c[1])));
/** Front-edge centre of `p` (centre + facing x depth / 2). */
export const frontOf = (p: Piece): Vec2 => [p.c[0] + (p.face[0] * p.dims.depth) / 2, p.c[1] + (p.face[1] * p.dims.depth) / 2];
/** The screen point of a TV focal (its front-edge centre). */
export const screenOf = (f: Piece): Vec2 => frontOf(f);

/** TV focals: a FLOOR TV unit; a TV standing on a TV unit resolves to the unit; any other TV (on the wall, a sideboard or the floor) is one. */
export function tvFocals(all: readonly Piece[], pieces: ReadonlyMap<string, Piece>, { unit, tv }: TvSlugs): Piece[] {
  return all.filter((p) => (p.slug === unit && p.floor)
    || (p.slug === tv && !(p.item.parentItemId && pieces.get(p.item.parentItemId)?.slug === unit)));
}

/** Select the same physical screen for measuring and reporting, even when its width is unavailable. */
export function screenPieceOf(f: Piece, all: readonly Piece[], { tv }: TvSlugs): Piece | undefined {
  return f.slug === tv ? f : all.find((p) => p.slug === tv && p.item.parentItemId === f.item.id);
}

/** D4: the screen a focal carries (a TV unit without a TV: unit width / 1.5, as the generator assumes). */
export function tvWidthOf(f: Piece, all: readonly Piece[], slugs: TvSlugs): number | undefined {
  const screen = screenPieceOf(f, all, slugs);
  return screen === f ? screen.dims.width : tvScreenWidthM(screen?.dims.width, f.dims.width);
}

/** The TV the anchor looks at best within the focal search radius (ties: lexical id), or undefined. */
export function bestViewFocal(anchor: Piece, focals: readonly Piece[]): Piece | undefined {
  return focals
    .filter((f) => Math.hypot(f.c[0] - anchor.c[0], f.c[1] - anchor.c[1]) <= FOCAL_SEARCH_M + EPS)
    .map((f) => ({ f, a: towardsDeg(anchor, screenOf(f)) }))
    .sort((x, y) => x.a - y.a || (x.f.item.id < y.f.item.id ? -1 : 1))[0]?.f;
}

export interface View { front: Vec2; screen: Vec2; to: Vec2; distance: number; off: number }
/** Seat front-edge centre -> screen front: distance (frontToScreenDistance) and angle off the seat's facing (frontToScreenAngle, deg). */
export function viewAngle(s: Piece, f: Piece): View {
  const front = frontOf(s), screen = screenOf(f), to: Vec2 = [screen[0] - front[0], screen[1] - front[1]];
  const distance = Math.hypot(to[0], to[1]);
  const off = deg(Math.acos(Math.max(-1, Math.min(1, (to[0] * s.face[0] + to[1] * s.face[1]) / (distance || 1)))));
  return { front, screen, to, distance, off };
}

/** The viewer: the anchor when it watches within the cone, else the best-facing seat (generator `mainView`; ties: larger footprint). */
export function pickViewer(anchor: Piece, seats: readonly Piece[], views: ReadonlyMap<Piece, View>, floorDeg: number): Piece {
  return views.get(anchor)!.off <= floorDeg + EPS ? anchor
    : [...seats].sort((a, b) => views.get(a)!.off - views.get(b)!.off || b.dims.width * b.dims.depth - a.dims.width * a.dims.depth)[0]!;
}

/** D4: the screen-size-aware distance band of `focal` seen by `viewer` (comfort clipped to the depth the room offers along the TV axis). */
export function tvDistanceBand(polygon: readonly Vec2[], all: readonly Piece[], slugs: TvSlugs, focal: Piece, viewer: Piece, v: View): TvViewingDistance {
  return tvViewingDistance(tvWidthOf(focal, all, slugs), tvAvailableDepthM(polygon as Vec2[], v.screen, focal.face, focal.dims.depth, viewer.dims.depth));
}

/** A member of another group (never a rug) or a tall ungrouped item between the viewer front and the screen. */
export function sightLineBlockers(all: readonly Piece[], own: ReadonlySet<string>, focal: Piece, front: Vec2, screen: Vec2, isGrouped: (id: string) => boolean): Piece[] {
  return all.filter((p) => p.floor && !p.rug && !own.has(p.item.id) && p !== focal
    && (isGrouped(p.item.id) || p.dims.height >= DS.tvViewing.sightLineBlockerMinHeightM)
    && segmentHitsConvex(front, screen, p.shape));
}

/** The coffee centre projected on the seat axis from the seat front (alongAxis), and the screen's projection (the upper bound). */
export function coffeeAlong(s: Piece, coffee: Piece, focal: Piece): { value: number; screenAlong: number } {
  const front = frontOf(s), screen = screenOf(focal);
  const value = (coffee.c[0] - front[0]) * s.face[0] + (coffee.c[1] - front[1]) * s.face[1];
  const screenAlong = (screen[0] - front[0]) * s.face[0] + (screen[1] - front[1]) * s.face[1];
  return { value, screenAlong };
}
/** FQ's living floor: the coffee centre lies in front of the sofa front edge and short of the screen (strict, no EPS). */
export const coffeeAlongBreached = (a: { value: number; screenAlong: number }) => a.value <= 0 || a.value >= a.screenAlong;

/** Offset of the coffee centre perpendicular to the seat axis (lateral). */
export function coffeeLateral(s: Piece, coffee: Piece): number {
  const rel: Vec2 = [coffee.c[0] - s.c[0], coffee.c[1] - s.c[1]];
  return Math.abs(rel[0] * s.face[1] - rel[1] * s.face[0]);
}

/**
 * Chair facing (deg). `legacyMin` = D5 shared measure min(angle to the table centre, angle to the side normal) (FQ, API guard, cohesion).
 * `sideNormal` = the angle to the inward normal of the chair's table side only (graph default; a corner chair turned to the centre fails).
 */
export function chairFacingDeg(engineInput: Pick<LayoutInput, 'room' | 'products'>, scene: SceneDocument, s: Piece, table: Piece, mode: 'legacyMin' | 'sideNormal'): number {
  if (mode === 'legacyMin') return deg(diningChairFacingRad(engineInput, scene, s.item, s.dims, table.item, table.dims));
  // Same square pose as diningChairFacingRad (preferredFacingAngle with the solver's seat pair), without the centre-angle alternative.
  const point: Vec2 = [s.item.position.x, s.item.position.z];
  const pair = diningSeatPair(s.dims, table.dims, table.item.id);
  const preferred = preferredFacingAngle(engineInput as LayoutInput, scene, { facing: table.item.id, pair }, s.dims, point);
  const target = preferred ?? Math.atan2(table.item.position.x - point[0], table.item.position.z - point[1]);
  return deg(angleError(s.rot, target));
}

/** Captured floor obstacles and structures of the room (static blockers of the pull-out strip). */
export function stationaryShapes(room: RoomDocument, scene: SceneDocument): Vec2[][] {
  return [
    ...effectiveCapturedObjects(room, scene).filter(isCapturedFloorObstacle)
      .map((c) => footprintCorners({ cx: c.position.x, cz: c.position.z, width: c.width, depth: c.depth, rotationY: c.rotationY })),
    ...(room.structures ?? []).map(structureCorners),
  ];
}

/** Pull-out clearance of seat `s` from its seated reference pose (`travelM` back first): stationary shapes + every other floor solid. */
export function pulloutOf(s: Piece, all: readonly Piece[], stationary: readonly Vec2[][], polygon: readonly Vec2[], travelM: number): number {
  const blockers = [...stationary, ...all.filter((p) => p.floor && !p.rug && p !== s).map((p) => p.shape)];
  return chairPulloutM(s.item, s.dims, polygon as Vec2[], blockers, travelM);
}

/** The closest pair of solids of two groups (edge gap; first minimum in order). `gap` Infinity when either side is empty. */
export function closestSolids(as: readonly Piece[], bs: readonly Piece[]): { gap: number; ids: string[] } {
  let best = { gap: Infinity, ids: [] as string[] };
  for (const p of as) for (const q of bs) {
    const gap = polygonDistance(p.shape, q.shape);
    if (gap < best.gap) best = { gap, ids: [p.item.id, q.item.id] };
  }
  return best;
}

/** The bedroom evaluation the bed rules read (free bed sides, nightstand gap); undefined when it does not apply. */
export function bedMetrics(engineInput: Pick<LayoutInput, 'room' | 'scene' | 'products'>, items: readonly PlacedItem[]) {
  return evaluateBedroomLayout({ ...(engineInput as LayoutInput), fixtures: new Map(), requests: [], relations: { items: [] } }, items as PlacedItem[]);
}

/** How far a violation's measure lies beyond its limit (a number limit is met on the other side, so the distance is the excess). */
export function excessOf(v: Pick<QualityViolation, 'evidence'>): number {
  const { measured, limit, unit } = v.evidence;
  if (unit === 'bool') return 1;
  if (typeof limit === 'number') return Math.abs(measured - limit);
  return Math.max(0, limit[0] - measured, measured - limit[1]);
}
/** Baseline matching key: rule + anchor / item; a pairwise rule uses the sorted anchor pair (its first two ids). */
export const keyOf = (v: QualityViolation) => `${v.ruleId}|${v.ruleId === 'zones.separation' ? v.itemIds.slice(0, 2).join(',') : v.itemIds[0]}`;
