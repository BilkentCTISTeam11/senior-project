import type { PlacedItem, RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { effectiveCapturedObjects } from '../capturedEdits';
import {
  aabbOf,
  clearanceToWalls,
  convexPolygonsOverlap,
  footprintCorners,
  polygonDistance,
} from '../geometry';
import { pointInPolygon, wallsOf } from '../polygon';
import { structureCorners } from '../structures';
import { footprintOf, isCapturedFloorObstacle, productKind, type ProductDims } from '../validation';
import { walkwayClearance } from '../walkway';
import { groupCohesion } from './cohesion';
import { hasPositionalField } from './effective';
import { areGroupPartners, FREE_STANDING_ALWAYS, layoutKinds } from './kinds';
import { itemReferences, LayoutRelationsSchema } from './relations';
import { angleError, reachesWindow } from './scoring';
import { layoutFloorObstacles } from './solve';
import {
  USE_ZONE_LIMITS,
  useZoneBlockedArea,
  useZoneExemptions,
  useZoneOverlap,
  useZoneShape,
} from './useZones';
import type { LayoutInput, LayoutResult } from './types';
import { DESIGN_STANDARDS as DS, degToRad } from './designStandards';

/** AI-07 E9a thresholds of the layout-quality metrics (spec section 6.1); fixed so two replays measure the same thing. */
export const QUALITY_LIMITS = Object.freeze({
  /** An item this close to a room wall or a structure face stands against it. */
  wallContactM: DS.wall.contactM,
  /** An item this close (edge gap) to an item it has a relation with, or to a group partner, is not floating. */
  relatedGapM: 0.6,
  /** A wall-anchored FLOOR item whose front is further than this off the wall normal is mis-oriented. */
  orientationRad: degToRad(DS.alignment.orientationDeg),
  /** An item this close to a window span stands in front of it. */
  windowFrontM: DS.wall.windowFrontM,
  /** Walkway widths tried, widest first (the solver's hard gate is the narrowest). */
  walkwayWidthsM: DS.circulation.walkwayLadderM as readonly number[],
  /** Density raster cell. */
  densityCellM: 0.1,
});

/**
 * Code-scored layout quality of one solve (AI-07 E9a). Pure and deterministic; computed for both arms of a replay with the same
 * code, so a metric definition change never favours one arm. Populations: `floatingRatio`, `orientationErrors` and
 * `nearestRelatedGapM` look at the solver's placed items, the other three at the final scene.
 */
export interface LayoutQuality {
  /** Placed non-rug FLOOR items: the population of `floatingRatio`. */
  floorItems: number;
  floating: number;
  /** `floating / floorItems`, null without a placed non-rug FLOOR item. */
  floatingRatio: number | null;
  /** Floating items per category slug (`-` without one), so false positives of the rule are visible in the replay. */
  floatingByCategory: Record<string, number>;
  /**
   * Wall-anchored placed FLOOR items whose orientation was checked. Facing errors (a sofa not facing its TV, chairs not facing
   * their table) are not measured here; they belong to E9c's `groupCohesion` (review L6).
   */
  orientationChecked: number;
  orientationErrors: number;
  /**
   * AI-07 E9b gate amendment: `orientationErrors` split by where the wall came from. `Named`: a model-named wall where the solver
   * fell back to a side-on pose because no back-to-wall pose was admissible (spec E9b.1 keeps that fallback; reported, not gated).
   * `Default`: a default-wall item (no positional field), gated at 0.
   */
  orientationErrorsNamed: number;
  orientationErrorsDefault: number;
  /** Placed non-rug FLOOR items with a relation edge to another non-rug FLOOR item in the scene. */
  relatedItems: number;
  /**
   * Mean edge gap (m) from each of them to the nearest such item; null when there is none. Report only since E9c: it rewards a
   * coffee table pushed against its sofa over the 0.45 m of spec 3.2 (architect re-read 5).
   */
  nearestRelatedGapM: number | null;
  /**
   * AI-07 E9c gate metric (architect re-read 5): mean over the same items of `max(0, nearest related gap - 0.6 m)` (the
   * `floatingRatio` threshold, no kind table, S12): how far related items float away from each other. Null without one.
   */
  relatedExcessGapM: number | null;
  /** Share of those items whose nearest related gap exceeds 0.6 m; null without one. */
  relatedFarShare: number | null;
  /** Widest of 0.9/0.8/0.7/0.6 m that keeps every opening reachable; 0 when even 0.6 m does not. */
  walkwayWidthM: number;
  densityRatio: number;
  /** Non-rug FLOOR furniture taller than the sill within 0.4 m of a window span (window treatments and wall decor never count). */
  windowFrontItems: number;
  /**
   * AI-07 E9c (spec 6.1): mean over the groups of the final scene of each group's share of satisfied predicates (`cohesion.ts`;
   * a six-chair dining group weighs as much as a bed group); null without a judged predicate. `groupPredicates`/`groupSatisfied`
   * are the pooled counts. Diagnostic only (S12): the solver's group rules use the same tables, groups are detected over placed
   * items (a failed sofa makes the largest armchair the metric's anchor) and an unplaced member drops its own predicate.
   */
  groupCohesion: number | null;
  groupPredicates: number;
  groupSatisfied: number;
  /**
   * AI-07 E9d (spec 6.1): pairs of non-rug FLOOR items of the final scene whose use-zone overlap (`useZoneOverlap`: either one's
   * footprint in the other's use zone) exceeds 0.05 m², members of one functional group and items with a model relation edge
   * exempt (`useZoneExemptions`, the solver's definition). `useZoneIntrusionM2` is the summed overlap of all non-exempt pairs.
   */
  useZoneIntrusions: number;
  useZoneIntrusionM2: number;
  /** E9d, report only: items whose single front strip (`useZoneBlockedArea`) is more than 0.05 m² behind a wall or in a structure. */
  useZoneWallBlocked: number;
}

const r4 = (n: number): number => Math.round(n * 1e4) / 1e4;

type Dims = ReadonlyMap<string, ProductDims>;

const cornersOf = (item: PlacedItem, d: ProductDims, polygon: readonly Vec2[]): Vec2[] =>
  footprintCorners(footprintOf(item, d, polygon));

const isSolidFloor = (item: PlacedItem, products: Dims): boolean => {
  const d = products.get(item.productId);
  return d !== undefined && item.anchor === 'FLOOR' && productKind(d, item.anchor) !== 'rug';
};

/**
 * Share of the free floor (room polygon minus structures) covered by the union of non-rug FLOOR footprints and captured floor
 * obstacles, on a 10 cm raster. A tucking seat (validator kind `chair`) that overlaps a table counts as part of the table, not
 * twice (spec 5 E9e.1). Measured on a final scene; the pre-solve estimate of E9e builds on it. The tucked chair is dropped
 * whole, so the part that sticks out of the table is not counted either: a slight under-count to keep in mind when the E9e cap
 * is calibrated (review L6).
 */
export function layoutDensity(room: RoomDocument, scene: SceneDocument, products: Dims): number {
  const { free, used } = densityCells(room, scene, products);
  return free === 0 ? 0 : used / free;
}

/**
 * The raster behind `layoutDensity`: free floor cells (room polygon minus structures) and those covered by the union of the
 * scene's non-rug FLOOR footprints (a chair tucked at a table left out) and captured floor obstacles. Cell side
 * `QUALITY_LIMITS.densityCellM`. Shared with the pre-solve estimate of E9e (`layoutDensityEstimate`).
 */
export function densityCells(
  room: RoomDocument,
  scene: SceneDocument,
  products: Dims,
): { free: number; used: number; cellM2: number } {
  const polygon = room.floorPolygon;
  const structures = (room.structures ?? []).map((s) => structureCorners(s));
  const tables = scene.items.flatMap((i) => {
    const d = products.get(i.productId);
    return d && i.anchor === 'FLOOR' && productKind(d, i.anchor) === 'table'
      ? [cornersOf(i, d, polygon)]
      : [];
  });
  const shapes: Vec2[][] = [
    ...scene.items.flatMap((i) => {
      if (!isSolidFloor(i, products)) return [];
      const d = products.get(i.productId)!;
      const corners = cornersOf(i, d, polygon);
      if (
        productKind(d, i.anchor) === 'chair' &&
        tables.some((t) => convexPolygonsOverlap(corners, t))
      )
        return [];
      return [corners];
    }),
    ...effectiveCapturedObjects(room, scene)
      .filter(isCapturedFloorObstacle)
      .map((c) =>
        footprintCorners({
          cx: c.position.x,
          cz: c.position.z,
          width: c.width,
          depth: c.depth,
          rotationY: c.rotationY,
        }),
      ),
  ];
  const boxes = shapes.map((s) => aabbOf(s));
  const bb = aabbOf(polygon);
  const cell = QUALITY_LIMITS.densityCellM;
  const cols = Math.max(1, Math.ceil((bb.maxX - bb.minX) / cell));
  const rows = Math.max(1, Math.ceil((bb.maxZ - bb.minZ) / cell));
  let free = 0,
    used = 0;
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      const p: Vec2 = [bb.minX + (i + 0.5) * cell, bb.minZ + (j + 0.5) * cell];
      if (!pointInPolygon(p, polygon) || structures.some((s) => pointInPolygon(p, s))) continue;
      free++;
      if (
        shapes.some(
          (s, k) =>
            p[0] >= boxes[k]!.minX &&
            p[0] <= boxes[k]!.maxX &&
            p[1] >= boxes[k]!.minZ &&
            p[1] <= boxes[k]!.maxZ &&
            pointInPolygon(p, s),
        )
      )
        used++;
    }
  return { free, used, cellM2: cell * cell };
}

