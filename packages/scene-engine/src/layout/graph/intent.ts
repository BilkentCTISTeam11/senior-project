import type { PlacedItem, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { railAt, windowRailSpan } from '../../curtainRails';
import { aabbOf, footprintCorners, placedItemRotationY, polygonDistance } from '../../geometry';
import { itemDims } from '../../itemDims';
import { pointInPolygon, wallsOf } from '../../polygon';
import { itemWallSegment } from '../../runs/walls';
import { SNAP_INSET } from '../../snap';
import { footprintOf } from '../../validation';
import { DESIGN_STANDARDS } from '../designStandards';
import { VIEWING_ANGLE_RAD } from '../effective';
import { BESIDE_DEFAULT_GAP_M, BESIDE_GAPS_M, displacementFrame, type DisplacementFrame, type LayoutRelation, type LayoutRelations, type Prohibition, type CanonicalDestination } from '../relations';
import { angleError, besidePoint, facingAngle, pointRelationDistance, polygonCentre, wallFit, WALL_ANGLE_RAD, WALL_FLUSH_M, OPENING_ALIGNMENT_M } from '../scoring';
import type { LayoutInput } from '../types';
import type { ProductDims } from '../../validation';
import { blocksDoor, cornersOf, inFrontOfWindow, nearOpening, openingGap, openingGeo, openingSidePoses } from './openingTarget';
import { cornerOfItem, cornerPoses, cornersByDistance, convexCorners, inCorner, inFrontOfItem, inFrontOfItemPoses, inFrontOfOpening, inFrontOfOpeningPoses, oppositeOf, oppositePoses, type PlacementPose } from './placementKinds';
import type { IntentMeasure, IntentOutcome, IntentSafety, IntentStatus, ObjectiveContext } from './types';

export const TARGET_PROGRESS_M = 0.005;
export const DISTANCE_TOLERANCE_M = 0.015;
const BETWEEN_AXIS_TOLERANCE_M = 0.10;
const EPS = 1e-7;
type Check = 'satisfied' | 'partial' | 'unmet' | 'unsupported' | 'infeasible';
export interface DestinationResult {
  status: Check;
  unsupportedPredicates: string[];
  /** S1.2: measured movement per movement clause (closer / farther / distance / displacement). */
  measures: IntentMeasure[];
  /** S1.2: sum of |achieved - preferred| over the clauses that carry a preferred (vague-amount) target, metres. 0 without one. */
  preferenceErrorM: number;
}

/** The provisional preference target (m) of a vague amount; an absent amount is `default`. */
export const preferredStepM = (amount?: keyof typeof DESIGN_STANDARDS.targeted.comparativeStepM): number =>
  DESIGN_STANDARDS.targeted.comparativeStepM[amount ?? 'default'];

const centre = ({ position }: PlacedItem): Vec2 => [position.x, position.z];
const itemOf = (scene: SceneDocument, id: string) => scene.items.find(i => i.id === id);

export function destinationGap(ctx: ObjectiveContext, scene: SceneDocument, a: PlacedItem, b: PlacedItem): number | undefined {
  const ad = itemDims(a, ctx.products), bd = itemDims(b, ctx.products);
  if (!ad || !bd) return;
  const polygon = ctx.room.floorPolygon;
  // Translation is judged by the furniture's usable horizontal separation.
  return polygonDistance(footprintCorners(footprintOf(a, ad, polygon)), footprintCorners(footprintOf(b, bd, polygon)));
}

/**
 * The unit vector (plan x, z) a directional displacement moves along. View frame: needs the request's heading, forward = (sin t, cos t),
 * right = (-cos t, sin t) (a viewer facing +z has -x on the right hand), left = (cos t, -sin t). World frame: the room summary's compass,
 * north = -z, south = +z, east = +x, west = -x (the plan has no real heading). Reference frame: from the item's start toward the
 * reference's start centre ('away' reversed). Undefined when the direction cannot be known (never guessed).
 */
export function directionVector(ctx: ObjectiveContext, d: Extract<CanonicalDestination, { kind: 'displacement' }>, start: PlacedItem): Vec2 | undefined {
  const frame = displacementFrame(d);
  switch (d.direction) {
    case undefined: return undefined;
    case 'north': return [0, -1];
    case 'south': return [0, 1];
    case 'east': return [1, 0];
    case 'west': return [-1, 0];
    case 'toward':
    case 'away': {
      const reference = d.referenceId ? itemOf(ctx.baseline, d.referenceId) : undefined;
      // FIX-01 Part 7: toward / away a wall opening is measured to the centre of the opening on its wall.
      const aim: Vec2 | undefined = reference ? [reference.position.x, reference.position.z] : d.openingId ? openingGeo(ctx.room, d.openingId)?.centre : undefined;
      if (!aim || frame !== 'reference') return undefined;
      const x = aim[0] - start.position.x, z = aim[1] - start.position.z, length = Math.hypot(x, z);
      if (length <= EPS) return undefined;
      const sign = d.direction === 'toward' ? 1 : -1;
      return [sign * x / length, sign * z / length];
    }
    default: {
      const t = ctx.viewHeadingRad;
      if (t === undefined || !Number.isFinite(t) || frame !== 'view') return undefined;
      const s = Math.sin(t), c = Math.cos(t);
      return d.direction === 'forward' ? [s, c] : d.direction === 'backward' ? [-s, -c] : d.direction === 'right' ? [-c, s] : [c, -s];
    }
  }
}

/** The most a `noMove { turnOk }` target may translate (the locked-pose position epsilon, 1 mm). */
const TURN_ONLY_TRANSLATION_M = 1e-3;
/** One degree: the same turn epsilon the objective uses to decide that a target without a destination has changed (`changed(id, ..., 1)`). */
export const ROTATE_TOLERANCE_RAD = Math.PI / 180;
/** Wraps an angle to (-PI, PI]. */
export const wrapAngle = (a: number): number => {
  const w = Math.atan2(Math.sin(a), Math.cos(a));
  return w <= -Math.PI + 1e-12 ? Math.PI : w;
};

/** A minimal trusted `LayoutInput` for the shared item-level evaluators (`beside` reads only the room and the product dims). */
const layoutInputOf = (ctx: ObjectiveContext, scene: SceneDocument, relations: LayoutRelations): LayoutInput =>
  ({ room: ctx.room, scene, products: new Map(ctx.products), fixtures: new Map(), requests: [], relations });

/**
 * The ONE rule for each of the three item-level relations. Both the relation fields (`facing` / `against` / `beside`) and the
 * canonical destination kinds (`facing` / `against_wall` / `beside`) call these, so no second gap / side / facing rule exists.
 */
function facingSatisfied(ctx: ObjectiveContext, item: PlacedItem, target: PlacedItem): boolean {
  const delta = placedItemRotationY(item, ctx.room.floorPolygon) - Math.atan2(target.position.x - item.position.x, target.position.z - item.position.z);
  return Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta))) <= VIEWING_ANGLE_RAD;
}
function againstSatisfied(ctx: ObjectiveContext, item: PlacedItem, dims: ProductDims, wallIndex: number): boolean | undefined {
  const wall = wallsOf(ctx.room.floorPolygon)[wallIndex];
  const fit = wall && wallFit(item, dims, wall, ctx.room.floorPolygon);
  return fit ? Math.abs(fit.gap) <= WALL_FLUSH_M && fit.angle <= WALL_ANGLE_RAD && fit.along >= 0 && fit.along <= wall.length : undefined;
}
function besideSatisfied(ctx: ObjectiveContext, scene: SceneDocument, item: PlacedItem, beside: NonNullable<LayoutRelation['beside']>): boolean | undefined {
  const relation: LayoutRelation = { item: item.id, beside };
  const distance = pointRelationDistance(layoutInputOf(ctx, scene, { items: [relation], zones: [] }), scene, item, relation, { items: [relation], zones: [] });
  return distance === undefined ? undefined : distance <= OPENING_ALIGNMENT_M;
}
const besideOf = (d: { referenceId?: string; side: 'left' | 'right'; gapM?: number }): NonNullable<LayoutRelation['beside']> =>
  ({ itemId: d.referenceId!, side: d.side, gapM: d.gapM ?? BESIDE_DEFAULT_GAP_M });
