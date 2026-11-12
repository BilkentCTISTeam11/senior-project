import { effectiveAnchor, toCaptureKey } from '@keyif/scene-schema';
import { classifyCapturedObjects } from '@keyif/scene-engine';
import { normalizeCapture } from '../capture/normalizeCapture';
import { deriveRoomStructure } from '../capture/structures';
import { markSize } from '../capture/markDefaults';
import { captureTransform, sampleScanV2 } from '../capture/sample';
import { spreadWindows } from '../test-utils/spreadWindows';
import type { CaptureMark } from '../capture/types';
const mark = (key: string, anchor: CaptureMark['anchor'], position: CaptureMark['position']): CaptureMark => ({ key, anchor,
  surface: anchor.toLowerCase() as CaptureMark['surface'], position, method: 'capturedRoom', reseated: true });

it('places each anchor with defaults, inward wall orientation and aligned manual metadata', () => {
  const raw = sampleScanV2();
  raw.marks = [mark('lighting.chandelier', 'CEILING', [2, 2.7, 2]), mark('textiles.rug', 'FLOOR', [2, 0, 2]),
    mark('climate.radiator', 'WALL', [2, 0.7, 0]), mark('textiles.curtain', 'WALL', [5, 1.2, 2])];
  const { input, meta } = normalizeCapture(raw);
  const [ceiling, rug, wall, curtain] = input.capturedObjects;
  expect(ceiling).toMatchObject({ category: 'lighting.chandelier', width: 0.6, depth: 0.6, height: 0.6, source: 'MANUAL', anchor: 'CEILING', userCorrected: false });
  expect(ceiling!.position.y).toBeCloseTo(2.1);
  expect(rug).toMatchObject({ height: 0.01, position: { y: 0 } });
  expect(wall!.position).toMatchObject({ x: 2, z: 0.05 });
  expect(wall!.position.y).toBeCloseTo(0.4);
  expect(wall!.rotationY).toBeCloseTo(0);
  expect(curtain!.position.x).toBeCloseTo(4.925);
  expect(curtain!.rotationY).toBeCloseTo(-Math.PI / 2);
  raw.marks.forEach((_, index) => {
    expect(input.capturedObjects[index]).not.toHaveProperty('rawCategory');
    expect(meta.objects[index]).toMatchObject({ manual: true, method: 'capturedRoom', reseated: true });
  });
});
it('clamps manual points into the polygon, warns on invalid marks and prioritizes marks under the object cap', () => {
  const raw = sampleScanV2();
  raw.objects = Array.from({ length: 160 }, (_, i) => ({ ...raw.objects[0]!, identifier: `roomplan-${i}` }));
  raw.marks = [mark('textiles.rug', 'FLOOR', [-2, 0, -2]), mark('textiles.rug', 'WALL', [2, 1, 0]), mark('climate.radiator', 'WALL', [2, 1, 2])];
  const { input, meta, warnings } = normalizeCapture(raw);
  expect(input.capturedObjects).toHaveLength(150);
  expect(meta.objects).toHaveLength(150);
  expect(input.capturedObjects[0]!.source).toBe('MANUAL');
  expect(input.capturedObjects[0]!.position.x).toBeGreaterThan(0);
  expect(input.capturedObjects[0]!.position.z).toBeGreaterThan(0);
  expect(meta.objects[1]!.sourceId).toBe('roomplan-0');
  expect(warnings).toContainEqual({ code: 'MARKS_DROPPED', params: { count: 2 } });
  expect(warnings).toContainEqual({ code: 'OBJECTS_DROPPED', params: { count: 11 } });
});
it('converts an existing door/opening span without duplication and prioritizes manual doors under the area cap', () => {
  const raw = sampleScanV2();
  raw.marks = [mark('openings.glass_door', 'WALL', [1, 1, 0])];
  const original = normalizeCapture(raw);
  expect(original.input.openings).toHaveLength(3);
  expect(original.meta.openings[0]).toMatchObject({ manual: true });
  expect(original.input.openings[0]!.type).toBe('DOOR');
  raw.openings = [{ ...raw.doors[0]!, identifier: 'passage' }]; raw.doors = [];
  expect(normalizeCapture(raw).input.openings.filter((o) => o.type === 'DOOR')).toHaveLength(1);
  raw.openings = []; raw.windows = spreadWindows(raw.windows[0]!, Array.from({ length: 25 }, () => 0.4));
  const capped = normalizeCapture(raw);
  expect(capped.input.openings).toHaveLength(20);
  expect(capped.input.openings[0]!.type).toBe('DOOR');
  expect(capped.meta.openings[0]).toMatchObject({ manual: true });
});
it('keeps manual keys, explicit anchors and classifier skip; uses generic defaults and clamps curtain height', () => {
  expect(toCaptureKey('lighting.chandelier')).toBe('lighting.chandelier');
  const object = { category: 'lighting.chandelier', anchor: 'WALL' as const, source: 'MANUAL' as const,
    width: 0.6, depth: 0.6, height: 0.6, position: { x: 2, y: 1, z: 2 }, rotationY: 0, visible: true, userCorrected: false };
  expect(effectiveAnchor(object)).toBe('WALL');
  expect(classifyCapturedObjects([object], { floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]], ceilingHeight: 2.7, sections: [] })[0]).toMatchObject({ key: 'lighting.chandelier', confidence: 'high', ruleId: null });
  expect(markSize('decor.frame', 'WALL', 2.7)).toEqual({ width: 0.6, depth: 0.15, height: 0.6 });
  expect(markSize('textiles.curtain', 'WALL', 2.2).height).toBe(2.2);
});

