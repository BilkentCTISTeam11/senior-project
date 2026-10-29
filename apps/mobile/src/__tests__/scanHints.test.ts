import { hintThresholds as thresholds } from '../capture/hintThresholds';
import { normalizeCapture } from '../capture/normalizeCapture';
import { captureTransform, sampleScan, sampleScanV2 } from '../capture/sample';
import { scanHints } from '../capture/scanHints';
import type { CaptureResultV2 } from '../capture/types';
import { guidanceScan } from '../capture/__fixtures__/scanGuidance';

const evaluate = (raw: CaptureResultV2) => scanHints(raw, normalizeCapture(raw));
const code = (raw: CaptureResultV2, name: string) => evaluate(raw).find((hint) => hint.code === name);

it.each(['storage', 'storage.cabinet', 'storage.shelf', 'storage.future_kind', 'storageish'])('matches only the storage domain for bulkhead hints: %s', (category) => {
  const raw = sampleScanV2();
  const normalized = normalizeCapture(raw);
  const height = thresholds.bulkheadMaxHeight;
  normalized.input.capturedObjects = [{
    ...normalized.input.capturedObjects[0]!, category, rawCategory: undefined, height,
    position: { x: 1, y: normalized.input.ceilingHeight - height, z: 1 },
  }];
  expect(scanHints(raw, normalized).some((hint) => hint.code === 'POSSIBLE_BULKHEAD')).toBe(category !== 'storageish');
});

it('uses the exact field-test measurements: two bulkheads, no upper cabinets, both stair hints', () => {
  const raw = guidanceScan();
  const normalized = normalizeCapture(raw);
  expect(normalized.input.ceilingHeight).toBe(2.661);
  expect(evaluate(raw)).toEqual([
    { code: 'LEVEL_CHANGE', params: { heightCm: 32 } },
    { code: 'STAIRS', params: { count: 1 } },
    { code: 'OPEN_PLAN', params: { labels: ['livingRoom', 'kitchen'] } },
    { code: 'WIDE_WINDOW', params: { widthCm: 375 } },
    { code: 'LOW_CONFIDENCE_OPENINGS', params: { count: 1 } },
    { code: 'POSSIBLE_BULKHEAD', params: { count: 2 } },
    { code: 'LOW_LIGHT' },
  ]);
});

it('keeps table ordering and emits each code once with largest measurements and aggregate counts', () => {
  const raw = guidanceScan();
  raw.objects.push({ ...raw.objects[4]!, identifier: 'step-2', dimensions: { x: 1, y: thresholds.stairsLevelChangeMaxHeight - 0.01, z: 1 }, transform: captureTransform(2, 0.4, 1) });
  raw.windows.push({ ...raw.windows[0]!, identifier: 'wide-2', dimensions: { x: thresholds.wideWindowMinWidth + 2, y: 1, z: 0.1 } });
  raw.session.instructions.lowTexture = { transitions: 2, seconds: thresholds.instructionMinSeconds };
  raw.session.instructions.slowDown = { transitions: 2, seconds: thresholds.instructionMinSeconds };
  const hints = evaluate(raw);
  expect(hints.map((hint) => hint.code)).toEqual([
    'LEVEL_CHANGE', 'STAIRS', 'OPEN_PLAN', 'WIDE_WINDOW', 'LOW_CONFIDENCE_OPENINGS',
    'POSSIBLE_BULKHEAD', 'LOW_LIGHT', 'LOW_TEXTURE', 'MOVED_TOO_FAST',
  ]);
  expect(hints[0]).toEqual({ code: 'LEVEL_CHANGE', params: { heightCm: Math.round((thresholds.stairsLevelChangeMaxHeight - 0.01) * 100) } });
  expect(hints[3]).toEqual({ code: 'WIDE_WINDOW', params: { widthCm: Math.round((thresholds.wideWindowMinWidth + 2) * 100) } });
});

it('returns no hints for v1, including a large room with multiple floors', () => {
  const raw = sampleScan();
  raw.floors[0]!.polygonCorners[1]!.x = raw.floors[0]!.polygonCorners[2]!.x = thresholds.openPlanMinArea;
  raw.floors.push(raw.floors[0]!);
  expect(scanHints(raw, normalizeCapture(raw))).toEqual([]);
});

