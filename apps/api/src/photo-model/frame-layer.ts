/**
 * OC-10a part 8 (spec D4, D5, D6; plan rule 19): the frame layer as the job runs it, as pure functions. `frame.ts` holds the
 * geometry the spike proved (landmarks, bars, the connection check, stated counts); this file holds what the runner's FRAME
 * step adds around it: reading the run's stored scan measure, the condition and the evidence of one call, assembling an answer
 * into a draft, the record a version keeps of its frame, and the check rows that say what the frame layer did and did not do.
 * No database, no storage, no model call, no clock.
 *
 * Rule 19, "a failed check never ships silently": a bar the model wrote that could not be built is an end that touches
 * nothing (FRAME_END_LOOSE; stored by its id and a closed code, never by the model's point text), never a bar that quietly is
 * not there; a frame with fewer bar pieces than the version it was corrected from is a PARTS_REMOVED FAIL (OC-01: a correction
 * at medium effort dropped three rails and every check passed), and fewer than the drafted frame it replaced a PARTS_REMOVED
 * FLAG; fewer legs than the scan's feet is a COUNT_DIFFERS FAIL; and FRAME_UNMEASURED reads OK only when the bars were really
 * built from the scan's landmarks and stand on its feet.
 */
import type { CheckRow, CheckTable, ConnectionEndInput } from '@keyif/photo-model';
import { blueprintFromDraft } from '@keyif/scene-engine/blueprint';
import {
  barsToCylinders, checkConnections, countProblems, draftGeometry, frameLandmarks, frameLayerCondition, frameStyle, landmarkMapSvg, metalMaterials,
  replaceFrame, scanLandmarks, type BoxMm, type ConnectionCheck, type DraftGeometry, type EndCheck, type FrameAnswer, type FrameBuild, type FrameLayerSkip,
  type FramePolyline, type Landmark, type RefusedCode, type ScanLandmarks, type ScanMeasureJson, type StatedCounts,
} from './frame';
import type { DanglingEnd, FrameScanFacts } from './prompts';
import { tableOfRows } from './round-checks';
import { COUNTS_LAYER } from './round-input';

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/**
 * Why a draft's frame stayed as drafted. D4's own reasons (`FrameLayerSkip`), and the frame layer's: the call failed or was
 * refused, its answer could not be read, no bar of it could be built, the framed draft did not build, the call's images did
 * not fit one request, the product's cap was reached before the call, or the step never ran (`NOT_RUN`). Review of part 8:
 * a budget would have made the first model wait for the frame call (`BUDGET`), the map could not be drawn (`MAP_FAILED`), the
 * step used its claims (`RETRIES_USED`).
 */
export type FrameNotApplied = FrameLayerSkip | 'CALL_FAILED' | 'ANSWER_UNUSABLE' | 'NO_BARS' | 'DID_NOT_BUILD' | 'INPUT_TOO_LARGE' | 'PRODUCT_CAPPED' | 'BUDGET' | 'MAP_FAILED' | 'RETRIES_USED' | 'NOT_RUN';
export const FRAME_NOT_APPLIED: readonly FrameNotApplied[] = [
  'NO_FRAME', 'BAR_TOO_THICK', 'NO_SCAN', 'LANDMARKS_BLOCKED', 'FEW_FEET', 'CALL_FAILED', 'ANSWER_UNUSABLE', 'NO_BARS', 'DID_NOT_BUILD', 'INPUT_TOO_LARGE', 'PRODUCT_CAPPED',
  'BUDGET', 'MAP_FAILED', 'RETRIES_USED', 'NOT_RUN',
];
export const isFrameNotApplied = (value: unknown): value is FrameNotApplied => FRAME_NOT_APPLIED.includes(value as FrameNotApplied);

