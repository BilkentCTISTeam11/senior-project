import { CAPTURE_REGISTRY, captureKeyLabel } from '@keyif/scene-schema';
import { DETECTOR_CLASSES, detectorClassesJSON } from '../capture/detectorClasses';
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
