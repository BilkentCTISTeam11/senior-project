/** Resolution of `requiredRoutes` (or the A1 default) against one materialized scene, and the aggregated hard verdict. */
import { effectiveOpeningKind } from '@keyif/scene-schema';
import type { RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { wallsOf } from '../../../polygon';
import type { ProductDims } from '../../../validation';
import { spatialGeometry } from '../../functional-zoning/geometry';
import { isSeatEntry, roleEntryOf } from '../../graph/registry';
import type { CandidateConstraints } from '../constraints';
import { S45 } from './constants';
import { isFlatCovering } from './regions';
import { buildRouteSpace, decideRoutes, type RouteOutcome, type RouteQuery, type RouteVerdict } from './routes';

export interface RouteEvidence extends RouteOutcome { readonly anyDoor?: true }
export interface RequiredCirculationResult {
  readonly outcome: RouteVerdict;
  readonly routes: readonly RouteEvidence[];
  /** Items that are destinations of at least one route (their route findings are superseded in the advisory circulation). */
  readonly destinationItemIds: readonly string[];
  readonly basis: 'explicit' | 'default_A1' | 'default_A1_no_destinations';
  /** Default A1 rule with no seat and no bed in the scene: nothing has to be reached, so the check passes, and this says so explicitly. */
  readonly noDestinations?: { readonly reason: string };
  readonly failedItemIds: readonly string[];
  readonly uncertainItemIds: readonly string[];
}
export const BED_SLUG = 'yatak';
const rank: Record<RouteVerdict, number> = { pass: 0, uncertain: 1, fail: 2 };
const lex = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

export const destinationItemsOf = (pieces: ReadonlyMap<string, { slug: string }>): { seats: string[]; beds: string[] } => {
  const seats: string[] = [], beds: string[] = [];
  for (const [id, p] of pieces) {
    if (p.slug === BED_SLUG) beds.push(id);
    const entry = roleEntryOf(p.slug);
    if (entry && isSeatEntry(entry)) seats.push(id);
  }
  return { seats: seats.sort(lex), beds: beds.sort(lex) };
};

/** Destination item ids only (no geometry); used by the advisory pass before the route analysis runs. */
export function routeDestinationIds(constraints: CandidateConstraints, pieces: ReadonlyMap<string, { slug: string }>): string[] {
  const { seats, beds } = destinationItemsOf(pieces);
  if (!constraints.requiredRoutes) return [...new Set([...seats, ...beds])].sort(lex);
  const ids = constraints.requiredRoutes.flatMap((r) => r.to.kind === 'item' ? [r.to.itemId] : r.to.kind === 'seats' ? seats : beds);
  return [...new Set(ids)].sort(lex);
}

export function requiredCirculation(input: {
  readonly room: RoomDocument; readonly scene: SceneDocument; readonly products: ReadonlyMap<string, ProductDims>; readonly constraints: CandidateConstraints;
}): RequiredCirculationResult {
  const { room, scene, products, constraints } = input;
  const geometry = spatialGeometry(room, scene, products);
  const { seats, beds } = destinationItemsOf(geometry.pieces);
  // Entrances: every walkable opening, i.e. DOOR-type openings and OPENING-type passages (kind PASSAGE). Both are removed from the wall
  // (a walkable passage is never solid wall) and both are route sources. Windows stay wall.
  const doorsOf = room.openings.filter((o) => o.type === 'DOOR' || (o.type === 'OPENING' && effectiveOpeningKind(o) === 'PASSAGE'));
  const doorIds = doorsOf.map((d) => d.id).sort(lex);
  // (an explicit empty list is rejected by constraints validation; defensively it is uncertain here, never a pass)
  const emptyExplicit = constraints.requiredRoutes !== undefined && constraints.requiredRoutes.length === 0;
  const specs = constraints.requiredRoutes
    ?? [...(seats.length || beds.length ? [{ from: { kind: 'door' as const }, to: { kind: 'seats' as const }, widthM: constraints.requiredCirculationWidthM },
      { from: { kind: 'door' as const }, to: { kind: 'beds' as const }, widthM: constraints.requiredCirculationWidthM }] : [])];
  const noDestinations = !constraints.requiredRoutes && specs.length === 0;
  const basis = constraints.requiredRoutes ? 'explicit' as const : noDestinations ? 'default_A1_no_destinations' as const : 'default_A1' as const;
  const polygon = room.floorPolygon;
  const space = buildRouteSpace(polygon, wallsOf(polygon), doorsOf.map((o) => ({ id: o.id, wallIndex: o.wallIndex, offset: o.offset, width: o.width })),
    // item footprints from the pieces (only FLOOR-anchored rugs up to 2 cm are walked over: the same `isFlatCovering` rule as the protected-region check),
    // plus captured objects and structures
    [...[...geometry.pieces.values()].filter((p) => p.floor && !isFlatCovering(p)).map((p) => p.shape as Vec2[]),
      ...geometry.solids.filter((s) => !s.item && s.floorObstacle && s.topM > S45.flatCoveringHeightM).map((s) => s.polygon as Vec2[])]);
  type Plan = { specIdx: number; item: string; anyDoor: boolean; doors: string[]; widthM: number; unresolved?: string };
  const plans: Plan[] = [];
  specs.forEach((spec, specIdx) => {
    const items = spec.to.kind === 'item' ? [spec.to.itemId] : spec.to.kind === 'seats' ? seats : beds;
    const anyDoor = spec.from.kind === 'anyDoor';
    const doors = spec.from.kind === 'door' && spec.from.openingId !== undefined ? [spec.from.openingId] : doorIds;
    // the default rule names seats AND beds: a scene with only one kind has nothing to reach for the other (never an error); an explicit route does
    if (!items.length) { if (constraints.requiredRoutes) plans.push({ specIdx, item: '', anyDoor, doors, widthM: spec.widthM, unresolved: 'no_destination' }); return; }
    for (const item of items) plans.push({ specIdx, item, anyDoor, doors, widthM: spec.widthM });
  });
  const queries: RouteQuery[] = [];
  for (const p of plans) {
    if (p.unresolved) continue;
    const piece = geometry.pieces.get(p.item);
    for (const door of p.doors) if (piece && doorIds.includes(door)) queries.push({ key: `${p.specIdx}|${door}|${p.item}`, doorId: door, itemId: p.item, itemPoly: piece.shape, widthM: p.widthM });
  }
  const decided = new Map(decideRoutes(space, queries).map((o) => [o.key, o]));
  const routes: RouteEvidence[] = [];
  if (emptyExplicit) routes.push({ key: '-|-|-', doorId: '', itemId: '', widthM: constraints.requiredCirculationWidthM, verdict: 'uncertain', reason: 'no_destination' });
  for (const p of plans) {
    if (p.unresolved) {
      // an explicit route whose destination set is empty (no such item, no seat, no bed): nothing can be shown, so never a vacuous pass
      routes.push({ key: `${p.specIdx}|*|-`, doorId: p.doors.join(','), itemId: '', widthM: p.widthM, verdict: 'uncertain', reason: 'no_destination' });
      continue;
    }
    const piece = geometry.pieces.get(p.item);
    const mine = p.doors.map((d) => decided.get(`${p.specIdx}|${d}|${p.item}`)).filter((o): o is RouteOutcome => o !== undefined);
    if (p.doors.length === 0) {
      // a destination that must be reached but a room without any door: never a vacuous pass
      routes.push({ key: `${p.specIdx}|-|${p.item}`, doorId: '', itemId: p.item, widthM: p.widthM, verdict: 'uncertain', reason: 'no_door' });
      continue;
    }
    if (!piece || mine.length !== p.doors.length) {
      // an item without a measurable footprint, or a door that does not exist: never a pass
      routes.push({ key: `${p.specIdx}|*|${p.item}`, doorId: p.doors.join(','), itemId: p.item, widthM: p.widthM, verdict: 'uncertain', reason: 'door_geometry' });
      continue;
    }
    if (p.anyDoor && mine.length) {
      const best = mine.reduce((a, b) => rank[b.verdict] < rank[a.verdict] ? b : a);
      routes.push({ ...best, doorId: 'any', anyDoor: true });
    } else for (const o of mine) routes.push(o);
  }
  if (geometry.missingFloorIds.length) for (let i = 0; i < routes.length; i++) if (routes[i]!.verdict === 'pass') routes[i] = { ...routes[i]!, verdict: 'uncertain', reason: 'door_geometry' };
  const worst = routes.reduce<RouteVerdict>((w, r) => rank[r.verdict] > rank[w] ? r.verdict : w, 'pass');
  const ofVerdict = (v: RouteVerdict) => [...new Set(routes.filter((r) => r.verdict === v).map((r) => r.itemId))].sort(lex);
  return { outcome: worst, routes, destinationItemIds: [...new Set(plans.map((p) => p.item).filter(Boolean))].sort(lex), basis,
    ...(noDestinations ? { noDestinations: { reason: 'default rule A1: the scene has no seat and no bed, so no door-to-destination route is required' } } : {}),
    failedItemIds: ofVerdict('fail').filter(Boolean), uncertainItemIds: ofVerdict('uncertain').filter(Boolean) };
}

/** The oracle's single sample point of a door (0.7 m in from the door centre). Kept only so a test or a report can show how a single point differs from the door strip. */
export function doorSamplePoint(room: RoomDocument, openingId: string, depthM = 0.7): Vec2 | undefined {
  const opening = room.openings.find((o) => o.id === openingId);
  const wall = opening ? wallsOf(room.floorPolygon)[opening.wallIndex] : undefined;
  if (!opening || !wall) return undefined;
  const t = opening.offset + opening.width / 2;
  return [wall.start[0] + wall.dir[0] * t + wall.inwardNormal[0] * depthM, wall.start[1] + wall.dir[1] * t + wall.inwardNormal[1] * depthM];
}