/** The declared size in whole millimetres, as `frame.ts` works. */
export const boxMmOf = (size: { width: number; depth: number; height: number }): BoxMm => ({
  width: Math.round(size.width * 1000), depth: Math.round(size.depth * 1000), height: Math.round(size.height * 1000),
});

const triple = (value: unknown): value is { x: number; y: number; z: number } => isObject(value) && finite(value.x) && finite(value.y) && finite(value.z);
const clusters = (value: unknown): boolean => Array.isArray(value) && value.every((c) => isObject(c) && typeof c.id === 'string' && finite(c.x) && finite(c.z) && finite(c.sizeX) && finite(c.sizeZ));

/**
 * The run's `scan_measure` (`{ schemaVersion: 1, …, measure }`, part 3c) as `scanLandmarks` reads it, or null for no scan, a
 * scan that could not be measured, or a row that is not what the worker writes. Checked field by field: a stored value is
 * never trusted to have the shape a type says.
 */
export function scanMeasureOf(scanMeasure: unknown): ScanMeasureJson | null {
  if (!isObject(scanMeasure) || scanMeasure.schemaVersion !== 1 || !isObject(scanMeasure.measure)) return null;
  const measure = scanMeasure.measure;
  if (!isObject(measure.alignment) || !triple(measure.scanSize) || !triple(measure.declared) || !clusters(measure.feet)) return null;
  if (measure.bases !== undefined && !clusters(measure.bases)) return null;
  if (!Array.isArray(measure.slices) || !measure.slices.every((slice) => isObject(slice) && finite(slice.y) && clusters(slice.clusters))) return null;
  if (typeof measure.landmarksUsable !== 'boolean') return null;
  return measure as unknown as ScanMeasureJson;
}

export interface FrameScan {
  measure: ScanMeasureJson;
  landmarks: ScanLandmarks;
}

/** The scan's landmarks for a box, or null when the run has no readable scan measure. */
export function frameScanOf(scanMeasure: unknown, box: BoxMm): FrameScan | null {
  const measure = scanMeasureOf(scanMeasure);
  return measure ? { measure, landmarks: scanLandmarks(measure, box) } : null;
}

/** D4's condition on a draft and the run's scan, with the scan's landmarks when there is a scan. */
export function frameConditionOf(draft: unknown, scanMeasure: unknown, box: BoxMm): ReturnType<typeof frameLayerCondition> & { scan: FrameScan | null } {
  const scan = frameScanOf(scanMeasure, box);
  return { ...frameLayerCondition(draft, scan ? scan.landmarks : null), scan };
}

/** The current frame parts of a draft (boxes, cylinders and rings of role leg or frame in a metal), for the task. */
export function currentFrameOf(draft: unknown): Json[] {
  if (!isObject(draft)) return [];
  const metals = metalMaterials(draft);
  return (['boxes', 'cylinders', 'rings'] as const).flatMap((list) => (Array.isArray(draft[list]) ? (draft[list] as unknown[]) : []))
    .filter((part): part is Json => isObject(part) && (part.role === 'leg' || part.role === 'frame') && metals.has(String(part.material)));
}

/** Everything one frame call is made from: the landmarks of the draft as built and of the scan, the frame's material and radius. */
export interface FrameEvidence {
  box: BoxMm;
  geometry: DraftGeometry;
  scan: FrameScan;
  landmarks: Landmark[];
  scanFacts: FrameScanFacts;
  style: { material: string; radius: number };
  currentFrame: Json[];
}

/** The evidence of a frame call, or null when the draft has no frame material (D4's condition would not hold). */
export function frameEvidenceOf(draft: unknown, scan: FrameScan, box: BoxMm): FrameEvidence | null {
  const style = frameStyle(draft);
  if (style.material === null) return null;
  const geometry = draftGeometry(draft, box);
  return {
    box, geometry, scan,
    landmarks: frameLandmarks(geometry, scan.landmarks),
    scanFacts: { feet: scan.landmarks.feet.length, scanSize: scan.measure.scanSize, notes: scan.landmarks.notes, dropped: scan.landmarks.dropped, bases: scan.landmarks.baseCount },
    style: { material: style.material, radius: style.radius },
    currentFrame: currentFrameOf(draft),
  };
}

