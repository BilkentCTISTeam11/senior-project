import type { SceneDocument } from '@keyif/scene-schema';
import { itemDims } from '../../itemDims';
import { placedItemRotationY } from '../../geometry';
import { VIEWING_ANGLE_RAD } from '../effective';
import { wallsOf } from '../../polygon';
import { pointRelationDistance, wallFit, WALL_ANGLE_RAD, WALL_FLUSH_M, OPENING_ALIGNMENT_M } from '../scoring';
import type { LayoutInput } from '../types';
import type { ObjectiveContext } from './types';

/** Interpret the reference solve's structured destination once for every candidate. Unknown predicates fail closed. */
export function matchesDestination(ctx: ObjectiveContext, scene: SceneDocument, id: string): boolean {
  const relations = ctx.targetRelations ?? [];
  const item = scene.items.find(i => i.id === id);
  const r = relations.find(entry => entry.item === id);
  if (!item || !r) return false;
  const dims = itemDims(item, ctx.products);
  if (!dims) return false;
  const input: LayoutInput = { room: ctx.room, scene, products: ctx.products, fixtures: new Map(), requests: [], relations };
  const checks: boolean[] = [];
  if (r.against) {
    const w = wallsOf(ctx.room.floorPolygon)[r.against.wallIndex];
    if (!w) return false;
    const fit = wallFit(item, dims, w, ctx.room.floorPolygon);
    checks.push(Math.abs(fit.gap) <= WALL_FLUSH_M && fit.angle <= WALL_ANGLE_RAD && fit.along >= 0 && fit.along <= w.length);
  }
  if (r.facing) {
    const target = scene.items.find(i => i.id === r.facing);
    if (!target) return false;
    const delta = placedItemRotationY(item, ctx.room.floorPolygon) - Math.atan2(target.position.x-item.position.x, target.position.z-item.position.z);
    checks.push(Math.abs(Math.atan2(Math.sin(delta),Math.cos(delta))) <= VIEWING_ANGLE_RAD);
  }
  for (const field of ['centeredOn','beside','above','under'] as const) {
    if (!r[field]) continue;
    const distance = pointRelationDistance(input, scene, item, { item:id, [field]:r[field] }, { items: [...relations], zones: [] });
    checks.push(distance !== undefined && distance <= OPENING_ALIGNMENT_M);
  }
  if (r.onSurface) checks.push(item.anchor === 'SURFACE' && item.parentItemId === r.onSurface);
  return checks.length > 0 && checks.every(Boolean);
}
