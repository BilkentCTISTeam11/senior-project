import { roomPlanBaseKey, toCaptureKey } from '@keyif/scene-schema';
import { polygonArea, upperKitchenCabinets } from '@keyif/scene-engine';
import { hintThresholds as thresholds } from './hintThresholds';
import type { CaptureMeta, CaptureResult, CaptureRoomInput, CaptureSectionLabel } from './types';

export type ScanHint =
  | { code: 'LEVEL_CHANGE'; params: { heightCm: number } }
  | { code: 'STAIRS'; params: { count: number } }
  | { code: 'OPEN_PLAN'; params: { labels: CaptureSectionLabel[] } }
  | { code: 'WIDE_WINDOW'; params: { widthCm: number } }
  | { code: 'LOW_CONFIDENCE_OPENINGS'; params: { count: number } }
  | { code: 'POSSIBLE_BULKHEAD'; params: { count: number } }
  | { code: 'LOW_LIGHT' | 'LOW_TEXTURE' | 'MOVED_TOO_FAST'; params?: never };

/** Informational only. Evaluate once against the scanned geometry, before review edits. */
export function scanHints(
  raw: CaptureResult,
  { input, meta }: { input: CaptureRoomInput; meta: CaptureMeta },
): ScanHint[] {
  if (raw.version !== 2) return [];
  const hints: ScanHint[] = [];
  const stairs = input.capturedObjects.filter((object) => {
    const key = toCaptureKey(object.category, undefined, object.rawCategory);
    return object.rawCategory === 'stairs' || key === 'structure.stairs' || key === 'structure.step';
  });
  const tallOrBelowFloor = (object: (typeof stairs)[number]) =>
    object.height >= thresholds.stairsLevelChangeMaxHeight ||
    object.position.y + object.height <= thresholds.stairsBelowFloorMaxTop;
  // LV-3 §3.6: a stairs box the depth scan found flat is vetoed here, before the hint is built (it stays in the object list).
  const vetoed = new Set(meta?.floor?.vetoed ?? []);
  const steps = stairs.filter((object) => !tallOrBelowFloor(object) && !vetoed.has(input.capturedObjects.indexOf(object)));
  if (steps.length)
    hints.push({ code: 'LEVEL_CHANGE', params: { heightCm: Math.round(Math.max(...steps.map((o) => o.height)) * 100) } });
  const stairsCount = stairs.filter(tallOrBelowFloor).length;
  if (stairsCount) hints.push({ code: 'STAIRS', params: { count: stairsCount } });
  const labels = [...new Set(raw.sections
    .filter((section) => section.story === raw.story && section.label !== 'unidentified')
    .map((section) => section.label))];
  if (labels.length >= thresholds.openPlanMinSections || polygonArea(input.floorPolygon) >= thresholds.openPlanMinArea)
    hints.push({ code: 'OPEN_PLAN', params: { labels } });
  const wideWindows = raw.windows.filter((window) =>
    Number.isFinite(window.dimensions.x) && window.dimensions.x > thresholds.wideWindowMinWidth);
  if (wideWindows.length)
    hints.push({ code: 'WIDE_WINDOW', params: { widthCm: Math.round(Math.max(...wideWindows.map((w) => w.dimensions.x)) * 100) } });
  const lowOpenings = [...raw.doors, ...raw.windows, ...raw.openings].filter((o) => o.confidence === 'low').length;
  if (lowOpenings >= thresholds.lowConfidenceOpeningsMinCount)
    hints.push({ code: 'LOW_CONFIDENCE_OPENINGS', params: { count: lowOpenings } });
  // P3-2g-h R2: the classifier's upper-cabinet rule (A1, on the raw labels) excludes kitchen uppers up to the ceiling.
  const uppers = upperKitchenCabinets(input.capturedObjects.map((object) => ({
    ...object, key: object.rawCategory !== undefined ? roomPlanBaseKey(object.rawCategory) : toCaptureKey(object.category),
  })), input.ceilingHeight);
  const bulkheads = input.capturedObjects.filter((object, index) => {
    if (uppers[index]) return false;
    const top = object.position.y + object.height;
    const key = toCaptureKey(object.category, undefined, object.rawCategory);
    return (object.rawCategory === 'storage' || key === 'structure.bulkhead' ||
      (object.rawCategory === undefined && (key === 'storage' || key.startsWith('storage.')))) &&
      top >= input.ceilingHeight - thresholds.bulkheadCeilingGap &&
      top <= input.ceilingHeight + thresholds.bulkheadCeilingGap &&
      object.position.y >= thresholds.bulkheadMinBottom &&
      object.height <= thresholds.bulkheadMaxHeight;
  }).length;
  if (bulkheads) hints.push({ code: 'POSSIBLE_BULKHEAD', params: { count: bulkheads } });
  for (const [instruction, code] of [
    ['turnOnLight', 'LOW_LIGHT'], ['lowTexture', 'LOW_TEXTURE'], ['slowDown', 'MOVED_TOO_FAST'],
  ] as const)
    if ((raw.session.instructions[instruction]?.seconds ?? 0) >= thresholds.instructionMinSeconds)
      hints.push({ code });
  return hints;
}