/** What the map shows, as the request labels it (the spike's own words). */
export const FRAME_MAP_LABEL = 'The map of the landmarks, three straight views of the measured box: from the left side (front on the right), from behind, from above (front at the bottom). Grey: the rings and the outlines of the solid parts of the model as built. Gold: a small ring where cords meet. Red: the scan\'s feet, and the outline of a wide floor contact. Blue: the pieces the scan traces up through its slices.';

/** The map of one call's landmarks, as SVG text (the runner rasterises it in memory; it is never stored). */
export function frameMapSvg(evidence: FrameEvidence): string {
  return landmarkMapSvg({
    box: evidence.box, rings: evidence.geometry.rings, solids: evidence.geometry.solids, bases: evidence.scan.landmarks.bases,
    landmarks: evidence.landmarks, chains: evidence.scan.landmarks.chains,
    title: 'Landmarks: the model\'s rings and solid parts as built (grey; a small ring where cords meet in gold), the scan\'s feet (red) and the pieces it traces (blue).',
  });
}

/** An answer put together: the bars built, the draft with its frame replaced, and what the program found. */
export interface FrameAssembly {
  answer: FrameAnswer;
  build: FrameBuild;
  draft: Json;
  /** The draft's frame parts that the bars replace. */
  removed: string[];
  /** The ids of the parts the bars became (straight pieces and bends). */
  parts: string[];
  connections: ConnectionCheck;
  /** Stated counts the frame does not have, one sentence each (`countProblems`). */
  problems: string[];
  /** At least one bar was built and the framed draft reads as a blueprint. */
  buildable: boolean;
  /** Why the framed draft does not read, when it does not. */
  readNotes: string[];
  /** Buildable, every end joined, every stated count held, every bar built, a leg on every foot: nothing to send back. */
  ok: boolean;
  /** Review of part 8 (M2): fewer bars reach the floor than the scan shows feet (independent evidence: the scan). */
  feetMissing: boolean;
  /** The assembly itself failed on this answer (a fault of ours on a strange answer); it is then read as one with no bar. */
  threw?: true;
}

/** Copies a draft part makes by its `mirror` and `repeat` (the blueprint's own rule: x and z mirror once each). */
function copiesOf(part: Json): number {
  const mirror = part.mirror === 'x' || part.mirror === 'z' ? 2 : part.mirror === 'xz' ? 4 : 1;
  const repeat = isObject(part.repeat) && Number.isInteger(part.repeat.count) && (part.repeat.count as number) > 1 ? (part.repeat.count as number) : 1;
  return mirror * repeat;
}

/** The straight pieces of a draft's frame (its frame cylinders, each copy counted): what a replaced drafted frame had. */
export function draftedFramePiecesOf(draft: unknown): number {
  return currentFrameOf(draft).filter((part) => isObject(part.from) && isObject(part.to)).reduce((sum, part) => sum + copiesOf(part), 0);
}