type BesideClause = Extract<CanonicalDestination, { kind: 'beside' }>;

/**
 * FIX-01 live run 2 (D6: "iki ayrı köşeye"): several targets with a `corner` clause and no named corner take DISTINCT convex corners. The assignment with the
 * least total travel (each target's first flush pose), computed from the baseline; this item's corners come back assigned-first. Undefined for one target.
 */
function cornerOrder(ctx: ObjectiveContext, item: PlacedItem): number[] | undefined {
  const ids = [...ctx.completeness.required].filter(id => itemOf(ctx.baseline, id)).sort();
  if (ids.length < 2 || ids.length > 4 || !ids.includes(item.id)) return undefined;
  const corners = convexCorners(ctx.room.floorPolygon);
  const cost = (id: string, c: number) => { const who = itemOf(ctx.baseline, id)!, first = cornerPoses(ctx, who, c)[0]; return first ? Math.hypot(first.offset[0], first.offset[1]) : Infinity; };
  let best: { total: number; picked: number[] } | undefined;
  const walk = (k: number, used: Set<number>, picked: number[], total: number) => {
    if (best && total >= best.total) return;
    if (k === ids.length) { best = { total, picked: [...picked] }; return; }
    for (const c of corners) if (!used.has(c)) { used.add(c); picked.push(c); walk(k + 1, used, picked, total + cost(ids[k]!, c)); picked.pop(); used.delete(c); }
  };
  walk(0, new Set(), [], 0);
  const mine = best?.picked[ids.indexOf(item.id)];
  return mine === undefined ? undefined : [mine, ...cornersByDistance(ctx, item).filter(c => c !== mine)];
}
/** Whether every target stands in its own convex corner (joint verdict of an unnamed `corner` clause with several targets). */
function distinctCorners(ctx: ObjectiveContext, scene: SceneDocument): boolean {
  const found = [...ctx.completeness.required].map(id => { const who = itemOf(scene, id), dims = who && itemDims(who, ctx.products); return who && dims ? cornerOfItem(ctx, who, dims) : undefined; });
  return found.every(c => c !== undefined) && new Set(found).size === found.length;
}

/** Whether `item` stands on the concrete `side` of a beside clause's reference (an item or a wall opening); undefined = not measurable. */
function besideOnSide(ctx: ObjectiveContext, scene: SceneDocument, item: PlacedItem, d: BesideClause, side: 'left' | 'right'): boolean | undefined {
  if (d.openingId !== undefined) { const geo = openingGeo(ctx.room, d.openingId); return geo ? nearOpening(ctx, item, geo, side) : undefined; }
  // Without a stated gap any of the executor's gaps counts (the same range the generator tries).
  return d.gapM !== undefined ? besideSatisfied(ctx, scene, item, besideOf({ ...d, side }))
    : BESIDE_GAPS_M.some(gapM => besideSatisfied(ctx, scene, item, besideOf({ ...d, side, gapM })) === true) ? true : besideSatisfied(ctx, scene, item, besideOf({ ...d, side }));
}

/**
 * FIX-01 Part 9 (B11 / D2: "iki yanına"): `side: 'both'` is met by exactly two targets standing on OPPOSITE sides of the reference, one left and one
 * right. Judged jointly from the scene (the other target is read from `scene`), so it holds whichever route produced the pose.
 */
function besideBoth(ctx: ObjectiveContext, scene: SceneDocument, item: PlacedItem, d: BesideClause): Check {
  const targets = [...ctx.completeness.required].filter(id => itemOf(scene, id)).sort();
  const other = targets.length === 2 && targets.includes(item.id) ? itemOf(scene, targets.find(id => id !== item.id)!) : undefined;
  if (!other) return 'unsupported';
  const sides = (who: PlacedItem) => (['left', 'right'] as const).filter(side => besideOnSide(ctx, scene, who, d, side) === true);
  const mine = sides(item), theirs = sides(other);
  return result(mine.some(side => theirs.some(o => o !== side)), mine.length > 0);
}

/** Candidate poses beside the clause's reference on one concrete side. */
function besidePoses(ctx: ObjectiveContext, item: PlacedItem, d: BesideClause, side: 'left' | 'right', gaps: readonly number[] = [BESIDE_DEFAULT_GAP_M]): DestinationCandidate[] {
  const own = itemDims(item, ctx.products), at = centre(item);
  if (!own) return [];
  if (d.openingId !== undefined) {
    const geo = openingGeo(ctx.room, d.openingId);
    return geo ? openingSidePoses(ctx, item, geo, [side], d.gapM !== undefined ? [d.gapM] : undefined) : [];
  }
  const target = d.referenceId ? itemOf(ctx.baseline, d.referenceId) : undefined;
  if (!target) return [];
  const aligned = wrapAngle(placedItemRotationY(target, ctx.room.floorPolygon) - placedItemRotationY(item, ctx.room.floorPolygon));
  const out: DestinationCandidate[] = [];
  for (const gapM of d.gapM !== undefined ? [d.gapM] : gaps) {
    const point = besidePoint(layoutInputOf(ctx, ctx.baseline, { items: [], zones: [] }), ctx.baseline, own, { item: item.id, beside: besideOf({ ...d, side, gapM }) });
    if (!point) continue;
    // `Relation.beside` measures only the point, assuming the item stands aligned with the target (the gap is then width-to-width).
    // Offer the current rotation first, then the target's own rotation.
    const offset: Vec2 = [point[0] - at[0], point[1] - at[1]];
    out.push({ offset }, ...(Math.abs(aligned) > 1e-6 ? [{ offset, rotation: aligned }] : []));
  }
  return out;
}

/** The sides a beside clause tries, best first. `both`: the assignment of the two targets (one per side) with the least total travel; the other side follows. */
function besideSides(ctx: ObjectiveContext, item: PlacedItem, d: BesideClause): ('left' | 'right')[] {
  if (d.side !== 'both') return [d.side];
  const ids = [...ctx.completeness.required].filter(id => itemOf(ctx.baseline, id)).sort();
  const travel = (who: PlacedItem, side: 'left' | 'right') => { const first = besidePoses(ctx, who, d, side)[0]; return first ? Math.hypot(first.offset[0], first.offset[1]) : Infinity; };
  if (ids.length !== 2 || !ids.includes(item.id)) return ['left', 'right'];
  const [a, b] = ids.map(id => itemOf(ctx.baseline, id)!) as [PlacedItem, PlacedItem];
  const aLeft = travel(a, 'left') + travel(b, 'right') <= travel(a, 'right') + travel(b, 'left');
  const mineLeft = (item.id === a.id) === aLeft;
  return mineLeft ? ['left', 'right'] : ['right', 'left'];
}

