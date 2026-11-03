import type { PlacedItem, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { footprintCorners, placedItemRotationY, polygonDistance } from '../geometry';
import { polygonArea, signedArea } from '../polygon';
import { footprintOf, productKind, type ProductDims } from '../validation';
import { pairDistance, pairGeometry, PAIR_OFFSETS, preferredFacingAngle, VIEWING_ANGLE_RAD } from './effective';
import { detectGroups } from './groups';
import type { LayoutRelation } from './relations';
import { angleError, backToSomeWall } from './scoring';
import type { LayoutInput } from './types';

/** AI-07 E9c `groupCohesion` predicates (spec 6.1). Diagnostic (S12): the solver's group rules use the same tables. */
export const COHESION_LIMITS = Object.freeze({
  focalAngleRad: VIEWING_ANGLE_RAD,
  focalMinM: 1.5,
  focalMaxM: 3.5,
  coffeeMinM: 0.3,
  coffeeMaxM: 0.6,
  rugCoffeeShare: 0.8,
  rugSofaShare: 0.15,
  armchairReachM: 2.5,
  armchairAngleRad: (45 * Math.PI) / 180,
  seatToleranceM: 0.1,
  seatAngleRad: (30 * Math.PI) / 180,
  pendantReachM: 0.3,
  nightstandGapM: 0.15,
  nightstandHeadM: 0.3,
});

/** Area of the intersection of two convex polygons (Sutherland-Hodgman). */
export function convexIntersectionArea(subject: readonly Vec2[], clip: readonly Vec2[]): number {
  const orientation = signedArea(clip) >= 0 ? 1 : -1;
  let out: Vec2[] = [...subject];
  for (let i = 0; i < clip.length && out.length; i++) {
    const a = clip[i]!,
      b = clip[(i + 1) % clip.length]!;
    const side = (p: Vec2) =>
      orientation * ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]));
    const input = out;
    out = [];
    for (let k = 0; k < input.length; k++) {
      const p = input[k]!,
        q = input[(k + 1) % input.length]!;
      const sp = side(p),
        sq = side(q);
      if (sp >= 0) out.push(p);
      if ((sp >= 0 && sq < 0) || (sp < 0 && sq >= 0)) {
        const t = sp / (sp - sq);
        out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
      }
    }
  }
  return out.length >= 3 ? polygonArea(out) : 0;
}

export interface GroupCohesion {
  /** Groups with at least one judged predicate. */
  groups: number;
  predicates: number;
  satisfied: number;
  /** Spec 6.1 `groupCohesion`: the mean over those groups of each group's share of satisfied predicates; null without one. */
  meanShare: number | null;
}

/**
 * Satisfied group predicates of a final scene (spec 6.1 `groupCohesion`). Groups come from `detectGroups` over the scene's items
 * and the model relations; only placed members are judged. Seating: a focal item within 30° of the sofa's front and 1.5-3.5 m
 * (edge gap) away; the coffee table 0.3-0.6 m (edge gap) from the sofa; the rug covering >= 80% of the coffee table and >= 15% of
 * the sofa; each armchair within 2.5 m of the coffee table and facing it within 45°; a pendant within 0.3 m of the coffee table's
 * centre. Dining and desk: each seat within 0.1 m of its spec 3.2 position (any edge) and facing the table within 30°; a pendant
 * within 0.3 m of the table's centre. Bed: its back to a wall; each nightstand within 0.15 m of the bed and with its back within
 * 0.3 m of the head.
 */