/** An answer's bars in place of the draft's frame, checked in code (`checkConnections`, `countProblems`, the scan's feet). */
export function assembleFrame(answer: FrameAnswer, evidence: FrameEvidence, draft: Json, stated: StatedCounts): FrameAssembly {
  const { box, geometry, style } = evidence;
  const build = barsToCylinders(answer, evidence.landmarks, box, { material: style.material, radius: style.radius, rings: geometry.rings });
  const replaced = replaceFrame(draft, build.cylinders, build.rings);
  const connections = checkConnections(build.polylines, { rings: geometry.rings, solids: geometry.solids }, box);
  const feetMissing = connections.legs.length < evidence.scanFacts.feet;
  const problems = [
    ...countProblems(connections.hubBars, stated, build.polylines, connections),
    ...(feetMissing ? [`${connections.legs.length} bars reach the floor (${connections.legs.join(', ') || 'none'}); the scan shows ${evidence.scanFacts.feet} feet, and each foot is a piece of the frame on the floor`] : []),
  ];
  const read = blueprintFromDraft(replaced.draft, { width: box.width / 1000, depth: box.depth / 1000, height: box.height / 1000 });
  const buildable = build.cylinders.length > 0 && read.blueprint !== null;
  const parts = [...build.cylinders, ...build.rings].map((part) => String(part.id ?? '')).filter((id) => id !== '');
  return {
    answer, build, draft: replaced.draft, removed: replaced.removed, parts, connections, problems, buildable, feetMissing,
    readNotes: read.blueprint === null ? read.notes.slice(0, 10) : [],
    ok: buildable && connections.dangling.length === 0 && problems.length === 0 && build.refused.length === 0,
  };
}

/**
 * Review of part 8 (minor 2): `assembleFrame` that never throws. An answer the program cannot assemble (a fault of ours on a
 * strange answer) is read as one with no bar, so the round goes on to its fix or its fallback and nothing is paid for twice.
 */
export function assembleFrameSafely(answer: FrameAnswer, evidence: FrameEvidence, draft: Json, stated: StatedCounts): FrameAssembly {
  try {
    return assembleFrame(answer, evidence, draft, stated);
  } catch {
    // Nothing of the answer is used: no bar, no part replaced, nothing to build.
    return {
      answer: { ...answer, bars: [], joints: [] }, build: { cylinders: [], rings: [], polylines: [], notes: [], refused: [], legs: [], straightness: [] },
      draft, removed: [], parts: [], connections: { ends: [], dangling: [], hubBars: [], ringBars: {}, legs: [] }, problems: [],
      buildable: false, readNotes: [], ok: false, feetMissing: false, threw: true,
    };
  }
}

/** What the frame fix is told: the ends in the air, and every other thing the program found, one line each. */
export function frameFixInput(assembly: FrameAssembly): { dangling: DanglingEnd[]; lines: string[] } {
  return {
    dangling: assembly.connections.dangling,
    lines: [
      ...assembly.problems,
      ...assembly.build.refused.map((refused) => `bar ${refused.id || '(no id)'} could not be built: ${refused.why}`),
      ...(assembly.threw ? ['the program could not build a frame from your answer at all'] : []),
      ...(assembly.build.cylinders.length === 0 ? ['no bar of the answer could be built: the frame would have no part at all'] : []),
      ...(assembly.build.cylinders.length > 0 && assembly.readNotes.length > 0 ? [`the model with these bars does not read as a blueprint: ${assembly.readNotes.join('; ')}`] : []),
    ],
  };
}

/**
 * The draft a framed version is built from: the assembly's, with the frame answer's questions as the version's model questions.
 * A first round keeps the draft's own questions and `uncertain` behind them (the version asks the first five); a FRAME round
 * drops the base's, which were asked already.
 */
export function framedDraftOf(assembly: FrameAssembly, source: Json, keepSourceQuestions: boolean): Json {
  const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  const strings = (value: unknown): string[] => list(value).filter((entry): entry is string => typeof entry === 'string');
  return {
    ...assembly.draft,
    questions: [...list(assembly.answer.questions), ...(keepSourceQuestions ? list(source.questions) : [])],
    uncertain: [...(keepSourceQuestions ? strings(source.uncertain) : []), ...assembly.answer.uncertain],
  };
}

/** One end as the version keeps it: no free text but the program's own. */
type EndRecord = Pick<EndCheck, 'bar' | 'end' | 'touches' | 'nearest' | 'gap' | 'problem'>;

