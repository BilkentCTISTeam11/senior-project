import type { PlacedItem, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { placedItemRotationY, polygonsOverlapArea } from '../../geometry';
import { blocksDoor, cornersOf, openingGeo, openingSidePoses } from './openingTarget';
import type { ObjectiveContext } from './types';
import { itemDims } from '../../itemDims';
import { pointInPolygon, wallsOf } from '../../polygon';
import type { ProductDims } from '../../validation';
import { BESIDE_DEFAULT_GAP_M, BESIDE_GAPS_M } from '../relations';
import { productKind } from '../../validation';
import { besidePoint } from '../scoring';
import { oppositePoses } from './placementKinds';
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
  return freeBesideSides(scene, itemId, referenceId)[0];
}

/** The sides of `referenceId` where the item fits inside the room, clear of other floor items (rugs never block), nearest to the item first (ties: right). */
export function freeBesideSides(scene: SlotScene, itemId: string, referenceId: string): ('left' | 'right')[] {
  const item = scene.items.find((candidate) => candidate.id === itemId), target = scene.items.find((candidate) => candidate.id === referenceId);
  const own = item && itemDims(item, scene.products);
  if (!item || !target || !own) return [];
  const sceneDoc = { items: scene.items } as unknown as SceneDocument;
  const input = { room: scene.room, scene: sceneDoc, products: scene.products, fixtures: new Map(), requests: [], relations: { items: [], zones: [] } } as unknown as LayoutInput;
  const angle = placedItemRotationY(target, scene.room.floorPolygon);
  const across: Vec2 = [Math.cos(angle), -Math.sin(angle)], along: Vec2 = [Math.sin(angle), Math.cos(angle)];
  const fits = (p: Vec2) => [[1, 1], [1, -1], [-1, 1], [-1, -1]].every(([a, b]) => pointInPolygon([
    p[0] + a! * across[0] * own.width / 2 + b! * along[0] * own.depth / 2, p[1] + a! * across[1] * own.width / 2 + b! * along[1] * own.depth / 2], scene.room.floorPolygon));
  const { obstacles, rect } = obstaclesOf(scene, itemId);
  const free = (p: Vec2) => { const mine = rect(p[0], p[1], own.width, own.depth, angle); return obstacles.every((o) => polygonsOverlapArea(mine, o) < 1e-4); };
  // The executor offers the same gap range (BESIDE_GAPS_M), so a side is free when ANY of those gaps fits and is clear.
  const options = (['right', 'left'] as const).flatMap((side) => {
    for (const gapM of BESIDE_GAPS_M) {
      const point = besidePoint(input, sceneDoc, own, { item: itemId, beside: { itemId: referenceId, side, gapM } });
      if (point && fits(point) && free(point)) return [{ side, distance: Math.hypot(point[0] - item.position.x, point[1] - item.position.z) }];
    }
    return [];
  });
  options.sort((a, b) => a.distance - b.distance); // stable: `right` is listed first and wins a tie
  return options.map((option) => option.side);
}

