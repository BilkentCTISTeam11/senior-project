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
 * FLAG; a scan foot nothing stands on is a COUNT_DIFFERS FLAG (second review: matched by place, not by number); and
 * FRAME_UNMEASURED reads OK only when the bars were really built from the scan's landmarks and stand on its feet.
 */
import type { CheckRow, CheckTable, ConnectionEndInput } from '@keyif/photo-model';
import { blueprintFromDraft, buildBlueprint } from '@keyif/scene-engine/blueprint';
import {
  barsToCylinders, checkConnections, countProblems, draftGeometry, frameLandmarks, frameLayerCondition, frameStyle, landmarkMapSvg, metalMaterials,
  replaceFrame, scanLandmarks, type BoxMm, type BuiltSolid, type ConnectionCheck, type DraftGeometry, type EndCheck, type FrameAnswer, type FrameBuild, type FrameLayerSkip,
  type FramePolyline, type Landmark, type Mm3, type RefusedCode, type ScanLandmarks, type ScanMeasureJson, type StatedCounts,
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
export type FrameNotApplied = FrameLayerSkip | 'CALL_FAILED' | 'ANSWER_UNUSABLE' | 'NO_BARS' | 'DID_NOT_BUILD' | 'INPUT_TOO_LARGE' | 'PRODUCT_CAPPED' | 'BUDGET' | 'MAP_FAILED' | 'RETRIES_USED' | 'NOT_RUN'
  // Part 8b (`frame-photos.ts`): fewer than two frame-view photos, or a bar the answer traced in one photo only.
  | 'ONE_VIEW';
export const FRAME_NOT_APPLIED: readonly FrameNotApplied[] = [
  'NO_FRAME', 'BAR_TOO_THICK', 'NO_SCAN', 'LANDMARKS_BLOCKED', 'FEW_FEET', 'CALL_FAILED', 'ANSWER_UNUSABLE', 'NO_BARS', 'DID_NOT_BUILD', 'INPUT_TOO_LARGE', 'PRODUCT_CAPPED',
  'BUDGET', 'MAP_FAILED', 'RETRIES_USED', 'NOT_RUN', 'ONE_VIEW',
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
  /** Buildable, every end joined, every stated count held, every bar built, something on every foot: nothing to send back. */
  ok: boolean;
  /**
   * Second review (major 1): the scan's feet that nothing of the model stands on (no floor stretch of a bar, no solid part on
   * the floor within `FOOT_REACH_MM`). Matched by place, not by number: a U bar stands on two feet, a sled runner on two.
   */
  missedFeet: string[];
  /** The model's floor contacts: each stretch of a bar copy that rests on the floor counts once (`floorContactsOf`). */
  floorContacts: number;
  /** The straight pieces of the frame as the blueprint builds it (`builtFramePiecesOf`); null when it does not build. */
  straightPieces: number | null;
  /** The assembly itself failed on this answer (a fault of ours on a strange answer); it is then read as one with no bar. */
  threw?: true;
}

/** Things and lines past this many are left out of what the fix is told and of what a version keeps (second review, minor 4). */
export const FRAME_LIST_MAX = 40;

const sizeOf = (box: BoxMm) => ({ width: box.width / 1000, depth: box.depth / 1000, height: box.height / 1000 });

/**
 * Second review of part 8 (minor 5): the straight pieces (boxes and cylinders of role leg or frame in a metal) of a draft as
 * the blueprint builds it: mirrors and repeats expanded, a part written twice built once (`DUPLICATE_PART`), anything over
 * the limits left out. Null when the draft does not build. Counting the draft's own entries overcounted: two legs `leg_l`
 * and `leg_r`, both mirrored, are two pieces built, not four.
 */
export function builtFramePiecesOf(draft: unknown, box: BoxMm): number | null {
  const { blueprint } = blueprintFromDraft(draft, sizeOf(box));
  if (!blueprint) return null;
  const metals = new Set(blueprint.materials.filter((material) => material.preset.startsWith('metal')).map((material) => material.id));
  return buildBlueprint(blueprint, sizeOf(box)).instances
    .filter((instance) => (instance.kind === 'box' || instance.kind === 'frustum') && (instance.role === 'leg' || instance.role === 'frame') && metals.has(instance.material)).length;
}

/** How far from a scan foot a floor stretch of a bar (or a part on the floor) may be and still stand on it, mm (see `unmatchedFeet`). */
export const FOOT_REACH_MM = 60;
/** A point of a bar is on the floor when its surface is this near it, mm (`checkConnections`' own tolerance for an end). */
const FLOOR_BAND_MM = 10;

/** One stretch of a bar copy that rests on the floor, as the points along it. */
export interface FloorContact { bar: string; points: Mm3[] }

/**
 * Every stretch of a bar that rests on the floor, each side of a mirrored bar on its own: a leg is one, a U bar standing on
 * both ends two, a sled runner lying along the floor one. This is how a person counts the pieces a product stands on, and it
 * is what a stated LEGS count is held to.
 */
export function floorContactsOf(polylines: readonly FramePolyline[], box: BoxMm): FloorContact[] {
  const contacts: FloorContact[] = [];
  for (const line of polylines) {
    const copies = line.mirror === 'x' ? [{ label: line.id, points: line.points }, { label: `${line.id} (mirror)`, points: line.points.map((p) => ({ ...p, x: box.width - p.x })) }] : [{ label: line.id, points: line.points }];
    for (const copy of copies) {
      let run: Mm3[] = [];
      let n = 0;
      const close = () => {
        if (run.length === 0) return;
        n += 1;
        contacts.push({ bar: n === 1 ? copy.label : `${copy.label} #${n}`, points: run });
        run = [];
      };
      for (const p of copy.points) {
        if (p.y - line.radius <= FLOOR_BAND_MM) run.push(p);
        else close();
      }
      close();
    }
  }
  return contacts;
}

const xzDistance = (p: { x: number; z: number }, a: Mm3, b: Mm3): number => {
  const [dx, dz] = [b.x - a.x, b.z - a.z];
  const k = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(p.x - (a.x + k * dx), p.z - (a.z + k * dz));
};

/**
 * The scan's feet that nothing of the model stands on: no floor stretch of a bar passes within `reach` of the foot (seen from
 * above), and no solid part of the model on the floor (a castor housing, a glide, a plinth) covers it within `reach`.
 * `reach` is 60 mm, the scan's own placement tolerance: `scanLandmarks` makes two feet a mirrored pair when they lie within
 * 60 mm of each other's mirror image and follows a leg up from slice to slice within 60 mm. A foot split into two clusters,
 * or two clusters under one runner, are both near the same bar and both matched.
 */
export function unmatchedFeet(feet: readonly { name: string; x: number; z: number }[], contacts: readonly FloorContact[], solids: readonly BuiltSolid[], reach = FOOT_REACH_MM): string[] {
  return feet.filter((foot) => {
    const onBar = contacts.some((contact) => contact.points.length === 1
      ? xzDistance(foot, contact.points[0]!, contact.points[0]!) <= reach
      : contact.points.some((p, i) => i > 0 && xzDistance(foot, contact.points[i - 1]!, p) <= reach));
    const onPart = solids.some((solid) => solid.min.y <= FLOOR_BAND_MM
      && foot.x >= solid.min.x - reach && foot.x <= solid.max.x + reach && foot.z >= solid.min.z - reach && foot.z <= solid.max.z + reach);
    return !onBar && !onPart;
  }).map((foot) => foot.name);
}

/** An answer's bars in place of the draft's frame, checked in code (`checkConnections`, `countProblems`, the scan's feet). */
export function assembleFrame(answer: FrameAnswer, evidence: FrameEvidence, draft: Json, stated: StatedCounts): FrameAssembly {
  const { box, geometry, style } = evidence;
  const build = barsToCylinders(answer, evidence.landmarks, box, { material: style.material, radius: style.radius, rings: geometry.rings });
  const replaced = replaceFrame(draft, build.cylinders, build.rings);
  const connections = checkConnections(build.polylines, { rings: geometry.rings, solids: geometry.solids }, box);
  const contacts = floorContactsOf(build.polylines, box);
  const missedFeet = unmatchedFeet(evidence.scan.landmarks.feet, contacts, geometry.solids);
  const problems = [
    // A stated LEGS count is held to the floor contacts, as a person counts the pieces a product stands on.
    ...countProblems(connections.hubBars, stated, build.polylines, { legs: contacts.map((contact) => contact.bar), ringBars: connections.ringBars }),
    ...missedFeet.map((name) => {
      const foot = evidence.scan.landmarks.feet.find((each) => each.name === name)!;
      return `nothing of the frame stands on foot ${name} at (${foot.x}, 0, ${foot.z}): the scan shows the product touching the floor there; a bar that stands on it ends on ${name}, or passes along the floor over it`;
    }),
  ].slice(0, FRAME_LIST_MAX);
  const read = blueprintFromDraft(replaced.draft, sizeOf(box));
  const buildable = build.cylinders.length > 0 && read.blueprint !== null;
  const parts = [...build.cylinders, ...build.rings].map((part) => String(part.id ?? '')).filter((id) => id !== '');
  return {
    answer, build, draft: replaced.draft, removed: replaced.removed, parts, connections, problems, buildable, missedFeet, floorContacts: contacts.length,
    straightPieces: buildable ? builtFramePiecesOf(replaced.draft, box) : null,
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
      buildable: false, readNotes: [], ok: false, missedFeet: [], floorContacts: 0, straightPieces: null, threw: true,
    };
  }
}