/**
 * What a version keeps of its frame (`photo_model_versions.frame`): whether the bars were built from the scan's landmarks, and
 * then the answer's bars and joints, what they replaced and became, the ends, the legs, the bars on each ring, the pieces
 * (each side of a mirrored bar counted: what the next FRAME round is held to), what differed from the stated counts, and the
 * bars that could not be built. Never sent to a vendor; read by the runner and kept for the admin's and the team's review.
 */
export type FrameRecord =
  | {
    schemaVersion: 1; applied: true; fixed: boolean; topology: string; joints: FrameAnswer['joints']; bars: FrameAnswer['bars']; uncertain: string[];
    removed: string[]; parts: string[]; pieces: number; legs: string[]; ringBars: Record<string, string[]>; ends: EndRecord[];
    /** Review of part 8 (minor 8): a refused bar by its id and a closed code, never the model's point text. */
    problems: string[]; refused: { id: string; code: RefusedCode }[]; notes: string[]; landmarks: number; feet: number;
    /** Review of part 8 (M2): the straight pieces of the new frame, and of the frame it replaced when that one was drafted (not measured). */
    straightPieces: number;
    drafted: { pieces: number } | null;
    /** The bars as built (mm): what a later round's connection check is run on again when it keeps the frame as it is. */
    polylines: FramePolyline[];
    /** Kept from the version a later round started from, its frame unchanged, its ends checked again (`inheritedFrameRecord`). */
    inherited?: true;
  }
  | { schemaVersion: 1; applied: false; why: FrameNotApplied; ranAs?: 'PARTS' };

/** Bar pieces as built, each side of a mirrored bar counted. */
const piecesOf = (build: FrameBuild): number => build.polylines.reduce((sum, line) => sum + (line.mirror === 'x' ? 2 : 1), 0);

/**
 * `replacedDrafted`: the straight pieces of the frame the bars replaced when that frame was the model's own guess (a first
 * round's draft, or a base whose frame layer did not apply); null when it was measured (its own record is compared then).
 */
export function frameRecordOf(assembly: FrameAssembly, evidence: FrameEvidence, fixed: boolean, replacedDrafted: number | null = null): FrameRecord {
  return {
    schemaVersion: 1, applied: true, fixed, topology: assembly.answer.topology.slice(0, 4000), joints: assembly.answer.joints, bars: assembly.answer.bars,
    uncertain: assembly.answer.uncertain, removed: assembly.removed, parts: assembly.parts, pieces: piecesOf(assembly.build),
    straightPieces: assembly.build.cylinders.reduce((sum, part) => sum + copiesOf(part), 0),
    drafted: replacedDrafted === null ? null : { pieces: replacedDrafted },
    legs: assembly.connections.legs, ringBars: assembly.connections.ringBars,
    ends: assembly.connections.ends.map(({ bar, end, touches, nearest, gap, problem }) => ({ bar, end, touches, nearest, gap, problem })),
    problems: assembly.problems, refused: assembly.build.refused.map(({ id, code }) => ({ id: id.slice(0, 64), code })), notes: assembly.build.notes.slice(0, 40),
    landmarks: evidence.landmarks.length, feet: evidence.scan.landmarks.feet.length,
    polylines: assembly.build.polylines.map((line) => ({ id: line.id, mirror: line.mirror, radius: line.radius, points: line.points.map(({ x, y, z }) => ({ x: tenth(x), y: tenth(y), z: tenth(z) })) })),
  };
}

const tenth = (value: number): number => Math.round(value * 10) / 10;