function measureDestination(ctx: ObjectiveContext, scene: SceneDocument, item: PlacedItem, d: CanonicalDestination, sink?: IntentMeasure[]): Check {
  const start = itemOf(ctx.baseline, item.id);
  const target = 'referenceId' in d && d.referenceId ? itemOf(scene, d.referenceId) : undefined;
  const at = centre(item);
  const room = aabbOf(ctx.room.floorPolygon);
  const diameter = Math.hypot(room.maxX - room.minX, room.maxZ - room.minZ);
  const result = (ok: boolean, progress = false): Check => ok ? 'satisfied' : progress ? 'partial' : 'unmet';
  if (d.kind === 'displacement') {
    const frame = displacementFrame(d);
    const note = (achievedM: number) => sink?.push({
      itemId: item.id, operation: 'displacement', ...(frame ? { frame } : {}), ...(d.direction ? { direction: d.direction } : {}),
      ...(d.distanceM !== undefined ? { requestedM: d.distanceM } : { preferredM: preferredStepM(d.amount) }), achievedM,
    });
    if (!start || (d.distanceM === undefined && !d.amount)) { note(0); return 'unsupported'; }
    if (d.direction && frame === 'reference' && !target && !(d.openingId && openingGeo(ctx.room, d.openingId))) { note(0); return 'unsupported'; }
    if (d.distanceM !== undefined && d.distanceM - DISTANCE_TOLERANCE_M > diameter && start.anchor === 'FLOOR' && item.anchor === 'FLOOR') { note(0); return 'infeasible'; }
    const dx = at[0] - start.position.x, dz = at[1] - start.position.z;
    const moved = Math.hypot(dx, dz);
    /** FIX-01 Part 7: "toward" a door / window is "closer" for the two rules: not in the door's way, not in front of a window the item reaches. */
    const openingRules = (verdict: Check): Check => {
      const geo = d.direction === 'toward' && d.openingId ? openingGeo(ctx.room, d.openingId) : undefined, dims = itemDims(item, ctx.products);
      if (verdict !== 'satisfied' || !geo || !dims) return verdict;
      const corners = cornersOf(ctx, item, dims);
      return blocksDoor(item, corners, geo) || (openingGap(corners, geo) <= DESIGN_STANDARDS.targeted.nextToMaxGapM + EPS && inFrontOfWindow(item, dims, corners, geo)) ? 'unmet' : verdict;
    };
    if (d.direction) {
      const u = directionVector(ctx, d, start);
      if (!u) { note(0); return 'unsupported'; }
      const along = dx * u[0] + dz * u[1];
      const lateral = Math.abs(dx * u[1] - dz * u[0]);
      note(along);
      if (d.distanceM === undefined) {
        // Vague amount: any clean movement of at least TARGET_PROGRESS_M along the direction meets it; the preferred amount only ranks.
        return openingRules(result(along + EPS >= TARGET_PROGRESS_M && lateral <= DISTANCE_TOLERANCE_M, along > EPS));
      }
      return openingRules(result(Math.abs(along - d.distanceM) <= Math.min(DISTANCE_TOLERANCE_M, d.distanceM / 4) && lateral <= DISTANCE_TOLERANCE_M,
        along > EPS && Math.hypot(along - d.distanceM, lateral) < d.distanceM - EPS));
    }
    note(moved);
    return result(Math.abs(moved - d.distanceM!) <= Math.min(DISTANCE_TOLERANCE_M, d.distanceM! / 4), moved > EPS && moved < 2 * d.distanceM!);
  }

  /** The measured fact of a turning kind: metres the centre moved and degrees turned from the starting pose. */
  const fact = (operation: 'facing' | 'beside' | 'against_wall' | 'rotate' | 'in_front_of' | 'corner' | 'opposite' | 'away_from_wall') => {
    if (!start) return;
    const turn = wrapAngle(placedItemRotationY(item, ctx.room.floorPolygon) - placedItemRotationY(start, ctx.room.floorPolygon)) * 180 / Math.PI;
    sink?.push({ itemId: item.id, operation, achievedM: Math.hypot(at[0] - start.position.x, at[1] - start.position.z), ...(Math.abs(turn) >= 0.05 ? { turnedDeg: turn } : {}) });
  };
  if (d.kind === 'against_wall') {
    const dims = itemDims(item, ctx.products), wall = wallsOf(ctx.room.floorPolygon)[d.wallIndex];
    if (!dims || !wall) return 'unsupported';
    if (item.anchor === 'FLOOR' && dims.width - DISTANCE_TOLERANCE_M > wall.length) return 'infeasible';
    const ok = againstSatisfied(ctx, item, dims, d.wallIndex);
    fact('against_wall');
    return ok === undefined ? 'unsupported' : result(ok);
  }
  if (d.kind === 'away_from_wall') {
    if (!start) return 'unsupported';
    const poly = ctx.room.floorPolygon, r = placedItemRotationY(start, poly), dx = at[0] - start.position.x, dz = at[1] - start.position.z;
    const along = dx * Math.sin(r) + dz * Math.cos(r), lateral = Math.abs(dx * Math.cos(r) - dz * Math.sin(r));
    sink?.push({ itemId: item.id, operation: 'away_from_wall', requestedM: d.distanceM, achievedM: along });
    const turned = angleError(placedItemRotationY(item, poly), r) > ROTATE_TOLERANCE_RAD;
    return result(!turned && Math.abs(along - d.distanceM) <= Math.min(DISTANCE_TOLERANCE_M, d.distanceM / 4) && lateral <= DISTANCE_TOLERANCE_M, along > EPS);
  }
  if (d.kind === 'rotate') {
    if (!start) return 'unsupported';
    const poly = ctx.room.floorPolygon, wanted = d.deg * Math.PI / 180;
    const error = angleError(placedItemRotationY(item, poly) - placedItemRotationY(start, poly), wanted);
    fact('rotate');
    return result(error <= ROTATE_TOLERANCE_RAD, error < Math.abs(wrapAngle(wanted)) - ROTATE_TOLERANCE_RAD);
  }

  // FIX-02: facing a wall opening = turned toward its centre (no reference item).
  if (d.kind === 'facing' && d.openingId !== undefined) {
    const point = facingTarget(ctx, d, item);
    if (!point) return 'unsupported';
    fact('facing');
    return result(facingSatisfied(ctx, item, point));
  }
  // FIX-01 Part 9: corner / in_front_of an opening need no reference item.
  if (d.kind === 'corner') {
    const dims = itemDims(item, ctx.products);
    if (!dims) return 'unsupported';
    const poly = ctx.room.floorPolygon;
    if (d.cornerIndex !== undefined && !convexCorners(poly).includes(d.cornerIndex)) return 'unsupported';
    if (!convexCorners(poly).length) return 'infeasible';
    fact('corner');
    const one = d.cornerIndex !== undefined ? inCorner(ctx, item, dims, d.cornerIndex) : cornerOfItem(ctx, item, dims) !== undefined;
    return result(one && (d.cornerIndex !== undefined || ctx.completeness.required.size < 2 || distinctCorners(ctx, scene)), one);
  }
  if (d.kind === 'in_front_of' && d.openingId !== undefined) {
    const geo = openingGeo(ctx.room, d.openingId), dims = itemDims(item, ctx.products);
    if (!geo || !dims) return 'unsupported';
    fact('in_front_of');
    return result(inFrontOfOpening(ctx, item, dims, geo));
  }
  if ('openingId' in d && d.openingId !== undefined && (d.kind === 'near' || d.kind === 'closer' || d.kind === 'farther' || d.kind === 'beside')) return measureOpeningClause(ctx, scene, item, d, sink);
  if (!target) { if (d.kind === 'closer' || d.kind === 'farther') sink?.push({ itemId: item.id, operation: d.kind, preferredM: preferredStepM(d.amount), achievedM: 0 }); return 'unsupported'; }
  if (d.kind === 'facing') { fact('facing'); return result(facingSatisfied(ctx, item, target)); }
  if (d.kind === 'in_front_of' || d.kind === 'opposite') {
    const dims = itemDims(item, ctx.products), targetDims = itemDims(target, ctx.products);
    if (!dims || !targetDims) return 'unsupported';
    fact(d.kind);
    return result(d.kind === 'in_front_of' ? inFrontOfItem(ctx, item, dims, target, targetDims, d.gapM) : oppositeOf(ctx, item, dims, target, targetDims, VIEWING_ANGLE_RAD));
  }
  if (d.kind === 'beside') {
    fact('beside');
    if (d.side === 'both') return besideBoth(ctx, scene, item, d);
    const ok = besideOnSide(ctx, scene, item, d, d.side);
    return ok === undefined ? 'unsupported' : result(ok);
  }
  if (d.kind === 'between') {
    const other = itemOf(scene, d.otherReferenceId);
    if (!other || other.id === target.id) return 'unsupported';
    const ax = other.position.x - target.position.x, az = other.position.z - target.position.z;
    const length = Math.hypot(ax, az);
    if (length <= EPS) return 'unsupported';
    const x = at[0] - target.position.x, z = at[1] - target.position.z;
    const along = (x * ax + z * az) / length;
    const lateral = Math.abs(x * az - z * ax) / length;
    return result(along > EPS && along < length - EPS && lateral <= BETWEEN_AXIS_TOLERANCE_M);
  }
  const gap = destinationGap(ctx, scene, item, target);
  if (gap === undefined) return 'unsupported';
  if (d.kind === 'near') return result(gap <= DESIGN_STANDARDS.targeted.nextToMaxGapM + EPS);
  const baseTarget = itemOf(ctx.baseline, target.id);
  const oldGap = start && baseTarget ? destinationGap(ctx, ctx.baseline, start, baseTarget) : undefined;
  if (d.kind === 'distance') {
    sink?.push({ itemId: item.id, operation: 'distance', requestedM: d.distanceM, achievedM: gap });
    if (d.distanceM - DISTANCE_TOLERANCE_M > diameter && item.anchor === 'FLOOR' && target.anchor === 'FLOOR') return 'infeasible';
    const error = Math.abs(gap - d.distanceM);
    return result(error <= DISTANCE_TOLERANCE_M, oldGap !== undefined && error < Math.abs(oldGap - d.distanceM) - EPS);
  }
  if (!start || oldGap === undefined) { sink?.push({ itemId: item.id, operation: d.kind, preferredM: preferredStepM(d.amount), achievedM: 0 }); return 'unsupported'; }
  const progress = d.kind === 'closer' ? oldGap - gap : gap - oldGap;
  sink?.push({ itemId: item.id, operation: d.kind, preferredM: preferredStepM(d.amount), achievedM: progress });
  if (d.kind === 'closer' && oldGap + EPS < TARGET_PROGRESS_M) return 'infeasible';
  const translated = Math.hypot(item.position.x - start.position.x, item.position.z - start.position.z);
  return result(progress + EPS >= TARGET_PROGRESS_M && translated + EPS >= TARGET_PROGRESS_M, progress > EPS && translated > EPS);
}

