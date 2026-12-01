import { toCaptureKey, type PlacedItem, type Vec2 } from '@keyif/scene-schema';
import { effectiveCapturedObjects } from '../../capturedEdits';
import { footprintCorners } from '../../geometry';
import { itemDims } from '../../itemDims';
import { wallsOf, type WallSegment } from '../../polygon';
import { footprintOf, isCapturedFloorObstacle } from '../../validation';
import type { LayoutContext, LayoutInput } from '../types';
import type { RuleContext } from './types';

export type ServingSource = LayoutContext['servingSources'][number];
/** A small placement gap is still wall-hugging; islands and central appliances are not kitchen runs. */
const WALL_GAP_M = 0.2;
const APPLIANCE_SLUGS = new Set(['buzdolabi', 'derin-dondurucu', 'firin', 'ocak', 'davlumbaz', 'bulasik-makinesi', 'mikrodalga', 'mikrodalga-firin', 'kucuk-ev-aleti', 'su-sebili']);
const APPLIANCE_KEYS = new Set(['appliances.refrigerator', 'appliances.freezer', 'appliances.oven', 'appliances.range', 'appliances.hob', 'appliances.range_hood', 'appliances.dishwasher', 'appliances.microwave', 'appliances.small']);
interface Member { corners: Vec2[]; kitchen: boolean }
interface WallMember { wall: WallSegment; minAlong: number; maxAlong: number; front: number; gap: number }
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];

/** A scanned or hand-placed run is never exactly parallel to its wall: its back edge may be this far off (degrees), and its two back corners this far apart in depth (m). */
const BACK_EDGE_MAX_DEG = 2, BACK_EDGE_SPREAD_M = 0.03;
/** How far a footprint may poke into a wall, or past a wall's end, and still hug it (scan noise, rotated corners; m). */
const WALL_SLACK_M = 0.05;
const COS_BACK_EDGE = Math.cos(BACK_EDGE_MAX_DEG * Math.PI / 180);

/** Every wall this footprint hugs equally closely (a corner cabinet hugs two); differences below 3 cm do not pick between walls. */
function huggedWalls(corners: readonly Vec2[], walls: readonly WallSegment[]): WallMember[] {
  const choices: WallMember[] = [];
  for (const wall of walls) {
    const offsets = corners.map((p): Vec2 => [p[0] - wall.start[0], p[1] - wall.start[1]]);
    const normals = offsets.map((p) => dot(p, wall.inwardNormal));
    const along = offsets.map((p) => dot(p, wall.dir));
    const gap = Math.min(...normals), minAlong = Math.min(...along), maxAlong = Math.max(...along);
    if (gap < -WALL_SLACK_M || gap > WALL_GAP_M + 1e-6 || minAlong < -WALL_SLACK_M || maxAlong > wall.length + WALL_SLACK_M) continue;
    // The two corners nearest the wall form its back edge: a whole edge, not a rotated corner, must face the wall.
    const [i, j] = normals.map((n, k) => [n, k] as const).sort((x, y) => x[0] - y[0]).slice(0, 2).map((x) => x[1]) as [number, number];
    const edge: Vec2 = [corners[j]![0] - corners[i]![0], corners[j]![1] - corners[i]![1]], length = Math.hypot(edge[0], edge[1]);
    if (length < 1e-9 || Math.abs(dot(edge, wall.dir)) / length < COS_BACK_EDGE || Math.abs(normals[j]! - normals[i]!) > BACK_EDGE_SPREAD_M) continue;
    choices.push({ wall, minAlong, maxAlong, front: Math.max(...normals), gap });
  }
  const closest = Math.min(...choices.map((c) => c.gap));
  return choices.filter((c) => c.gap <= closest + BACK_EDGE_SPREAD_M).sort((a, b) => a.wall.index - b.wall.index);
}

/**
 * One kitchen run per hugged wall. Appliances can extend a run; captured boxes honour scene hides/replacements/moves.
 * `front` is the inward distance from the wall to the cabinet face.
 */