/** JSON with its object keys sorted: two drafts' parts compared by value, whatever order the model wrote the keys in. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isObject(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

function polylinesOf(value: unknown): FramePolyline[] | null {
  if (!Array.isArray(value)) return null;
  const lines: FramePolyline[] = [];
  for (const line of value) {
    if (!isObject(line) || typeof line.id !== 'string' || (line.mirror !== 'x' && line.mirror !== 'none') || !finite(line.radius) || !Array.isArray(line.points)) return null;
    if (line.points.length < 2 || !line.points.every(triple)) return null;
    lines.push({ id: line.id, mirror: line.mirror, radius: line.radius, points: line.points.map(({ x, y, z }) => ({ x, y, z })) });
  }
  return lines;
}

/**
 * A round after the first that leaves a measured frame exactly as it was (its frame parts equal, value for value, to the base
 * version's): the base's frame record, its ends checked again against this draft's rings and solid parts (a PARTS round may
 * have moved what the bars end on). Null when the base's bars were not built from the scan, or the frame changed: the version
 * then says its frame is not measured.
 */
export function inheritedFrameRecord(baseFrame: unknown, baseDraft: unknown, draft: unknown, box: BoxMm): FrameRecord | null {
  if (!isObject(baseFrame) || baseFrame.applied !== true || baseFrame.schemaVersion !== 1) return null;
  const polylines = polylinesOf(baseFrame.polylines);
  if (!polylines || polylines.length === 0 || canonical(currentFrameOf(baseDraft)) !== canonical(currentFrameOf(draft))) return null;
  const geometry = draftGeometry(draft, box);
  const connections = checkConnections(polylines, { rings: geometry.rings, solids: geometry.solids }, box);
  const base = baseFrame as unknown as Extract<FrameRecord, { applied: true }>;
  return {
    ...base, inherited: true, polylines, legs: connections.legs, ringBars: connections.ringBars, problems: [], drafted: null,
    straightPieces: Number.isInteger(base.straightPieces) ? base.straightPieces : 0, refused: Array.isArray(base.refused) ? base.refused : [],
    ends: connections.ends.map(({ bar, end, touches, nearest, gap, problem }) => ({ bar, end, touches, nearest, gap, problem })),
  };
}

export const frameNotApplied = (why: FrameNotApplied, ranAs?: 'PARTS'): FrameRecord => ({ schemaVersion: 1, applied: false, why, ...(ranAs ? { ranAs } : {}) });

/**
 * The connection check's ends as the check table takes them (`FRAME_END_LOOSE`), with every bar the model wrote that could not
 * be built as one more end that touches nothing: a missing bar is never silent. Null when the bars were not built.
 */
export function connectionsInputOf(record: FrameRecord | null): { ends: ConnectionEndInput[] } | null {
  if (!record?.applied) return null;
  return {
    ends: [
      ...record.ends.map(({ bar, end, gap, touches, problem }) => ({ bar, end, gap, touches, problem })),
      ...record.refused.map((refused) => ({ bar: refused.id || 'bar', end: 'from' as const, gap: 0, touches: null, problem: `the bar could not be built (${refused.code})` })),
    ],
  };
}

/** The pieces of a version's stored frame record when its bars were built, else null (a drafted frame is not counted). */
export function framePiecesOf(frame: unknown): number | null {
  return isObject(frame) && frame.applied === true && Number.isInteger(frame.pieces) ? (frame.pieces as number) : null;
}

/**
 * The frame layer's rows on a version's check table (rule 19), made again by the table's own rule:
 *  - FRAME_UNMEASURED is OK only when the bars were built from the scan's landmarks. `checkFrameMeasured` says MEASURED for any
 *    usable scan with three feet, whatever the frame layer did; when the draft has a frame (or the round was a FRAME correction
 *    run as PARTS) and the bars were not built, the row is NOT_CHECKED with the frame layer's reason.
 *    Review of part 8 (M2): also NOT_CHECKED (`FEET_UNMATCHED`) when fewer bars reach the floor than the scan shows feet.
 *  - COUNT_DIFFERS, whenever the bars were built: the bars that reach the floor against the scan's feet (`source: 'SCAN'`, FAIL
 *    when fewer) and against a stated LEGS count (`source: 'VENDOR'`, FAIL when different). The scan and the vendor are evidence
 *    independent of the model.
 *  - PARTS_REMOVED: a FAIL when the frame has fewer bar pieces than the measured frame of the version the round started from;
 *    a FLAG (review M2: the replaced frame was the model's own guess, not evidence) when it has fewer straight pieces than the
 *    drafted frame it replaced. A FIRST version gets the row only for that FLAG.
 */