const rectOf = (cx: number, cz: number, width: number, depth: number, rot: number): Vec2[] => {
  const ax = Math.cos(rot) * width / 2, az = -Math.sin(rot) * width / 2, bx = Math.sin(rot) * depth / 2, bz = Math.cos(rot) * depth / 2;
  return [[cx + ax + bx, cz + az + bz], [cx + ax - bx, cz + az - bz], [cx - ax - bx, cz - az - bz], [cx - ax + bx, cz - az + bz]];
};
/** What the item would run into: every other floor item except the item itself, what it carries and anything standing on a surface. */
function obstaclesOf(scene: SlotScene, itemId: string): { obstacles: Vec2[][]; ids: string[]; rect: typeof rectOf } {
  const carried = new Set([itemId]);
  for (let grew = true; grew;) { grew = false; for (const i of scene.items) if (i.parentItemId && carried.has(i.parentItemId) && !carried.has(i.id)) { carried.add(i.id); grew = true; } }
  // A rug / mat is walked over and stood on: it never blocks a side (FIX-01 live run 2: the rug under the sofa made "neither side free").
  const entries = scene.items.filter((o) => !carried.has(o.id) && o.anchor !== 'SURFACE').flatMap((o) => {
    const dims = itemDims(o, scene.products);
    return dims && productKind(dims, o.anchor) !== 'rug' ? [{ id: o.id, rect: rectOf(o.position.x, o.position.z, dims.width, dims.depth, placedItemRotationY(o, scene.room.floorPolygon)) }] : [];
  });
  return { obstacles: entries.map((e) => e.rect), ids: entries.map((e) => e.id), rect: rectOf };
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
export function resolveAgainstWall(scene: SlotScene & { room: SlotRoom & { openings?: ObjectiveContext['room']['openings'] } }, itemId: string, which: 'nearest' | 'behind' | 'opposite-window' | 'opposite-door'): number | undefined {
  const item = scene.items.find((candidate) => candidate.id === itemId), dims = item && itemDims(item, scene.products);
  if (!item || !dims) return undefined;
  const walls = wallsOf([...scene.room.floorPolygon]).filter((wall) => wall.length + 1e-9 >= dims.width);
  const at: Vec2 = [item.position.x, item.position.z];
  if (which === 'opposite-window' || which === 'opposite-door') {
    // FIX-01 live run 2 (B8): the wall that faces the opening's wall: the most antiparallel inward normal, then the longest wall. Several openings of the type: none (ask).
    const type = which === 'opposite-window' ? 'WINDOW' : 'DOOR';
    const openings = (scene.room.openings ?? []).filter((o) => o.type === type);
    const all = wallsOf([...scene.room.floorPolygon]);
    const from = openings.length === 1 ? all[openings[0]!.wallIndex] : undefined;
    if (!from) return undefined;
    const ranked = walls.filter((w) => w.index !== from.index).map((w) => ({ index: w.index, dot: w.inwardNormal[0] * from.inwardNormal[0] + w.inwardNormal[1] * from.inwardNormal[1], length: w.length }))
      .filter((w) => w.dot < -0.7).sort((a, b) => a.dot - b.dot || b.length - a.length || a.index - b.index);
    return ranked[0]?.index;
  }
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


/**
 * FIX-02 (live run 3, A2 / B8): whether an `opposite` / `against_wall` request has ANY pose that is inside the room and clear of the other floor items (the moved
 * item, what rests on it and rugs never block), judged at chat time so a card that could only end unresolved is never issued. Returns the ids standing in the
 * way (the items overlapped by the pose nearest to the best one) when every pose is blocked, `undefined` when one is free or nothing can be judged.
 */
export function blockedPoses(scene: SlotScene, itemId: string, poses: readonly { offset: Vec2; rotation: number }[]): string[] | undefined {
  const item = scene.items.find((candidate) => candidate.id === itemId), own = item && itemDims(item, scene.products);
  if (!item || !own || !poses.length) return undefined;
  const { obstacles, ids, rect } = obstaclesOf(scene, itemId);
  const hits: string[][] = [];
  for (const pose of poses) {
    const x = item.position.x + pose.offset[0], z = item.position.z + pose.offset[1], rot = placedItemRotationY(item, scene.room.floorPolygon) + pose.rotation;
    const mine = rect(x, z, own.width, own.depth, rot);
    if (!mine.every((c) => pointInPolygon([c[0], c[1]], scene.room.floorPolygon as Vec2[]))) { hits.push(['room']); continue; }
    const hit = obstacles.flatMap((o, index) => (polygonsOverlapArea(mine, o) >= 1e-4 ? [ids[index]!] : []));
    if (!hit.length) return undefined;
    hits.push(hit);
  }
  return [...new Set(hits.flat())].filter((id) => id !== 'room');
}

const stubCtx = (scene: SlotScene) => ({ room: scene.room, products: scene.products, baseline: { items: scene.items } }) as unknown as ObjectiveContext;

/** Blockers of every viewing pose opposite `referenceId` (see `blockedPoses`); undefined = some pose is free. */
export function oppositeBlockedBy(scene: SlotScene, itemId: string, referenceId: string): string[] | undefined {
  const item = scene.items.find((candidate) => candidate.id === itemId), reference = scene.items.find((candidate) => candidate.id === referenceId);
  if (!item || !reference) return undefined;
  const gaps = [1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 3.25, 3.5];
  return blockedPoses(scene, itemId, oppositePoses(stubCtx(scene), item, reference, gaps, [0, 0.15, -0.15, 0.3, -0.3]));
}

/** Blockers of every flush pose along wall `wallIndex` (back to the wall); undefined = some pose is free. */
export function wallBlockedBy(scene: SlotScene, itemId: string, wallIndex: number): string[] | undefined {
  const item = scene.items.find((candidate) => candidate.id === itemId), own = item && itemDims(item, scene.products), wall = wallsOf([...scene.room.floorPolygon])[wallIndex];
  if (!item || !own || !wall) return undefined;
  const half = own.width / 2, lo = Math.min(half, wall.length / 2), hi = Math.max(wall.length - half, wall.length / 2);
  const turn = Math.atan2(Math.sin(Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]) - placedItemRotationY(item, scene.room.floorPolygon)), Math.cos(Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]) - placedItemRotationY(item, scene.room.floorPolygon)));
  const poses = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1].map((f) => {
    const along = Math.min(hi, Math.max(lo, f * wall.length)), reach = own.depth / 2 + 0.0005;
    return { offset: [wall.start[0] + wall.dir[0] * along + wall.inwardNormal[0] * reach - item.position.x, wall.start[1] + wall.dir[1] * along + wall.inwardNormal[1] * reach - item.position.z] as Vec2, rotation: turn };
  });
  return blockedPoses(scene, itemId, poses);
}
