import { type MaterialRef, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { polygonArea, wallsOf } from './polygon';
import { structureFootprint } from './structures';

export function floorArea(room: RoomDocument): number {
  return Math.max(
    0,
    polygonArea(room.floorPolygon) -
      (room.structures ?? []).reduce((sum, s) => {
        const f = structureFootprint(s);
        return sum + (s.shape === 'ROUND' ? (Math.PI * f.width * f.width) / 4 : f.width * f.depth);
      }, 0),
  );
}
export const ceilingArea = floorArea;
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
  material: MaterialRef;
}
export function surfaceReferences(scene: SceneDocument, room?: RoomDocument): SurfaceReference[] {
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
  ];
}
export function surfaceProductIds(scene: SceneDocument): string[] {
  return surfaceReferences(scene).flatMap((r) =>
    r.material.productId ? [r.material.productId] : [],
  );
}
