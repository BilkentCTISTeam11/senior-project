import {
  clearanceToWalls, convexPolygonsOverlap, footprintCorners, footprintInsidePolygon, itemDims, polygonDistance, wallsOf, type ProductDims,
} from '@keyif/scene-engine';
import type { PlacedItem, RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';

/**
 * RD-4 (env `AI_ROOM_COMPLETENESS=on`, FULL_ROOM): post-solve guard for standing lamps. Whatever path produced the final relations
 * (first or second relations call, seating group, repair, solver relaxation), a floor lamp that ends further than `NEAR_SEAT_M` from
 * every seating item AND further than `NEAR_WALL_M` from every wall is moved: first beside the main seating piece (sofa before
 * armchair, either side, behind its front edge), else into the room corner nearest to the seating. A spot that overlaps a floor item,
 * leaves the room, or sits at an opening is never used; with no valid spot the lamp stays. Pure and deterministic.
 */
export const NEAR_SEAT_M = 0.9;
export const NEAR_WALL_M = 0.5;
const GAP_M = 0.1;
const SEATING = ['kanepe', 'moduler-kanepe', 'berjer', 'koltuk', 'armut-koltuk'];
const FLOOR_FLAT = new Set(['hali']);

type Dims = ReadonlyMap<string, ProductDims>;
const isLamp = (i: PlacedItem, dims: Dims): boolean => {
  const d = itemDims(i, dims);
  return !!d && (d.categorySlug === 'lambader' || d.fixtureType === 'FLOOR_LAMP');
};
const footOf = (i: PlacedItem, d: { width: number; depth: number }, at = i.position, rot = i.rotationY): Vec2[] =>
  footprintCorners({ cx: at.x, cz: at.z, width: d.width, depth: d.depth, rotationY: rot });

/**
 * `createdIds` are the ids of the items this proposal run created (not in the starting scene). Only those lamps are ever moved: an item
 * that already existed keeps its pose whatever its origin (an AI lamp from an earlier run is the user's furniture now). Without the set
 * nothing is moved.
 */
export function guardFloorLamps(scene: SceneDocument, room: RoomDocument, dims: Dims, createdIds: ReadonlySet<string> = new Set()): { scene: SceneDocument; moved: number } {
  const lamps = scene.items.filter((i) => createdIds.has(i.id) && i.origin === 'AI' && i.anchor === 'FLOOR' && isLamp(i, dims));
  if (lamps.length === 0) return { scene, moved: 0 };
  const poly = room.floorPolygon;
  const seats = scene.items.filter((i) => SEATING.includes(itemDims(i, dims)?.categorySlug ?? '') && i.anchor === 'FLOOR')
    .sort((a, b) => SEATING.indexOf(itemDims(a, dims)!.categorySlug!) - SEATING.indexOf(itemDims(b, dims)!.categorySlug!));
  if (seats.length === 0) return { scene, moved: 0 };
  const openings = room.openings;
  const walls = wallsOf(poly);
  const nearOpening = (p: { x: number; z: number }): boolean => openings.some((o) => {
    const w = walls[o.wallIndex];
    if (!w) return false;
    const c: Vec2 = [w.start[0] + w.dir[0] * (o.offset + o.width / 2), w.start[1] + w.dir[1] * (o.offset + o.width / 2)];
    return Math.hypot(p.x - c[0], p.z - c[1]) < o.width / 2 + 0.5;
  });
  let items = scene.items;
  let moved = 0;
  for (const lamp of lamps) {
    const ld = itemDims(lamp, dims)!;
    const others = () => items.filter((i) => {
      if (i.id === lamp.id || i.anchor !== 'FLOOR') return false;
      const d = itemDims(i, dims);
      return Boolean(d) && !FLOOR_FLAT.has(d!.categorySlug ?? '');
    });
    const cur = items.find((i) => i.id === lamp.id)!;
    const corners = footOf(cur, ld);
    const seatDist = Math.min(...seats.map((s) => polygonDistance(corners, footOf(s, itemDims(s, dims)!))));
    if (seatDist <= NEAR_SEAT_M || Math.min(...clearanceToWalls(corners, poly)) <= NEAR_WALL_M) continue;
    const valid = (at: { x: number; z: number }, rot: number): boolean => {
      const c = footOf(cur, ld, { ...cur.position, ...at }, rot);
      return footprintInsidePolygon(c, poly) && !nearOpening(at)
        && !others().some((o) => convexPolygonsOverlap(c, footOf(o, itemDims(o, dims)!)));
    };
    let spot: { x: number; z: number; rot: number } | null = null;
    for (const s of seats) {
      const sd = itemDims(s, dims)!;
      const t = s.rotationY; const fwd = [Math.sin(t), Math.cos(t)]; const lat = [Math.cos(t), -Math.sin(t)];
      for (const side of [1, -1]) {
        const off = sd.width / 2 + ld.width / 2 + GAP_M; const back = sd.depth / 2 - ld.depth / 2;
        const at = { x: s.position.x + side * lat[0]! * off - fwd[0]! * back, z: s.position.z + side * lat[1]! * off - fwd[1]! * back };
        if (valid(at, t)) { spot = { ...at, rot: t }; break; }
      }
      if (spot) break;
    }
    if (!spot) {
      const main = seats[0]!;
      const inset = Math.max(ld.width, ld.depth) / 2 + 0.05;
      const corners2 = walls.map((w, i) => {
        const prev = walls[(i + walls.length - 1) % walls.length]!;
        return { x: w.start[0] + (w.inwardNormal[0] + prev.inwardNormal[0]) * inset, z: w.start[1] + (w.inwardNormal[1] + prev.inwardNormal[1]) * inset, rot: Math.atan2(w.inwardNormal[0], w.inwardNormal[1]) };
      }).sort((a, b) => Math.hypot(a.x - main.position.x, a.z - main.position.z) - Math.hypot(b.x - main.position.x, b.z - main.position.z));
      spot = corners2.find((c) => valid(c, c.rot)) ?? null;
    }
    if (!spot) continue;
    items = items.map((i) => (i.id === lamp.id ? { ...i, position: { ...i.position, x: Math.round(spot!.x * 1000) / 1000, z: Math.round(spot!.z * 1000) / 1000 }, rotationY: spot!.rot } : i));
    moved += 1;
  }
  return moved ? { scene: { ...scene, items }, moved } : { scene, moved: 0 };
}
