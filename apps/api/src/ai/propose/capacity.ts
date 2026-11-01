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
 * PROVISIONAL, NOT FROZEN (E10e-a, 2026-11-01): the band rule hit its single-parameter fallback (the monotone fit changes two
 * bands), and no `a` of the scan 1.5-6.0 m² meets the emulated proxy gate (`e9e-hs` 29 → 28 at best, −3.4%; gate −30%). The value
 * is the largest scanned `a` whose guard acts in ≤ 10% of core cells (2.0: 30 of 398, 7.5%). The orchestrator and the owner decide
 * before E10e-b wires it; see `AI-07-E10e-a-validation.md`. The pipeline does not use it (R4).
 */
export const CAPACITY_RULE: CapacityRule = Object.freeze({ kind: 'perItem', a: 2.0 }) as CapacityRule;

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