/** FIX-01 Part 7: near / beside / closer / farther of a wall opening (a door or a window), with the window and door rules in the verdict. */
function measureOpeningClause(
  ctx: ObjectiveContext, scene: SceneDocument, item: PlacedItem, d: Extract<CanonicalDestination, { kind: 'near' | 'closer' | 'farther' | 'beside' }>, sink?: IntentMeasure[],
): Check {
  const geo = openingGeo(ctx.room, d.openingId!), dims = itemDims(item, ctx.products), start = itemOf(ctx.baseline, item.id);
  if (!geo || !dims) return 'unsupported';
  if (d.kind === 'near' || d.kind === 'beside') {
    if (d.kind === 'beside' && d.side === 'both') { if (start) sink?.push({ itemId: item.id, operation: 'beside', achievedM: Math.hypot(item.position.x - start.position.x, item.position.z - start.position.z) }); return besideBoth(ctx, scene, item, d); }
    const ok = nearOpening(ctx, item, geo, d.kind === 'beside' ? d.side as 'left' | 'right' : undefined);
    if (d.kind === 'beside' && start) sink?.push({ itemId: item.id, operation: 'beside', achievedM: Math.hypot(item.position.x - start.position.x, item.position.z - start.position.z) });
    return ok === undefined ? 'unsupported' : result(ok);
  }
  const startDims = start && itemDims(start, ctx.products);
  if (!start || !startDims) { sink?.push({ itemId: item.id, operation: d.kind, preferredM: preferredStepM(d.amount), achievedM: 0 }); return 'unsupported'; }
  const oldGap = openingGap(cornersOf(ctx, start, startDims), geo), corners = cornersOf(ctx, item, dims), gap = openingGap(corners, geo);
  const progress = d.kind === 'closer' ? oldGap - gap : gap - oldGap;
  sink?.push({ itemId: item.id, operation: d.kind, preferredM: preferredStepM(d.amount), achievedM: progress });
  if (d.kind === 'closer' && oldGap + EPS < TARGET_PROGRESS_M) return 'infeasible';
  if (d.kind === 'closer' && blocksDoor(item, corners, geo)) return 'unmet'; // never closer by standing in the door's way
  if (d.kind === 'closer' && gap <= DESIGN_STANDARDS.targeted.nextToMaxGapM + EPS && inFrontOfWindow(item, dims, corners, geo)) return 'unmet'; // nor in front of the glass
  const translated = Math.hypot(item.position.x - start.position.x, item.position.z - start.position.z);
  return result(progress + EPS >= TARGET_PROGRESS_M && translated + EPS >= TARGET_PROGRESS_M, progress > EPS && translated > EPS);
}
const result = (ok: boolean, progress = false): Check => ok ? 'satisfied' : progress ? 'partial' : 'unmet';

/**
 * S1.2.1: the prohibitions that bind a target. A recovery (the API could not carry the request out safely) acts as `noMove`.
 */
export function effectiveProhibitions(safety: IntentSafety | undefined): readonly Prohibition[] {
  if (!safety) return [];
  return safety.recovery ? [{ kind: 'noMove' }, ...safety.prohibitions] : safety.prohibitions;
}

/** True when a target is held still (an explicit noMove or a recovery): its destination is not evaluated, nothing may move it. */
export const heldStill = (safety: IntentSafety | undefined): boolean => effectiveProhibitions(safety).some(p => p.kind === 'noMove' && !p.turnOk);

/**
 * S1.2.1: the first user prohibition a candidate scene violates for target `id`, as a short label, else undefined. Measured against
 * the baseline (`ctx.baseline`) with the same TARGET_PROGRESS_M as the closer / farther clauses.
 *  - noMove: `poseChanged` (the caller's locked-pose test: any translation, rotation or anchor change).
 *  - notCloser / notFarther: the footprint gap to the reference shrank / grew by more than TARGET_PROGRESS_M. The reference is the
 *    prohibition's own, else the request's reference item and every item the target's own clauses name. No measurable reference = no breach.
 *  - notDirection: movement along the direction exceeds TARGET_PROGRESS_M. A view-frame direction without a heading cannot be measured.
 */
export function prohibitionBreach(
  ctx: ObjectiveContext, scene: SceneDocument, id: string, safety: IntentSafety | undefined, referenceId: string | undefined, poseChanged: boolean,
): string | undefined {
  const prohibitions = effectiveProhibitions(safety);
  if (!prohibitions.length) return undefined;
  const start = itemOf(ctx.baseline, id), item = itemOf(scene, id);
  if (!start || !item) return undefined;
  const relation = ctx.targetRelations?.find(entry => entry.item === id);
  const clauseRefs = (relation?.destination ?? []).flatMap(d => [('referenceId' in d ? d.referenceId : undefined), d.kind === 'between' ? d.otherReferenceId : undefined]);
  for (const p of prohibitions) {
    if (p.kind === 'noMove') {
      // `turnOk`: the user asked for a turn only; a pure rotation about the item's own centre is not a movement.
      const breached = p.turnOk ? Math.hypot(item.position.x - start.position.x, item.position.z - start.position.z) > TURN_ONLY_TRANSLATION_M || item.anchor !== start.anchor : poseChanged;
      if (breached) return 'noMove';
      continue;
    }
    if (p.kind === 'notDirection') {
      const u = directionVector(ctx, { kind: 'displacement', direction: p.direction }, start);
      if (!u) continue;
      if ((item.position.x - start.position.x) * u[0] + (item.position.z - start.position.z) * u[1] > TARGET_PROGRESS_M) return `notDirection:${p.direction}`;
      continue;
    }
    // FIX-01 Part 7: a prohibition (or, without one of its own, the target's clauses) may name a wall opening: its gap is the footprint-to-frame separation.
    const openRefs = p.openingId ? [p.openingId] : p.referenceId ? [] : [...new Set((relation?.destination ?? []).flatMap(d => ('openingId' in d && d.openingId ? [d.openingId] : [])))];
    for (const openingId of openRefs) {
      const geo = openingGeo(ctx.room, openingId), now = itemDims(item, ctx.products), before = itemDims(start, ctx.products);
      if (!geo || !now || !before) continue;
      const gap = openingGap(cornersOf(ctx, item, now), geo), oldGap = openingGap(cornersOf(ctx, start, before), geo);
      if (p.kind === 'notCloser' ? oldGap - gap > TARGET_PROGRESS_M : gap - oldGap > TARGET_PROGRESS_M) return `${p.kind}:${openingId}`;
    }
    const refs = new Set((p.openingId ? [] : p.referenceId ? [p.referenceId] : [referenceId, ...clauseRefs]).filter((r): r is string => r !== undefined && r !== id));
    for (const ref of refs) {
      const now = itemOf(scene, ref), before = itemOf(ctx.baseline, ref);
      if (!now || !before) continue;
      const gap = destinationGap(ctx, scene, item, now), oldGap = destinationGap(ctx, ctx.baseline, start, before);
      if (gap === undefined || oldGap === undefined) continue;
      if (p.kind === 'notCloser' ? oldGap - gap > TARGET_PROGRESS_M : gap - oldGap > TARGET_PROGRESS_M) return `${p.kind}:${ref}`;
    }
  }
  return undefined;
}

