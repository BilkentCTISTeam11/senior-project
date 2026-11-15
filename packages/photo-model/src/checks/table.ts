/**
 * OC-10a part 6, D5 — the check table of one version: every check as a row, and the vendor's band.
 *
 * A row says which check it is (`code`), what it found (`level`), whether it rests on evidence other than what the
 * model wrote (`independent`), and the numbers behind it (`detail`: numbers, codes and part or material ids only,
 * never a sentence and never a text of the model's).
 *
 * Levels. `OK`: the check ran and found nothing. `FAIL`: it found a fault; the version is accepted only after the
 * vendor answers. `FLAG`: it found something that is shown and does not block. `NOT_CHECKED`: nothing checked this
 * (the spec's `UNCHECKED`); the vendor's own comparison is the check, and the table lists the layers concerned.
 *
 * Calibration. A check that `CHECK_CALIBRATED` holds back never gives a `FAIL` and never opens a question: what it
 * finds is a `FLAG` until part 6's calibration says its numbers hold.
 *
 * The band has three steps and comes from the rows alone (plan rules 12 and 21: never from a score): `RESHOOT` when a
 * row asks for a photo, else `NEEDS_WORK` when a row is a `FAIL` or opens a question, else `GOOD`. `NOT_CHECKED` and
 * `FLAG` do not lower it (spec D5).
 */
import type { BlueprintIssue, BlueprintIssueCode } from '@keyif/scene-engine/blueprint';
import type { PhotoModelDraftBuild } from '../build.js';
import type { ColourResult } from './colour.js';
import type { DetailResult, FrameMeasuredResult, SizeResult } from './flags.js';
import type { IntersectResult } from './intersect.js';
import type { PatternDirectionResult, PatternScaleResult, PatternSeamResult } from './pattern.js';
import type { FloatsResult } from './support.js';

export type CheckLevel = 'FAIL' | 'FLAG' | 'OK' | 'NOT_CHECKED';
export type CheckIndependent = 'yes' | 'partly' | 'no';
export type CheckLayer = 'size' | 'structure' | 'frame' | 'detail' | 'materials' | 'file' | 'photos';
export type VendorBand = 'GOOD' | 'NEEDS_WORK' | 'RESHOOT';

/** The checks whose thresholds need measuring on real products before they may fail a version. */
export const CALIBRATED_CODES = ['SIZE_MISMATCH', 'PARTS_INTERSECT', 'PART_FLOATS', 'COLOUR_DIFFERS', 'PATTERN_DIRECTION', 'PATTERN_SCALE'] as const;
export type CalibratedCode = (typeof CALIBRATED_CODES)[number];

/**
 * Whether each of those may fail a version. `PARTS_INTERSECT` and `PART_FLOATS` do (owner's decision, 2026-11-15:
 * their findings on the 36 stored drafts were all true, and a failed check never ships silently; the vendor may
 * still accept after confirming "the product is like this"). The others flag what they find, without a question,
 * until part 6's calibration: the size thresholds are the spec's starting values (D4: "nothing is asked until it is
 * calibrated"), and the tolerances of the rest are named, with where each comes from, beside the checks.
 *
 * Two findings fail whatever this says, because they are our own code adding what the product does not have and
 * need no calibration: a tile made of mirror images (`PATTERN_DIRECTION`, outcome `MIRRORED`) and a tile with a seam
 * (`PATTERN_SEAM`).
 */
export const CHECK_CALIBRATED: Readonly<Record<CalibratedCode, boolean>> = {
  SIZE_MISMATCH: false,
  PARTS_INTERSECT: true,
  PART_FLOATS: true,
  COLOUR_DIFFERS: false,
  PATTERN_DIRECTION: false,
  PATTERN_SCALE: false,
};

/**
 * What a builder issue is in the table. `FAIL`: the built model is not what the draft asked for or not what the
 * declared box allows (the spec's "fill, floor, centre, dropped or clamped parts": sent back with `FIX`). `FLAG`: the
 * builder repaired it and nothing is missing (a part written twice is built once; a photo asked for on a reflective
 * material is left off). `SWATCH_ON_REFLECTIVE` has its own row among the swatches and none here.
 */