export function groupCohesion(
  input: Pick<LayoutInput, 'room' | 'products'>,
  scene: SceneDocument,
  relations: readonly LayoutRelation[],
): GroupCohesion {
  const polygon = input.room.floorPolygon;
  const products = input.products;
  const byId = new Map(scene.items.map((i) => [i.id, i]));
  const groups = detectGroups(
    scene.items.map((i) => ({ id: i.id, productId: i.productId, anchor: i.anchor })),
    products,
    relations,
  );
  const dimsOf = (item: PlacedItem): ProductDims => products.get(item.productId)!;
  const corners = (item: PlacedItem) => footprintCorners(footprintOf(item, dimsOf(item), polygon));
  const centre = (item: PlacedItem): Vec2 => [item.position.x, item.position.z];
  const gap = (a: PlacedItem, b: PlacedItem) => polygonDistance(corners(a), corners(b));
  const towards = (item: PlacedItem, target: Vec2) =>
    angleError(
      placedItemRotationY(item, polygon),
      Math.atan2(target[0] - item.position.x, target[1] - item.position.z),
    );
  const share = (rug: PlacedItem, item: PlacedItem) => {
    const c = corners(item);
    const area = polygonArea(c);
    return area > 0 ? convexIntersectionArea(c, corners(rug)) / area : 0;
  };
  let predicates = 0,
    satisfied = 0;
  const shares: number[] = [];
  const judge = (ok: boolean) => {
    predicates++;
    if (ok) satisfied++;
  };
  for (const group of groups) {
    const anchor = byId.get(group.anchor);
    if (!anchor || !products.get(anchor.productId)) continue;
    const before = predicates,
      satisfiedBefore = satisfied;
    const members = group.members.flatMap((m) => {
      const item = byId.get(m.id);
      return item && products.get(item.productId) ? [{ ...m, item }] : [];
    });
    const coffee = members.find((m) => m.role === 'coffee')?.item;
    if (group.type === 'seating') {
      for (const m of members) {
        if (m.role === 'focal') {
          const d = gap(anchor, m.item);
          judge(
            towards(anchor, centre(m.item)) <= COHESION_LIMITS.focalAngleRad &&
              d >= COHESION_LIMITS.focalMinM &&
              d <= COHESION_LIMITS.focalMaxM,
          );
        } else if (m.role === 'coffee' && m.item === coffee) {
          const d = gap(anchor, m.item);
          judge(d >= COHESION_LIMITS.coffeeMinM && d <= COHESION_LIMITS.coffeeMaxM);
        } else if (m.role === 'rug') {
          judge(
            (!coffee || share(m.item, coffee) >= COHESION_LIMITS.rugCoffeeShare) &&
              share(m.item, anchor) >= COHESION_LIMITS.rugSofaShare,
          );
        } else if (m.role === 'armchair' && coffee) {
          // AI-19 A: facing the coffee table square (its nearest edge's normal), as the solver prefers it.
          const own = dimsOf(m.item);
          const preferred = preferredFacingAngle(
            input as LayoutInput,
            scene,
            { facing: coffee.id, pair: { rule: 'ring', target: coffee.id, offsetM: PAIR_OFFSETS.coffeeGap + own.depth / 2 } },
            own,
            centre(m.item),
          );
          judge(
            gap(m.item, coffee) <= COHESION_LIMITS.armchairReachM &&
              Math.min(towards(m.item, centre(coffee)), preferred === undefined ? Infinity : angleError(placedItemRotationY(m.item, polygon), preferred)) <=
                COHESION_LIMITS.armchairAngleRad,
          );
        } else if (m.role === 'pendant' && coffee) {
          judge(
            Math.hypot(
              m.item.position.x - coffee.position.x,
              m.item.position.z - coffee.position.z,
            ) <= COHESION_LIMITS.pendantReachM,
          );
        }
      }
    } else if (group.type === 'dining' || group.type === 'desk') {
      const tableDims = dimsOf(anchor);
      for (const m of members) {
        if (m.role === 'seat') {
          const seatDims = dimsOf(m.item);
          const tucks =
            productKind(seatDims, 'FLOOR') === 'chair' &&
            productKind(tableDims, 'FLOOR') === 'table';
          const pair = {
            rule: 'seat' as const,
            target: anchor.id,
            offsetM: tucks ? PAIR_OFFSETS.tuck : seatDims.depth / 2 + PAIR_OFFSETS.solidSeatGap,
          };
          const geometry = pairGeometry(input as LayoutInput, scene, pair, seatDims);
          // AI-19 A: a seat faces its table square (the nearest edge's normal), as the solver prefers it; the centre angle also counts.
          const preferred = preferredFacingAngle(input as LayoutInput, scene, { facing: anchor.id, pair }, seatDims, centre(m.item));
          const square = preferred === undefined ? Infinity : angleError(placedItemRotationY(m.item, polygon), preferred);
          judge(
            !!geometry &&
              pairDistance(centre(m.item), geometry) <= COHESION_LIMITS.seatToleranceM &&
              Math.min(towards(m.item, centre(anchor)), square) <= COHESION_LIMITS.seatAngleRad,
          );
        } else if (m.role === 'pendant') {
          judge(
            Math.hypot(
              m.item.position.x - anchor.position.x,
              m.item.position.z - anchor.position.z,
            ) <= COHESION_LIMITS.pendantReachM,
          );
        }
      }
    } else if (group.type === 'bed') {
      judge(backToSomeWall(anchor, dimsOf(anchor), polygon));
      const a = placedItemRotationY(anchor, polygon);
      const front: Vec2 = [Math.sin(a), Math.cos(a)];
      const head = -dimsOf(anchor).depth / 2;
      for (const m of members) {
        if (m.role !== 'nightstand') continue;
        // The nightstand's back: its corner furthest towards the bed's head, in the bed's frame.
        const back = Math.min(
          ...corners(m.item).map(
            ([x, z]) => (x - anchor.position.x) * front[0] + (z - anchor.position.z) * front[1],
          ),
        );
        judge(
          gap(anchor, m.item) <= COHESION_LIMITS.nightstandGapM &&
            Math.abs(back - head) <= COHESION_LIMITS.nightstandHeadM,
        );
      }
    }
    if (predicates > before) shares.push((satisfied - satisfiedBefore) / (predicates - before));
  }
  return {
    groups: shares.length,
    predicates,
    satisfied,
    meanShare: shares.length ? shares.reduce((a, b) => a + b, 0) / shares.length : null,
  };
}