/** True when the relation carries a positional clause of its own. `facing` and plain `zone` membership are not positional. */
const hasExplicitPosition = (r: LayoutRelation) =>
  !!r.destination?.length || !!(r.centeredOn || r.beside || r.against || r.under || r.above || r.onSurface || r.onWindow);

/** Evaluate every accepted explicit clause. Missing geometry and unknown predicates stay visible. */
export function evaluateDestination(ctx: ObjectiveContext, scene: SceneDocument, id: string, implicitNear?: string): DestinationResult {
  const item = itemOf(scene, id);
  const relation = ctx.targetRelations?.find(entry => entry.item === id);
  const dims = item && itemDims(item, ctx.products);
  if (!item || !dims) return { status: 'unsupported', unsupportedPredicates: ['subject'], measures: [], preferenceErrorM: 0 };
  const r: LayoutRelation = relation ?? { item: id };
  const relations: LayoutRelations = { items: [r], zones: [...(ctx.targetZones ?? [])] };
  const input: LayoutInput = layoutInputOf(ctx, scene, relations);
  const checks: Check[] = [], unsupportedPredicates: string[] = [], measures: IntentMeasure[] = [];
  const check = (field: string, value: Check | boolean | undefined) => {
    if (value === undefined || value === 'unsupported') unsupportedPredicates.push(field);
    checks.push(value === true ? 'satisfied' : value === false ? 'unmet' : value ?? 'unsupported');
  };
  for (const [field, value] of Object.entries(r)) {
    if (value === undefined || field === 'item') continue;
    switch (field) {
      case 'destination':
        for (const d of r.destination ?? []) check(d.kind, measureDestination(ctx, scene, item, d, measures));
        break;
      case 'against': {
        check(field, againstSatisfied(ctx, item, dims, r.against!.wallIndex));
        break;
      }
      case 'facing': {
        const target = itemOf(scene, r.facing!);
        if (!target) { check(field, undefined); break; }
        check(field, facingSatisfied(ctx, item, target));
        break;
      }
      case 'zone': {
        if (r.centeredOn?.type === 'zone' && r.centeredOn.zoneId === r.zone) break;
        const zone = ctx.targetZones?.find(z => z.id === r.zone);
        check(field, zone && pointInPolygon(centre(item), zone.polygon));
        break;
      }
      case 'onSurface':
        check(field, item.anchor === 'SURFACE' && item.parentItemId === r.onSurface);
        break;
      case 'onWindowAlign':
        if (!r.onWindow) check(field, undefined);
        break;
      case 'onWindow': {
        const opening = ctx.room.openings.find(o => o.id === r.onWindow && o.type === 'WINDOW');
        const wall = itemWallSegment(item, ctx.room, null, wallsOf(ctx.room.floorPolygon));
        if (!opening) { check(field, undefined); break; }
        if (!wall || item.anchor !== 'WALL' || item.wallIndex !== opening.wallIndex) { check(field, false); break; }
        const along = (item.position.x - wall.start[0]) * wall.dir[0] + (item.position.z - wall.start[1]) * wall.dir[1];
        const centerAlong = opening.offset + opening.width / 2;
        const rail = railAt(scene.curtainRails, item.wallIndex, centerAlong);
        if (!rail) { check(field, false); break; }
        const align = r.onWindowAlign ?? 'centre';
        const span = windowRailSpan(rail, opening);
        const expected = align === 'start' ? span.start + dims.width / 2
          : align === 'end' ? span.end - dims.width / 2 : centerAlong;
        check(field, Math.abs(along - expected) <= OPENING_ALIGNMENT_M);
        break;
      }
      case 'centeredOn': {
        const target = r.centeredOn;
        if (target?.type !== 'zone') {
          const distance = pointRelationDistance(input, scene, item, { item: id, centeredOn: target }, relations);
          check(field, distance === undefined ? undefined : distance <= OPENING_ALIGNMENT_M);
          break;
        }
        const zone = ctx.targetZones?.find(z => z.id === target.zoneId);
        const center = zone && polygonCentre(zone.polygon);
        check(field, center && Math.hypot(item.position.x - center[0], item.position.z - center[1]) <= OPENING_ALIGNMENT_M);
        break;
      }
      case 'beside':
      case 'above':
      case 'under': {
        const distance = pointRelationDistance(input, scene, item, { item: id, [field]: value }, relations);
        check(field, distance === undefined ? undefined : distance <= OPENING_ALIGNMENT_M && (field !== 'above' || item.anchor === 'CEILING'));
        break;
      }
      default: check(field, undefined);
    }
  }
  // An implicit proximity never overrides an explicit positional request (destination, centring, beside/against/under/above/on-surface/window).
  if (implicitNear && !hasExplicitPosition(r)) check('near', measureDestination(ctx, scene, item, { kind: 'near', referenceId: implicitNear }));
  if (!checks.length) check('destination', undefined);
  const status = (['infeasible', 'unsupported'] as const).find(s => checks.includes(s))
    ?? (checks.every(s => s === 'satisfied') ? 'satisfied'
      : checks.some(s => s === 'partial' || s === 'satisfied') ? 'partial' : 'unmet');
  const preferenceErrorM = measures.reduce((sum, m) => m.preferredM === undefined ? sum : sum + Math.abs(m.achievedM - m.preferredM), 0);
  return { status, unsupportedPredicates, measures, preferenceErrorM };
}

/** Round to the millimetre so reports and traces stay stable. */
const mm = (x: number) => Math.round(x * 1000) / 1000;

/**
 * S1.2: the outcome of a targeted request from the winner's `targetStatus` and its clause measures. `reduced` = the request is met
 * (satisfied) but a vague clause achieved less than `reducedBelowShare` of its preferred amount. Explicit numeric clauses are never
 * `reduced`: they are met or `partial`. Undefined when the request has no movement clause and nothing to report.
 */
export function intentOutcomeOf(
  targetStatus: 'satisfied' | 'partial' | 'unsupported' | 'unmet' | 'infeasible' | undefined, measures: readonly IntentMeasure[],
): IntentOutcome | undefined {
  if (!targetStatus || (!measures.length && targetStatus === 'satisfied')) return undefined;
  const items = measures.map(m => ({ ...m, achievedM: mm(m.achievedM), ...(m.turnedDeg !== undefined ? { turnedDeg: Math.round(m.turnedDeg * 10) / 10 } : {}), ...(m.requestedM !== undefined ? { requestedM: mm(m.requestedM) } : {}),
    ...(m.preferredM !== undefined ? { preferredM: mm(m.preferredM) } : {}) }));
  const share = DESIGN_STANDARDS.targeted.reducedBelowShare;
  const status: IntentStatus = targetStatus === 'unmet' ? 'unresolved' : targetStatus === 'satisfied'
    ? (items.some(m => m.preferredM !== undefined && m.achievedM + 1e-9 < share * m.preferredM) ? 'reduced' : 'satisfied')
    : targetStatus;
  return { status, items };
}

/** Lengths around a preferred amount: the amount itself first, then +-2.5 cm and +-5 cm (positive only). */
const aroundPreferred = (p: number): number[] => [p, p - 0.025, p + 0.025, p - 0.05, p + 0.05].filter(n => n > 0.004);

/** Footprint gap between `item` shifted by `delta` and `target` (baseline poses). */
function shiftedGap(ctx: ObjectiveContext, item: PlacedItem, target: PlacedItem, delta: Vec2): number | undefined {
  return destinationGap(ctx, ctx.baseline, { ...item, position: { ...item.position, x: item.position.x + delta[0], z: item.position.z + delta[1] } }, target);
}

/**
 * The shortest translation length along unit vector `u` (toward the target for closer, away for farther) after which the footprint-gap
 * progress equals `wanted`. Progress is monotone along a straight line toward the target centre (the footprints overlap there) and
 * away from it up to the room's extent, so this bisects. A closer progress beyond the starting gap is clamped to the touching length;
 * a farther progress the room cannot give returns undefined.
 */