/** What the frame fix is told: the ends in the air, and every other thing the program found, one line each; at most `FRAME_LIST_MAX` of each. */
export function frameFixInput(assembly: FrameAssembly): { dangling: DanglingEnd[]; lines: string[] } {
  return {
    dangling: assembly.connections.dangling.slice(0, FRAME_LIST_MAX),
    lines: [
      ...assembly.problems,
      ...assembly.build.refused.slice(0, FRAME_LIST_MAX).map((refused) => `bar ${refused.id || '(no id)'} could not be built: ${refused.why}`),
      ...(assembly.build.refused.length > FRAME_LIST_MAX ? [`${assembly.build.refused.length - FRAME_LIST_MAX} more bars could not be built`] : []),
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
    problems: string[]; refused: { id: string; code: RefusedCode; count?: number }[]; notes: string[]; landmarks: number; feet: number;
    /**
     * Review of part 8 (M2): the straight pieces of the new frame, and of the frame it replaced when that one was drafted (not
     * measured), both as the blueprint builds them (second review, minor 5). Null when not known.
     */
    straightPieces: number | null;
    drafted: { pieces: number } | null;
    /**
     * Second review (major 1): the floor contacts (each floor stretch of a bar copy: what a stated LEGS count is held to), the
     * scan's feet nothing stands on (by their scan names), and where the feet are (to check them again in a later round).
     */
    floorContacts: number;
    missedFeet: string[];
    feetAt: { name: string; x: number; z: number }[];
    /** The bars as built (mm): what a later round's connection check is run on again when it keeps the frame as it is. */
    polylines: FramePolyline[];
    /** Kept from the version a later round started from, its frame unchanged, its ends checked again (`inheritedFrameRecord`). */
    inherited?: true;
    /**
     * Part 8b: `PHOTOS` when the bars were fitted from the product photos (`frame-photos.ts`); absent on a record of part 8's
     * scan-measured layer. With it, `feet` is 0 and `feetAt`, `missedFeet` are empty, and `photos` holds the fit
     * (`PhotoFitRecord`: each photo's camera, each bar's photos and largest error, the tolerance).
     */
    source?: 'PHOTOS';
    photos?: Record<string, unknown>;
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
    straightPieces: assembly.straightPieces,
    drafted: replacedDrafted === null ? null : { pieces: replacedDrafted },
    floorContacts: assembly.floorContacts, missedFeet: assembly.missedFeet,
    feetAt: evidence.scan.landmarks.feet.map(({ name, x, z }) => ({ name, x, z })),
    legs: assembly.connections.legs, ringBars: assembly.connections.ringBars,
    ends: assembly.connections.ends.slice(0, 4 * FRAME_LIST_MAX).map(({ bar, end, touches, nearest, gap, problem }) => ({ bar, end, touches, nearest, gap, problem })),
    // Second review (minor 4): bounded; past the limit one entry says how many more.
    problems: assembly.problems.slice(0, FRAME_LIST_MAX),
    refused: [
      ...assembly.build.refused.slice(0, FRAME_LIST_MAX).map(({ id, code, count }) => ({ id: id.slice(0, 64), code, ...(count ? { count } : {}) })),
      ...(assembly.build.refused.length > FRAME_LIST_MAX ? [{ id: 'bars_over_limit', code: 'TOO_LARGE' as const, count: assembly.build.refused.length - FRAME_LIST_MAX }] : []),
    ],
    notes: assembly.build.notes.slice(0, FRAME_LIST_MAX),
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
  const contacts = floorContactsOf(polylines, box);
  const feetAt = Array.isArray(base.feetAt) ? base.feetAt.filter((foot) => isObject(foot) && typeof foot.name === 'string' && finite(foot.x) && finite(foot.z)) : [];
  return {
    ...base, inherited: true, polylines, legs: connections.legs, ringBars: connections.ringBars, problems: [], drafted: null,
    straightPieces: Number.isInteger(base.straightPieces) ? base.straightPieces : null, refused: Array.isArray(base.refused) ? base.refused : [],
    ends: connections.ends.map(({ bar, end, touches, nearest, gap, problem }) => ({ bar, end, touches, nearest, gap, problem })),
    // The feet checked again against this draft's parts on the floor; a record from before the feet were kept has none to check.
    floorContacts: contacts.length, feetAt, missedFeet: unmatchedFeet(feetAt, contacts, geometry.solids),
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
 *    Review of part 8 (M2), second review (major 1): also NOT_CHECKED (`FEET_UNMATCHED`) when a scan foot has nothing of the
 *    model standing on it (`unmatchedFeet`): the frame does not agree with the scan where it should.
 *  - COUNT_DIFFERS, whenever the bars were built. `source: 'SCAN'`: the scan's feet, `built` the feet something stands on,
 *    `missed` the others by their scan names: a FLAG when one is missed (a scan has clutter: a cable, a dropped glove, a foot
 *    split badly; it is evidence to look at, not proof the frame is wrong). `source: 'VENDOR'`: a stated LEGS count against the
 *    floor contacts (each floor stretch of a bar copy, as a person counts what a product stands on): a FAIL when different.
 *  - PARTS_REMOVED: a FAIL when the frame has fewer bar pieces than the measured frame of the version the round started from;
 *    a FLAG (review M2: the replaced frame was the model's own guess, not evidence) when it has fewer straight pieces than the
 *    drafted frame it replaced, both as the blueprint builds them. A FIRST version gets the row only for that FLAG.
 */
export function withFrameRows(table: CheckTable, input: { record: FrameRecord | null; framePresent: boolean; statedLegs?: number | undefined; basePieces?: number | null }): CheckTable {
  const { record } = input;
  // Part 8b: bars fitted from the product photos. The check thread, given no scan, says UNMEASURED for every frame; the
  // frame layer makes the row true here: OK when every bar the answer wrote was placed by the photos, NOT_CHECKED
  // (BARS_REFUSED) when one of them was not. No scan count and no scan foot is ever read from such a record (rule 32(f)).
  const photos = record?.applied === true && record.source === 'PHOTOS';
  const missed = record?.applied === true && !photos && Array.isArray(record.missedFeet) ? record.missedFeet : [];
  const feetMissing = missed.length > 0;
  const drafted = record?.applied && record.drafted && typeof record.straightPieces === 'number' && record.straightPieces < record.drafted.pieces
    ? { before: record.drafted.pieces, after: record.straightPieces, drafted: true } : null;
  let partsRemovedSeen = false;
  const unmeasured = (row: CheckRow): CheckRow => {
    if (record?.applied && photos) {
      const refused = Array.isArray(record.refused) && record.refused.length > 0;
      return refused
        ? { ...row, level: 'NOT_CHECKED', independent: 'no', detail: { outcome: 'UNMEASURED', frameLayer: 'BARS_REFUSED' } }
        : { ...row, level: 'OK', independent: 'yes', detail: { outcome: 'MEASURED', source: 'PHOTOS' } };
    }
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
    if (added.level === 'NOT_CHECKED' || photos) rows.push(added);
  }
  if (drafted && !partsRemovedSeen) {
    rows.push({ code: 'PARTS_REMOVED', layer: 'structure', level: 'FLAG', independent: 'no', calibrated: true, question: false, reshoot: false, detail: { count: 0, parts: [], frameBars: drafted } });
  }
  if (record?.applied) {
    // A record from before the floor contacts were kept counts the bars that reach the floor, as it did.
    const contacts = Number.isInteger(record.floorContacts) ? record.floorContacts : record.legs.length;
    const counted: CheckRow['detail'][] = photos ? [] : [{ key: 'LEGS', source: 'SCAN', scanFeet: record.feet, built: record.feet - missed.length, missed: missed.slice(0, FRAME_LIST_MAX) }];
    const vendorDiffers = input.statedLegs !== undefined && contacts !== input.statedLegs;
    if (input.statedLegs !== undefined) counted.push({ key: 'LEGS', source: 'VENDOR', stated: input.statedLegs, built: contacts });
    const differing = (feetMissing ? 1 : 0) + (vendorDiffers ? 1 : 0);
    rows.push({
      code: 'COUNT_DIFFERS', layer: COUNTS_LAYER, level: vendorDiffers ? 'FAIL' : feetMissing ? 'FLAG' : 'OK', independent: 'yes', calibrated: true, question: false, reshoot: false,
      detail: { count: differing, counted },
    });
  }
  return tableOfRows(rows);
}