export const BUILDER_ISSUE_LEVEL: Readonly<Record<BlueprintIssueCode, 'FAIL' | 'FLAG' | null>> = {
  EMPTY: 'FAIL',
  PART_DROPPED: 'FAIL',
  PART_CLAMPED: 'FAIL',
  INSTANCE_LIMIT: 'FAIL',
  TRIANGLE_BUDGET: 'FAIL',
  BOUNDS_UNDERFILLED: 'FAIL',
  NOT_ON_FLOOR: 'FAIL',
  OFF_CENTRE: 'FAIL',
  COPLANAR_OVERLAP: 'FAIL',
  UNKNOWN_MATERIAL: 'FAIL',
  DUPLICATE_PART: 'FLAG',
  PHOTO_ON_REFLECTIVE: 'FLAG',
  SWATCH_ON_REFLECTIVE: null,
};

export type CheckCode =
  | 'SIZE_MISMATCH'
  | 'SIZE_UNCHECKED'
  | 'BUILDER'
  | BlueprintIssueCode
  | 'PARTS_INTERSECT'
  | 'PART_FLOATS'
  | 'FRAME_END_LOOSE'
  | 'FRAME_UNMEASURED'
  | 'DETAIL_UNCHECKED'
  | 'COLOUR_DIFFERS'
  | 'SWATCH_USED'
  | 'SWATCH_OFF'
  | 'SWATCH_TOO_SMALL'
  | 'SWATCH_NO_PHOTO'
  | 'SWATCH_ON_REFLECTIVE'
  | 'PATTERN_DIRECTION'
  | 'PATTERN_SCALE'
  | 'PATTERN_SEAM'
  | 'GLB_VALIDATION'
  | 'SLOT_MISSING';

type Scalar = number | string | boolean | null;
/** Numbers, booleans, and strings that are codes or ids. Never a sentence. */
export type CheckDetail = { readonly [key: string]: Scalar | readonly Scalar[] | CheckDetail | readonly CheckDetail[] };

export interface CheckRow {
  /** The check's own code; for a file validation row, the validator's code. */
  code: CheckCode | (string & {});
  layer: CheckLayer;
  level: CheckLevel;
  independent: CheckIndependent;
  /** False: the thresholds behind this row are not measured yet, so it cannot be a `FAIL`. True for a check that has none to calibrate. */
  calibrated: boolean;
  /** The row opens a question to the vendor. */
  question: boolean;
  /** The row asks for a photo: a close-up, or a view that is missing. */
  reshoot: boolean;
  detail: CheckDetail;
}

export interface CheckTable {
  rows: CheckRow[];
  band: VendorBand;
  /** Layers with a row nothing checked, in the table's order: the compare view opens on these and the vendor ticks each. */
  uncheckedLayers: CheckLayer[];
  counts: Record<CheckLevel, number>;
}

/** One end of a frame bar from the API's connection check (`checkConnections`), as far as it is read here. */
export interface ConnectionEndInput {
  bar: string;
  end: 'from' | 'to';
  /** mm to the nearest thing. */
  gap: number;
  /** Null: it touches nothing. */
  touches: string | null;
  /** Not null: it touches, but wrongly (in the hub's open centre, or on another bar's end). */
  problem: string | null;
}

export interface PatternCheckInput {
  material: string;
  /** Null when the tile could not be read against its patch (`reason`). */
  direction: PatternDirectionResult | null;
  scale: PatternScaleResult | null;
  seam: PatternSeamResult | null;
  /** `NOT_APPLIED`: no part of the built model carries the tile. `NO_PATCH`: the photo or the patch could not be read again. */
  reason: 'NOT_APPLIED' | 'NO_PATCH' | null;
}