function lengthForProgress(ctx: ObjectiveContext, item: PlacedItem, target: PlacedItem, u: Vec2, sign: 1 | -1, wanted: number, oldGap: number, toCentre: number): number | undefined {
  const room = aabbOf(ctx.room.floorPolygon);
  const progressAt = (t: number) => {
    const gap = shiftedGap(ctx, item, target, [sign * u[0] * t, sign * u[1] * t]);
    return gap === undefined ? 0 : sign === 1 ? oldGap - gap : gap - oldGap;
  };
  const goal = sign === 1 ? Math.min(wanted, oldGap) : wanted;
  let low = 0, high = sign === 1 ? toCentre : Math.hypot(room.maxX - room.minX, room.maxZ - room.minZ);
  if (progressAt(high) + 1e-9 < goal) return undefined;
  for (let i = 0; i < 40; i++) {
    const mid = (low + high) / 2;
    if (progressAt(mid) >= goal) high = mid; else low = mid;
  }
  return high;
}

/**
 * One candidate pose change of a target, from its ORIGINAL pose. `offset` is the translation of the target's centre (metres);
 * `rotation`, when present, is the RELATIVE turn about the target's own centre in radians (positive = rotationY increases),
 * applied before the translation (a rigid motion of the target and everything resting on it). Absent = no turn.
 */
export interface DestinationCandidate { offset: Vec2; rotation?: number }

/** What a facing clause turns toward: the reference item (baseline pose) or, for an opening, a point item standing at the opening's centre on its wall. */
function facingTarget(ctx: ObjectiveContext, d: Extract<CanonicalDestination, { kind: 'facing' }>, like: PlacedItem): PlacedItem | undefined {
  if (d.referenceId !== undefined) return itemOf(ctx.baseline, d.referenceId);
  const geo = d.openingId !== undefined ? openingGeo(ctx.room, d.openingId) : undefined;
  return geo ? { ...like, id: `opening:${geo.id}`, position: { x: geo.centre[0], y: 0, z: geo.centre[1] } } : undefined;
}

/** The turn (radians, relative to the item's current rotation) that makes `item` face `ref` from a centre displaced by `offset`. */
function turnToFace(ctx: ObjectiveContext, item: PlacedItem, ref: PlacedItem, offset: Vec2): number {
  const from = { ...item, position: { ...item.position, x: item.position.x + offset[0], z: item.position.z + offset[1] } };
  return wrapAngle(facingAngle(from, ref) - placedItemRotationY(item, ctx.room.floorPolygon));
}

/**
 * Candidate poses for a flush `against_wall` clause: back to the wall (front = the inward normal), centre `depth / 2` off the wall,
 * sliding along the wall. `alongs` are distances along the wall from its start; each is clamped to keep the footprint on the wall.
 */
function againstWallPoses(ctx: ObjectiveContext, item: PlacedItem, wallIndex: number, alongs: readonly number[]): DestinationCandidate[] {
  const wall = wallsOf(ctx.room.floorPolygon)[wallIndex], dims = itemDims(item, ctx.products);
  if (!wall || !dims) return [];
  const half = dims.width / 2;
  const lo = Math.min(half, wall.length / 2), hi = Math.max(wall.length - half, wall.length / 2);
  const rotation = wrapAngle(Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]) - placedItemRotationY(item, ctx.room.floorPolygon));
  const out: DestinationCandidate[] = [];
  for (const a of alongs) {
    const along = Math.min(hi, Math.max(lo, a));
    const reach = dims.depth / 2 + SNAP_INSET;
    const x = wall.start[0] + wall.dir[0] * along + wall.inwardNormal[0] * reach, z = wall.start[1] + wall.dir[1] * along + wall.inwardNormal[1] * reach;
    if (!out.some(c => Math.hypot(c.offset[0] - (x - item.position.x), c.offset[1] - (z - item.position.z)) < 1e-4))
      out.push({ offset: [x - item.position.x, z - item.position.z], rotation });
  }
  return out;
}

/**
 * Reference-directed candidates from the original pose, ordered ahead of general search. Translation clauses (closer / farther / near /
 * distance / displacement / between) produce translations; `facing` and `rotate` add a turn to every translation (so a compound
 * request keeps its turn at the new position) and a turn in place; `beside` and `against_wall` produce a position plus the turn
 * their relation requires.
 */
