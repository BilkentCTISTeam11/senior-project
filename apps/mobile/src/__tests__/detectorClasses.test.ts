import { createHash } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { CAPTURE_REGISTRY, captureKeyLabel } from '@keyif/scene-schema';
import { DETECTOR_CLASSES, DETECTOR_ERA6_CLASSES, DETECTOR_KEY_LIMITS, DETECTOR_LABEL_ONLY_KEYS, DETECTOR_SURFACE_LANE_CLASSES, GLASS_PRONE_CLASSES, ROOM_PLAN_CATEGORIES, detectorClassesJSON, detectorThreshold, detectorKeyLimitsJSON } from '../capture/detectorClasses';
import { pickableCaptureKey } from '../capture/markDefaults';
import { normalizeCapture } from '../capture/normalizeCapture';
import { sampleScanV2 } from '../capture/sample';

const labels = 'refrigerator oven hob range_hood dishwasher microwave washing_machine dryer air_conditioner chandelier pendant_light spotlight surface_spotlight track_light led_panel floor_lamp table_lamp painting_frame mirror curtain rug potted_plant tv_unit television radiator water_dispenser sofa armchair chair stool table bed wardrobe shelf cabinet toilet bathtub shower combi_boiler water_heater ceiling_fan fan heater freezer coat_rack room_divider small_appliance glass_door kitchen_units sink decoration tv_upper_module skirting_board security_camera cushion trash_can box vacuum_cleaner air_cooler robot_vacuum smoke_detector'.split(' ');
it('covers each of the 61 target labels exactly once, then the 4 era-6 classes at indices 61-64, with valid pickable registry keys', () => {
  const names = Object.keys(DETECTOR_CLASSES);
  expect(names).toHaveLength(65);
  expect(names.slice(0, 61).sort()).toEqual([...labels].sort());
  expect(names.slice(61)).toEqual(['wall_sconce', 'linear_light', 'troffer_light', 'ceiling_light']);
  expect(names.slice(61)).toEqual([...DETECTOR_ERA6_CLASSES]);
  expect(new Set(labels).size).toBe(61);
  for (const key of Object.values(DETECTOR_CLASSES).filter((value): value is string => value !== null)) {
    expect(CAPTURE_REGISTRY.some((entry) => entry.key === key)).toBe(true);
    expect(pickableCaptureKey(key)).toBe(true);
  }
});
it.each(['tr', 'en'] as const)('derives %s names and default-first anchors from the taxonomy', (locale) => {
  const rows = JSON.parse(detectorClassesJSON(locale));
  expect(rows).toHaveLength(65);
  for (const row of rows) {
    expect(row.name).toBe(row.key ? captureKeyLabel(row.key, locale) : row.cls);
    if (row.key) expect(row.anchors).toEqual(CAPTURE_REGISTRY.find((entry) => entry.key === row.key)!.allowedAnchors);
  }
  expect(rows.find((row: { cls: string }) => row.cls === 'sofa').roomPlanDuplicate).toBe(true);
  expect(rows.find((row: { cls: string }) => row.cls === 'chandelier').roomPlanDuplicate).toBe(false);
  expect(Buffer.byteLength(detectorClassesJSON(locale))).toBeLessThan(65536);
});
it('numeric detector logs have no effect on normal save input', () => {
  const raw = sampleScanV2();
  expect(normalizeCapture({ ...raw, detector: { stats: { inferred: 3 }, clusters: [{ wouldMark: true }] } } as typeof raw)).toEqual(normalizeCapture(raw));
});
it.each(['tr', 'en'] as const)('marks the glass-prone classes in the %s JSON and stays far below the native 64 KB cap', (locale) => {
  const rows: { cls: string; glassProne?: unknown }[] = JSON.parse(detectorClassesJSON(locale));
  expect(rows.filter((row) => row.glassProne === true).map((row) => row.cls).sort()).toEqual(['air_conditioner', 'chandelier', 'mirror', 'painting_frame']);
  expect(rows.filter((row) => 'glassProne' in row && row.glassProne !== true)).toEqual([]);
  expect([...GLASS_PRONE_CLASSES].every((cls) => cls in DETECTOR_CLASSES && DETECTOR_CLASSES[cls] !== null)).toBe(true);
  expect(Buffer.byteLength(detectorClassesJSON(locale))).toBeLessThan(16 * 1024);
});
it('sends per-key caps as overrides in native bounds, with the shared spotlight key raised', () => {
  expect(JSON.parse(detectorKeyLimitsJSON())).toEqual({
  'lighting.spotlight': 20, 'decor.plant': 16, 'textiles.curtain': 10, 'decor.mirror': 3, 'appliances.range_hood': 2,
  'utilities.water_dispenser': 2, 'climate.air_conditioner': 4, 'appliances': 2, 'kitchen.base_cabinet': 3, 'bathroom.basin': 2,
  'climate.ceiling_fan': 3, 'appliances.freezer': 2,
});
  for (const [key, cap] of Object.entries(DETECTOR_KEY_LIMITS)) {
    expect(Object.values(DETECTOR_CLASSES)).toContain(key);
    expect(Number.isInteger(cap) && cap >= 1 && cap <= 40).toBe(true);
  }
  expect(Buffer.byteLength(detectorKeyLimitsJSON())).toBeLessThan(1024);
});

