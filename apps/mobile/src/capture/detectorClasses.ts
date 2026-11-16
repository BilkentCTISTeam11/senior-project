import { CAPTURE_REGISTRY, captureKeyLabel, matchCategoryForCaptureKey } from '@keyif/scene-schema';

export type DetectorMode = 'off' | 'ane' | 'gpu';
export const DETECTOR_CLASSES: Readonly<Record<string, string | null>> = {
  refrigerator: 'appliances.refrigerator',
  hob: 'appliances.hob',
  dishwasher: 'appliances.dishwasher',
  washing_machine: 'appliances.washing_machine',
  air_conditioner: 'climate.air_conditioner',
  pendant_light: 'lighting.pendant',
  surface_spotlight: 'lighting.spotlight',
  led_panel: 'lighting.ceiling',
  table_lamp: 'lighting.table_lamp',
  mirror: 'decor.mirror',
  rug: 'textiles.rug',
  tv_unit: 'storage.tv_unit',
  radiator: 'climate.radiator',
  sofa: 'seating.sofa',
  chair: 'seating.chair',
  table: 'tables',
  wardrobe: 'storage.wardrobe',
  cabinet: 'storage.cabinet',
  bathtub: 'bathroom.bathtub',
  combi_boiler: 'climate.combi_boiler',
  // M9-1g: on again with the final 65-class model (yolox-final-2026-11-all60-full-pretrained-v1), which has its own troffer_light and
  // ceiling_light classes; it was off for the 61-class model (fixes C1: troffers and a chandelier by the door were called fans). M8-20 key.
  ceiling_fan: 'climate.ceiling_fan',
  heater: 'climate.heater',
  coat_rack: 'entrance.coat_rack',
  small_appliance: 'appliances.small',
  oven: 'appliances.oven',
  range_hood: 'appliances.range_hood',
  microwave: 'appliances.microwave',
  dryer: 'appliances.dryer',
  chandelier: 'lighting.chandelier',
  spotlight: 'lighting.spotlight',
  track_light: 'lighting.track',
  floor_lamp: 'lighting.floor_lamp',
  painting_frame: 'decor.wall_art',
  curtain: 'textiles.curtain',
  potted_plant: 'decor.plant',
  television: 'electronics.television',
  water_dispenser: 'utilities.water_dispenser',
  armchair: 'seating.armchair',
  stool: 'seating.stool',
  bed: 'beds.bed',
  shelf: 'storage.shelf',
  toilet: 'bathroom.toilet',
  shower: 'bathroom.shower_enclosure',
  water_heater: 'climate.water_heater',
  fan: 'climate.fan',
  // M9-1g: on again with the final 65-class model; it was off for the 61-class model (fixes C1: every freezer in both 2026-11 home scans
  // was a cabinet or a water dispenser). M8-20 key.
  freezer: 'appliances.freezer',
  room_divider: 'decor.room_divider',
  // Step 0 (M9-1e): the former null classes. Several catalogue targets have no capture key of their own yet, so they use the closest
  // existing parent (see docs/tasks/mobile/M9-1e-class-map-step0.md). SURFACE-first keys (decor, electronics) never become live marks.
  glass_door: 'openings.glass_door',
  kitchen_units: 'kitchen.base_cabinet',
  sink: 'bathroom.basin',
  decoration: 'decor',
  tv_upper_module: 'storage.wall_unit',
  skirting_board: 'structure.skirting',
  security_camera: 'electronics',
  cushion: 'textiles.cushion',
  trash_can: 'decor',
  box: 'decor',
  vacuum_cleaner: 'appliances',
  air_cooler: 'climate',
  robot_vacuum: 'appliances',
  smoke_detector: 'electronics',
  // Era 6 (indices 61-64). Native resolves a label by NAME (model metadata `labels[index]` -> this table), so entries a model never
  // outputs are inert and never shift an index: the old 61-label model leaves these four unused, the 65-label model (M9-1g) outputs them.
  wall_sconce: 'lighting.wall_sconce',
  linear_light: 'lighting.ceiling',
  troffer_light: 'lighting.ceiling',
  ceiling_light: 'lighting.ceiling',
};
/**
 * Catalogue category (M9 match slug) per detector class: the answer to "which products does this class suggest". Six classes have no capture
 * key of their own on this base (CV2-22 step 4 adds `decor.box`, `decor.waste_bin`, `appliances.vacuum`, `appliances.robot_vacuum`,
 * `security.camera`, `security.smoke_detector`), so their closest parent key would give the wrong leaf (`dekorasyon`, `beyaz-esya`, `elektronik`).
 * These class-level slugs bridge that; they are owner-confirmed catalogue leaves, checked against the category tree by `detectorClassSlugs.test.ts`.
 * INTERIM: delete an entry when its class maps to the CV2-22 key (the key's match-only entry then gives the same slug).
 */