export function withFrameRows(table: CheckTable, input: { record: FrameRecord | null; framePresent: boolean; statedLegs?: number | undefined; basePieces?: number | null }): CheckTable {
  const { record } = input;
  const feetMissing = record?.applied === true && record.legs.length < record.feet;
  const drafted = record?.applied && record.drafted && record.straightPieces < record.drafted.pieces ? { before: record.drafted.pieces, after: record.straightPieces, drafted: true } : null;
  let partsRemovedSeen = false;
  const unmeasured = (row: CheckRow): CheckRow => {
    if (record?.applied) {
      return feetMissing ? { ...row, level: 'NOT_CHECKED', independent: 'no', detail: { ...row.detail, outcome: 'UNMEASURED', frameLayer: 'FEET_UNMATCHED' } } : row;
    }
    const ranAs = record && !record.applied ? record.ranAs : undefined;
    if (!input.framePresent && !ranAs) return row;
    const why = record && !record.applied ? record.why : 'NOT_RUN';
    return { ...row, level: 'NOT_CHECKED', independent: 'no', detail: { ...row.detail, outcome: 'UNMEASURED', frameLayer: why, ...(ranAs ? { ranAs } : {}) } };
  };
  const rows: CheckRow[] = table.rows.map((row) => {
    if (row.code === 'FRAME_UNMEASURED') return unmeasured(row);
    if (row.code === 'PARTS_REMOVED') {
      partsRemovedSeen = true;
      if (record?.applied && typeof input.basePieces === 'number' && record.pieces < input.basePieces) {
        return { ...row, level: 'FAIL', detail: { ...row.detail, frameBars: { before: input.basePieces, after: record.pieces } } };
      }
      if (drafted) return { ...row, level: row.level === 'FAIL' ? 'FAIL' : 'FLAG', detail: { ...row.detail, frameBars: drafted } };
    }
    return row;
  });
  // Review of the db check: what the frame layer says does not rest on the table having its FRAME_UNMEASURED row (the check
  // thread always writes one; a table without it would have hidden an unmeasured frame and a run as PARTS).
  if (!table.rows.some((row) => row.code === 'FRAME_UNMEASURED')) {
    const added = unmeasured({ code: 'FRAME_UNMEASURED', layer: 'frame', level: 'OK', independent: 'yes', calibrated: true, question: false, reshoot: false, detail: {} });
    if (added.level === 'NOT_CHECKED') rows.push(added);
  }
  if (drafted && !partsRemovedSeen) {
    rows.push({ code: 'PARTS_REMOVED', layer: 'structure', level: 'FLAG', independent: 'no', calibrated: true, question: false, reshoot: false, detail: { count: 0, parts: [], frameBars: drafted } });
  }
  if (record?.applied) {
    const counted: CheckRow['detail'][] = [{ key: 'LEGS', source: 'SCAN', scanFeet: record.feet, built: record.legs.length }];
    const vendorDiffers = input.statedLegs !== undefined && record.legs.length !== input.statedLegs;
    if (input.statedLegs !== undefined) counted.push({ key: 'LEGS', source: 'VENDOR', stated: input.statedLegs, built: record.legs.length });
    const differing = (feetMissing ? 1 : 0) + (vendorDiffers ? 1 : 0);
    rows.push({
      code: 'COUNT_DIFFERS', layer: COUNTS_LAYER, level: differing > 0 ? 'FAIL' : 'OK', independent: 'yes', calibrated: true, question: false, reshoot: false,
      detail: { count: differing, counted },
    });
  }
  return tableOfRows(rows);
}