it('does not use multiple floors to infer OPEN_PLAN', () => {
  const raw = sampleScanV2();
  raw.floors.push(raw.floors[0]!);
  const normalized = normalizeCapture(raw);
  expect(normalized.warnings).toContainEqual({ code: 'MULTIPLE_FLOORS', params: { count: 2 } });
  expect(scanHints(raw, normalized)).toEqual([]);
});

it('counts distinct identified labels only on the scan story, including at the section threshold', () => {
  const raw = sampleScanV2();
  raw.sections = Array.from({ length: thresholds.openPlanMinSections }, () => raw.sections[0]!);
  raw.sections.push({ ...raw.sections[0]!, label: 'unidentified' });
  raw.sections.push({ ...raw.sections[0]!, label: 'kitchen', story: raw.story + 1 });
  expect(code(raw, 'OPEN_PLAN')).toBeUndefined();
  raw.sections.push({ ...raw.sections[0]!, label: 'kitchen' });
  expect(code(raw, 'OPEN_PLAN')).toEqual({ code: 'OPEN_PLAN', params: { labels: ['livingRoom', 'kitchen'] } });
});

it('uses the inclusive area fallback, with no labels when sections are absent', () => {
  const raw = sampleScanV2();
  raw.sections = [];
  const normalized = normalizeCapture(raw);
  const area = (width: number) => { normalized.input.floorPolygon = [[0, 0], [width, 0], [width, 1], [0, 1]]; return scanHints(raw, normalized); };
  expect(area(thresholds.openPlanMinArea - 0.01)).toEqual([]);
  expect(area(thresholds.openPlanMinArea)).toEqual([{ code: 'OPEN_PLAN', params: { labels: [] } }]);
});

it('classifies the height boundary as STAIRS and shorter boxes as LEVEL_CHANGE', () => {
  const raw = guidanceScan();
  raw.objects = [raw.objects[4]!];
  raw.objects[0]!.dimensions.y = thresholds.stairsLevelChangeMaxHeight;
  raw.objects[0]!.transform[13] = raw.objects[0]!.dimensions.y / 2;
  expect(code(raw, 'STAIRS')).toEqual({ code: 'STAIRS', params: { count: 1 } });
  expect(code(raw, 'LEVEL_CHANGE')).toBeUndefined();
  raw.objects[0]!.dimensions.y -= 0.01;
  expect(code(raw, 'STAIRS')).toBeUndefined();
  expect(code(raw, 'LEVEL_CHANGE')).toEqual({ code: 'LEVEL_CHANGE', params: { heightCm: Math.round(raw.objects[0]!.dimensions.y * 100) } });
});

it('treats a short box at or below the floor-top threshold as STAIRS, not a level change', () => {
  const raw = guidanceScan();
  const normalized = normalizeCapture(raw);
  const step = normalized.input.capturedObjects[4]!;
  normalized.input.capturedObjects = [{ ...step, height: thresholds.stairsBelowFloorMaxTop, position: { ...step.position, y: 0 } }];
  expect(scanHints(raw, normalized)).toContainEqual({ code: 'STAIRS', params: { count: 1 } });
  expect(scanHints(raw, normalized).some((hint) => hint.code === 'LEVEL_CHANGE')).toBe(false);
  normalized.input.capturedObjects[0]!.position.y += 0.01;
  expect(scanHints(raw, normalized)).toContainEqual({ code: 'LEVEL_CHANGE', params: { heightCm: Math.round(thresholds.stairsBelowFloorMaxTop * 100) } });
});

it('uses raw window widths strictly above the threshold, including windows dropped by normalization', () => {
  const raw = sampleScanV2();
  raw.windows = [raw.windows[0]!];
  raw.windows[0]!.dimensions.x = thresholds.wideWindowMinWidth - 0.01;
  expect(code(raw, 'WIDE_WINDOW')).toBeUndefined();
  raw.windows[0]!.dimensions.x = thresholds.wideWindowMinWidth;
  expect(code(raw, 'WIDE_WINDOW')).toBeUndefined();
  raw.windows[0]!.dimensions.x += 0.015;
  expect(code(raw, 'WIDE_WINDOW')).toEqual({ code: 'WIDE_WINDOW', params: { widthCm: Math.round(raw.windows[0]!.dimensions.x * 100) } });
  raw.windows[0]!.dimensions.x = 7.125;
  expect(normalizeCapture(raw).input.openings.some((opening) => opening.type === 'WINDOW')).toBe(false);
  expect(code(raw, 'WIDE_WINDOW')).toEqual({ code: 'WIDE_WINDOW', params: { widthCm: 713 } });
});

