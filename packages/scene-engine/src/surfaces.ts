import { DESIGN_ID_PREFIX, designZoneProductIds, type MaterialRef, type RoomDocument, type RoomStructure, type SceneDocument } from '@keyif/scene-schema';
import { designOf, effectiveRoom, type DesignRoom } from './effectiveRoom';
import { polygonArea, wallsOf } from './polygon';
import { isHangingWall, structureFootprint } from './structures';

function roomAreaLessStructures(room: RoomDocument, keep: (s: RoomStructure) => boolean): number {
  return Math.max(
    0,
    polygonArea(room.floorPolygon) -
      (room.structures ?? []).filter(keep).reduce((sum, s) => {
        const f = structureFootprint(s);
        return sum + (s.shape === 'ROUND' ? (Math.PI * f.width * f.width) / 4 : f.width * f.depth);
      }, 0),
  );
}
/** The floor, less the footprint of every column and wall that reaches it (a hanging wall does not, P3-2g-i). */
export function floorArea(room: RoomDocument): number {
  return roomAreaLessStructures(room, (s) => !isHangingWall(s));
}
/** The ceiling, less the footprint of every column and wall, a hanging wall included. */
export function ceilingArea(room: RoomDocument): number {
  return roomAreaLessStructures(room, () => true);
}
export function wallArea(room: RoomDocument, wallIndex: number): number {
  const wall = wallsOf(room.floorPolygon)[wallIndex];
  if (!wall) return 0;
  const holes = room.openings
    .filter((o) => o.wallIndex === wallIndex)
    .reduce((sum, o) => {
      const width = Math.max(0, Math.min(wall.length, o.offset + o.width) - Math.max(0, o.offset));
      const height = Math.max(
        0,
        Math.min(room.ceilingHeight, o.sillHeight + o.height) - Math.max(0, o.sillHeight),
      );
      return sum + width * height;
    }, 0);
  return Math.max(0, wall.length * room.ceilingHeight - holes);
}
export function wallsArea(
  room: RoomDocument,
  wallIndexes = room.floorPolygon.map((_, i) => i),
): number {
  return [...new Set(wallIndexes)].reduce((sum, i) => sum + wallArea(room, i), 0);
}
export interface SurfaceReference {
  target: 'FLOOR' | 'WALL' | 'CEILING';
  wallIndex?: number;
  /** 51-B: set for a column or interior wall (target WALL), instead of `wallIndex`. */
  structureId?: string;
  /** LV-8e: set for a design zone's finish (target FLOOR or CEILING); `area` is then its exact net area in m2 (the base reference has none). */
  zoneId?: string;
  area?: number;
  material: MaterialRef;
}

/**
 * LV-8e §2.4 base reduction: the net area the design zones that carry a finish take out of the base finish of the floor and of the ceiling
 * (priced or free colour; a rise without a finish keeps the base). Zero for a room without a layer or one that did not go through `effectiveRoom`.
 */
export function zoneCoverage(room: RoomDocument): { floor: number; ceiling: number } {
  const design = designOf(room as DesignRoom);
  return {
    floor: design.floorFinishes.reduce((sum, f) => sum + f.area, 0),
    ceiling: design.ceilingZones.reduce((sum, c) => sum + c.area, 0),
  };
}

/**
 * LV-8f §2.4 base reduction for walls: the net area of the wall zones that carry a finish on wall `wallIndex` (a finish-less lining or niche
 * keeps the base finish). The zone area already excludes the scanned openings, exactly as `wallArea` does, so the base never goes below 0.
 * Zero for a room without a layer or one that did not go through `effectiveRoom`.
 */
export function wallZoneCoverage(room: RoomDocument, wallIndex: number): number {
  return designOf(room as DesignRoom).wallZones.reduce((sum, z) => (z.wallIndex === wallIndex && z.finish ? sum + z.area : sum), 0);
}

/**
 * 51-B: the painted area of a column or interior wall, floor to ceiling. That is both faces of an
 * interior wall less its doors/windows (each cut through both), and every face of a column. An
 * interior wall's two narrow ends are left out. A hanging wall counts `drop` as its height plus its underside.
 */
