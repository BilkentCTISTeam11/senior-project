import {
  DESIGN_STANDARDS as DS, DINING_CHAIR, DINING_TABLE, REGISTRY, createRuleCaches, evaluateRules, footprintCorners, footprintInsidePolygon, footprintOf,
  itemDims, polygonDistance, POPULATIONS, ruleModes, type LayoutInput,
} from '@keyif/scene-engine';
import type { PlacedItem, Vec2 } from '@keyif/scene-schema';

/** AI-33 B2: the role registry's livingSeat4 population (parity in scene-engine graph/roles.parity.test.ts). */
export const isLivingSeat = (category: string) => POPULATIONS.livingSeat4.includes(category);
// B2 kept (not a registry population): the extra living members are a mixed list (poufs, TV, unit, rug, coffee, side), no single role predicate.
export const isLivingMember = (category: string) => isLivingSeat(category)
  || ['puf', 'armut-koltuk', 'tv-unitesi', 'televizyon', 'hali', 'sehpa', 'yan-sehpa'].includes(category);

const diningRules = REGISTRY.filter((rule) => ['dining.tableClearance', 'dining.servingPath'].includes(rule.id));

export function activeDiningCost(input: LayoutInput): number | undefined {
  const scored = evaluateRules({ input, items: input.scene.items, caches: createRuleCaches() }, ruleModes(), diningRules);
  const active = scored.filter((rule) => rule.mode === 'active');
  if (active.some((rule) => rule.status === 'error')) return undefined;
  return active.reduce((cost, result) => cost + result.cost * (diningRules.find((rule) => rule.id === result.id)?.weight ?? 0), 0);
}

const minGroupGapM: number = DS.zones.placeMinGapM;
const maxRugShiftM = 0.15;

export function mixedPlaceGeometry(input: LayoutInput) {
  const polygon = input.room.floorPolygon;
  const categoryOf = (item: PlacedItem) => input.products.get(item.productId)?.categorySlug;
  const items = input.scene.items.filter((item) => input.products.has(item.productId));
  const floor = items.filter((item) => item.anchor === 'FLOOR' && !item.parentItemId);
  const tables = items.filter((item) => categoryOf(item) === DINING_TABLE);
  const chairs = floor.filter((item) => categoryOf(item) === DINING_CHAIR);
  const seats = floor.filter((item) => isLivingSeat(categoryOf(item) ?? ''));
  const shape = (item: PlacedItem) => footprintCorners(footprintOf(item, itemDims(item, input.products)!, polygon));
  const gap = (a: PlacedItem, b: PlacedItem) => polygonDistance(shape(a), shape(b));
  const livingRugs = floor.filter((item) => categoryOf(item) === 'hali' && seats.some((seat) => gap(item, seat) === 0));
  const hasClearance = (table: PlacedItem) => [...seats, ...livingRugs].every((item) => gap(table, item) >= minGroupGapM);

  return { tables, chairs, seats, livingRugs, gap, shape, hasClearance };
}

/** The dining generator ignores rugs. Allow a short translation of a new rug that stays under its seating. */
export function clearLivingRugs(input: LayoutInput, table: PlacedItem, placedIds: ReadonlySet<string>): PlacedItem[] | null {
  const { seats, livingRugs, gap, shape } = mixedPlaceGeometry(input);
  if (seats.some((seat) => gap(table, seat) < minGroupGapM)) return null;
  const tableShape = shape(table);
  const theta = table.rotationY;
  const x = Math.cos(theta), z = Math.sin(theta);
  const axes: Vec2[] = [[x, -z], [-x, z], [z, x], [-z, -x]];
  const adjustments: PlacedItem[] = [];
  for (const rug of livingRugs) {
    if (gap(table, rug) >= minGroupGapM) continue;
    if (!placedIds.has(rug.id) || rug.config || rug.runId || rug.compositionId || rug.host
      || input.scene.items.some((item) => item.parentItemId === rug.id)) return null;
    const covered = seats.filter((seat) => gap(rug, seat) === 0);
    const rugShape = shape(rug);
    const choices = axes.map(([dx, dz]) => {
      const projection = ([px, pz]: Vec2) => px * dx + pz * dz;
      const shift = Math.max(...tableShape.map(projection)) - Math.min(...rugShape.map(projection)) + minGroupGapM + 1e-6;
      return { shift, item: { ...rug, position: { ...rug.position, x: rug.position.x + dx * shift, z: rug.position.z + dz * shift } } };
    }).sort((a, b) => a.shift - b.shift);
    const choice = choices.find(({ shift, item }) => shift <= maxRugShiftM
      && footprintInsidePolygon(shape(item), input.room.floorPolygon) && covered.every((seat) => gap(item, seat) === 0));
    if (!choice) return null;
    adjustments.push(choice.item);
  }
  return adjustments;
}
