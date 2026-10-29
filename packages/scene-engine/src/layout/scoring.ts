import type { PlacedItem, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { aabbOf, footprintCorners, placedItemRotationY } from '../geometry';
import { pointInPolygon, wallsOf } from '../polygon';
import { footprintOf, type ValidationResult } from '../validation';
import type { LayoutRelation, LayoutRelations } from './relations';
import type { LayoutInput } from './types';

export const lexical = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
export const angleError = (a: number, b: number): number =>
  Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
export const facingAngle = (item: PlacedItem, target: PlacedItem): number =>
  Math.atan2(target.position.x - item.position.x, target.position.z - item.position.z);

export function polygonCentre(polygon: readonly Vec2[]): Vec2 {
  const bounds = aabbOf(polygon);
  return [(bounds.minX + bounds.maxX) / 2, (bounds.minZ + bounds.maxZ) / 2];
}

/** Desired beside point is in the referenced item's local width direction. */
export function besidePoint(
  input: LayoutInput,
  scene: SceneDocument,
  item: PlacedItem,
  relation: LayoutRelation,
): Vec2 | undefined {
  const target = scene.items.find((i) => i.id === relation.beside?.itemId);
  const dims = target && input.products.get(target.productId);
  const own = input.products.get(item.productId);
  if (!target || !dims || !own || !relation.beside) return;
  const angle = placedItemRotationY(target, input.room.floorPolygon);
  const sign = relation.beside.side === 'left' ? -1 : 1;
  const distance = (dims.width + own.width) / 2 + relation.beside.gapM;
  return [
    target.position.x + sign * Math.cos(angle) * distance,
    target.position.z - sign * Math.sin(angle) * distance,
  ];
}

export function relationCentre(
  input: LayoutInput,
  scene: SceneDocument,
  r: LayoutRelation,
  relations: LayoutRelations,
): Vec2 | undefined {
  const target = r.above ?? (r.centeredOn?.type === 'item' ? r.centeredOn.itemId : undefined);
  if (target) {
    const item = scene.items.find((i) => i.id === target);
    if (item) return [item.position.x, item.position.z];
  }
  if (r.under) {
    const corners = r.under.flatMap((id) => {
      const item = scene.items.find((i) => i.id === id);
      const dims = item && input.products.get(item.productId);
      return item && dims ? footprintCorners(footprintOf(item, dims, input.room.floorPolygon)) : [];
    });
    if (corners.length) return polygonCentre(corners);
  }
  const zone = r.centeredOn?.type === 'zone' ? r.centeredOn.zoneId : r.zone;
  const polygon = relations.zones.find((z) => z.id === zone)?.polygon;
  return polygon ? polygonCentre(polygon) : undefined;
}

export function candidateScore(
  input: LayoutInput,
  scene: SceneDocument,
  item: PlacedItem,
  r: LayoutRelation,
  relations: LayoutRelations,
  validation: ValidationResult,
  sampleIndex: number,
): number[] {
  const dims = input.products.get(item.productId)!;
  const scale = Math.max(
    1,
    Math.hypot(...input.room.floorPolygon[0]!.map((v, k) => v - input.room.floorPolygon[2]![k]!)),
  );
  const distance = (p: Vec2) => Math.hypot(item.position.x - p[0], item.position.z - p[1]) / scale;
  let residual = 0;
  const centre = relationCentre(input, scene, r, relations);
  if (centre) residual += distance(centre);
  const beside = besidePoint(input, scene, item, r);
  if (beside) residual += distance(beside);
  const wallIndex =
    r.against?.wallIndex ?? (r.centeredOn?.type === 'wall' ? r.centeredOn.wallIndex : undefined);
  const wall = wallIndex === undefined ? undefined : wallsOf(input.room.floorPolygon)[wallIndex];
  if (wall) {
    const dx = item.position.x - wall.start[0],
      dz = item.position.z - wall.start[1];
    const corners = footprintCorners({
      ...footprintOf(item, dims, input.room.floorPolygon),
      cx: 0,
      cz: 0,
    });
    const extent = Math.max(
      ...corners.map(([x, z]) => x * wall.inwardNormal[0] + z * wall.inwardNormal[1]),
    );
    if (r.against)
      residual += Math.abs(dx * wall.inwardNormal[0] + dz * wall.inwardNormal[1] - extent) / scale;
    if (r.centeredOn?.type === 'wall')
      residual += Math.abs(dx * wall.dir[0] + dz * wall.dir[1] - wall.length / 2) / scale;
  }
  const zone = relations.zones.find((z) => z.id === r.zone);
  if (zone && !pointInPolygon([item.position.x, item.position.z], zone.polygon))
    residual += 1 + distance(polygonCentre(zone.polygon));
  if (r.under) {
    const own = footprintCorners(footprintOf(item, dims, input.room.floorPolygon));
    for (const id of r.under) {
      const target = scene.items.find((i) => i.id === id),
        td = target && input.products.get(target.productId);
      if (target && td)
        residual +=
          footprintCorners(footprintOf(target, td, input.room.floorPolygon)).filter(
            (p) => !pointInPolygon(p, own),
          ).length / 4;
    }
  }
  const target = scene.items.find((i) => i.id === r.facing);
  const facing = target
    ? angleError(placedItemRotationY(item, input.room.floorPolygon), facingAngle(item, target))
    : 0;
  const clearance = validation.clearances.find((c) => c.itemId === item.id);
  const nearest = Math.min(0.15, ...(clearance?.neighbours.map((n) => n.distance) ?? []));
  return [0, residual, facing, 0.15 - nearest, sampleIndex];
}

export function compareScores(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i]! - b[i]!) > 1e-9) return a[i]! - b[i]!;
  return 0;
}
