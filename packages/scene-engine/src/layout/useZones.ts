import type { PlacedItem, Vec2 } from '@keyif/scene-schema';
import { footprintCorners } from '../geometry';
import { polygonArea } from '../polygon';
import { footprintOf, productKind, type ProductDims } from '../validation';
import { convexIntersectionArea } from './cohesion';
import { detectGroups, type GroupEntity } from './groups';
import { useZoneSpec } from './kinds';
import { itemReferences, type LayoutRelation } from './relations';
import { DESIGN_STANDARDS as DS } from './designStandards';

/** AI-07 E9d thresholds (spec 5 E9d, 6.1). */
export const USE_ZONE_LIMITS = Object.freeze({
  /** `useZoneIntrusions` counts an item pair whose use-zone overlap exceeds this (m²). */
  pairAreaM2: 0.05,
  /** Review R1: an item of a model point relation may end at most this much further from its point than without E9d. */
  pinnedDriftM: 0.3,
});

/**
 * AI-07 E9d.3 / owner decision 2 (open; the spec's proposed default): the comfort walkway is a soft solver preference at `widthM`
 * (`comfort` key of spec 3.3). `hard: true` turns it into a solver gate (a candidate that breaks it is not admissible, reported
 * as `WALKWAY_BLOCKED` although the 0.6 m rule holds); the gate is relative to the base scene: once the base has lost the 0.8 m
 * walkway, every candidate is admitted. The 0.6 m rule of `validateScene` and the editor is unchanged either way.
 */
export interface ComfortOptions {
  widthM: number;
  hard: boolean;
}
export const COMFORT_OPTIONS: Readonly<ComfortOptions> = Object.freeze({
  widthM: DS.circulation.walkwayM.comfort,
  hard: false,
});

/**
 * AI-07 E9d switch (like `GROUP_OPTIONS`, a module constant, not caller API). `pinPointRelations` (default on): a model relation
 * that fixes an item's point (`beside`, `centeredOn` an item or a wall, `under`, `above`, `onSurface`, `onWindow`) outranks the
 * use zones and the comfort tier: its intrusion counts in its distance residual (1 m² as 1 m off the point) instead of the
 * `intrusion` key, so a use zone may slide it a little, and the soft comfort key is 0 for it (review R1). Off: spec 3.3 literally
 * (`intrusion` and `comfort` before every residual).
 */
export interface UseZoneOptions {
  pinPointRelations: boolean;
}
export const USE_ZONE_OPTIONS: Readonly<UseZoneOptions> = Object.freeze({
  pinPointRelations: true,
});

/** A non-rug FLOOR item's footprint and use-zone strips (world frame). */
export interface UseZoneShape {
  corners: Vec2[];
  zones: Vec2[][];
  /**
   * The front strip of an item that has one front (every zone but the all-round dining table's): the part of it behind a wall or
   * inside a structure is blocked too (`useZoneBlockedArea`), so the solver never turns a desk or a wardrobe to face a wall to
   * keep its front out of other items' way.
   */
  front?: Vec2[];
}

/** The use-zone strips of a placed item (spec E9d.1): front/back across its width, sides along its depth. */
export function useZoneShape(
  item: PlacedItem,
  dims: ProductDims,
  polygon: readonly Vec2[],
): UseZoneShape | undefined {
  if (item.anchor !== 'FLOOR' || productKind(dims, item.anchor) === 'rug') return undefined;
  const fp = footprintOf(item, dims, polygon);
  const corners = footprintCorners(fp);
  const spec = useZoneSpec(dims, item.anchor);
  const zones: Vec2[][] = [];
  let front: Vec2[] | undefined;
  if (spec) {
    const s = Math.sin(fp.rotationY),
      c = Math.cos(fp.rotationY);
    const hw = fp.width / 2,
      hd = fp.depth / 2;
    const at = (x: number, z: number): Vec2 => [fp.cx + c * x + s * z, fp.cz - s * x + c * z];
    const rect = (x0: number, x1: number, z0: number, z1: number): Vec2[] => [
      at(x0, z0),
      at(x1, z0),
      at(x1, z1),
      at(x0, z1),
    ];
    if (spec.front) zones.push(rect(-hw, hw, hd, hd + spec.front));
    if (spec.front && !spec.back) front = zones[0];
    if (spec.back) zones.push(rect(-hw, hw, -hd - spec.back, -hd));
    if (spec.sides) {
      zones.push(rect(hw, hw + spec.sides, -hd, hd));
      zones.push(rect(-hw - spec.sides, -hw, -hd, hd));
    }
  }
  return { corners, zones, ...(front ? { front } : {}) };
}

/** The part of an item's front strip outside the room polygon or inside a structure (m²); 0 without a single front. */
export function useZoneBlockedArea(
  shape: UseZoneShape,
  polygon: readonly Vec2[],
  structures: readonly (readonly Vec2[])[],
): number {
  if (!shape.front) return 0;
  // The room may be concave: it is the clipped subject, the convex strip the clip window.
  let area = Math.max(0, polygonArea(shape.front) - convexIntersectionArea(polygon, shape.front));
  for (const s of structures) area += convexIntersectionArea(s, shape.front);
  return area;
}

/** Spec E9d.2: one item's footprint in the other's use zone plus the other's footprint in this item's zone (m²). */
export function useZoneOverlap(a: UseZoneShape, b: UseZoneShape): number {
  let area = 0;
  for (const zone of b.zones) area += convexIntersectionArea(a.corners, zone);
  for (const zone of a.zones) area += convexIntersectionArea(b.corners, zone);
  return area;
}

/**
 * Pairs that may stand in each other's use zone (spec E9d.1): members of one functional group (`detectGroups`: a seat in its
 * desk's zone, a coffee table in its sofa's) and items with a model relation edge between them (explicit intent). Shared by the
 * solver's `intrusion` key and the `useZoneIntrusions` metric, so both read one definition.
 */
export function useZoneExemptions(
  entities: readonly GroupEntity[],
  products: ReadonlyMap<string, ProductDims>,
  relations: readonly LayoutRelation[],
): (a: string, b: string) => boolean {
  const groupOf = new Map<string, string>();
  for (const group of detectGroups(entities, products, relations)) {
    groupOf.set(group.anchor, group.anchor);
    for (const m of group.members) groupOf.set(m.id, group.anchor);
  }
  const edges = new Set<string>();
  for (const r of relations)
    for (const id of itemReferences(r)) {
      edges.add(`${r.item}\u0000${id}`);
      edges.add(`${id}\u0000${r.item}`);
    }
  return (a, b) => {
    const ga = groupOf.get(a);
    return (ga !== undefined && ga === groupOf.get(b)) || edges.has(`${a}\u0000${b}`);
  };
}