it.each(['tr', 'en'] as const)('ships the RoomPlan vote compatibility matrix for every RoomPlan-class detector label (%s)', (locale) => {
  const rows: { cls: string; roomPlanDuplicate: boolean; roomPlanCategories?: string[] }[] = JSON.parse(detectorClassesJSON(locale));
  const duplicates = rows.filter((row) => row.roomPlanDuplicate);
  expect(duplicates.length).toBeGreaterThan(10);
  for (const row of duplicates) expect(row.roomPlanCategories?.length).toBeGreaterThan(0);
  for (const row of rows.filter((row) => !row.roomPlanDuplicate)) expect(row).not.toHaveProperty('roomPlanCategories');
  const byClass = Object.fromEntries(rows.map((row) => [row.cls, row.roomPlanCategories]));
  expect(byClass.wardrobe).toEqual(['storage']);
  expect(byClass.tv_unit).toEqual(['storage']);
  expect(byClass.armchair).toEqual(['sofa', 'chair']);
  expect(Object.keys(ROOM_PLAN_CATEGORIES).sort()).toEqual(duplicates.map((row) => row.cls).sort());
  expect(Buffer.byteLength(detectorClassesJSON(locale))).toBeLessThan(16 * 1024);
});

// M9-1e Step 0: the former null classes, one expectation per class.
it.each([
  ['kitchen_units', 'kitchen.base_cabinet'], ['sink', 'bathroom.basin'], ['cushion', 'textiles.cushion'],
  ['glass_door', 'openings.glass_door'], ['skirting_board', 'structure.skirting'], ['box', 'decor'], ['trash_can', 'decor'],
  ['vacuum_cleaner', 'appliances'], ['robot_vacuum', 'appliances'], ['security_camera', 'electronics'], ['smoke_detector', 'electronics'],
  ['decoration', 'decor'], ['tv_upper_module', 'storage.wall_unit'], ['air_cooler', 'climate'],
  ['wall_sconce', 'lighting.wall_sconce'], ['linear_light', 'lighting.ceiling'], ['troffer_light', 'lighting.ceiling'], ['ceiling_light', 'lighting.ceiling'],
])('maps %s to the existing capture key %s', (cls, key) => {
  expect(DETECTOR_CLASSES[cls]).toBe(key);
  expect(pickableCaptureKey(key)).toBe(true);
  const row = JSON.parse(detectorClassesJSON('en')).find((entry: { cls: string }) => entry.cls === cls);
  expect(row).toMatchObject({ key, roomPlanDuplicate: false });
  expect(row.anchors).toEqual(CAPTURE_REGISTRY.find((entry) => entry.key === key)!.allowedAnchors);
});
// M9-1g: the 65-class final model (yolox-final-2026-11-all60-full-pretrained-v1) turns the last two null classes on.
it.each([['ceiling_fan', 'climate.ceiling_fan', ['CEILING']], ['freezer', 'appliances.freezer', ['FLOOR']]] as const)(
  'maps %s to the M8-20 capture key %s (it was null for the 61-class model)', (cls, key, anchors) => {
    expect(DETECTOR_CLASSES[cls]).toBe(key);
    expect(pickableCaptureKey(key)).toBe(true);
    const row = JSON.parse(detectorClassesJSON('en')).find((entry: { cls: string }) => entry.cls === cls);
    expect(row).toMatchObject({ key, roomPlanDuplicate: false, anchors });
    expect(row.anchors).toEqual(CAPTURE_REGISTRY.find((entry) => entry.key === key)!.allowedAnchors);
    expect(DETECTOR_LABEL_ONLY_KEYS).not.toContain(key);
    expect(DETECTOR_SURFACE_LANE_CLASSES).not.toHaveProperty(cls);
    expect(detectorThreshold(cls)).toBe(0.85); // raised until the first scans with the 65-class model
    expect(DETECTOR_KEY_LIMITS[key]).toBe(cls === 'ceiling_fan' ? 3 : 2);
  });