export function destinationCandidates(ctx: ObjectiveContext, item: PlacedItem): DestinationCandidate[] {
  const r = ctx.targetRelations?.find(entry => entry.item === item.id);
  if (!r) return [];
  const at = centre(item), offsets: Vec2[] = [], placed: DestinationCandidate[] = [];
  const aim = (p: Vec2, lengths?: number[]) => {
    const x = p[0] - at[0], z = p[1] - at[1], magnitude = Math.hypot(x,z);
    if (!lengths) offsets.push([x,z]);
    else if (magnitude > EPS) for (const d of lengths) offsets.push([x * d / magnitude, z * d / magnitude]);
  };
  const along = (u: Vec2, lengths: number[]) => { for (const d of lengths) offsets.push([u[0] * d, u[1] * d]); };
  for (const d of r.destination ?? []) {
    if (d.kind === 'displacement' && d.direction) {
      const u = directionVector(ctx, d, item);
      if (!u) continue;
      along(u, d.distanceM !== undefined ? [d.distanceM] : aroundPreferred(preferredStepM(d.amount)));
      continue;
    }
    if (d.kind === 'away_from_wall') {
      const r = placedItemRotationY(item, ctx.room.floorPolygon);
      along([Math.sin(r), Math.cos(r)], [d.distanceM]);
      continue;
    }
    if (d.kind === 'facing' || d.kind === 'rotate') continue; // turns are applied to the candidates below
    if (d.kind === 'against_wall') {
      const wall = wallsOf(ctx.room.floorPolygon)[d.wallIndex];
      const own = wall && itemDims(item, ctx.products);
      if (!wall || !own) continue;
      const current = (item.position.x - wall.start[0]) * wall.dir[0] + (item.position.z - wall.start[1]) * wall.dir[1];
      placed.push(...againstWallPoses(ctx, item, d.wallIndex, [current, wall.length / 2]));
      continue;
    }
    // FIX-01 Part 9: corner / in_front_of / opposite place the item at an exact pose (the executor validates and ranks).
    if (d.kind === 'corner') {
      const wanted = d.cornerIndex !== undefined ? (convexCorners(ctx.room.floorPolygon).includes(d.cornerIndex) ? [d.cornerIndex] : []) : cornerOrder(ctx, item) ?? cornersByDistance(ctx, item);
      // FIX-01 live run 2 (B13: "corner by the window"): with another clause beside `corner`, the corners whose pose already satisfies it come first.
      const others = (r.destination ?? []).filter(o => o.kind !== 'corner');
      const satisfiesOthers = (index: number) => {
        const pose = cornerPoses(ctx, item, index)[0];
        if (!pose) return false;
        const moved = { ...item, position: { ...item.position, x: item.position.x + pose.offset[0], z: item.position.z + pose.offset[1] }, rotationY: item.rotationY + pose.rotation };
        const trial: SceneDocument = { ...ctx.baseline, items: ctx.baseline.items.map(i => i.id === item.id ? moved : i) };
        return others.every(o => measureDestination(ctx, trial, moved, o) === 'satisfied');
      };
      const ranked = others.length ? [...wanted.filter(satisfiesOthers), ...wanted.filter(i => !satisfiesOthers(i))] : wanted;
      for (const index of ranked) placed.push(...cornerPoses(ctx, item, index));
      continue;
    }
    if (d.kind === 'in_front_of') {
      if (d.openingId !== undefined) { const geo = openingGeo(ctx.room, d.openingId); if (geo) placed.push(...inFrontOfOpeningPoses(ctx, item, geo)); }
      else { const reference = d.referenceId ? itemOf(ctx.baseline, d.referenceId) : undefined; if (reference) placed.push(...inFrontOfItemPoses(ctx, item, reference, d.gapM)); }
      continue;
    }
    if (d.kind === 'opposite') {
      const reference = itemOf(ctx.baseline, d.referenceId);
      if (reference) placed.push(...oppositePoses(ctx, item, reference));
      continue;
    }
    // FIX-01 Part 7: a wall opening is the reference: wall-flush poses beside its span (each side, or the named one) and translations toward it.
    if ('openingId' in d && d.openingId !== undefined && (d.kind === 'near' || d.kind === 'closer' || d.kind === 'farther' || d.kind === 'beside')) {
      const geo = openingGeo(ctx.room, d.openingId), own = itemDims(item, ctx.products);
      if (!geo || !own) continue;
      if (d.kind === 'beside') { for (const side of besideSides(ctx, item, d)) placed.push(...besidePoses(ctx, item, d, side)); continue; }
      placed.push(...openingSidePoses(ctx, item, geo, ['right', 'left']));
      {
        const gap = openingGap(cornersOf(ctx, item, own), geo), step = d.kind === 'farther' ? -1 : 1;
        const lengths: number[] = [];
        for (const n of [...(d.kind === 'near' && gap - DESIGN_STANDARDS.targeted.nextToMaxGapM > 0 ? [gap - DESIGN_STANDARDS.targeted.nextToMaxGapM + 0.01] : []),
          ...(d.kind === 'near' ? [] : aroundPreferred(preferredStepM(d.amount))), 0.05, 0.10, 0.025, 0.15, 0.25, 0.50]) if (!lengths.some(l => Math.abs(l - n) < 0.002)) lengths.push(n);
        aim(geo.centre, lengths.map(n => n * step));
      }
      continue;
    }
    const target = 'referenceId' in d && d.referenceId ? itemOf(ctx.baseline, d.referenceId) : undefined;
    if (d.kind === 'beside') {
      for (const side of besideSides(ctx, item, d)) placed.push(...besidePoses(ctx, item, d, side));
      continue;
    }
    if (d.kind === 'displacement' && !target) {
      if (d.distanceM !== undefined) offsets.push([d.distanceM,0], [-d.distanceM,0], [0,d.distanceM], [0,-d.distanceM]);
      continue;
    }
    if (!target) continue;
    if (d.kind === 'between') {
      const other = itemOf(ctx.baseline, d.otherReferenceId);
      if (other) for (const t of [0.5, 0.25, 0.75]) aim([
        (1-t) * target.position.x + t * other.position.x, (1-t) * target.position.z + t * other.position.z,
      ]);
    } else if (d.kind === 'displacement') {
      if (d.distanceM !== undefined) aim(centre(target), [d.distanceM]);
    } else if (d.kind === 'distance') {
      const gap = destinationGap(ctx, ctx.baseline, item, target);
      if (gap !== undefined) {
        const delta = gap - d.distanceM;
        aim(centre(target), [delta, ...[-0.01, 0.01, -0.05, 0.05].map(n => delta + n)]);
      }
    } else {
      const step = (d.kind === 'farther' ? -1 : 1);
      const gap = destinationGap(ctx, ctx.baseline, item, target);
      const nearStep = d.kind === 'near' && gap !== undefined ? gap - DESIGN_STANDARDS.targeted.nextToMaxGapM : 0;
      const legacy = [0.05, 0.10, 0.025, 0.15, 0.25, 0.50];
      let preferred: number[] = [];
      if (d.kind !== 'near' && gap !== undefined) {
        // Lengths that give the preferred footprint-gap progress (and +-2.5 / 5 cm around it) on the line through the reference centre.
        const x = target.position.x - at[0], z = target.position.z - at[1], magnitude = Math.hypot(x, z);
        if (magnitude > EPS) {
          const u: Vec2 = [x / magnitude, z / magnitude];
          preferred = aroundPreferred(preferredStepM(d.amount))
            .map(p => lengthForProgress(ctx, item, target, u, d.kind === 'farther' ? -1 : 1, p, gap, magnitude))
            .filter((n): n is number => n !== undefined);
        }
      }
      const lengths: number[] = [];
      for (const n of [...(nearStep > 0 ? [nearStep + 0.01] : []), ...preferred, ...legacy]) if (!lengths.some(l => Math.abs(l - n) < 0.002)) lengths.push(n);
      aim(centre(target), lengths.map(n => n * step));
    }
  }
  const center = r.centeredOn;
  if (center?.type === 'zone') {
    const zone = ctx.targetZones?.find(z => z.id === center.zoneId);
    if (zone) aim(polygonCentre(zone.polygon));
  } else if (center?.type === 'item') {
    const reference = itemOf(ctx.baseline, center.itemId);
    if (reference) aim(centre(reference));
  }
  // A facing / rotate clause turns the item at whatever position the other clauses choose (a facing turn is recomputed per position).
  const facing = (r.destination ?? []).find((d): d is Extract<CanonicalDestination, { kind: 'facing' }> => d.kind === 'facing');
  const facingRef = facing && facingTarget(ctx, facing, item);
  const rotate = (r.destination ?? []).find((d): d is Extract<CanonicalDestination, { kind: 'rotate' }> => d.kind === 'rotate');
  const turnAt = (offset: Vec2): number | undefined => facingRef ? turnToFace(ctx, item, facingRef, offset) : rotate ? rotate.deg * Math.PI / 180 : undefined;
  const out: DestinationCandidate[] = [];
  const push = (offset: Vec2, own?: number) => { const rotation = turnAt(offset) ?? own; out.push({ offset, ...(rotation !== undefined ? { rotation } : {}) }); };
  for (const o of offsets) push(o);
  for (const c of placed) {
    if (facingRef && c.rotation !== undefined && (r.destination ?? []).some(d => d.kind === 'against_wall')) out.push(c); // the wall fixes the turn
    else push(c.offset, c.rotation);
  }
  const hasTurn = turnAt([0, 0]) !== undefined;
  if (hasTurn && !(r.destination ?? []).some(d => d.kind === 'against_wall')) push([0, 0]);
  return out;
}

/** Reference-directed translations from the original pose (the turn-free candidates of `destinationCandidates`). */
export function destinationOffsets(ctx: ObjectiveContext, item: PlacedItem): Vec2[] {
  return destinationCandidates(ctx, item).filter(c => c.rotation === undefined).map(c => c.offset);
}

const ADAPTIVE_BEARINGS = 32;
// Coarse directions first, followed by the intervals between those directions.
const ADAPTIVE_STEPS = [
  0, 4, -4, 8, -8, 12, -12, 16,
  2, -2, 6, -6, 10, -10, 14, -14,
  1, -1, 3, -3, 5, -5, 7, -7, 9, -9, 11, -11, 13, -13, 15, -15,
];
const GAP_REFINEMENT_STEPS = 18;

/** Turn-free adaptive translations (the `rotation`-less yields of `adaptiveDestinationCandidates`). */
export function* adaptiveDestinationOffsets(ctx: ObjectiveContext, item: PlacedItem, probe: () => boolean): Generator<Vec2> {
  for (const c of adaptiveDestinationCandidates(ctx, item, probe)) if (c.rotation === undefined) yield c.offset;
}

/**
 * A bounded repair pass for an unmet targeted move. Translations, plus (for `against_wall`) positions sliding along the wall with the
 * required turn. A `facing` / `rotate` clause turns every yielded translation. The caller validates the complete scene, including
 * obstacles and circulation, and ranks it with the ordinary objective. The probe callback covers missed rays as well as yielded poses.
 */