export const DETECTOR_CLASS_CATEGORY_OVERRIDE: Readonly<Record<string, string>> = Object.freeze({
  box: 'kutu-sepet',
  trash_can: 'kutu-sepet',
  vacuum_cleaner: 'supurge',
  robot_vacuum: 'supurge',
  security_camera: 'guvenlik-dedektor',
  smoke_detector: 'guvenlik-dedektor',
});
/**
 * The catalogue category slug of a detector class, or undefined when it has none (an unmapped class, or a key with no match entry). Uses the M9
 * match table (`matchCategoryForCaptureKey`), never the editor table: kitchen and cushion keys are match-only there by design (CV2-22 6.1).
 * A cushion is `kirlent` on every host (bed or sofa), never `yastik` (the bed sleeping-pillow leaf).
 */
export function detectorClassCategory(cls: string): string | undefined {
  if (Object.prototype.hasOwnProperty.call(DETECTOR_CLASS_CATEGORY_OVERRIDE, cls)) return DETECTOR_CLASS_CATEGORY_OVERRIDE[cls];
  const key = Object.prototype.hasOwnProperty.call(DETECTOR_CLASSES, cls) ? DETECTOR_CLASSES[cls] : null;
  return key ? matchCategoryForCaptureKey(key) : undefined;
}
const duplicates = new Set(["sofa", "armchair", "chair", "table", "bed", "wardrobe", "shelf", "cabinet", "tv_unit", "refrigerator", "oven", "dishwasher", "washing_machine", "dryer", "toilet", "bathtub", "television"]);
/**
 * Vote compatibility (M9-1d A2): the RoomPlan categories (`RoomCaptureSerializer.category`) whose box a RoomPlan-class detection may
 * label. A detection of another category on that box is conflict evidence, not a label. Every `duplicates` class is listed;
 * wardrobe, shelf, cabinet and tv_unit are the sub-types RoomPlan calls `storage`.
 */
export const ROOM_PLAN_CATEGORIES: Readonly<Record<string, readonly string[]>> = {
  sofa: ['sofa'], armchair: ['sofa', 'chair'], chair: ['chair'], table: ['table'], bed: ['bed'],
  wardrobe: ['storage'], shelf: ['storage'], cabinet: ['storage'], tv_unit: ['storage'],
  refrigerator: ['refrigerator'], oven: ['oven'], dishwasher: ['dishwasher'], washing_machine: ['washerdryer'], dryer: ['washerdryer'],
  toilet: ['toilet'], bathtub: ['bathtub'], television: ['television'],
};
/**
 * Keys that a detector class may label but that never become a suggestion (native `detectorLabelOnlyKeys`, reason `labelOnly`).
 * A skirting board is an editor property, not a 60 cm wall box (CV2-00 5b-4); an opening comes from RoomPlan and a detected
 * `openings.glass_door` is dropped when the scan is saved anyway. Keep in sync with RoomDetectorMath.swift and tools/m9-replay.
 */
export const DETECTOR_LABEL_ONLY_KEYS: readonly string[] = ['structure.skirting', 'openings.glass_door'];
/**
 * M9-1f B2: SURFACE-first classes that never fuse to a wall, floor or ceiling hit. They get a count per class in the review ("Masa/raf
 * üstü"), never a mark. Value: the most items one scan lists for the class. Mirrored in RoomSurfaceLane.swift
 * (`detectorSurfaceLaneClasses`) and tools/m9-replay (`SURFACE_LANE_CLASSES`); parity tests read all three. Owner Q4 b: trash_can, box and the
 * security classes are listed until CV2-22 remaps their keys (then they get a non-SURFACE key and leave the lane).
 */
