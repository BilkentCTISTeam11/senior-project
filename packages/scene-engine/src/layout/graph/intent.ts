import type { PlacedItem, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { railAt, windowRailSpan } from '../../curtainRails';
import { aabbOf, footprintCorners, placedItemRotationY, polygonDistance } from '../../geometry';
import { itemDims } from '../../itemDims';
import { pointInPolygon, wallsOf } from '../../polygon';
import { footprintOf } from '../../validation';
import { DESIGN_STANDARDS } from '../designStandards';
import { VIEWING_ANGLE_RAD } from '../effective';
import type { LayoutRelation, LayoutRelations, SpatialDestination } from '../relations';
import { pointRelationDistance, polygonCentre, wallFit, WALL_ANGLE_RAD, WALL_FLUSH_M, OPENING_ALIGNMENT_M } from '../scoring';
import type { LayoutInput } from '../types';
import type { ObjectiveContext } from './types';

export const TARGET_PROGRESS_M = 0.005;
const DISTANCE_TOLERANCE_M = 0.015;
const BETWEEN_AXIS_TOLERANCE_M = 0.10;
const EPS = 1e-7;
type Check = 'satisfied' | 'partial' | 'unmet' | 'unsupported' | 'infeasible';
export interface DestinationResult {
  status: Check;
  unsupportedPredicates: string[];
}

const centre = ({ position }: PlacedItem): Vec2 => [position.x, position.z];
const itemOf = (scene: SceneDocument, id: string) => scene.items.find(i => i.id === id);

export function destinationGap(ctx: ObjectiveContext, scene: SceneDocument, a: PlacedItem, b: PlacedItem): number | undefined {
  const ad = itemDims(a, ctx.products), bd = itemDims(b, ctx.products);
  if (!ad || !bd) return;
  const polygon = ctx.room.floorPolygon;
  // Translation is judged by the furniture's usable horizontal separation.
  return polygonDistance(footprintCorners(footprintOf(a, ad, polygon)), footprintCorners(footprintOf(b, bd, polygon)));
}

function measureDestination(ctx: ObjectiveContext, scene: SceneDocument, item: PlacedItem, d: SpatialDestination): Check {
  const start = itemOf(ctx.baseline, item.id);
  const target = d.referenceId ? itemOf(scene, d.referenceId) : undefined;
  const at = centre(item);
  const room = aabbOf(ctx.room.floorPolygon);
  const diameter = Math.hypot(room.maxX - room.minX, room.maxZ - room.minZ);
  const result = (ok: boolean, progress = false): Check => ok ? 'satisfied' : progress ? 'partial' : 'unmet';
  if (d.kind === 'displacement') {
    if (!start || (d.direction && !target)) return 'unsupported';
    if (d.distanceM - DISTANCE_TOLERANCE_M > diameter && start.anchor === 'FLOOR' && item.anchor === 'FLOOR') return 'infeasible';
    const dx = at[0] - start.position.x, dz = at[1] - start.position.z;
    const moved = Math.hypot(dx, dz);
    if (d.direction && target) {
      const baseTarget = itemOf(ctx.baseline, target.id);
      if (!baseTarget) return 'unsupported';
      const gx = baseTarget.position.x - start.position.x, gz = baseTarget.position.z - start.position.z;
      const axis = Math.hypot(gx, gz);
      if (axis <= EPS) return 'unsupported';
      const sign = d.direction === 'toward' ? 1 : -1;
      const along = sign * (dx * gx + dz * gz) / axis;
      const lateral = Math.abs(dx * gz - dz * gx) / axis;
      return result(Math.abs(along - d.distanceM) <= Math.min(DISTANCE_TOLERANCE_M, d.distanceM / 4) && lateral <= DISTANCE_TOLERANCE_M,
        along > EPS && Math.hypot(along - d.distanceM, lateral) < d.distanceM - EPS);
    }
    return result(Math.abs(moved - d.distanceM) <= Math.min(DISTANCE_TOLERANCE_M, d.distanceM / 4), moved > EPS && moved < 2 * d.distanceM);
  }

  if (!target) return 'unsupported';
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
    if (d.distanceM - DISTANCE_TOLERANCE_M > diameter && item.anchor === 'FLOOR' && target.anchor === 'FLOOR') return 'infeasible';
    const error = Math.abs(gap - d.distanceM);
    return result(error <= DISTANCE_TOLERANCE_M, oldGap !== undefined && error < Math.abs(oldGap - d.distanceM) - EPS);
  }
  if (!start || oldGap === undefined) return 'unsupported';
  if (d.kind === 'closer' && oldGap + EPS < TARGET_PROGRESS_M) return 'infeasible';
  const progress = d.kind === 'closer' ? oldGap - gap : gap - oldGap;
  const translated = Math.hypot(item.position.x - start.position.x, item.position.z - start.position.z);
  return result(progress + EPS >= TARGET_PROGRESS_M && translated + EPS >= TARGET_PROGRESS_M, progress > EPS && translated > EPS);
}