export function* adaptiveDestinationCandidates(
  ctx: ObjectiveContext, item: PlacedItem, probe: () => boolean,
): Generator<DestinationCandidate> {
  const clauses = ctx.targetRelations?.find(r => r.item === item.id)?.destination ?? [];
  const facing = clauses.find((d): d is Extract<CanonicalDestination, { kind: 'facing' }> => d.kind === 'facing');
  const facingRef = facing && facingTarget(ctx, facing, item);
  const rotate = clauses.find((d): d is Extract<CanonicalDestination, { kind: 'rotate' }> => d.kind === 'rotate');
  const turned = (offset: Vec2): DestinationCandidate => {
    const rotation = facingRef ? turnToFace(ctx, item, facingRef, offset) : rotate ? rotate.deg * Math.PI / 180 : undefined;
    return { offset, ...(rotation !== undefined ? { rotation } : {}) };
  };
  for (const c of adaptiveTranslations(ctx, item, probe)) yield turned(c);
  // Live run 2 (C9: "berjeri televizyona baktır"): turning in place may hit a neighbour; a facing-only request may also step up to 30 cm to clear it
  // (a `noMove` prohibition still vetoes any step: the objective rejects it).
  if (facingRef && !clauses.some(d => d.kind !== 'facing')) {
    for (const length of [0.1, 0.2, 0.3]) for (let k = 0; k < 8; k++) {
      if (!probe()) return;
      const angle = k * Math.PI / 4;
      yield turned([Math.cos(angle) * length, Math.sin(angle) * length]);
    }
  }
  // FIX-01 Part 7: wall-flush poses beside a wall opening, at more gaps than the first-pass candidates.
  for (const clause of clauses) {
    if (!('openingId' in clause) || clause.openingId === undefined || (clause.kind !== 'near' && clause.kind !== 'beside')) continue;
    const geo = openingGeo(ctx.room, clause.openingId);
    if (!geo || !probe()) continue;
    for (const pose of openingSidePoses(ctx, item, geo, clause.kind === 'beside' ? besideSides(ctx, item, clause) : ['right', 'left'], [0.1, 0.2, 0.35, 0.5, 0.02]))
      yield { offset: pose.offset, rotation: pose.rotation };
  }
  // Live run 2 (A3): a beside clause without a stated gap also tries the wider gaps, when the default one found nothing.
  for (const clause of clauses) {
    if (clause.kind !== 'beside' || clause.openingId !== undefined || clause.gapM !== undefined || !probe()) continue;
    for (const side of besideSides(ctx, item, clause)) for (const pose of besidePoses(ctx, item, clause, side, BESIDE_GAPS_M.slice(1))) yield pose;
  }
  // FIX-01 Part 9: more viewing distances of an `opposite` clause, and the other corners' poses are already in the first pass.
  for (const clause of clauses) {
    if (clause.kind !== 'opposite') continue;
    const reference = itemOf(ctx.baseline, clause.referenceId);
    if (!reference || !probe()) continue;
    // other viewing distances, then slid sideways (within the lateral tolerance) to clear whatever stands on the exact axis (live run 2, A2)
    for (const pose of oppositePoses(ctx, item, reference, [1.75, 2.25, 2.75, 3.25])) yield pose;
    for (const pose of oppositePoses(ctx, item, reference, [2.5, 2.0, 3.0, 1.5, 3.5], [0.15, -0.15, 0.25, -0.25])) { if (!probe()) return; yield pose; }
  }
  const wall = clauses.find((d): d is Extract<CanonicalDestination, { kind: 'against_wall' }> => d.kind === 'against_wall');
  const w = wall && wallsOf(ctx.room.floorPolygon)[wall.wallIndex];
  if (w) {
    // Fast path: the item's current position along the wall and the wall's middle. Fill in the rest of the wall.
    for (const f of [0.25, 0.75, 0.125, 0.375, 0.625, 0.875, 0.05, 0.95]) {
      if (!probe()) return;
      yield* againstWallPoses(ctx, item, wall.wallIndex, [w.length * f]);
    }
  }
}

function* adaptiveTranslations(
  ctx: ObjectiveContext, item: PlacedItem, probe: () => boolean,
): Generator<Vec2> {
  const clauses = ctx.targetRelations?.find(r => r.item === item.id)?.destination ?? [];
  const at = centre(item);
  const bounds = aabbOf(ctx.room.floorPolygon);
  const dims = itemDims(item, ctx.products);
  if (!dims) return;
  const shape = footprintCorners(footprintOf(item, dims, ctx.room.floorPolygon)).map(([x, z]): Vec2 => [x - at[0], z - at[1]]);
  const inBounds = ([x, z]: Vec2) => x >= bounds.minX && x <= bounds.maxX && z >= bounds.minZ && z <= bounds.maxZ;
  const offset = ([x, z]: Vec2): Vec2 => [x - at[0], z - at[1]];
  const between = clauses.find(d => d.kind === 'between');
  for (const clause of clauses) {
    if (clause.kind === 'displacement') {
      // A directed request never authorises a new direction.
      if (clause.direction || clause.distanceM === undefined) continue;
      const distance = clause.distanceM;
      for (const step of ADAPTIVE_STEPS) {
        if (!probe()) return;
        const angle = step * (2 * Math.PI / ADAPTIVE_BEARINGS);
        const p: Vec2 = [at[0] + Math.cos(angle) * distance, at[1] + Math.sin(angle) * distance];
        if (inBounds(p)) yield offset(p);
      }
      continue;
    }
    if (clause.kind === 'facing' || clause.kind === 'beside' || clause.kind === 'against_wall' || clause.kind === 'rotate' || clause.kind === 'corner' || clause.kind === 'in_front_of' || clause.kind === 'opposite' || clause.kind === 'away_from_wall') continue;
    // FIX-01 Part 7: an opening reference rays out from the opening centre on its wall (the frame is the reference shape).
    const geo = 'openingId' in clause && clause.openingId ? openingGeo(ctx.room, clause.openingId) : undefined;
    if ('openingId' in clause && clause.openingId && !geo) continue;
    const target = clause.referenceId ? itemOf(ctx.baseline, clause.referenceId) : undefined;
    if (!target && !geo) continue;
    const anchor = geo ? geo.centre : centre(target!);
    if (clause.kind === 'between') {
      const second = itemOf(ctx.baseline, clause.otherReferenceId);
      if (!second) continue;
      // Fill in the parts of the segment left by the three fast-path samples.
      for (const f of [0.375, 0.625, 0.125, 0.875, 0.1875, 0.8125, 0.3125, 0.6875, 0.4375, 0.5625]) {
        if (!probe()) return;
        const p: Vec2 = [anchor[0] + (second.position.x - anchor[0]) * f, anchor[1] + (second.position.z - anchor[1]) * f];
        if (inBounds(p)) yield offset(p);
      }
      continue;
    }

    const targetDims = target && itemDims(target, ctx.products);
    if ((!targetDims && !geo) || !inBounds(anchor)) continue;
    const targetShape = geo ? geo.frame : footprintCorners(footprintOf(target!, targetDims!, ctx.room.floorPolygon));
    const gapAt = (p: Vec2) => polygonDistance(shape.map(([x, z]) => [x + p[0], z + p[1]]), targetShape);
    const originalGap = gapAt(at);
    const wantedStep = clause.kind === 'closer' || clause.kind === 'farther' ? preferredStepM(clause.amount) : 0;
    const gapGoals = clause.kind === 'distance' ? [clause.distanceM]
      : clause.kind === 'near' ? [DESIGN_STANDARDS.targeted.nextToMaxGapM, DESIGN_STANDARDS.targeted.nextToMaxGapM / 2]
        : clause.kind === 'closer' ? [Math.max(originalGap - wantedStep, 0), originalGap - TARGET_PROGRESS_M - 0.001]
          : [originalGap + wantedStep, originalGap + TARGET_PROGRESS_M + 0.001];
    const paired = target && between && (between.referenceId === target.id || between.otherReferenceId === target.id)
      ? itemOf(ctx.baseline, between.referenceId === target.id ? between.otherReferenceId : between.referenceId)
      : undefined;
    // On a radial request constrained to an axis, try the other endpoint's bearing first.
    const bearing = Math.atan2((paired?.position.z ?? at[1]) - anchor[1], (paired?.position.x ?? at[0]) - anchor[0]);
    for (const goal of new Set(gapGoals)) {
      if (goal < 0) continue;
      for (const step of ADAPTIVE_STEPS) {
        if (!probe()) return;
        const angle = bearing + step * (2 * Math.PI / ADAPTIVE_BEARINGS);
        const x = Math.cos(angle), z = Math.sin(angle);
        const limit = (v: number, origin: number, min: number, max: number) =>
          Math.abs(v) < EPS ? Infinity : ((v > 0 ? max : min) - origin) / v;
        let high = Math.min(limit(x, anchor[0], bounds.minX, bounds.maxX), limit(z, anchor[1], bounds.minZ, bounds.maxZ));
        const point = (r: number): Vec2 => [anchor[0] + r * x, anchor[1] + r * z];
        if (high <= EPS || gapAt(point(high)) < goal) continue;
        // The footprints overlap at the reference centre. Separation is nondecreasing along a ray from there.
        let low = 0;
        for (let i = 0; i < GAP_REFINEMENT_STEPS; i++) {
          const mid = (low + high) / 2;
          if (gapAt(point(mid)) > goal) high = mid; else low = mid;
        }
        yield offset(point(clause.kind === 'near' ? low : (low + high) / 2));
      }
    }
  }
}
