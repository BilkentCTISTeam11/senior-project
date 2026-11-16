import { roomPlanBaseKey } from '@keyif/scene-schema';
import { normalizeCapture } from '../capture/normalizeCapture';
import { captureTransform, sampleScan, sampleScanV2 } from '../capture/sample';
import { classifiedGuidanceScan, guidanceScan } from '../capture/__fixtures__/scanGuidance';
import { scanHints } from '../capture/scanHints';

it.each([sampleScanV2, guidanceScan, classifiedGuidanceScan])('snapshots synthetic classifications and preserves geometry/counts: %p', (fixture) => {
  const raw = fixture();
  const original = JSON.stringify(raw);
  const { input, meta, warnings } = normalizeCapture(raw);
  expect(meta.objects.map((m) => ({ key: m.classification!.key, ruleId: m.classification!.ruleId, confidence: m.classification!.confidence }))).toMatchSnapshot();
  expect(input.floorPolygon).toEqual([[0, 0], [5, 0], [5, 4], [0, 4]]);
  expect(input.ceilingHeight).toBe(raw.walls[0]!.dimensions.y);
  expect(input.openings).toHaveLength(3);
  // P3-2f: RoomPlan's opening confidence is kept on the opening (the guidance fixtures report a low door).
  expect(input.openings).toEqual([
    { type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 0.55, wallIndex: 0, swing: 'NONE', captureConfidence: raw.doors[0]!.confidence },
    { type: 'WINDOW', width: raw.windows[0]!.dimensions.x, height: 1.2, sillHeight: 1, offset: 2 - raw.windows[0]!.dimensions.x / 2, wallIndex: 1, swing: 'NONE', captureConfidence: 'high' },
    { type: 'WINDOW', width: 1.4, height: 1.2, sillHeight: 1, offset: 1.3, wallIndex: 2, swing: 'NONE', captureConfidence: 'high' },
  ].sort((a, b) => b.width * b.height - a.width * a.height));
  expect(input.capturedObjects).toHaveLength(raw.objects.length);
  expect(warnings).toEqual([]);
  input.capturedObjects.forEach((object, i) => {
    const source = raw.objects[i]!;
    expect(object.width).toBe(source.dimensions.x);
    expect(object.depth).toBe(source.dimensions.z);
    expect(object.height).toBe(source.dimensions.y);
    expect(object.position).toEqual({ x: source.transform[12], y: source.transform[13] - source.dimensions.y / 2, z: source.transform[14] });
    expect(object.rotationY).toBeCloseTo(0);
    expect(object.rawCategory).toBe(source.category.toLowerCase());
    expect(object.category).toBe(meta.objects[i]!.classification!.key);
    expect(object).not.toHaveProperty('attributes');
    expect(object).not.toHaveProperty('classification');
    expect(object).not.toHaveProperty('anchor');
  });
  // Hints still describe the same original scan, before any context keys.
  const baseInput = { ...input, capturedObjects: input.capturedObjects.map((object, i) => ({ ...object, category: roomPlanBaseKey(object.rawCategory!, meta.objects[i]?.attributes) })) };
  expect(scanHints(raw, { input, meta })).toEqual(scanHints(raw, { input: baseInput, meta }));
  expect(JSON.stringify(raw)).toBe(original);
});

it('the classifier variant exercises S2 and S7 without changing the original guidance fixture or hints', () => {
  const before = JSON.stringify(guidanceScan());
  const raw = classifiedGuidanceScan();
  const normalized = normalizeCapture(raw);
  expect(normalized.meta.objects.slice(0, 4).map((m) => m.classification)).toEqual([
    { key: 'structure.bulkhead', ruleId: 'S2', confidence: 'high' },
    { key: 'structure.bulkhead', ruleId: 'S2', confidence: 'high' },
    { key: 'kitchen.wall_cabinet', ruleId: 'S7', confidence: 'high' },
    { key: 'kitchen.wall_cabinet', ruleId: 'S7', confidence: 'high' },
  ]);
  const original = guidanceScan();
  expect(JSON.stringify(original)).toBe(before);
  expect(scanHints(raw, normalized)).toEqual(scanHints(original, normalizeCapture(original)));
});

