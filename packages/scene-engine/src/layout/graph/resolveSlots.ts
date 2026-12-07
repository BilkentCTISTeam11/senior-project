import type { PlacedItem, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { placedItemRotationY, polygonsOverlapArea } from '../../geometry';
import { blocksDoor, cornersOf, openingGeo, openingSidePoses } from './openingTarget';
import type { ObjectiveContext } from './types';
import { itemDims } from '../../itemDims';
import { pointInPolygon, wallsOf } from '../../polygon';
import type { ProductDims } from '../../validation';
import { BESIDE_DEFAULT_GAP_M } from '../relations';
import { besidePoint } from '../scoring';
import type { LayoutInput } from '../types';

/**
 * FIX-01 Part 6: CHAT-TIME resolution of the two canonical members a user rarely states ("yanına" without a side, "duvara yasla" without a wall).
 * The canonical clause always carries a CONCRETE `side` / `wallIndex` (the engine never picks "the better one"); these helpers only decide
 * which concrete value the chat tool writes. Deterministic, no wording: the same room, items and dims always give the same answer.
 */
export interface SlotRoom { floorPolygon: readonly Vec2[] }
interface SlotScene { room: SlotRoom; items: readonly PlacedItem[]; products: ReadonlyMap<string, ProductDims> }

/**
 * Which side of `referenceId` the item goes `beside`. A side the user named is returned as is. Without one: of the sides whose footprint
 * (item aligned with the reference, at the engine's own `besidePoint`) lies inside the room and clear of every other floor item, the one nearest the item's CURRENT position;
 * a tie goes to the right. `undefined` = neither side is free (the chat tool refuses; nothing is guessed).
 */
export function resolveBesideSide(scene: SlotScene, itemId: string, referenceId: string, named?: 'left' | 'right'): 'left' | 'right' | undefined {
  if (named) return named;
  const item = scene.items.find((candidate) => candidate.id === itemId), target = scene.items.find((candidate) => candidate.id === referenceId);
  const own = item && itemDims(item, scene.products);
  if (!item || !target || !own) return undefined;
  const sceneDoc = { items: scene.items } as unknown as SceneDocument;
  const input = { room: scene.room, scene: sceneDoc, products: scene.products, fixtures: new Map(), requests: [], relations: { items: [], zones: [] } } as unknown as LayoutInput;
  const angle = placedItemRotationY(target, scene.room.floorPolygon);
  const across: Vec2 = [Math.cos(angle), -Math.sin(angle)], along: Vec2 = [Math.sin(angle), Math.cos(angle)];
  const fits = (p: Vec2) => [[1, 1], [1, -1], [-1, 1], [-1, -1]].every(([a, b]) => pointInPolygon([
    p[0] + a! * across[0] * own.width / 2 + b! * along[0] * own.depth / 2, p[1] + a! * across[1] * own.width / 2 + b! * along[1] * own.depth / 2], scene.room.floorPolygon));
  const { obstacles, rect } = obstaclesOf(scene, itemId);
  const free = (p: Vec2) => { const mine = rect(p[0], p[1], own.width, own.depth, angle); return obstacles.every((o) => polygonsOverlapArea(mine, o) < 1e-4); };
  const options = (['right', 'left'] as const).flatMap((side) => {
    const point = besidePoint(input, sceneDoc, own, { item: itemId, beside: { itemId: referenceId, side, gapM: BESIDE_DEFAULT_GAP_M } });
    return point && fits(point) && free(point) ? [{ side, distance: Math.hypot(point[0] - item.position.x, point[1] - item.position.z) }] : [];
  });
  options.sort((a, b) => a.distance - b.distance); // stable: `right` is listed first and wins a tie
  return options[0]?.side;
}

const rectOf = (cx: number, cz: number, width: number, depth: number, rot: number): Vec2[] => {
  const ax = Math.cos(rot) * width / 2, az = -Math.sin(rot) * width / 2, bx = Math.sin(rot) * depth / 2, bz = Math.cos(rot) * depth / 2;
  return [[cx + ax + bx, cz + az + bz], [cx + ax - bx, cz + az - bz], [cx - ax - bx, cz - az - bz], [cx - ax + bx, cz - az + bz]];
};
/** What the item would run into: every other floor item except the item itself, what it carries and anything standing on a surface. */
function obstaclesOf(scene: SlotScene, itemId: string): { obstacles: Vec2[][]; rect: typeof rectOf } {
  const carried = new Set([itemId]);
  for (let grew = true; grew;) { grew = false; for (const i of scene.items) if (i.parentItemId && carried.has(i.parentItemId) && !carried.has(i.id)) { carried.add(i.id); grew = true; } }
  const obstacles = scene.items.filter((o) => !carried.has(o.id) && o.anchor !== 'SURFACE').flatMap((o) => {
    const dims = itemDims(o, scene.products);
    return dims ? [rectOf(o.position.x, o.position.z, dims.width, dims.depth, placedItemRotationY(o, scene.room.floorPolygon))] : [];
  });
  return { obstacles, rect: rectOf };
}

/**
 * FIX-01 Part 7: which side of a wall OPENING (seen from inside facing it) the item goes `beside` when the user named none: of the sides whose
 * wall-flush pose lies inside the room, is clear of every other floor item and (a door) outside its swing and walkway strip, the one nearest
 * the item now; a tie goes to the right. `undefined` = neither side is free (the chat tool refuses; nothing is guessed).
 */
export function resolveOpeningSide(scene: SlotScene & { room: SlotRoom & { openings: ObjectiveContext['room']['openings'] } }, itemId: string, openingId: string, named?: 'left' | 'right'): 'left' | 'right' | undefined {
  if (named) return named;
  const item = scene.items.find((candidate) => candidate.id === itemId), own = item && itemDims(item, scene.products);
  const geo = openingGeo(scene.room as ObjectiveContext['room'], openingId);
  if (!item || !own || !geo) return undefined;
  const ctx = { room: scene.room, products: scene.products, baseline: { items: scene.items } } as unknown as ObjectiveContext;
  const { obstacles } = obstaclesOf(scene, itemId);
  const options = (['right', 'left'] as const).flatMap((side) => {
    const pose = openingSidePoses(ctx, item, geo, [side], [BESIDE_DEFAULT_GAP_M])[0];
    if (!pose) return [];
    const at = { ...item, position: { ...item.position, x: item.position.x + pose.offset[0], z: item.position.z + pose.offset[1] }, rotationY: item.rotationY + pose.rotation } as PlacedItem;
    const corners = cornersOf(ctx, at, own);
    const inside = corners.every((c) => pointInPolygon([c[0], c[1]], scene.room.floorPolygon as Vec2[]));
    const clear = obstacles.every((o) => polygonsOverlapArea(corners, o) < 1e-4) && !blocksDoor(at, corners, geo);
    return inside && clear ? [{ side, distance: Math.hypot(pose.offset[0], pose.offset[1]) }] : [];
  });
  options.sort((a, b) => a.distance - b.distance);
  return options[0]?.side;
}

/**
 * Which wall the item goes `against_wall`. `nearest`: the wall nearest the item's centre among walls long enough to hold its width (ties:
 * the lowest index). `behind`: the wall the item's back is turned to (the first wall hit going straight backwards from its centre), same
 * length rule. Returns a 0-based `wallIndex`, or `undefined` when no wall qualifies.
 */
export function resolveAgainstWall(scene: SlotScene, itemId: string, which: 'nearest' | 'behind'): number | undefined {
  const item = scene.items.find((candidate) => candidate.id === itemId), dims = item && itemDims(item, scene.products);
  if (!item || !dims) return undefined;
  const walls = wallsOf([...scene.room.floorPolygon]).filter((wall) => wall.length + 1e-9 >= dims.width);
  const at: Vec2 = [item.position.x, item.position.z];
  const scored = walls.map((wall) => {
    if (which === 'nearest') {
      const t = Math.min(wall.length, Math.max(0, (at[0] - wall.start[0]) * wall.dir[0] + (at[1] - wall.start[1]) * wall.dir[1]));
      return { index: wall.index, cost: Math.hypot(at[0] - (wall.start[0] + wall.dir[0] * t), at[1] - (wall.start[1] + wall.dir[1] * t)) };
    }
    const r = placedItemRotationY(item, scene.room.floorPolygon), back: Vec2 = [-Math.sin(r), -Math.cos(r)];
    const denom = back[0] * wall.dir[1] - back[1] * wall.dir[0];
    if (Math.abs(denom) < 1e-9) return { index: wall.index, cost: Infinity };
    const dx = wall.start[0] - at[0], dz = wall.start[1] - at[1];
    const t = (dx * wall.dir[1] - dz * wall.dir[0]) / denom, s = (dx * back[1] - dz * back[0]) / denom;
    return { index: wall.index, cost: t >= 0 && s >= -1e-9 && s <= wall.length + 1e-9 ? t : Infinity };
  }).filter((entry) => Number.isFinite(entry.cost));
  scored.sort((a, b) => a.cost - b.cost || a.index - b.index);
  return scored[0]?.index;
}