export const DETECTOR_SURFACE_LANE_CLASSES: Readonly<Record<string, number>> = {
  decoration: 6, cushion: 6, table_lamp: 4, small_appliance: 3, microwave: 1, hob: 1,
  trash_can: 2, box: 3, security_camera: 2, smoke_detector: 2,
};
/** Per scan: at most this many class rows (owner Q3). */
export const DETECTOR_SURFACE_ROW_LIMIT = 12;
/** Count-only entries of these classes show the row but no number (too noisy). */
export const DETECTOR_SURFACE_NO_COUNT_CLASSES: readonly string[] = ['decoration', 'box'];
/** Appended after the 61 classes of the old model (indices 61-64); output by the 65-class model (M9-1g), unused by the 61-class one. */
export const DETECTOR_ERA6_CLASSES: readonly string[] = ['wall_sconce', 'linear_light', 'troffer_light', 'ceiling_light'];
/** Minimum max-score for a detected cluster to become a suggestion (M9-1a §7). */
export const DETECTOR_DEFAULT_THRESHOLD = 0.7;
/** Thresholds are clamped to [0.5, 1] here and in native: below the 0.5 placement score nothing is fused. */
export const DETECTOR_THRESHOLD_RANGE = [0.5, 1] as const;
export function detectorThreshold(cls: string): number {
  const value = DETECTOR_THRESHOLDS[cls] ?? DETECTOR_DEFAULT_THRESHOLD;
  return Number.isFinite(value) ? Math.min(DETECTOR_THRESHOLD_RANGE[1], Math.max(DETECTOR_THRESHOLD_RANGE[0], value)) : DETECTOR_DEFAULT_THRESHOLD;
}
/**
 * Raised for the classes that misfired in the office field test (M8-01b-field-results §3, §5) and can still qualify: screens and
 * boards became microwave; windows, whiteboards and screens became mirror or painting_frame; troffers became ceiling_fan and cabinets
 * became freezer (the last two are mapped again by the 65-class model, M9-1g, and stay at 0.85 until the first scans with it).
 * RoomPlan duplicates and unmapped classes never qualify and are not listed. Every suggestion still needs an explicit "Ekle"; the
 * owner's raw scans set the final values.
 */
export const DETECTOR_THRESHOLDS: Readonly<Record<string, number>> = {
  microwave: 0.85,
  mirror: 0.85,
  painting_frame: 0.85,
  ceiling_fan: 0.85,
  freezer: 0.85,
};
/**
 * Classes that see the room through glass: a hit inside a live door or window is a reflection (A1), not an object.
 * The transom reflects the dining chandelier, so it is listed too.
 */
export const GLASS_PRONE_CLASSES: readonly string[] = ['mirror', 'painting_frame', 'air_conditioner', 'chandelier'];
/** One capture key (not one class) gives at most this many suggestions per scan; native clamps overrides to [1, 40]. */
export const DETECTOR_KEY_LIMIT_DEFAULT = 6;
/**
 * Realistic counts per room: one real mirror produced 15 marks (2026-11-07); the 2026-11-08 home has 16 plants and
 * lost 6 of them to the default cap, and more curtain panels than 6 (fixes C1).
 */
export const DETECTOR_KEY_LIMITS: Readonly<Record<string, number>> = {
  'lighting.spotlight': 20, 'decor.plant': 16, 'textiles.curtain': 10, 'decor.mirror': 3, 'appliances.range_hood': 2,
  'utilities.water_dispenser': 2, 'climate.air_conditioner': 4,
  // M9-1e: keys that now take several classes (vacuums; sinks on a wall; kitchen runs) are capped low until the keys get finer.
  'appliances': 2, 'kitchen.base_cabinet': 3, 'bathroom.basin': 2,
  // M9-1g: the two keys the 65-class model turns on again.
  'climate.ceiling_fan': 3, 'appliances.freezer': 2,
};
/** Overrides only; native applies the default of 6 to every other key. */
export function detectorKeyLimitsJSON(): string {
  return JSON.stringify(DETECTOR_KEY_LIMITS);
}
/** Derived from the shared taxonomy, independent of the manual mark picker. */
export function detectorClassesJSON(locale: 'tr' | 'en'): string {
  return JSON.stringify(Object.entries(DETECTOR_CLASSES).map(([cls, key]) => {
    const def = CAPTURE_REGISTRY.find((entry) => entry.key === key);
    return { cls, key, name: key ? captureKeyLabel(key, locale) : cls,
      anchors: def?.allowedAnchors ?? [], roomPlanDuplicate: duplicates.has(cls),
      ...(duplicates.has(cls) && ROOM_PLAN_CATEGORIES[cls] ? { roomPlanCategories: ROOM_PLAN_CATEGORIES[cls] } : {}),
      threshold: detectorThreshold(cls), ...(GLASS_PRONE_CLASSES.includes(cls) ? { glassProne: true } : {}) };
  }));
}