it('covers field cabinets (bottom 1.738/depth .5) in the kitchen section', () => {
  const raw = guidanceScan();
  raw.sections = [{ label: 'kitchen', center: { x: 2, y: 0, z: 2 }, story: raw.story }];
  const { input, meta } = normalizeCapture(raw);
  expect(input.capturedObjects.slice(2, 4).map((o) => o.category)).toEqual(['kitchen.wall_cabinet', 'kitchen.wall_cabinet']);
  expect(meta.objects.slice(2, 4).map((m) => m.classification?.ruleId)).toEqual(['S7', 'S7']);
  expect(input.capturedObjects[2]).toMatchObject({ position: { y: 1.738 }, depth: 0.5, height: 0.913 });
});

it('classifies exactly the retained 150 boxes, so a dropped TV cannot affect a retained storage', () => {
  const raw = sampleScanV2();
  const template = raw.objects[0]!;
  const storage = { ...template, category: 'storage', attributes: undefined, dimensions: { x: 1, y: 0.5, z: 1 }, transform: captureTransform(3, 0.25, 2) };
  raw.objects = [storage, ...Array.from({ length: 149 }, (_, i) => ({ ...template, identifier: `sofa-${i}` })),
    { ...template, identifier: 'dropped-tv', category: 'television', attributes: undefined, dimensions: { x: 1, y: 1, z: 1 }, transform: captureTransform(3, 1, 2) }];
  const { input, meta } = normalizeCapture(raw);
  expect(input.capturedObjects).toHaveLength(150);
  expect(meta.objects).toHaveLength(150);
  expect(meta.objects[0]!.classification).toEqual({ key: 'storage', ruleId: 'S15', confidence: 'high' });
  raw.objects.splice(1, 1);
  expect(normalizeCapture(raw).meta.objects[0]!.classification?.ruleId).toBe('S1');
});

it('projects sections in the object frame and excludes other-story/unidentified sections', () => {
  const raw = sampleScanV2();
  raw.objects = [{ ...raw.objects[0]!, category: 'sink', attributes: undefined }];
  raw.sections = [{ label: 'bathroom', center: { x: 2.5, y: 0, z: 3 }, story: 0 }];
  // Shift the entire scan far enough that an unprojected section fails the 4m radius.
  raw.floors[0]!.transform = captureTransform(20, 0, -30, 0.4);
  for (const element of [...raw.walls, ...raw.doors, ...raw.windows, ...raw.objects]) {
    const [x, z] = [element.transform[12], element.transform[14]];
    const yaw = Math.atan2(-element.transform[2], element.transform[0]);
    element.transform = captureTransform(20 + x * Math.cos(0.4) + z * Math.sin(0.4), element.transform[13], -30 - x * Math.sin(0.4) + z * Math.cos(0.4), yaw + 0.4);
  }
  raw.sections[0]!.center = { x: raw.objects[0]!.transform[12], y: 0, z: raw.objects[0]!.transform[14] };
  expect(normalizeCapture(raw).input.capturedObjects[0]!.category).toBe('bathroom.basin');
  raw.sections[0]!.story = 1;
  expect(normalizeCapture(raw).input.capturedObjects[0]!.category).toBe('kitchen.sink');
  raw.sections[0]!.story = 0;
  raw.sections[0]!.label = 'unidentified';
  expect(normalizeCapture(raw).input.capturedObjects[0]!.category).toBe('kitchen.sink');
});

it('chooses the first kept DOOR after area sorting, skipping preceding windows', () => {
  const raw = sampleScan();
  raw.windows[0]!.dimensions = { x: 3.8, y: 2, z: 0.1 };
  raw.doors.push({ ...raw.doors[0]!, identifier: 'large-door', dimensions: { x: 1.2, y: 2.1, z: 0.1 }, transform: captureTransform(4, 1.05, 0) });
  raw.objects = [{ ...raw.objects[0]!, category: 'storage', dimensions: { x: 0.6, y: 0.5, z: 0.6 }, transform: captureTransform(4, 0.25, 0.5) }];
  const normalized = normalizeCapture(raw);
  expect(normalized.input.openings[0]!.type).toBe('WINDOW');
  expect(normalized.input.openings.find((o) => o.type === 'DOOR')!.offset).toBeCloseTo(3.4);
  expect(normalized.meta.objects[0]!.classification?.ruleId).toBe('S12');
  raw.doors.pop();
  expect(normalizeCapture(raw).meta.objects[0]!.classification?.ruleId).toBe('S15');
});
