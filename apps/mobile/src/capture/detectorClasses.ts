import { CAPTURE_REGISTRY, captureKeyLabel } from '@keyif/scene-schema';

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
  freezer: 'appliances.freezer',
  room_divider: 'decor.room_divider',
  glass_door: null,
  kitchen_units: null,
  sink: null,
  decoration: null,
  tv_upper_module: null,
  skirting_board: null,
  security_camera: null,
  cushion: null,
  trash_can: null,
  box: null,
  vacuum_cleaner: null,
  air_cooler: null,
  robot_vacuum: null,
  smoke_detector: null,
};
const duplicates = new Set(["sofa", "armchair", "chair", "table", "bed", "wardrobe", "shelf", "cabinet", "tv_unit", "refrigerator", "oven", "dishwasher", "washing_machine", "dryer", "toilet", "bathtub", "television"]);
/** Minimum max-score for a detected cluster to become a suggestion (M9-1a §7). */
export const DETECTOR_DEFAULT_THRESHOLD = 0.7;
/** Thresholds are clamped to [0.5, 1] here and in native: below the 0.5 placement score nothing is fused. */
export const DETECTOR_THRESHOLD_RANGE = [0.5, 1] as const;
export function detectorThreshold(cls: string): number {
  const value = DETECTOR_THRESHOLDS[cls] ?? DETECTOR_DEFAULT_THRESHOLD;
  return Number.isFinite(value) ? Math.min(DETECTOR_THRESHOLD_RANGE[1], Math.max(DETECTOR_THRESHOLD_RANGE[0], value)) : DETECTOR_DEFAULT_THRESHOLD;
}
/**
 * Raised for the classes that misfired in the office field test (M8-01b-field-results §3, §5) and can still
 * qualify: troffers became ceiling_fan (up to 0.98); screens and boards became microwave; windows, whiteboards
 * and screens became mirror or painting_frame. RoomPlan duplicates and unmapped classes never qualify and are
 * not listed. Every suggestion still needs an explicit "Ekle"; the owner's raw scans set the final values.
 */
export const DETECTOR_THRESHOLDS: Readonly<Record<string, number>> = {
  ceiling_fan: 0.85,
  microwave: 0.85,
  mirror: 0.85,
  painting_frame: 0.85,
};
/** Derived from the shared taxonomy, independent of the manual mark picker. */
export function detectorClassesJSON(locale: 'tr' | 'en'): string {
  return JSON.stringify(Object.entries(DETECTOR_CLASSES).map(([cls, key]) => {
    const def = CAPTURE_REGISTRY.find((entry) => entry.key === key);
    return { cls, key, name: key ? captureKeyLabel(key, locale) : cls,
      anchors: def?.allowedAnchors ?? [], roomPlanDuplicate: duplicates.has(cls),
      threshold: detectorThreshold(cls) };
  }));
}
