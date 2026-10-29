import {
  ceilingArea, floorArea, footprintInsidePolygon, polygonArea, roomOpenings, structureFootprint, wallsOf,
  type ProductDims,
} from '@keyif/scene-engine';
import type { PlacedItem, RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';

const r2 = (n: number): number => Math.round(n * 100) / 100;

export type WallPosition = 'top' | 'right' | 'bottom' | 'left';

/** x right, z down: the wall whose outward normal points to -z is on top of the plan. */
function wallPosition(inwardNormal: Vec2): WallPosition {
  const [ox, oz] = [-inwardNormal[0], -inwardNormal[1]];
  return Math.abs(oz) >= Math.abs(ox) ? (oz < 0 ? 'top' : 'bottom') : ox > 0 ? 'right' : 'left';
}

const bbox = (polygon: readonly Vec2[]) => {
  const xs = polygon.map((p) => p[0]);
  const zs = polygon.map((p) => p[1]);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) };
};

export interface OpeningAlias { alias: string; id: string; type: 'DOOR' | 'WINDOW'; wallIndex: number | null; structureId: string | null }

/** `o1..oN` over every opening of the room, in `roomOpenings` order. Server-minted; the model only ever sees the alias. */
export function openingAliases(room: RoomDocument): OpeningAlias[] {
  return roomOpenings(room).map((o, i) => ({
    alias: `o${i + 1}`, id: o.id, type: o.type as 'DOOR' | 'WINDOW',
    wallIndex: 'wallIndex' in o ? o.wallIndex : null, structureId: 'structureId' in o ? o.structureId : null,
  }));
}

/** At most 8 named rectangles from the room's bounding box that lie inside the floor polygon. Only these zone ids exist. */
export function serverZones(room: RoomDocument): { id: string; polygon: [number, number][] }[] {
  const { minX, maxX, minZ, maxZ } = bbox(room.floorPolygon);
  const mx = (minX + maxX) / 2;
  const mz = (minZ + maxZ) / 2;
  const rect = (x0: number, z0: number, x1: number, z1: number): [number, number][] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
  const all: [string, [number, number][]][] = [
    ['z-left', rect(minX, minZ, mx, maxZ)], ['z-right', rect(mx, minZ, maxX, maxZ)],
    ['z-top', rect(minX, minZ, maxX, mz)], ['z-bottom', rect(minX, mz, maxX, maxZ)],
    ['z-nw', rect(minX, minZ, mx, mz)], ['z-ne', rect(mx, minZ, maxX, mz)],
    ['z-sw', rect(minX, mz, mx, maxZ)], ['z-se', rect(mx, mz, maxX, maxZ)],
  ];
  return all
    .filter(([, polygon]) => footprintInsidePolygon(polygon, room.floorPolygon))
    .map(([id, polygon]) => ({ id, polygon: polygon.map(([x, z]) => [r2(x), r2(z)] as [number, number]) }));
}

/** Compact, number-only room view for the prompts. No ids: openings and zones are aliases. */
export function roomSummary(room: RoomDocument) {
  const walls = wallsOf(room.floorPolygon);
  const aliases = openingAliases(room);
  const box = bbox(room.floorPolygon);
  return {
    areaM2: r2(Math.max(polygonArea(room.floorPolygon), 0)),
    freeFloorM2: r2(floorArea(room)),
    ceilingAreaM2: r2(ceilingArea(room)),
    bboxM: [r2(box.maxX - box.minX), r2(box.maxZ - box.minZ)],
    ceilingM: r2(room.ceilingHeight),
    walls: walls.map((w) => ({
      i: w.index,
      lengthM: r2(w.length),
      position: wallPosition(w.inwardNormal),
      openings: aliases.filter((a) => a.wallIndex === w.index).map((a) => {
        const o = room.openings.find((x) => x.id === a.id)!;
        return { o: a.alias, type: a.type, offsetM: r2(o.offset), widthM: r2(o.width), sillM: r2(o.sillHeight), heightM: r2(o.height) };
      }),
    })),
    structures: (room.structures ?? []).map((s) => {
      const f = structureFootprint(s);
      return { kind: s.kind, atM: [r2(s.x), r2(s.z)], sizeM: [r2(f.width), r2(f.depth)] };
    }),
    structureOpenings: aliases.filter((a) => a.structureId !== null).map((a) => ({ o: a.alias, type: a.type })),
  };
}

export interface ExistingAlias { alias: string; item: PlacedItem }

/** `e1..eN` for the existing items that stay fixed (at most `limit`, in scene order). */
export function existingAliases(scene: SceneDocument, exclude: ReadonlySet<string>, limit = 40): ExistingAlias[] {
  return scene.items.filter((i) => !exclude.has(i.id)).slice(0, limit).map((item, i) => ({ alias: `e${i + 1}`, item }));
}

export function existingItemRow(entry: ExistingAlias, dims: ReadonlyMap<string, ProductDims>) {
  const d = dims.get(entry.item.productId);
  const base = { alias: entry.alias, category: d?.categorySlug ?? 'unknown', anchor: entry.item.anchor };
  if (!d) return { ...base, centreM: [r2(entry.item.position.x), r2(entry.item.position.z)] };
  return {
    ...base,
    ...(entry.item.wallIndex !== undefined ? { wall: entry.item.wallIndex } : {}),
    centreM: [r2(entry.item.position.x), r2(entry.item.position.z)],
    sizeM: [r2(d.width), r2(d.depth), r2(d.height)],
  };
}
