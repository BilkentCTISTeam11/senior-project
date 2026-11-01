import { floorArea, layoutDensityEstimate, type ProductDims } from '@keyif/scene-engine';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';

/**
 * AI-07 E10e-a (spec 4.6.1, re-review R1/R3/R5, Q13-Q16): the room's floor capacity and the guard's unit.
 *
 * `FLOOR_OBJECT_CATEGORIES` are the object categories that stand on the floor and take floor area. Owner decision 5
 * (2026-11-01): no requested item is removed, so no guard ships; the eval-only G1 simulation (`test/live/eval/capacity-sim.ts`)
 * counts these instances. Rugs, light fixtures (`lambader`), and wall, ceiling, surface,
 * opening and material categories are not in it. Every leaf of `CATEGORY_TREE` is a visible decision: a leaf is either here or in
 * `NOT_FLOOR_OBJECT_CATEGORIES` (`capacity.spec.ts` iterates the tree and the eval fixture catalogue). The reference is the
 * category role table's default mount (`packages/catalog-manifest/data/category-roles.json`), with two deliberate exceptions
 * that do not follow that table in this branch (E10e-a review finding 1):
 * - `yatak-basligi` is IN although its default mount there is wall: the eval fixture's headboards are FLOOR-anchored and stand
 *   on the floor beside the bed (it can count a bed's floor twice; accepted, the count is a guide);
 * - `televizyon` is OUT although its default mount there is floor: a TV stands on a counted `tv-unitesi` or hangs on the wall.
 */
export const FLOOR_OBJECT_CATEGORIES: ReadonlySet<string> = new Set([
  // Seating
  'kanepe', 'koltuk', 'berjer', 'puf', 'moduler-kanepe', 'armut-koltuk', 'set',
  // Tables
  'yemek-masasi', 'sehpa', 'yan-sehpa', 'calisma-masasi', 'toplanti-masasi', 'bar-arabasi',
  // Chairs
  'sandalye', 'calisma-koltugu', 'misafir-sandalyesi', 'tabure',
  // Bedroom
  'yatak', 'komodin', 'gardirop', 'sifonyer', 'makyaj-masasi', 'yatak-basligi',
  // Storage
  'kitaplik', 'tv-unitesi', 'vitrin', 'ayakkabilik-portmanto', 'konsol-dresuar', 'dolap',
  // Decor that stands on the floor
  'bitki', 'kutu-sepet',
  // Appliances that stand on the floor
  'buzdolabi', 'firin', 'bulasik-makinesi', 'camasir-makinesi', 'kurutma-makinesi', 'su-sebili', 'supurge', 'vantilator',
  'ses-sistemi',
  // Bathroom, kitchen, office, garden, kids
  'lavabo-dolabi', 'klozet', 'dusakabin', 'kuvet', 'mutfak-dolabi', 'bolme-paneli', 'bahce-mobilyasi', 'semsiye-tente',
  'cocuk-karyolasi', 'ranza', 'besik', 'cocuk-mobilyasi',
]);

/** Every other leaf, with the reason it is not counted. */
export const NOT_FLOOR_OBJECT_CATEGORIES: Readonly<Record<string, string>> = Object.freeze({
  hali: 'rug',
  lambader: 'light fixture (floor lamp)',
  'avize-sarkit': 'ceiling light', plafonyer: 'ceiling light', spot: 'ceiling light', 'ray-spot': 'ceiling light',
  'panel-armatur': 'ceiling light', 'led-serit': 'light strip', 'masa-lambasi': 'surface lamp', 'duvar-aplik': 'wall light',
  perde: 'opening textile', stor: 'opening textile', kapi: 'opening', pencere: 'opening', kornis: 'rail (solver scene data)',
  ayna: 'wall', tablo: 'wall', 'duvar-saati': 'wall', 'duvar-rafi': 'wall', 'aynali-dolap': 'wall', havlupan: 'wall',
  'yazi-tahtasi': 'wall', klima: 'wall', petek: 'wall', kombi: 'wall', termosifon: 'wall', davlumbaz: 'wall',
  'vazo-obje': 'surface', ocak: 'surface', mikrodalga: 'surface', 'kucuk-ev-aleti': 'surface', monitor: 'surface',
  'bilgisayar-yazici': 'surface', batarya: 'surface', lavabo: 'surface', evye: 'surface',
  tezgah: 'worktop on base cabinets (takes no floor of its own)',
  televizyon: 'stands on a counted tv-unitesi or hangs on the wall',
  'guvenlik-dedektor': 'ceiling', 'tavan-vantilatoru': 'ceiling',
  boya: 'material', parke: 'material', fayans: 'material', 'duvar-kagidi': 'material',
});

export const isFloorObjectCategory = (category: string): boolean => FLOOR_OBJECT_CATEGORIES.has(category);

/** Display bands of usable floor (spec 4.6.5.1, edges fixed in advance): `[min, max)` m². */
export const CAPACITY_BAND_EDGES: readonly number[] = [0, 8, 12, 18, 26];
export type CapacityBand = '0-8' | '8-12' | '12-18' | '18-26' | '26+';
export const CAPACITY_BANDS: readonly CapacityBand[] = ['0-8', '8-12', '12-18', '18-26', '26+'];