/** Evaluate every accepted explicit clause. Missing geometry and unknown predicates stay visible. */
export function evaluateDestination(ctx: ObjectiveContext, scene: SceneDocument, id: string, implicitNear?: string): DestinationResult {
  const item = itemOf(scene, id);
  const relation = ctx.targetRelations?.find(entry => entry.item === id);
  const dims = item && itemDims(item, ctx.products);
  if (!item || !dims) return { status: 'unsupported', unsupportedPredicates: ['subject'] };
  const r: LayoutRelation = relation ?? { item: id };
  const relations: LayoutRelations = { items: [r], zones: [...(ctx.targetZones ?? [])] };
  const input: LayoutInput = { room: ctx.room, scene, products: new Map(ctx.products), fixtures: new Map(), requests: [], relations };
  const checks: Check[] = [], unsupportedPredicates: string[] = [];
  const check = (field: string, value: Check | boolean | undefined) => {
    if (value === undefined || value === 'unsupported') unsupportedPredicates.push(field);
    checks.push(value === true ? 'satisfied' : value === false ? 'unmet' : value ?? 'unsupported');
  };
  for (const [field, value] of Object.entries(r)) {
    if (value === undefined || field === 'item') continue;
    switch (field) {
      case 'destination':
        for (const d of r.destination ?? []) check(d.kind, measureDestination(ctx, scene, item, d));
        break;
      case 'against': {
        const wall = wallsOf(ctx.room.floorPolygon)[r.against!.wallIndex];
        const fit = wall && wallFit(item, dims, wall, ctx.room.floorPolygon);
        check(field, fit && Math.abs(fit.gap) <= WALL_FLUSH_M && fit.angle <= WALL_ANGLE_RAD && fit.along >= 0 && fit.along <= wall.length);
        break;
      }
      case 'facing': {
        const target = itemOf(scene, r.facing!);
        if (!target) { check(field, undefined); break; }
        const delta = placedItemRotationY(item, ctx.room.floorPolygon) - Math.atan2(target.position.x - item.position.x, target.position.z - item.position.z);
        check(field, Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta))) <= VIEWING_ANGLE_RAD);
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
        const wall = item.wallIndex === undefined ? undefined : wallsOf(ctx.room.floorPolygon)[item.wallIndex];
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
  if (implicitNear && !r.destination?.length) check('near', measureDestination(ctx, scene, item, { kind: 'near', referenceId: implicitNear }));
  if (!checks.length) check('destination', undefined);
  const status = (['infeasible', 'unsupported'] as const).find(s => checks.includes(s))
    ?? (checks.every(s => s === 'satisfied') ? 'satisfied'
      : checks.some(s => s === 'partial' || s === 'satisfied') ? 'partial' : 'unmet');
  return { status, unsupportedPredicates };
}

/** Reference-directed translations from the original pose, ordered ahead of general search. */
export function destinationOffsets(ctx: ObjectiveContext, item: PlacedItem): Vec2[] {
  const r = ctx.targetRelations?.find(entry => entry.item === item.id);
  if (!r) return [];
  const at = centre(item), offsets: Vec2[] = [];
  const aim = (p: Vec2, lengths?: number[]) => {
    const x = p[0] - at[0], z = p[1] - at[1], magnitude = Math.hypot(x,z);
    if (!lengths) offsets.push([x,z]);
    else if (magnitude > EPS) for (const d of lengths) offsets.push([x * d / magnitude, z * d / magnitude]);
  };
  for (const d of r.destination ?? []) {
    const target = d.referenceId ? itemOf(ctx.baseline, d.referenceId) : undefined;
    if (d.kind === 'displacement' && !target) {
      if (!d.direction) offsets.push([d.distanceM,0], [-d.distanceM,0], [0,d.distanceM], [0,-d.distanceM]);
      continue;
    }
    if (!target) continue;
    if (d.kind === 'between') {
      const other = itemOf(ctx.baseline, d.otherReferenceId);
      if (other) for (const t of [0.5, 0.25, 0.75]) aim([
        (1-t) * target.position.x + t * other.position.x, (1-t) * target.position.z + t * other.position.z,
      ]);
    } else if (d.kind === 'displacement') {
      aim(centre(target), [(d.direction === 'away' ? -1 : 1) * d.distanceM]);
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
      aim(centre(target), [...(nearStep > 0 ? [nearStep + 0.01] : []), ...[0.05, 0.10, 0.025, 0.15, 0.25, 0.50].map(n => n * step)]);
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
  return offsets;
}