it('counts all raw low-confidence opening types even if dropped, and ignores other confidences', () => {
  const raw = sampleScanV2();
  expect(code(raw, 'LOW_CONFIDENCE_OPENINGS')).toBeUndefined();
  raw.doors[0]!.confidence = 'low';
  expect(code(raw, 'LOW_CONFIDENCE_OPENINGS')).toEqual({ code: 'LOW_CONFIDENCE_OPENINGS', params: { count: thresholds.lowConfidenceOpeningsMinCount } });
  raw.windows[0]!.confidence = 'low';
  raw.openings = [{ ...raw.doors[0]!, identifier: 'dropped', dimensions: { x: 10, y: 1, z: 0.1 } }];
  expect(code(raw, 'LOW_CONFIDENCE_OPENINGS')).toEqual({ code: 'LOW_CONFIDENCE_OPENINGS', params: { count: 3 } });
});

it.each(['gap', 'bottom', 'height'] as const)('uses inclusive bulkhead %s boundaries and excludes just outside', (boundary) => {
  const raw = sampleScanV2();
  const normalized = normalizeCapture(raw);
  const object = { ...normalized.input.capturedObjects[0]!, category: 'storage', rawCategory: 'storage', position: { x: 1, y: thresholds.bulkheadMinBottom, z: 1 }, height: thresholds.bulkheadMaxHeight };
  normalized.input.capturedObjects = [object];
  normalized.input.ceilingHeight = object.position.y + object.height;
  if (boundary === 'gap') normalized.input.ceilingHeight += thresholds.bulkheadCeilingGap;
  expect(scanHints(raw, normalized)).toContainEqual({ code: 'POSSIBLE_BULKHEAD', params: { count: 1 } });
  if (boundary === 'gap') normalized.input.ceilingHeight += 0.01;
  if (boundary === 'bottom') object.position.y -= 0.01;
  if (boundary === 'height') object.height += 0.01;
  expect(scanHints(raw, normalized).some((hint) => hint.code === 'POSSIBLE_BULKHEAD')).toBe(false);
});

it.each([
  ['turnOnLight', 'LOW_LIGHT'], ['lowTexture', 'LOW_TEXTURE'], ['slowDown', 'MOVED_TOO_FAST'],
] as const)('uses seconds, not transitions, for %s at the instruction threshold', (instruction, hint) => {
  const raw = sampleScanV2();
  raw.session.instructions[instruction] = { transitions: 99, seconds: thresholds.instructionMinSeconds - 0.01 };
  expect(code(raw, hint)).toBeUndefined();
  raw.session.instructions[instruction]!.seconds = thresholds.instructionMinSeconds;
  expect(code(raw, hint)).toEqual({ code: hint });
});

it('rejects a bulkhead whose top exceeds ceiling plus gap by 0.01 m', () => {
  const raw = sampleScanV2();
  const normalized = normalizeCapture(raw);
  const object = normalized.input.capturedObjects[0]!;
  normalized.input.capturedObjects = [{
    ...object,
    category: 'storage',
    height: thresholds.bulkheadMaxHeight,
    position: {
      ...object.position,
      y: normalized.input.ceilingHeight + thresholds.bulkheadCeilingGap + 0.01 - thresholds.bulkheadMaxHeight,
    },
  }];
  expect(scanHints(raw, normalized).some((hint) => hint.code === 'POSSIBLE_BULKHEAD')).toBe(false);
});

it.each(['kitchen.wall_cabinet', 'climate.combi_boiler', 'structure.bulkhead'])('keeps raw storage hint after refinement to %s', (category) => {
  const raw = guidanceScan();
  const normalized = normalizeCapture(raw);
  const baseline = scanHints(raw, normalized);
  normalized.input.capturedObjects[0]!.category = category;
  expect(scanHints(raw, normalized)).toEqual(baseline);
});
