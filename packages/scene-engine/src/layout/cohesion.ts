import type { PlacedItem, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { itemDims } from '../itemDims';
import { footprintCorners, placedItemRotationY, polygonDistance } from '../geometry';
import { polygonArea, signedArea } from '../polygon';
import { footprintOf, productKind, type ProductDims } from '../validation';
import { diningSeatPair, pairDistance, pairGeometry, PAIR_OFFSETS, preferredFacingAngle, VIEWING_ANGLE_RAD } from './effective';
import { diningChairFacingRad } from './diningMeasure';
import { detectGroups } from './groups';
import type { LayoutRelation } from './relations';
import { angleError, backToSomeWall } from './scoring';
import type { LayoutInput } from './types';
import { DESIGN_STANDARDS as DS, degToRad, tvScreenWidthM, tvViewingDistance } from './designStandards';

/** AI-07 E9c `groupCohesion` predicates (spec 6.1). Diagnostic (S12): the solver's group rules use the same tables. */
export const COHESION_LIMITS = Object.freeze({
  focalAngleRad: VIEWING_ANGLE_RAD,
  coffeeMinM: DS.coffeeTable.gapM.metric[0],
  coffeeMaxM: DS.coffeeTable.gapM.metric[1],
  rugCoffeeShare: DS.rug.coverage.metric.coffeeShare,
  rugSofaShare: DS.rug.coverage.metric.sofaShare,
  armchairReachM: DS.coffeeTable.armchairMetric.reachM,
  armchairAngleRad: degToRad(DS.coffeeTable.armchairMetric.angleDeg),
  seatToleranceM: DS.dining.seatToleranceM,
  seatAngleRad: degToRad(DS.dining.chairFacing.floorDeg),
  pendantReachM: 0.3,
  nightstandGapM: DS.bed.nightstandGapM.metric[1],
  nightstandHeadM: DS.bed.nightstandHeadMetricM,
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

export interface CohesionTrace {
  group: string;
  anchor: string;
  member?: string;
  predicate: string;
  ok: boolean;
  measured: Record<string, number>;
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
 * and the model relations; only placed members are judged. Seating: a focal item within 30° of the sofa's front and inside the
 * screen-size-aware floor band (edge gap; `tvViewingDistance(...).floor`, owner decision 2026-12-01 D4, was a fixed 1.5-3.5 m); the coffee table 0.3-0.6 m (edge gap) from the sofa; the rug covering >= 80% of the coffee table and >= 15% of
 * the sofa; each armchair within 2.5 m of the coffee table and facing it within 45°; a pendant within 0.3 m of the coffee table's
 * centre. Dining and desk: each seat within 0.1 m of its spec 3.2 position (any edge; a chair: the D3 default pose, partially tucked
 * when permitted, or the pulled-out alternative, `diningSeatPair`) and facing the table within 30° (`diningChairFacingRad`); a pendant
 * within 0.3 m of the table's centre. Bed: its back to a wall; each nightstand within 0.15 m of the bed and with its back within
 * 0.3 m of the head.
 */
export function groupCohesion(
  input: Pick<LayoutInput, 'room' | 'products'>,
  scene: SceneDocument,
  relations: readonly LayoutRelation[],
  /** Diagnostics only: called once per judged predicate (group anchor, predicate name, verdict, measured values). */
  trace?: (entry: CohesionTrace) => void,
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
  let current: { type: string; anchor: string } = { type: '', anchor: '' };
  const judge = (ok: boolean, predicate: string, member?: string, measured: Record<string, number> = {}) => {
    predicates++;
    if (ok) satisfied++;
    trace?.({ group: current.type, anchor: current.anchor, member, predicate, ok, measured });
  };
  for (const group of groups) {
    current = group;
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
          const angle = towards(anchor, centre(m.item));
          const focalSlug = dimsOf(m.item).categorySlug;
          const tv = focalSlug === 'televizyon' ? m.item : scene.items.find((i) => i.parentItemId === m.item.id && itemDims(i, products)?.categorySlug === 'televizyon');
          const [focalMinM, focalMaxM] = tvViewingDistance(tvScreenWidthM(tv && itemDims(tv, products)?.width, focalSlug === 'tv-unitesi' ? dimsOf(m.item).width : undefined)).floor;
          judge(
            angle <= COHESION_LIMITS.focalAngleRad && d >= focalMinM && d <= focalMaxM,
            'focal',
            m.id,
            { gapM: d, angleDeg: (angle * 180) / Math.PI },
          );
        } else if (m.role === 'coffee' && m.item === coffee) {
          const d = gap(anchor, m.item);
          judge(d >= COHESION_LIMITS.coffeeMinM && d <= COHESION_LIMITS.coffeeMaxM, 'coffeeGap', m.id, { gapM: d });
        } else if (m.role === 'rug') {
          const coffeeShare = coffee ? share(m.item, coffee) : 1;
          const sofaShare = share(m.item, anchor);
          judge(
            coffeeShare >= COHESION_LIMITS.rugCoffeeShare && sofaShare >= COHESION_LIMITS.rugSofaShare,
            'rug',
            m.id,
            { coffeeShare, sofaShare },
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
          const reach = gap(m.item, coffee);
          const facing = Math.min(
            towards(m.item, centre(coffee)),
            preferred === undefined ? Infinity : angleError(placedItemRotationY(m.item, polygon), preferred),
          );
          judge(
            reach <= COHESION_LIMITS.armchairReachM && facing <= COHESION_LIMITS.armchairAngleRad,
            'armchair',
            m.id,
            { reachM: reach, facingDeg: (facing * 180) / Math.PI },
          );
        } else if (m.role === 'pendant' && coffee) {
          const d = Math.hypot(m.item.position.x - coffee.position.x, m.item.position.z - coffee.position.z);
          judge(d <= COHESION_LIMITS.pendantReachM, 'pendant', m.id, { distM: d });
        }
      }
    } else if (group.type === 'dining' || group.type === 'desk') {
      const tableDims = dimsOf(anchor);
      for (const m of members) {
        if (m.role === 'seat') {
          const seatDims = dimsOf(m.item);
          const pair = diningSeatPair(seatDims, tableDims, anchor.id);
          const geometry = pairGeometry(input as LayoutInput, scene, pair, seatDims);
          // D5 (owner decision 2026-12-01): the shared chair-facing measure, min(centre angle, square-to-side angle).
          const offsetM = geometry ? pairDistance(centre(m.item), geometry) : Infinity;
          const facing = diningChairFacingRad(input, scene, m.item, seatDims, anchor, tableDims);
          judge(
            !!geometry && offsetM <= COHESION_LIMITS.seatToleranceM && facing <= COHESION_LIMITS.seatAngleRad,
            'seat',
            m.id,
            { offsetM, facingDeg: (facing * 180) / Math.PI },
          );
        } else if (m.role === 'pendant') {
          const d = Math.hypot(m.item.position.x - anchor.position.x, m.item.position.z - anchor.position.z);
          judge(d <= COHESION_LIMITS.pendantReachM, 'pendant', m.id, { distM: d });
        }
      }
    } else if (group.type === 'bed') {
      judge(backToSomeWall(anchor, dimsOf(anchor), polygon), 'bedHead', anchor.id);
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
        const g = gap(anchor, m.item);
        judge(
          g <= COHESION_LIMITS.nightstandGapM && Math.abs(back - head) <= COHESION_LIMITS.nightstandHeadM,
          'nightstand',
          m.id,
          { gapM: g, headM: Math.abs(back - head) },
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
