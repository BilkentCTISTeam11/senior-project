import { CAPTURE_REGISTRY, captureKeyLabel } from '@keyif/scene-schema';
import { DETECTOR_CLASSES, DETECTOR_KEY_LIMITS, GLASS_PRONE_CLASSES, detectorClassesJSON, detectorKeyLimitsJSON } from '../capture/detectorClasses';
import { pickableCaptureKey } from '../capture/markDefaults';
import { normalizeCapture } from '../capture/normalizeCapture';
import { sampleScanV2 } from '../capture/sample';

const labels = 'refrigerator oven hob range_hood dishwasher microwave washing_machine dryer air_conditioner chandelier pendant_light spotlight surface_spotlight track_light led_panel floor_lamp table_lamp painting_frame mirror curtain rug potted_plant tv_unit television radiator water_dispenser sofa armchair chair stool table bed wardrobe shelf cabinet toilet bathtub shower combi_boiler water_heater ceiling_fan fan heater freezer coat_rack room_divider small_appliance glass_door kitchen_units sink decoration tv_upper_module skirting_board security_camera cushion trash_can box vacuum_cleaner air_cooler robot_vacuum smoke_detector'.split(' ');
it('covers each of the 61 target labels exactly once, with valid pickable registry keys', () => {
  expect(Object.keys(DETECTOR_CLASSES).sort()).toEqual([...labels].sort());
  expect(new Set(labels).size).toBe(61);
  for (const key of Object.values(DETECTOR_CLASSES).filter((value): value is string => value !== null)) {
    expect(CAPTURE_REGISTRY.some((entry) => entry.key === key)).toBe(true);
    expect(pickableCaptureKey(key)).toBe(true);
  }
});
it.each(['tr', 'en'] as const)('derives %s names and default-first anchors from the taxonomy', (locale) => {
  const rows = JSON.parse(detectorClassesJSON(locale));
  expect(rows).toHaveLength(61);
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
  'lighting.spotlight': 20, 'decor.mirror': 3, 'appliances.freezer': 2, 'appliances.range_hood': 2,
  'utilities.water_dispenser': 2, 'climate.air_conditioner': 4, 'climate.ceiling_fan': 3,
});
  for (const [key, cap] of Object.entries(DETECTOR_KEY_LIMITS)) {
    expect(Object.values(DETECTOR_CLASSES)).toContain(key);
    expect(Number.isInteger(cap) && cap >= 1 && cap <= 40).toBe(true);
  }
  expect(Buffer.byteLength(detectorKeyLimitsJSON())).toBeLessThan(1024);
});
