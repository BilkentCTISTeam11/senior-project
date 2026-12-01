import { footprintCorners, footprintOf, itemDims, kitchenRunsFromScene, layoutUnreachableOpenings, polygonDistance } from '@keyif/scene-engine';
import type { PlacedItem, Vec2 } from '@keyif/scene-schema';
import { planSeatingGroup, withCommitted, type SeatingPlan, type SeatingPlanArgs } from './seating-group';

/**
 * Joint zoning (owner decision A, 2026-11-30; capture 013a8fe84f86bf93): a rearrange of a TV living group next to a dining group whose living
 * group finds no good plan with the dining group kept where it stands. Both groups are then planned together: the room's bounding box is
 * split across its LONG axis, the dining group goes to one end, the living group to the other.
 *
 * Splits: the dining zone takes JOINT_DINING_SHARES of the long side, at either end (4 splits). For each split the dining generator plans the
 * table and chairs inside its zone (`candidateAllowed`, centred on the zone centre `zoneCentres`, the living items out of its scene: they move
 * too); then, for each of its best JOINT_DINING_OPTIONS candidates, the seating generator plans the living group with those dining poses fixed:
 * every living floor footprint (rug included) on the living side of the split line and >= `clearanceM` from every dining footprint, plus the
 * generator's own dining-zone rule (`diningZone`: clearance and no dining furniture in a seat's TV sight line).
 *
 * Preferred end (documented rule): the dining group goes to the end nearest a serving source (the room context's kitchen door / run, else a
 * kitchen run in the scene); without one, to the end nearest the entrance door (short path for guests and for carrying food, the living group
 * in the quieter far end). The other end pays JOINT_OTHER_END_POINTS. No source and no door: no preference.
 *
 * Pairs are ranked by dining score + seating score + end preference (generator points: lower is better) and returned best first; the
 * pipeline commits the first one whose rest-solve keeps every item, passes validation and the never-worse guard (living-guard.ts).
 */
export const JOINT_DINING_SHARES = [0.4, 0.5] as const;
const JOINT_DINING_OPTIONS = 2;
/** Living candidates asked per dining option; those that cut an opening off (the validator's walkway raster) are dropped before ranking. */
const JOINT_LIVING_OPTIONS = 6;
export const JOINT_OTHER_END_POINTS = 1;

export interface JointPair {
  /** e.g. `z-min:0.4`: dining zone at the low end of the long axis (z), 40% of its length. */
  split: string;
  score: number;
  dining: { plan: SeatingPlan; rank: number; items: PlacedItem[] };
  seating: { plan: SeatingPlan; rank: number; items: PlacedItem[] };
}