export interface CheckTableInput {
  size: SizeResult;
  builderIssues: readonly Pick<BlueprintIssue, 'code' | 'part'>[];
  /** Null: no geometry was built. */
  intersect: IntersectResult | null;
  floats: FloatsResult | null;
  /** The connection check's ends; null when no frame was checked (no frame, or the frame layer did not run). */
  connections: { ends: readonly ConnectionEndInput[] } | null;
  frame: FrameMeasuredResult;
  /** Null: no geometry was built. */
  detail: DetailResult | null;
  colours: readonly ColourResult[];
  swatches: PhotoModelDraftBuild['swatches'];
  patterns: readonly PatternCheckInput[];
  /** The file validation's issues (`validateGlb` and the worker's own two); null when the file was not validated yet. */
  validation: readonly { code: string }[] | null;
  /** Required photo slots the set does not have, as slot codes. */
  missingSlots?: readonly string[];
  /** For the calibration: overrides `CHECK_CALIBRATED`. */
  calibrated?: Partial<Record<CalibratedCode, boolean>>;
}

/** Rows listed per check where a check lists parts; the count is always whole. */
const LISTED = 20;

/** The check table of a version, from the results of its checks. */
export function assembleCheckTable(input: CheckTableInput): CheckTable {
  const calibrated = (code: CalibratedCode) => input.calibrated?.[code] ?? CHECK_CALIBRATED[code];
  const rows: CheckRow[] = [];
  const row = (code: CheckRow['code'], layer: CheckLayer, level: CheckLevel, independent: CheckIndependent, detail: CheckDetail, extra: Partial<Pick<CheckRow, 'calibrated' | 'question' | 'reshoot'>> = {}) =>
    rows.push({ code, layer, level, independent, calibrated: extra.calibrated ?? true, question: extra.question ?? false, reshoot: extra.reshoot ?? false, detail });
  /** A finding of a check that needs calibrating: `FAIL` and a question once calibrated, a `FLAG` before. */
  const finding = (code: CalibratedCode, asks: boolean) => {
    const on = calibrated(code);
    return { level: (on ? 'FAIL' : 'FLAG') as CheckLevel, extra: { calibrated: on, question: on && asks } };
  };

  // Size.
  const { comparison } = input.size;
  if (!comparison) row('SIZE_UNCHECKED', 'size', 'NOT_CHECKED', 'no', { reason: 'NO_SCAN' });
  else {
    const detail: CheckDetail = { verdict: comparison.verdict, worst: comparison.worst, worstDimension: comparison.worstDimension, scanMm: comparison.scan, declaredMm: comparison.declared, record: comparison.thresholds.record, ask: comparison.thresholds.ask };
    if (comparison.verdict === 'MISMATCH') {
      const { level, extra } = finding('SIZE_MISMATCH', true);
      row('SIZE_MISMATCH', 'size', level, 'yes', detail, extra);
    } else row('SIZE_MISMATCH', 'size', 'OK', 'yes', detail, { calibrated: calibrated('SIZE_MISMATCH') });
  }

  // Structure: the builder's own issues, one row per code.
  const byCode = new Map<BlueprintIssueCode, string[]>();
  for (const issue of input.builderIssues) {
    if (BUILDER_ISSUE_LEVEL[issue.code] === null) continue;
    const parts = byCode.get(issue.code) ?? [];
    if (issue.part !== undefined && !parts.includes(issue.part)) parts.push(issue.part);
    byCode.set(issue.code, parts);
  }
  if (byCode.size === 0) row('BUILDER', 'structure', 'OK', 'partly', { issues: 0 });
  for (const [code, parts] of byCode) row(code, 'structure', BUILDER_ISSUE_LEVEL[code]!, 'partly', { parts: parts.slice(0, LISTED), count: parts.length });

  // Structure: parts through each other, parts that float.
  if (!input.intersect) row('PARTS_INTERSECT', 'structure', 'NOT_CHECKED', 'partly', { reason: 'NOT_BUILT' }, { calibrated: calibrated('PARTS_INTERSECT') });
  else {
    const detail: CheckDetail = { count: input.intersect.count, toleranceMm: input.intersect.toleranceMm, measured: input.intersect.measured, pairs: input.intersect.pairs.map((pair) => ({ ...pair })) };
    if (input.intersect.count > 0) {
      const { level, extra } = finding('PARTS_INTERSECT', true);
      row('PARTS_INTERSECT', 'structure', level, 'partly', detail, extra);
    } else row('PARTS_INTERSECT', 'structure', 'OK', 'partly', detail, { calibrated: calibrated('PARTS_INTERSECT') });
  }
  if (!input.floats) row('PART_FLOATS', 'structure', 'NOT_CHECKED', 'partly', { reason: 'NOT_BUILT' }, { calibrated: calibrated('PART_FLOATS') });
  else {
    const detail: CheckDetail = {
      count: input.floats.count,
      bodies: input.floats.bodies,
      toleranceMm: input.floats.toleranceMm,
      lyingReachMm: input.floats.lyingReachMm,
      floating: input.floats.floating.map((body) => ({ ...body })),
      lying: input.floats.lying.slice(0, LISTED).map((body) => ({ ...body })),
    };
    if (input.floats.count > 0) {
      const { level, extra } = finding('PART_FLOATS', true);
      row('PART_FLOATS', 'structure', level, 'partly', detail, extra);
    } else row('PART_FLOATS', 'structure', 'OK', 'partly', detail, { calibrated: calibrated('PART_FLOATS') });
  }

  // Frame: ends that touch nothing (the API's connection check), and whether the scan measured the frame.
  if (input.connections) {
    const loose = input.connections.ends.filter((end) => end.touches === null || end.problem !== null);
    const detail: CheckDetail = {
      ends: input.connections.ends.length,
      count: loose.length,
      loose: loose.slice(0, LISTED).map((end) => ({ bar: end.bar, end: end.end, gapMm: end.gap, kind: end.touches === null ? 'LOOSE' : 'WRONG_PLACE' })),
    };
    row('FRAME_END_LOOSE', 'frame', loose.length > 0 ? 'FAIL' : 'OK', 'partly', detail, { question: loose.length > 0 });
  } else if (input.frame.outcome !== 'NO_FRAME') row('FRAME_END_LOOSE', 'frame', 'NOT_CHECKED', 'partly', { reason: 'NOT_RUN' });
  const frameDetail: CheckDetail = { outcome: input.frame.outcome, reason: input.frame.reason, blockedBy: input.frame.blockedBy, feet: input.frame.feet };
  row('FRAME_UNMEASURED', 'frame', input.frame.outcome === 'UNMEASURED' ? 'NOT_CHECKED' : 'OK', input.frame.outcome === 'UNMEASURED' ? 'no' : 'yes', frameDetail);

  // Detail: never checked in this slice.
  row('DETAIL_UNCHECKED', 'detail', 'NOT_CHECKED', 'no', input.detail ? { handles: input.detail.handles, framedFronts: input.detail.framedFronts, recesses: input.detail.recesses } : { reason: 'NOT_BUILT' });

  // Materials: colour, swatch, pattern, one row per material each.
  for (const colour of input.colours) {
    const detail: CheckDetail = { material: colour.material, outcome: colour.outcome, evidence: colour.evidence, deltaE: colour.deltaE, stated: colour.stated, seen: colour.seen, spread: colour.spread, threshold: colour.threshold, spreadLimit: colour.spreadLimit };
    const on = calibrated('COLOUR_DIFFERS');
    const level: CheckLevel =
      colour.outcome === 'DIFFERS' ? (on ? 'FAIL' : 'FLAG') : colour.outcome === 'DIFFERS_UNSURE' ? 'FLAG' : colour.outcome === 'NO_SAMPLE' || colour.outcome === 'NO_OWN_COLOUR' ? 'NOT_CHECKED' : 'OK';
    row('COLOUR_DIFFERS', 'materials', level, 'yes', detail, { calibrated: on });
  }
  for (const swatch of input.swatches) {
    const detail: CheckDetail = { material: swatch.material, outcome: swatch.outcome, repeatMm: swatch.repeat === null ? null : Math.round(swatch.repeat * 1000) };
    if (swatch.outcome === 'used') row('SWATCH_USED', 'materials', 'OK', 'yes', detail);
    else if (swatch.outcome === 'off') row('SWATCH_OFF', 'materials', 'NOT_CHECKED', 'yes', detail);
    // Too small to hold a pattern: a close-up of the surface is asked for.
    else if (swatch.outcome === 'too-small') row('SWATCH_TOO_SMALL', 'materials', 'FLAG', 'yes', detail, { reshoot: true });
    else if (swatch.outcome === 'no-photo') row('SWATCH_NO_PHOTO', 'materials', 'FLAG', 'yes', detail);
    else row('SWATCH_ON_REFLECTIVE', 'materials', 'FLAG', 'yes', detail);
  }
  for (const pattern of input.patterns) {
    const [directionOn, scaleOn] = [calibrated('PATTERN_DIRECTION'), calibrated('PATTERN_SCALE')];
    if (!pattern.direction || !pattern.scale || !pattern.seam) {
      row('PATTERN_DIRECTION', 'materials', 'NOT_CHECKED', 'partly', { material: pattern.material, reason: pattern.reason ?? 'NO_PATCH' }, { calibrated: directionOn });
      row('PATTERN_SCALE', 'materials', 'NOT_CHECKED', 'partly', { material: pattern.material, reason: pattern.reason ?? 'NO_PATCH' }, { calibrated: scaleOn });
      row('PATTERN_SEAM', 'materials', 'NOT_CHECKED', 'partly', { material: pattern.material, reason: pattern.reason ?? 'NO_PATCH' });
      continue;
    }
    const { outcome } = pattern.direction;
    const wrong = outcome === 'MIRRORED' || outcome === 'TURNED' || outcome === 'INVENTED';
    // A patch with no direction has nothing to check: that is a pass. A patch that runs several ways, or a tile too
    // faint to read, could not be checked.
    // A tile of mirror images is a symmetry our own code invented: a fail now, whatever is calibrated.
    const mirrored = outcome === 'MIRRORED';
    const directionLevel: CheckLevel = mirrored ? 'FAIL' : wrong ? 'FLAG' : outcome === 'MIXED' || outcome === 'FAINT' ? 'NOT_CHECKED' : 'OK';
    row('PATTERN_DIRECTION', 'materials', directionLevel, 'partly', { material: pattern.material, ...pattern.direction }, { calibrated: directionOn || mirrored, question: wrong && directionOn });
    const off = pattern.scale.outcome !== 'KEPT';
    row('PATTERN_SCALE', 'materials', off ? 'FLAG' : 'OK', 'partly', { material: pattern.material, ...pattern.scale }, { calibrated: scaleOn, question: off && scaleOn });
    // A seam is a line our own code drew: a fail, with nothing for the vendor to answer.
    row('PATTERN_SEAM', 'materials', pattern.seam.outcome === 'SEAM' ? 'FAIL' : 'OK', 'partly', { material: pattern.material, ...pattern.seam });
  }

  // File.
  if (input.validation === null) row('GLB_VALIDATION', 'file', 'NOT_CHECKED', 'yes', { reason: 'NOT_RUN' });
  else if (input.validation.length === 0) row('GLB_VALIDATION', 'file', 'OK', 'yes', { issues: 0 });
  else for (const code of new Set(input.validation.map((issue) => issue.code))) row(code, 'file', 'FAIL', 'yes', { count: input.validation.filter((issue) => issue.code === code).length });

  // Photos: a required view the set does not have.
  if (input.missingSlots && input.missingSlots.length > 0) row('SLOT_MISSING', 'photos', 'FLAG', 'yes', { slots: [...input.missingSlots] }, { reshoot: true });

  const counts: Record<CheckLevel, number> = { FAIL: 0, FLAG: 0, OK: 0, NOT_CHECKED: 0 };
  for (const each of rows) counts[each.level] += 1;
  const uncheckedLayers = [...new Set(rows.filter((each) => each.level === 'NOT_CHECKED').map((each) => each.layer))];
  return { rows, band: vendorBand(rows), uncheckedLayers, counts };
}

/** The vendor's band, from the rows alone. */
export function vendorBand(rows: readonly Pick<CheckRow, 'level' | 'question' | 'reshoot'>[]): VendorBand {
  if (rows.some((row) => row.reshoot)) return 'RESHOOT';
  if (rows.some((row) => row.level === 'FAIL' || row.question)) return 'NEEDS_WORK';
  return 'GOOD';
}
