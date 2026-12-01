import {
  DESIGN_STANDARDS as DS, DINING_CHAIR, DINING_TABLE, footprintCorners, footprintOf, itemDims, kitchenRunsFromScene, polygonDistance,
} from '@keyif/scene-engine';
import type { PlacedItem, Vec2 } from '@keyif/scene-schema';
import {
  ALREADY_GOOD_MARGIN, MAX_SEATING_ATTEMPTS, VIRTUAL_SEATS, planSeatingGroup, virtualSeatingItems, withVirtual,
  type GroupRecord, type SeatingPlan, type SeatingPlanArgs, type SeatingRecord,
} from './seating-group';

type Group = 'dining' | 'seating';
type Candidate = { rank: number; items: PlacedItem[] };

const DINING_FACE_GAP_M: number = DS.zones.kitchenRun.diningFaceGapM;
const LIVING_FACE_GAP_M: number = DS.zones.kitchenRun.livingFaceGapM;
// Centre a typical table just beyond the kitchen-side chair clearance.
const DINING_CENTRE_FROM_FACE_M: number = DS.zones.kitchenRun.diningCentreFromFaceM;
const COMPACT_COFFEE_GAP_M: number = DS.coffeeTable.compactTargetM;

/**
 * AI-31 Task A (FULL_ROOM, `AI_DESIGN_RULES=active` only): zoning of a mixed living + dining + kitchen room. Applies only with exactly one
 * dining table (plus >= 2 chairs), floor living seating and kitchen cabinets standing as fixed items; anything else returns `undefined`
 * and the caller keeps the one-group path. Both generators plan their own group with a kitchen WORK ZONE constraint (`candidateAllowed`:
 * living items >= 1.0 m, dining items >= 0.9 m from the cabinet run), the dining centring is moved in front of the run (`zoneCentres`)
 * and the living group uses a compact 0.425 m seat-to-coffee gap. Both orders (dining first, living first) are planned, every pair is
 * re-scored in the shared layout and the pairs are returned cheapest first; the pipeline commits the first one whose rest-solve loses
 * nothing and passes validation.
 */
export function mixedKitchenPlans(args: SeatingPlanArgs) {
  const categoryOf = (item: { productId: string }) => args.products.get(item.productId)?.categorySlug;
  const isDining = (item: { productId: string }) => categoryOf(item) === DINING_TABLE || categoryOf(item) === DINING_CHAIR;
  const instances = args.requests.map((r) => ({ ...r, requestId: r.itemId, primaryAnchor: r.anchor }));
  const diningInstances = instances.filter(isDining);
  if (diningInstances.filter((i) => categoryOf(i) === DINING_TABLE).length !== 1
    || !instances.some((i) => i.primaryAnchor === 'FLOOR' && VIRTUAL_SEATS.has(categoryOf(i) ?? ''))) return;
  const rooms = ['LIVING', 'DINING', 'KITCHEN'];
  if (args.context?.roomType && !rooms.includes(args.context.roomType)) return;
  const virtual = {
    dining: virtualSeatingItems(args.room, args.products, diningInstances),
    seating: virtualSeatingItems(args.room, args.products, instances.filter((i) => !isDining(i))),
  };
  if (virtual.dining.length < 3 || !virtual.seating.length) return;
  const runs = kitchenRunsFromScene({ room: args.room, scene: args.working, products: args.products });
  if (!runs.length) return;

  // Use the actual cabinet span, including its ends, so a TV unit beside the run cannot steal its work aisle.
  const zones = runs.map(({ wall, minAlong, maxAlong, front }) => {
    const at = (along: number, inset: number): Vec2 => [
      wall.start[0] + wall.dir[0] * along + wall.inwardNormal[0] * inset,
      wall.start[1] + wall.dir[1] * along + wall.inwardNormal[1] * inset,
    ];
    return {
      cabinet: [at(minAlong, 0), at(maxAlong, 0), at(maxAlong, front), at(minAlong, front)],
      diningCentre: at((minAlong + maxAlong) / 2, front + DINING_CENTRE_FROM_FACE_M),
    };
  });
  const diningIds = new Set(virtual.dining.map((i) => i.id));
  const allowed = (items: readonly PlacedItem[]) => items.every((item) => {
    if (item.anchor === 'CEILING') return true;
    const dims = itemDims(item, args.products);
    if (!dims) return false;
    const shape = footprintCorners(footprintOf(item, dims, args.room.floorPolygon));
    const gap = diningIds.has(item.id) ? DINING_FACE_GAP_M : LIVING_FACE_GAP_M;
    return zones.every(({ cabinet }) => polygonDistance(shape, cabinet) >= gap - 1e-6);
  });
  const kitchenZoning = { candidateAllowed: allowed, zoneCentres: zones.map((z) => z.diningCentre), compactCoffeeGapM: COMPACT_COFFEE_GAP_M };

  const plan = (group: Group, placed: PlacedItem[] = []) => {
    const members = virtual[group];
    const ids = new Set(members.map((i) => i.id));
    return planSeatingGroup({
      ...args, mixed: true,
      working: withVirtual(args.working, [...members, ...placed]),
      requests: args.requests.filter((r) => ids.has(r.itemId)),
      kitchenZoning,
    });
  };
  const candidates = (generated: SeatingPlan): Candidate[] => generated.committed
    ? [{ rank: 1, items: generated.committed }, ...(generated.alternatives ?? [])].slice(0, MAX_SEATING_ATTEMPTS) : [];
  const groupRecord = (generated: SeatingPlan, candidate: Candidate, gate?: GroupRecord['gate']): GroupRecord => ({
    outcome: 'GENERATED', rank: candidate.rank, reasons: generated.record.reasons,
    candidates: generated.record.candidates, ...(gate ? { gate } : {}),
  });

  const pairs = (['dining', 'seating'] as const).flatMap((firstGroup) => {
    const secondGroup: Group = firstGroup === 'dining' ? 'seating' : 'dining';
    const firstPlan = plan(firstGroup);
    return candidates(firstPlan).flatMap((first) => {
      const secondPlan = plan(secondGroup, first.items);
      return candidates(secondPlan).flatMap((second) => {
        // The second group was scored with the first as an obstacle. Re-score the first in the shared layout.
        const items = [...first.items, ...second.items];
        const verdict = firstPlan.gate?.([{ label: 'paired', items, extra: second.items }]);
        const evaluation = verdict?.evaluations[0];
        const secondScore = secondPlan.record.candidates?.[second.rank - 1]?.score;
        if (!verdict || !evaluation?.valid || secondScore === undefined) return [];
        const gate = { ...verdict, margin: ALREADY_GOOD_MARGIN, bestScore: firstPlan.record.candidates?.[0]?.score ?? 0 };
        return [{
          firstGroup, items, score: evaluation.score + secondScore,
          rank: Math.max(first.rank, second.rank),
          intent: firstGroup === 'seating' ? firstPlan.record.intent : secondPlan.record.intent,
          groups: { [firstGroup]: groupRecord(firstPlan, first, gate), [secondGroup]: groupRecord(secondPlan, second) },
        }];
      });
    });
  });
  const orderScores: NonNullable<SeatingRecord['mixedOrderScores']> = {};
  const seen = new Set<string>();
  const ranked = pairs.sort((a, b) => a.score - b.score).filter((pair) => {
    orderScores[pair.firstGroup] ??= pair.score;
    const key = JSON.stringify(pair.items.map((i) => [i.id, i.position, i.rotationY, i.wallIndex, i.parentItemId]).sort());
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { pairs: ranked, allowed, orderScores };
}