export function jointZonePlans(args: Omit<SeatingPlanArgs, 'requests'> & {
  diningRequests: SeatingPlanArgs['requests']; livingRequests: SeatingPlanArgs['requests']; clearanceM: number;
}): JointPair[] {
  const polygon = args.room.floorPolygon as Vec2[];
  if (!polygon.length || !args.diningRequests.length || !args.livingRequests.length) return [];
  const xs = polygon.map((p) => p[0]), zs = polygon.map((p) => p[1]);
  const box = { x: [Math.min(...xs), Math.max(...xs)], z: [Math.min(...zs), Math.max(...zs)] } as const;
  const axis: 0 | 1 = box.z[1] - box.z[0] > box.x[1] - box.x[0] ? 1 : 0;
  const [lo, hi] = axis ? box.z : box.x;
  const along = (p: Vec2) => p[axis];

  const shape = (item: PlacedItem) => {
    const dims = itemDims(item, args.products);
    return dims && item.anchor === 'FLOOR' && !item.parentItemId ? footprintCorners(footprintOf(item, dims, polygon)) : null;
  };
  const preferredEnd = preferredDiningEnd(args, axis, lo, hi);

  const diningIds = new Set(args.diningRequests.map((r) => r.itemId));
  const livingIds = new Set(args.livingRequests.map((r) => r.itemId));
  const isLiving = (item: PlacedItem) => livingIds.has(item.id) || (!!item.parentItemId && livingIds.has(item.parentItemId));
  // The dining generator plans without the living group (it moves as well); the seating generator then sees the new dining poses as fixed.
  const withoutLiving = { ...args.working, items: args.working.items.filter((i) => !isLiving(i)) };
  const candidates = (plan: SeatingPlan, count: number) => plan.committed
    ? [{ rank: 1, items: plan.committed }, ...(plan.alternatives ?? [])].slice(0, count) : [];

  // Openings the input already cuts off do not count against a pair.
  const blockedBefore = new Set(layoutUnreachableOpenings({ room: args.room, products: args.products }, args.working));
  const pairs: JointPair[] = [];
  for (const end of ['min', 'max'] as const) for (const share of JOINT_DINING_SHARES) {
    const line = end === 'min' ? lo + share * (hi - lo) : hi - share * (hi - lo);
    const diningSide = (p: Vec2) => (end === 'min' ? along(p) <= line + 1e-6 : along(p) >= line - 1e-6);
    const livingSide = (p: Vec2) => (end === 'min' ? along(p) >= line - 1e-6 : along(p) <= line + 1e-6);
    const zoneCentre: Vec2 = axis
      ? [(box.x[0] + box.x[1]) / 2, end === 'min' ? (lo + line) / 2 : (line + hi) / 2]
      : [end === 'min' ? (lo + line) / 2 : (line + hi) / 2, (box.z[0] + box.z[1]) / 2];
    const diningAllowed = (items: readonly PlacedItem[]) => items.every((item) => {
      if (item.anchor === 'CEILING' || item.parentItemId) return true;
      const corners = shape(item);
      return !!corners && corners.every(diningSide);
    });
    const diningPlan = planSeatingGroup({
      ...args, mixed: true, working: withoutLiving, requests: args.diningRequests, maxCandidates: JOINT_DINING_OPTIONS,
      kitchenZoning: { candidateAllowed: diningAllowed, zoneCentres: [zoneCentre] },
    });
    for (const dining of candidates(diningPlan, JOINT_DINING_OPTIONS)) {
      const diningShapes = dining.items.map(shape).filter((s): s is Vec2[] => !!s);
      const livingAllowed = (items: readonly PlacedItem[]) => items.every((item) => {
        if (item.anchor === 'CEILING' || item.parentItemId || !livingIds.has(item.id)) return true;
        const corners = shape(item);
        return !!corners && corners.every(livingSide) && diningShapes.every((d) => polygonDistance(corners, d) >= args.clearanceM - 1e-6);
      });
      const seatingPlan = planSeatingGroup({
        ...args, mixed: true, working: withCommitted(args.working, dining.items), requests: args.livingRequests,
        diningZoneClearanceM: args.clearanceM, kitchenZoning: { candidateAllowed: livingAllowed }, maxCandidates: JOINT_LIVING_OPTIONS,
      });
      const diningScore = diningPlan.record.candidates?.[dining.rank - 1]?.score;
      for (const seating of candidates(seatingPlan, JOINT_LIVING_OPTIONS)) {
        const seatingScore = seatingPlan.record.candidates?.[seating.rank - 1]?.score;
        if (diningScore === undefined || seatingScore === undefined) continue;
        // The generator's own path term does not see every opening: a pair that cuts one off would only fail the rest-solve (BASELINE_BLOCKED).
        const scene = withCommitted(args.working, [...dining.items, ...seating.items]);
        if (layoutUnreachableOpenings({ room: args.room, products: args.products }, scene).some((id) => !blockedBefore.has(id))) continue;
        const penalty = preferredEnd && preferredEnd !== end ? JOINT_OTHER_END_POINTS : 0;
        pairs.push({
          split: `${axis ? 'z' : 'x'}-${end}:${share}`, score: diningScore + seatingScore + penalty,
          dining: { plan: diningPlan, rank: dining.rank, items: dining.items }, seating: { plan: seatingPlan, rank: seating.rank, items: seating.items },
        });
      }
    }
  }
  return pairs.sort((a, b) => a.score - b.score);
}

/** The end of the long axis the dining group prefers (see the header), or undefined without a serving source and a door. */
function preferredDiningEnd(args: Omit<SeatingPlanArgs, 'requests'>, axis: 0 | 1, lo: number, hi: number): 'min' | 'max' | undefined {
  const polygon = args.room.floorPolygon as Vec2[];
  let point: Vec2 | undefined = args.context?.servingSources?.[0]?.point;
  if (!point) {
    const run = kitchenRunsFromScene({ room: args.room, scene: args.working, products: args.products })[0];
    if (run) point = [run.wall.start[0] + run.wall.dir[0] * (run.minAlong + run.maxAlong) / 2, run.wall.start[1] + run.wall.dir[1] * (run.minAlong + run.maxAlong) / 2];
  }
  if (!point) {
    const door = args.room.openings.find((o) => o.type === 'DOOR');
    const a = door ? polygon[door.wallIndex] : undefined, b = door ? polygon[(door.wallIndex + 1) % polygon.length] : undefined;
    if (door && a && b) {
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const t = (door.offset + door.width / 2) / length;
      point = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
  }
  if (!point) return undefined;
  const at = point[axis];
  return Math.abs(at - lo) <= Math.abs(hi - at) ? 'min' : 'max';
}