it('has no class left without a capture key', () => {
  expect(Object.entries(DETECTOR_CLASSES).filter(([, key]) => key === null)).toEqual([]);
});
// The labels of the final model, in its own index order (labels.json next to RenodaDetector.mlpackage; class_order_sha256 below).
const FINAL_MODEL_LABELS = ('refrigerator oven hob range_hood dishwasher microwave washing_machine dryer air_conditioner chandelier pendant_light spotlight '
  + 'floor_lamp table_lamp painting_frame mirror curtain rug potted_plant tv_unit television glass_door radiator water_dispenser sofa armchair chair table bed '
  + 'wardrobe shelf cabinet kitchen_units toilet sink bathtub shower combi_boiler water_heater ceiling_fan decoration tv_upper_module skirting_board '
  + 'surface_spotlight track_light security_camera cushion room_divider trash_can box vacuum_cleaner fan air_cooler stool led_panel robot_vacuum '
  + 'small_appliance smoke_detector freezer heater coat_rack wall_sconce linear_light troffer_light ceiling_light').split(' ');
it('resolves every one of the 65 labels of the final model by name, and its class order digest is the one the registry pins', () => {
  expect(FINAL_MODEL_LABELS).toHaveLength(65);
  expect(new Set(FINAL_MODEL_LABELS).size).toBe(65);
  expect(FINAL_MODEL_LABELS.slice(61)).toEqual([...DETECTOR_ERA6_CLASSES]);
  expect([...FINAL_MODEL_LABELS].sort()).toEqual(Object.keys(DETECTOR_CLASSES).sort());
  const rows: { cls: string; key: string | null }[] = JSON.parse(detectorClassesJSON('en'));
  for (const name of FINAL_MODEL_LABELS) expect([name, typeof rows.find((row) => row.cls === name)?.key]).toEqual([name, 'string']);
  expect(createHash('sha256').update(JSON.stringify(FINAL_MODEL_LABELS)).digest('hex'))
    .toBe('e04eded2f85a1eefefb616916ce4587a8a5492d6ec030214898a1e72faf42b9e');
});
it('never maps a detector class to the stair keys (P3-6l reads RoomPlan objects only)', () => {
  for (const key of Object.values(DETECTOR_CLASSES)) expect(['structure.stairs', 'structure.step']).not.toContain(key);
});
it('lists the label-only keys and every one is mapped by some class', () => {
  expect([...DETECTOR_LABEL_ONLY_KEYS].sort()).toEqual(['openings.glass_door', 'structure.skirting']);
  for (const key of DETECTOR_LABEL_ONLY_KEYS) expect(Object.values(DETECTOR_CLASSES)).toContain(key);
});
it('keeps indices 61-64 unused-safe: every label of the shipped 61-label model is mapped and no era-6 name is in it', () => {
  // Native resolves `classes[labels[index]]` by name, so the model's own label list decides what is ever looked up.
  const modelPath = join(__dirname, '../../modules/capabilities/ios/Detector/RenodaDetector.mlmodelc/metadata.json');
  const fromModel: string[] | null = existsSync(modelPath)
    ? JSON.parse(JSON.parse(readFileSync(modelPath, 'utf8'))[0].userDefinedMetadata.labels) : null;
  for (const modelLabels of fromModel ? [fromModel, labels] : [labels]) {
    expect(modelLabels).toHaveLength(61);
    for (const name of modelLabels) expect(name in DETECTOR_CLASSES).toBe(true);
    for (const era6 of DETECTOR_ERA6_CLASSES) expect(modelLabels).not.toContain(era6);
  }
  expect(JSON.parse(detectorClassesJSON('tr')).slice(61).map((row: { cls: string }) => row.cls)).toEqual([...DETECTOR_ERA6_CLASSES]);
});