export function kitchenRunsFromScene(input: Pick<LayoutInput, 'room' | 'scene' | 'products'>, items: readonly PlacedItem[] = input.scene.items): Omit<WallMember, 'gap'>[] {
  const polygon = input.room.floorPolygon, walls = wallsOf(polygon);
  const members: Member[] = [];
  for (const item of items) {
    // A configured kitchen module has its own size (item.config), so the footprint reads itemDims, never the template's default.
    const dims = itemDims(item, input.products);
    if (!dims || item.anchor !== 'FLOOR') continue;
    const kitchen = dims.categorySlug === 'mutfak-dolabi';
    if (!kitchen && !APPLIANCE_SLUGS.has(dims.categorySlug ?? '')) continue;
    members.push({ kitchen, corners: footprintCorners(footprintOf(item, dims, polygon)) });
  }
  const effectiveScene = { ...input.scene, items: [...items] };
  for (const captured of effectiveCapturedObjects(input.room, effectiveScene)) {
    // Only floor-standing boxes (a hung wall cabinet or a countertop is not a run to walk up to).
    if (!isCapturedFloorObstacle(captured)) continue;
    const key = toCaptureKey(captured.category, undefined, captured.rawCategory);
    const kitchen = key === 'kitchen' || key.startsWith('kitchen.');
    if (!kitchen && !APPLIANCE_KEYS.has(key)) continue;
    members.push({ kitchen, corners: footprintCorners({ cx: captured.position.x, cz: captured.position.z, width: captured.width, depth: captured.depth, rotationY: captured.rotationY }) });
  }
  type Group = { wall: WallSegment; minAlong: number; maxAlong: number; front: number; kitchen: boolean; count: number };
  const groups = new Map<number, Group>();
  const add = (found: WallMember, kitchen: boolean) => {
    const old = groups.get(found.wall.index);
    groups.set(found.wall.index, old ? {
      wall: old.wall, minAlong: Math.min(old.minAlong, found.minAlong), maxAlong: Math.max(old.maxAlong, found.maxAlong),
      front: Math.max(old.front, found.front), kitchen: old.kitchen || kitchen, count: old.count + 1,
    } : { ...found, kitchen, count: 1 });
  };
  // A corner cabinet belongs to the wall that already holds a run (more members first, then the lower wall index), so the end of a
  // straight run in a corner never makes a second, one-cabinet "run" on the other wall.
  const corners: { member: Member; options: WallMember[] }[] = [];
  for (const member of members) {
    const found = huggedWalls(member.corners, walls);
    if (found.length === 1) add(found[0]!, member.kitchen);
    else if (found.length > 1) corners.push({ member, options: found });
  }
  for (const { member, options } of corners) {
    const best = [...options].sort((a, b) => (groups.get(b.wall.index)?.count ?? 0) - (groups.get(a.wall.index)?.count ?? 0) || a.wall.index - b.wall.index)[0]!;
    add(best, member.kitchen);
  }
  return [...groups.values()].filter((group) => group.kitchen).sort((a, b) => a.wall.index - b.wall.index);
}

export function servingSourcesFromScene(input: LayoutInput, items: readonly PlacedItem[] = input.scene.items): ServingSource[] {
  return kitchenRunsFromScene(input, items).map((group): ServingSource => {
    const along = (group.minAlong + group.maxAlong) / 2, inset = group.front + 0.5;
    return { kind: 'kitchenRun', point: [group.wall.start[0] + group.wall.dir[0] * along + group.wall.inwardNormal[0] * inset,
      group.wall.start[1] + group.wall.dir[1] * along + group.wall.inwardNormal[1] * inset] };
  });
}

/** A scene-derived source this close (m) to a context source of the same kind is the same source, not a second one. */
const SAME_SOURCE_M = 0.1;

/**
 * Every serving source of one evaluation: the context's (kitchenDoor from the API, or kitchenRun when it already resolved them)
 * plus the kitchen runs derived from the layout being scored, memoised per evaluation. A scene source that coincides with a context
 * source of the same kind is dropped, so a run is never counted twice. Order: context order, then scene sources by wall index.
 * An input without geometry (a partial test double) has no scene sources.
 */
export function servingSourcesOf(ctx: RuleContext): ServingSource[] {
  return ctx.caches.get('serving.sources', () => {
    const fromContext = ctx.input.context?.servingSources ?? [];
    const geometric = ctx.input.room?.floorPolygon && ctx.input.scene && ctx.input.products;
    const fromScene = geometric ? servingSourcesFromScene(ctx.input, ctx.items) : [];
    const fresh = fromScene.filter((s) => !fromContext.some((c) => c.kind === s.kind && Math.hypot(c.point[0] - s.point[0], c.point[1] - s.point[1]) <= SAME_SOURCE_M));
    return [...fromContext, ...fresh];
  });
}