it('attaches ceiling curtains to a nearby wall with inward facing and their tops at the ceiling', () => {
  const raw = sampleScanV2();
  raw.marks = [mark('textiles.curtain', 'CEILING', [4.8, 2.7, 2]),
    mark('textiles.curtain', 'CEILING', [2, 2.7, 2]), mark('lighting.chandelier', 'CEILING', [4.8, 2.7, 2])];
  const { input } = normalizeCapture(raw);
  const [wallCurtain, freeCurtain, chandelier] = input.capturedObjects;
  expect(wallCurtain).toMatchObject({ anchor: 'CEILING', source: 'MANUAL' });
  expect(wallCurtain!.position.x).toBeCloseTo(4.925);
  expect(wallCurtain!.rotationY).toBeCloseTo(-Math.PI / 2);
  expect(wallCurtain!.position.y + wallCurtain!.height).toBeCloseTo(2.7);
  expect(freeCurtain!.position).toMatchObject({ x: 2, z: 2 });
  expect(freeCurtain!.rotationY).toBe(0);
  expect(chandelier!.position.x).toBeCloseTo(4.8);
  expect(chandelier!.rotationY).toBe(0);
});
it('shifts a new glass door to the nearest free window span on the same wall', () => {
  const raw = sampleScanV2();
  raw.doors = [];
  raw.windows = [{ ...raw.windows[0]!, transform: captureTransform(2.5, 1.5, 0), dimensions: { x: 2, y: 1, z: 0.1 } }];
  raw.marks = [mark('openings.glass_door', 'WALL', [2, 1, 0])];
  const { input, meta, warnings } = normalizeCapture(raw);
  const door = input.openings[0]!;
  const window = input.openings.find((opening) => opening.type === 'WINDOW')!;
  expect(door).toMatchObject({ type: 'DOOR', wallIndex: 0, width: 0.9 });
  expect(door.offset).toBeCloseTo(0.6);
  expect(door.offset + door.width).toBeCloseTo(window.offset);
  expect(meta.openings[0]).toMatchObject({ manual: true });
  expect(warnings.some((warning) => warning.code === 'MARKS_DROPPED')).toBe(false);
});
it('drops a glass door with MARKS_DROPPED when merged windows leave no fitting free span', () => {
  const raw = sampleScanV2();
  raw.doors = [];
  const window = raw.windows[0]!;
  raw.windows = [
    { ...window, identifier: 'left', transform: captureTransform(1.5, 1.5, 0), dimensions: { x: 3, y: 1, z: 0.1 } },
    { ...window, identifier: 'right', transform: captureTransform(3.5, 1.5, 0), dimensions: { x: 3, y: 1, z: 0.1 } },
  ];
  raw.marks = [mark('openings.glass_door', 'WALL', [2, 1, 0])];
  const { input, meta, warnings } = normalizeCapture(raw);
  expect(input.openings.every((opening) => opening.type === 'WINDOW')).toBe(true);
  expect(meta.openings.some((entry) => entry.manual)).toBe(false);
  expect(warnings).toContainEqual({ code: 'MARKS_DROPPED', params: { count: 1 } });
});

it('does not shift a glass door onto another door when finding a free span beside a window', () => {
  const raw = sampleScanV2();
  raw.windows = [{ ...raw.windows[0]!, transform: captureTransform(2.5, 1.5, 0), dimensions: { x: 2, y: 1, z: 0.1 } }];
  raw.marks = [mark('openings.glass_door', 'WALL', [2, 1, 0])];
  const { input } = normalizeCapture(raw);
  expect(input.openings[0]).toMatchObject({ type: 'DOOR', wallIndex: 0, width: 0.9, offset: 3.5 });
  expect(input.openings.filter((opening) => opening.type === 'DOOR')).toHaveLength(2);
});

it('default manual wall and column marks use supported full-height sizes and convert', () => {
  const raw = sampleScanV2();
  raw.marks = [mark('structure.wall', 'FLOOR', [2, 0, 2]), mark('structure.column', 'FLOOR', [3, 0, 2])];
  const { input, meta } = normalizeCapture(raw);
  expect(input.capturedObjects[0]).toMatchObject({ width: 1.2, depth: 0.1, height: input.ceilingHeight });
  expect(input.capturedObjects[1]).toMatchObject({ width: 0.4, depth: 0.4, height: input.ceilingHeight });
  expect(deriveRoomStructure(input, meta).convertedIds.sort()).toEqual([0, 1]);
});
