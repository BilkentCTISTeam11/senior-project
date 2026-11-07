import type { PlacedItem } from '@keyif/scene-schema';
import { placedItemRotationY } from '../geometry';
import { groupCohesion } from './cohesion';
import { detectGroups } from './groups';
import { layoutQuality } from './quality';
import { LayoutRelationsSchema, type LayoutRelation } from './relations';
import { solveLayout as solveOnce } from './solve';
import type { LayoutInput, LayoutResult } from './types';

/**
 * AI-20: a coffee table the model centred on the sofa (`centeredOn` the sofa item) is a positional field, so the group default
 * (in front of the sofa at the coffee gap) never applies and the table landed against the sofa's front or even behind it (live
 * eval: 2 of 4 seating groups 0.75-0.82 m behind, gap 0.01-0.02 m). Reading it as "in front of the sofa" in every solve narrowed the
 * c16 walkway to 0.7 m and added an orientation error (e9b, e9d), so it is a second solve instead: the input with that field dropped
 * is solved too and kept only when it puts a coffee table right that the plain solve did not and costs nothing the quality metrics
 * measure. Without such a table, or when the variant is not kept, the result is the plain solve, byte for byte.
 */

/** The walkway a kept variant must still give (the e9d bar), unless the plain solve already gave less. */
export const COFFEE_FRONT_WALKWAY_M = 0.8;

const POSITIONAL = ['against', 'beside', 'under', 'onWindow', 'above', 'onSurface'] as const;

function seatingGroups(input: LayoutInput, relations: readonly LayoutRelation[]) {
  const requestIds = new Set(input.requests.map((r) => r.itemId));
  const entities = [
    ...input.requests.map((r) => ({ id: r.itemId, productId: r.productId, anchor: r.anchor })),
    ...input.scene.items
      .filter((i) => !requestIds.has(i.id))
      .map((i) => ({ id: i.id, productId: i.productId, anchor: i.anchor })),
  ];
  return detectGroups(entities, input.products, relations).filter((g) => g.type === 'seating');
}

/** The input without the `centeredOn` sofa of each coffee table the model gave only that; undefined when there is none. */
export function coffeeFrontVariant(
  input: LayoutInput,
): { input: LayoutInput; coffees: Set<string> } | undefined {
  const parsed = LayoutRelationsSchema.safeParse(input.relations);
  if (!parsed.success) return undefined;
  const coffees = new Set<string>();
  for (const group of seatingGroups(input, parsed.data.items)) {
    const id = group.members.find((m) => m.role === 'coffee')?.id;
    const relation = parsed.data.items.find((r) => r.item === id);
    if (
      id !== undefined &&
      relation?.centeredOn?.type === 'item' &&
      relation.centeredOn.itemId === group.anchor &&
      POSITIONAL.every((key) => relation[key] === undefined)
    )
      coffees.add(id);
  }
  if (!coffees.size) return undefined;
  const items = parsed.data.items.map((r) => {
    if (!coffees.has(r.item)) return r;
    const { centeredOn: _dropped, ...rest } = r;
    return rest;
  });
  return { input: { ...input, relations: { ...parsed.data, items } }, coffees };
}

interface CoffeeVerdict {
  /** On the side of the sofa it faces. */
  inFront: boolean;
  /** Inside the coffee-gap band (`groupCohesion`'s predicate). */
  gapOk: boolean;
}
const right = (v: CoffeeVerdict | undefined) => v?.inFront === true && v.gapOk;

/** Per coffee table of a seating group. */
function coffeeVerdicts(input: LayoutInput, result: LayoutResult): Map<string, CoffeeVerdict> {
  const parsed = LayoutRelationsSchema.safeParse(input.relations);
  const relations = parsed.success ? parsed.data.items : [];
  const gapOk = new Map<string, boolean>();
  groupCohesion(input, result.scene, relations, (t) => {
    if (t.predicate === 'coffeeGap' && t.member !== undefined) gapOk.set(t.member, t.ok);
  });
  const byId = new Map<string, PlacedItem>(result.scene.items.map((i) => [i.id, i]));
  const out = new Map<string, CoffeeVerdict>();
  for (const group of seatingGroups({ ...input, scene: result.scene }, relations)) {
    const id = group.members.find((m) => m.role === 'coffee')?.id;
    const sofa = byId.get(group.anchor);
    const coffee = id === undefined ? undefined : byId.get(id);
    if (!id || !sofa || !coffee) continue;
    const angle = placedItemRotationY(sofa, input.room.floorPolygon);
    const inFront =
      (coffee.position.x - sofa.position.x) * Math.sin(angle) +
        (coffee.position.z - sofa.position.z) * Math.cos(angle) >
      0;
    out.set(id, { inFront, gapOk: gapOk.get(id) === true });
  }
  return out;
}

/** Whether the variant solve replaces the plain one: nothing lost, no metric worse, and at least one coffee table put right. */
export function keepCoffeeFront(
  input: LayoutInput,
  coffees: ReadonlySet<string>,
  plain: LayoutResult,
  variant: LayoutResult,
): boolean {
  if (
    variant.placed.length < plain.placed.length ||
    variant.unplaced.length > plain.unplaced.length
  )
    return false;
  const before = layoutQuality(input, plain);
  const after = layoutQuality(input, variant);
  if (after.walkwayWidthM < Math.min(before.walkwayWidthM, COFFEE_FRONT_WALKWAY_M) - 1e-9)
    return false;
  const was = coffeeVerdicts(input, plain);
  const now = coffeeVerdicts(input, variant);
  // A table behind its sofa cannot be used, which outranks one use-zone intrusion (a preference); nothing else is traded.
  const behind = [...coffees].some((id) => was.get(id)?.inFront === false);
  if (
    after.orientationErrors > before.orientationErrors ||
    after.useZoneIntrusions > before.useZoneIntrusions + (behind ? 1 : 0) ||
    after.floating > before.floating ||
    after.windowFrontItems > before.windowFrontItems
  )
    return false;
  let better = 0;
  for (const id of coffees) {
    if (right(was.get(id)) && !right(now.get(id))) return false;
    if (right(now.get(id)) && !right(was.get(id))) better++;
  }
  return better > 0;
}

/** `solveLayout`, plus the coffee-in-front variant (see the header). */
export function solveLayout(input: LayoutInput): LayoutResult {
  const plain = solveOnce(input);
  const variant = coffeeFrontVariant(input);
  if (!variant) return plain;
  const front = solveOnce(variant.input);
  return keepCoffeeFront(input, variant.coffees, plain, front) ? front : plain;
}