export function bandOf(usableFloorM2: number): CapacityBand {
  let k = 0;
  for (let i = 0; i < CAPACITY_BAND_EDGES.length; i++) if (usableFloorM2 >= CAPACITY_BAND_EDGES[i]!) k = i;
  return CAPACITY_BANDS[k]!;
}

/**
 * The frozen capacity rule (spec 4.6.5.1): either one total floor-object count per band, or the single-parameter fallback
 * `N = floor(usableFloorM2 / a)` (bands only for display). Calibrated at $0 by `capacity-calibrate.ts`; the run, the rule chosen
 * and its numbers are recorded in `AI-07-E10-replay.md` ("E10e-a capacity calibration") and `AI-07-E10e-a-validation.md`.
 */
export type CapacityRule =
  | { kind: 'bands'; floorItems: Readonly<Record<CapacityBand, number>> }
  | { kind: 'perItem'; a: number };

/**
 * FROZEN (AI-07 E10e-c, spec 4.6.4.1, R2-5; 2026-11-01): one number for three uses, the brief guide (E10e-b), the
 * `ROOM_OVER_CAPACITY` warning (E10e-b) and the tight-room trigger of compact-first A3 (E10e-c). Re-fitted at $0 by
 * `capacity-calibrate.ts --warning`: over the scan a = 1.5-6.0, the warning "requested floor instances > floor(usable / a)" has its
 * best balanced accuracy against the judge's CRAMPED tags on the 196 E8 renders at a = 2.5 (0.715; precision 0.362, recall 0.656)
 * while firing in 9.3% of core inputs (cap 15%). Recorded in `AI-07-E10-replay.md` and `AI-07-E10e-c-validation.md`. The E10e-a
 * guard evidence used the provisional 2.0 (`AI-07-E10e-a-validation.md`).
 */
export const CAPACITY_RULE: CapacityRule = Object.freeze({ kind: 'perItem', a: 2.5 }) as CapacityRule;

/**
 * AI-07 E10e-c (spec 4.6.3.1, 4.6.4.1): below this usable floor a room is tight whatever it plans. The lowest band edge (12 m²),
 * because the tight rule at a = 2.5 fires in 37.9% of core inputs, under the 40% cap (8 m² would apply above it).
 */
export const TIGHT_FLOOR_M2 = 12;

/**
 * AI-07 E10e-c (spec 4.6.3.1): a tight room plans more floor-object instances in total than its capacity, or has less usable
 * floor than `TIGHT_FLOOR_M2`. `plannedFloorItems` counts every planned floor-object instance (named, must-have, optional and
 * pinned).
 */
export const isTightRoom = (plannedFloorItems: number, capacity: Pick<RoomCapacity, 'floorItems' | 'usableFloorM2'>): boolean =>
  plannedFloorItems > capacity.floorItems || capacity.usableFloorM2 < TIGHT_FLOOR_M2;

export const floorItemsFor = (usableFloorM2: number, rule: CapacityRule = CAPACITY_RULE): number =>
  rule.kind === 'bands' ? rule.floorItems[bandOf(usableFloorM2)] : Math.max(0, Math.floor(usableFloorM2 / rule.a + 1e-9));

export interface RoomCapacity {
  band: CapacityBand;
  /** Free floor (`floorArea`: polygon minus structures) minus existing non-rug floor items and captured floor obstacles, 0.5 m² steps. */
  usableFloorM2: number;
  /** N: the most floor-object instances in total (named, must-have and pinned ones included) the room should hold. */
  floorItems: number;
}

/**
 * The capacity of a room with its existing furniture (spec 4.6.1.2). It depends on the room and the scene only, never on the brief
 * (the guide sent to A1 is room-only, R1). `usableFloorM2` subtracts the fixed part of `layoutDensityEstimate` (the union of the
 * scene's non-rug FLOOR footprints and captured floor obstacles on its raster); door swing and the walkway strip are absorbed by
 * the calibration (Q16). Pure and deterministic.
 */
export function roomCapacity(
  room: RoomDocument, existing: SceneDocument, dims: ReadonlyMap<string, ProductDims>, rule: CapacityRule = CAPACITY_RULE,
): RoomCapacity {
  const fixed = layoutDensityEstimate(room, existing, dims, []).fixedM2;
  const usableFloorM2 = Math.max(0, Math.round((floorArea(room) - fixed) * 2) / 2);
  return { band: bandOf(usableFloorM2), usableFloorM2, floorItems: floorItemsFor(usableFloorM2, rule) };
}

/**
 * AI-07 E10e-b (spec 4.6.2.4): requested floor-object instances of a plan: slots that are named or must-have (named ⇒ mustHave,
 * so must-have covers both), OBJECT slots that are no opening, plus one per pinned floor product.
 */
export function requestedFloorItems(
  slots: readonly { category: string; kind: 'OBJECT' | 'SURFACE'; openingId?: string; count: number; mustHave: boolean; named?: boolean }[],
  pinnedCategories: readonly string[],
): number {
  return slots.filter((s) => s.kind === 'OBJECT' && s.openingId === undefined && (s.mustHave || s.named === true) && isFloorObjectCategory(s.category))
    .reduce((n, s) => n + s.count, 0) + pinnedCategories.filter(isFloorObjectCategory).length;
}

/** AI-07 E10e-b: the proposal warning code when the requested floor items exceed the room's capacity (FULL_ROOM only). */
export const ROOM_OVER_CAPACITY = 'ROOM_OVER_CAPACITY';