export function structureArea(room: RoomDocument, structureId: string): number {
  const s = room.structures?.find((x) => x.id === structureId);
  if (!s) return 0;
  const h = room.ceilingHeight;
  if (s.kind === 'COLUMN')
    return s.shape === 'ROUND' ? Math.PI * s.width * h : 2 * (s.width + s.depth) * h;
  // A hanging wall (P3-2g-i) is `drop` tall, has no openings, and its underside is finished like its faces.
  if (isHangingWall(s)) return Math.max(0, 2 * s.width * Math.min(h, s.drop!) + s.width * s.depth);
  const holes = (room.structureOpenings ?? [])
    .filter((o) => o.structureId === structureId)
    .reduce((sum, o) => {
      const width = Math.max(0, Math.min(s.width, o.offset + o.width) - Math.max(0, o.offset));
      const height = Math.max(0, Math.min(h, o.sillHeight + o.height) - Math.max(0, o.sillHeight));
      return sum + width * height;
    }, 0);
  return Math.max(0, 2 * (s.width * h - holes));
}
export function surfaceReferences(scene: SceneDocument, room?: RoomDocument): SurfaceReference[] {
  // LV-8e: the zone finishes come from the layer resolved under the room (idempotent; the very room without a layer, so no zone refs then).
  const design = room ? designOf(effectiveRoom(room, scene)) : undefined;
  return [
    { target: 'FLOOR', material: scene.floor },
    ...(scene.ceiling ? [{ target: 'CEILING' as const, material: scene.ceiling }] : []),
    ...(room
      ? room.floorPolygon.map((_, i) => ({
          target: 'WALL' as const,
          wallIndex: i,
          material: scene.walls.find((w) => w.wallIndex === i)?.material ?? scene.defaultWall,
        }))
      : [
          { target: 'WALL' as const, material: scene.defaultWall },
          ...scene.walls.map((w) => ({
            target: 'WALL' as const,
            wallIndex: w.wallIndex,
            material: w.material,
          })),
        ]),
    // 51-B: given the room, only structures it still has (one removed since is neither priced nor
    // validated).
    ...(scene.structureFinishes ?? [])
      .filter((f) => !room || (room.structures ?? []).some((s) => s.id === f.structureId))
      .map((f) => ({ target: 'WALL' as const, structureId: f.structureId, material: f.material })),
    // LV-8e/8f §2.4: floor, ceiling and wall zone finishes (net areas), and the finish of a designed new wall (its structure area, both faces).
    // A lining's finish is the wall zone's (front face only), never its synthetic structure. Joinery is unpriced (owner answer 2).
    ...(design?.floorFinishes ?? []).map((f) => ({ target: 'FLOOR' as const, zoneId: f.zoneId, area: f.area, material: f.finish })),
    ...(design?.ceilingZones ?? []).map((c) => ({ target: 'CEILING' as const, zoneId: c.zoneId, area: c.area, material: c.finish })),
    ...(design?.wallZones ?? []).flatMap((w) => (w.finish ? [{ target: 'WALL' as const, wallIndex: w.wallIndex, zoneId: w.zoneId, area: w.area, material: w.finish }] : [])),
    ...(design?.structureFinishes ?? []).map((f) => ({ target: 'WALL' as const, structureId: f.structureId, zoneId: f.structureId.slice(DESIGN_ID_PREFIX.length), material: f.material })),
  ];
}
export function surfaceProductIds(scene: SceneDocument): string[] {
  const ids = surfaceReferences(scene).flatMap((r) =>
    r.material.productId ? [r.material.productId] : [],
  );
  // LV-8 ADR-1 §4.4: a design zone's finish product is loaded (editor batch) and allow-listed (share view) like a base finish.
  const zoneIds = designZoneProductIds(scene.designZones);
  return zoneIds.length ? [...new Set([...ids, ...zoneIds])] : ids;
}