export function layoutQuality(
  input: Pick<LayoutInput, 'room' | 'products' | 'relations'>,
  result: Pick<LayoutResult, 'scene' | 'placed'>,
): LayoutQuality {
  const { room, products } = input;
  const polygon = room.floorPolygon;
  const walls = wallsOf(polygon);
  const scene = result.scene;
  const parsed = LayoutRelationsSchema.safeParse(input.relations);
  const relations = new Map(parsed.success ? parsed.data.items.map((r) => [r.item, r]) : []);
  // Undirected relation edges (every item reference, `facing` included); no kind table is involved.
  const edges = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    edges.set(a, (edges.get(a) ?? new Set()).add(b));
    edges.set(b, (edges.get(b) ?? new Set()).add(a));
  };
  for (const r of relations.values()) for (const id of itemReferences(r)) link(r.item, id);

  const byId = new Map(scene.items.map((i) => [i.id, i]));
  const corners = new Map<string, Vec2[]>();
  const shapeOf = (item: PlacedItem) => {
    let c = corners.get(item.id);
    if (!c) {
      c = cornersOf(item, products.get(item.productId)!, polygon);
      corners.set(item.id, c);
    }
    return c;
  };
  const structures = (room.structures ?? []).map((s) => structureCorners(s));
  const floorItems = result.placed.filter((i) => isSolidFloor(i, products));
  const sceneFloor = scene.items.filter((i) => isSolidFloor(i, products));
  const groupKey = (i: PlacedItem) => {
    const d = products.get(i.productId)!;
    return { slug: d.categorySlug ?? '', kinds: layoutKinds(d, i.anchor) };
  };

  // floatingRatio (spec 6.1: near a wall, or within 0.6 m of an item it relates to or shares a group with) and
  // nearestRelatedGapM (relation edges only, no kind table: S12).
  let floating = 0;
  const floatingByCategory: Record<string, number> = {};
  const gaps: number[] = [];
  for (const item of floorItems) {
    const own = shapeOf(item);
    const related = [...(edges.get(item.id) ?? [])]
      .map((id) => byId.get(id))
      .filter((o): o is PlacedItem => o !== undefined && isSolidFloor(o, products));
    const nearest = related.length
      ? Math.min(...related.map((o) => polygonDistance(own, shapeOf(o))))
      : Infinity;
    if (related.length) gaps.push(nearest);
    const nearWall =
      Math.min(...clearanceToWalls(own, polygon)) <= QUALITY_LIMITS.wallContactM ||
      structures.some((s) => polygonDistance(own, s) <= QUALITY_LIMITS.wallContactM);
    const key = groupKey(item);
    if (nearWall || nearest <= QUALITY_LIMITS.relatedGapM || FREE_STANDING_ALWAYS.has(key.slug))
      continue;
    // The group clause: the nearest group partner (kind tables), not merely one somewhere in the room.
    const partnerGap = Math.min(
      Infinity,
      ...sceneFloor
        .filter((o) => o.id !== item.id && areGroupPartners(key, groupKey(o)))
        .map((o) => polygonDistance(own, shapeOf(o))),
    );
    if (partnerGap <= QUALITY_LIMITS.relatedGapM) continue;
    floating++;
    floatingByCategory[key.slug || '-'] = (floatingByCategory[key.slug || '-'] ?? 0) + 1;
  }

  // orientationErrors: a model wall (`against` / `centeredOn wall`), else a wall-hugging or bed kind standing against a wall
  // without any positional field (what E9b's default anchors). The front must face the wall's inward normal.
  let checked = 0,
    errors = 0,
    namedErrors = 0;
  const normalAngle = (index: number) =>
    Math.atan2(walls[index]!.inwardNormal[0], walls[index]!.inwardNormal[1]);
  for (const item of floorItems) {
    const r = relations.get(item.id);
    const named =
      r?.against?.wallIndex ??
      (r?.centeredOn?.type === 'wall' ? r.centeredOn.wallIndex : undefined);
    let candidates: number[] = [];
    if (named !== undefined && walls[named]) candidates = [named];
    else if (!hasPositionalField(r)) {
      const kinds = layoutKinds(products.get(item.productId)!, item.anchor);
      if (kinds.includes('wallHugging') || kinds.includes('bed'))
        candidates = clearanceToWalls(shapeOf(item), polygon).flatMap((d, index) =>
          d <= QUALITY_LIMITS.wallContactM ? [index] : [],
        );
    }
    if (!candidates.length) continue;
    checked++;
    // In a corner the item touches two walls; it is right when its back is to one of them.
    if (
      candidates.every(
        (index) => angleError(item.rotationY, normalAngle(index)) > QUALITY_LIMITS.orientationRad,
      )
    ) {
      errors++;
      if (named !== undefined) namedErrors++;
    }
  }

  // windowFrontItems: non-rug FLOOR furniture overlapping a window's height band within 0.4 m of its span (spec 3.3 `windowFront`
  // is about footprints; a blind, a curtain or a picture on the wall is not "in front of" the window).
  const windows = room.openings.flatMap((o) => {
    const wall = walls[o.wallIndex];
    if (o.type !== 'WINDOW' || !wall) return [];
    const at = (t: number): Vec2 => [
      wall.start[0] + wall.dir[0] * t,
      wall.start[1] + wall.dir[1] * t,
    ];
    const a = at(o.offset),
      b = at(o.offset + o.width);
    const n = wall.inwardNormal;
    const span: Vec2[] = [
      a,
      b,
      [b[0] + n[0] * 1e-3, b[1] + n[1] * 1e-3],
      [a[0] + n[0] * 1e-3, a[1] + n[1] * 1e-3],
    ];
    return [{ span, opening: o }];
  });
  const windowFrontItems = scene.items.filter((item) => {
    const d = products.get(item.productId);
    if (!d || !isSolidFloor(item, products)) return false;
    return windows.some(
      (w) =>
        reachesWindow(item.position.y, d.height, w.opening) &&
        polygonDistance(shapeOf(item), w.span) <= QUALITY_LIMITS.windowFrontM,
    );
  }).length;

  const cohesion = groupCohesion(input, scene, [...relations.values()]);

  // useZoneIntrusions (E9d): groups over the final scene's items and the model relations, as `groupCohesion` reads them.
  const exempt = useZoneExemptions(
    scene.items.map((i) => ({ id: i.id, productId: i.productId, anchor: i.anchor })),
    products,
    [...relations.values()],
  );
  const zoned = sceneFloor.flatMap((item) => {
    const shape = useZoneShape(item, products.get(item.productId)!, polygon);
    return shape ? [{ id: item.id, shape }] : [];
  });
  let useZoneIntrusions = 0,
    useZoneIntrusionM2 = 0;
  const useZoneWallBlocked = zoned.filter(
    (z) => useZoneBlockedArea(z.shape, polygon, structures) > USE_ZONE_LIMITS.pairAreaM2,
  ).length;
  for (let a = 0; a < zoned.length; a++)
    for (let b = a + 1; b < zoned.length; b++) {
      const x = zoned[a]!,
        y = zoned[b]!;
      if (exempt(x.id, y.id) || (!x.shape.zones.length && !y.shape.zones.length)) continue;
      const area = useZoneOverlap(x.shape, y.shape);
      useZoneIntrusionM2 += area;
      if (area > USE_ZONE_LIMITS.pairAreaM2) useZoneIntrusions++;
    }
  const obstacles = layoutFloorObstacles(input, scene);
  const walkwayWidthM =
    QUALITY_LIMITS.walkwayWidthsM.find(
      (w) => walkwayClearance(polygon, room.openings, obstacles, w).length === 0,
    ) ?? 0;

  return {
    floorItems: floorItems.length,
    floating,
    floatingRatio: floorItems.length ? r4(floating / floorItems.length) : null,
    floatingByCategory: Object.fromEntries(
      Object.entries(floatingByCategory).sort(([a], [b]) => (a < b ? -1 : 1)),
    ),
    orientationChecked: checked,
    orientationErrors: errors,
    orientationErrorsNamed: namedErrors,
    orientationErrorsDefault: errors - namedErrors,
    relatedItems: gaps.length,
    nearestRelatedGapM: gaps.length ? r4(gaps.reduce((a, b) => a + b, 0) / gaps.length) : null,
    relatedExcessGapM: gaps.length
      ? r4(gaps.reduce((a, g) => a + Math.max(0, g - QUALITY_LIMITS.relatedGapM), 0) / gaps.length)
      : null,
    relatedFarShare: gaps.length
      ? r4(gaps.filter((g) => g > QUALITY_LIMITS.relatedGapM + 1e-9).length / gaps.length)
      : null,
    walkwayWidthM,
    densityRatio: r4(layoutDensity(room, scene, products)),
    windowFrontItems,
    groupCohesion: cohesion.meanShare === null ? null : r4(cohesion.meanShare),
    groupPredicates: cohesion.predicates,
    groupSatisfied: cohesion.satisfied,
    useZoneIntrusions,
    useZoneIntrusionM2: r4(useZoneIntrusionM2),
    useZoneWallBlocked,
  };
}
