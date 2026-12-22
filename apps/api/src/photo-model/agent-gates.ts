/**
 * OC-20 (OC-18 §4, prompt version `sc-3`): the mandatory process steps of the DETAILED loop, as pure functions. The loop
 * (`agent-loop.ts`) keeps the state (`work.gates`) and decides when to ask; everything here is computed from its inputs.
 *
 *  - C2 the zoom coverage before the first build, and the labelled zooms behind each part's evidence;
 *  - C3 the measurement table (`measure`) and its comparison with a build's parts;
 *  - C4 the declared size as ground truth (the reviewer's overall-size differences are dropped);
 *  - C7 the reviewer's part-by-part answer and what escalation counts of it;
 *  - C9 a patterned material without a swatch; C10 the forma error class; C11 the stability check;
 *  - OC-21: the thickness rows of `measure` (every flat part, edge-on, within its kind's range), and the gates' names of the
 *    stretch guard and the exact-colour check (`agent-thickness.ts`, `agent-colour.ts`);
 *  - OC-21c: the swatch size rule (a region large enough, a texture edge large enough) and the round's close-up photos;
 *  - OC-22: a symmetric profile of `measure` (one half traced, its part named) and the parts a finish names as mirrored;
 *    the mirror check itself is `agent-symmetry.ts`;
 *  - OC-23: each part's taper and its widths read photo by photo (`agent-taper.ts`, which also holds the build to them);
 *  - OC-27 `sc-4c`: each part's shape (axis, section, crown, edge radii), the profiles' part, height and points, and the
 *    partial update (`agent-shape.ts`; a shape value that does not read is dropped with a line, never refused).
 *
 * Nothing a model wrote is kept as it came: names pass the report's NAME pattern, numbers are finite, lists are bounded.
 */
import { REVIEW_CATALOGUE_VERSION, REVIEW_QUESTIONS, reviewAnswersOf, type ReviewAnswer, type ReviewQuestionId } from './review-questions';
import type { PhotoModelSculptReport } from '@keyif/jobs/photo-model';
import { mm } from './agent-prompts';
import { mergeByKey, replaceByKey, resamplePoints, shapeOfInput, shapeOfStored, shapeText, SHAPE_DROPPED, storedPointsOf, type PartShape } from './agent-shape';
import { isTaper, isWidthView, MAX_WIDTH_READINGS, taperRowErrors, widthReadingsOf, type Taper, type WidthReading } from './agent-taper';
import { jointLabel, jointsOfInput, jointsOfStored, type Joint } from './agent-joints';
import { frontCameraOf, frontCameraOfStored, marksOfInput, marksOfStored, type FrontCamera, type MarkPoint } from './agent-marks';
import type { PhotoFrameView } from './frame-photos';
import { isFlatRow, isThicknessKind, isThicknessMethod, kindsForName, THICKNESS_KINDS, THICKNESS_RANGES, type ThicknessRow } from './agent-thickness';
import { V1_SEEN_MAX, V1_SIGHT_MAX, type SightPart } from './agent-v1';

const NAME = /^[\x20-\x7e]{1,64}$/;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const int = (value: unknown, min: number, max: number): value is number => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
const photoList = (value: unknown, count: number): number[] => (Array.isArray(value) ? [...new Set(value.filter((photo): photo is number => int(photo, 0, Math.max(0, count - 1))))].slice(0, 64) : []);

// ------------------------------------------------------------------------------------------------------------- state

/** The gates that refuse, each bounded, and all of them together bounded by `AGENT_GATE_TOTAL_REFUSALS` (architect review). */
export const AGENT_GATE_NAMES = ['coverage', 'measure', 'units', 'checkFirst', 'verify', 'evidence', 'noSwatch', 'stability', 'stretch', 'colour', 'symmetry', 'taper', 'embedding', 'measureBuild', 'form', 'marks', 'materials'] as const;
export type AgentGateName = (typeof AGENT_GATE_NAMES)[number];
/**
 * How often each gate may refuse in a round; after that the tool use is let through and the gate is recorded as bypassed.
 * OC-27 `sc-4b` (review of step 2): `measureBuild`, a build sent in measure's turn, refuses once (the turn rule is taught; a
 * second such build runs, as before `sc-4b`). OC-27 §5.0f (`sc-4c`): `form`, a declared crown or rounded edge the build
 * clearly lacks (`formHeld`), refuses `finish` once, within the total.
 */
export const AGENT_GATE_MAX_REFUSALS: Readonly<Record<AgentGateName, number>> = {
  coverage: 2, measure: 3, units: 2, checkFirst: 2, verify: 2, evidence: 1, noSwatch: 1, stability: 1, stretch: 2, colour: 2, symmetry: 2, taper: 2, embedding: 2, measureBuild: 1,
  form: 1,
  // OC-27 §5.0i (`sc-4f`, `PHOTO_MODEL_MARKS_GATE` only): the first build refused once while the front camera is not fitted
  // (answered by a measure update with marks).
  marks: 1,
  // OC-30 step 2 (`sc-4h`): one answer that asks for missing colour regions (`region:`) and unread names (`family:`).
  materials: 1,
};
/**
 * All gates together refuse at most this many times in a round (each refusal is a paid agent call). OC-21: 6 → 8 for the
 * stretch and colour gates (two each), so they do not crowd out the OC-20 gates. Owner-approved 2026-12-14. OC-22's symmetry
 * gate (two) shares the same total: it is not raised; so does OC-23's taper gate (two), and OC-27 `sc-4b`'s embedding gate
 * (two, as spec §5.5's joint gate: a rigid part inside a soft one, `agent-embedding.ts`).
 */
export const AGENT_GATE_TOTAL_REFUSALS = 8;

export interface GateZooms {
  /** The agent's zooms (the reviewer's are not counted). */
  n: number;
  /** The different photos zoomed. */
  photos: number[];
  /** Labelled zooms: the agent's `part` label and the photos zoomed with it. */
  parts: { part: string; photos: number[] }[];
  /** The number of checks answered when the newest zoom was asked for (C8: a zoom after review j has `after >= j`). */
  after: number;
}
export interface MeasureScale { photo: number; known: 'W' | 'D' | 'H'; px: number; mmPerPx: number }
/** OC-27 `sc-4c`: a row may carry its part's shape (`PartShape`: axis, section, crown, edge radii); older rows have none. */
export interface MeasureRow extends PartShape {
  part: string; topMm: number; bottomMm: number; heightMm: number; z0Mm: number; photos: number[]; single: boolean;
  /** OC-23: which way the part goes from its top to its bottom, and its widths read photo by photo (a table stored before OC-23 has neither). */
  taper?: Taper;
  widths?: WidthReading[];
}
/**
 * A shaped edge of the table. OC-22: `symmetric` (with its `part`): the edge is mirror-symmetric, its points trace one half
 * (from the edge's end, along 0, to its centre, along length/2), and every build's `part` is checked for mirror symmetry.
 */
export interface MeasureProfile {
  edge: string; points: number; photos: number[]; symmetric?: true; part?: string;
  /** OC-27 `sc-4c`: the traced points (at most 64, resampled) and the height the edge was traced at; `part` also without `symmetric`. */
  pointsMm?: [number, number][];
  zMm?: number;
}
export interface MeasureTable {
  scales: MeasureScale[];
  parts: MeasureRow[];
  profiles: MeasureProfile[];
  /** OC-21: the thickness of each flat part, measured edge-on (a table stored before OC-21 reads as none). */
  thickness: ThicknessRow[];
  /** OC-27 §5.0g (`sc-4d`): the joints the agent declared, read on every build (`agent-joints.ts`); older tables have none. */
  joints?: Joint[];
  /** OC-27 D (§5.0h, `sc-4e`): the points the agent marked, and the front photo's camera solved from them (absent: none fits). */
  marks?: MarkPoint[];
  camera?: FrontCamera;
}

/** OC-34 (R13): millimetres a pixel at the product, by photo: the mean of the scales the table holds for it. */
export function photoScales(table: Pick<MeasureTable, 'scales'>): Record<number, number> {
  const by = new Map<number, number[]>();
  for (const scale of table.scales) by.set(scale.photo, [...(by.get(scale.photo) ?? []), scale.mmPerPx]);
  return Object.fromEntries([...by].map(([photo, all]) => [photo, all.reduce((sum, v) => sum + v, 0) / all.length]));
}

/** OC-35: the photos whose scales lie more than 15 % apart: one of them was read on a slanted side. */
export function unevenScales(table: Pick<MeasureTable, 'scales'>): number[] {
  const photos = [...new Set(table.scales.map((scale) => scale.photo))].sort((a, b) => a - b);
  return photos.filter((photo) => { const all = table.scales.filter((scale) => scale.photo === photo).map((scale) => scale.mmPerPx); return Math.max(...all) > 1.15 * Math.min(...all); });
}

export interface GateState {
  zooms: GateZooms;
  /** The accepted measurement table (C3); a later accepted table replaces it. */
  table: MeasureTable | null;
  /** The build the last check reviewed (C7). */
  checkedBuild: number | null;
  /** C8: a check listed differences; the next build needs a zoom after it. Cleared by the next accepted build. */
  claims: { j: number; count: number } | null;
  refusals: Partial<Record<AgentGateName, number>>;
  /** How often each gate let a tool use through that it would have refused (its bound, the total, or the round's end). */
  bypassed: Partial<Record<AgentGateName, number>>;
  /** C10: the split-solids line was given (once per round). */
  splitHinted: boolean;
  /** OC-22: the parts a finish call named as mirrored (`symmetric`, a revision's finish); held to the mirror check. */
  symmetric?: string[];
  /**
   * OC-29 B1 (`sc-4c`): the last table refused for its content (not its shape), newer than `table`: an `update: true` merges into
   * it. An accepted table clears it.
   */
  draft?: MeasureTable;
  /** OC-27 D (§5.0h, `sc-4e`): the build whose result carried the agent's one outline over the front photo. */
  overlaid?: number;
  /** OC-30 step 4 (`sc-5a`): the parts a build of this round showed, with the last build that showed each (V1 "became hidden"). */
  seen?: { part: string; build: number }[];
  /** OC-30 step 4 (`sc-5a`): the last build's parts (box, seen), kept for the review that may start on it. */
  lastSight?: { build: number; parts: SightPart[] };
  /** OC-30 step 4 (`sc-5a`): the reviewed build's parts, and the parts its review named once it ended (V1 drift). */
  reviewed?: { build: number; parts: SightPart[]; named?: string[]; lined?: true };
  /** OC-30 step 4 (`sc-5a`): the V1 "not read" line was said this round (once a round). */
  v1UnreadSaid?: true;
  /** OC-30 step 5 (`sc-5b`): the review's answers from the photos (every later build is compared with them), and the questions the last build contradicts. */
  answers?: ReviewAnswer[];
  /** The catalogue the answers were given to: answers of another catalogue are not compared (a deploy in the middle of a round). */
  catalogue?: string;
  contradicted?: ReviewQuestionId[];
}

export const emptyGates = (): GateState => ({ zooms: { n: 0, photos: [], parts: [] , after: 0 }, table: null, checkedBuild: null, claims: null, refusals: {}, bypassed: {}, splitHinted: false });

const MAX_LABELS = 64;
const MAX_PHOTOS = 64;

/** A row's `gates`, read back into closed shapes; anything that does not read is left out (the gates then start over, within their bounds). */
export function gateStateOf(value: unknown): GateState {
  const state = emptyGates();
  if (!isRecord(value)) return state;
  if (isRecord(value.zooms)) {
    const { zooms } = value;
    state.zooms = {
      n: int(zooms.n, 0, 100_000) ? zooms.n : 0,
      photos: photoList(zooms.photos, MAX_PHOTOS),
      parts: Array.isArray(zooms.parts) ? zooms.parts.flatMap((raw) => (isRecord(raw) && typeof raw.part === 'string' && NAME.test(raw.part) ? [{ part: raw.part, photos: photoList(raw.photos, MAX_PHOTOS) }] : [])).slice(0, MAX_LABELS) : [],
      after: int(zooms.after, 0, 64) ? zooms.after : 0,
    };
  }
  if (isRecord(value.table)) state.table = tableOf(value.table);
  if (int(value.checkedBuild, 1, 10_000)) state.checkedBuild = value.checkedBuild;
  if (isRecord(value.claims) && int(value.claims.j, 1, 64) && int(value.claims.count, 1, 1000)) state.claims = { j: value.claims.j, count: value.claims.count };
  if (isRecord(value.refusals)) {
    for (const gate of AGENT_GATE_NAMES) if (int(value.refusals[gate], 0, 100)) state.refusals[gate] = value.refusals[gate] as number;
  }
  if (isRecord(value.bypassed)) {
    for (const gate of AGENT_GATE_NAMES) if (int(value.bypassed[gate], 0, 1000)) state.bypassed[gate] = value.bypassed[gate] as number;
  }
  if (value.splitHinted === true) state.splitHinted = true;
  const symmetric = namesOf(value.symmetric);
  if (symmetric.length > 0) state.symmetric = symmetric;
  const draft = isRecord(value.draft) ? tableOf(value.draft) : null;
  if (draft) state.draft = draft;
  if (int(value.overlaid, 1, 10_000)) state.overlaid = value.overlaid;
  const seen = Array.isArray(value.seen) ? value.seen.flatMap((raw) => (isRecord(raw) && typeof raw.part === 'string' && NAME.test(raw.part) && int(raw.build, 1, 10_000)
    ? [{ part: raw.part, build: raw.build }] : [])).slice(-V1_SEEN_MAX) : [];
  if (seen.length > 0) state.seen = seen;
  const lastSight = isRecord(value.lastSight) ? sightOf(value.lastSight) : null;
  if (lastSight) state.lastSight = lastSight;
  const reviewed = isRecord(value.reviewed) ? sightOf(value.reviewed) : null;
  if (reviewed && isRecord(value.reviewed)) {
    const named = Array.isArray(value.reviewed.named) ? [...new Set(value.reviewed.named.filter((name): name is string => typeof name === 'string' && NAME.test(name)))].slice(0, 64) : null;
    state.reviewed = { ...reviewed, ...(named ? { named } : {}), ...(value.reviewed.lined === true ? { lined: true as const } : {}) };
  }
  if (value.v1UnreadSaid === true) state.v1UnreadSaid = true;
  const answers = value.catalogue === REVIEW_CATALOGUE_VERSION ? reviewAnswersOf(value.answers) : null;
  if (answers) {
    state.answers = answers;
    state.catalogue = REVIEW_CATALOGUE_VERSION;
    state.contradicted = REVIEW_QUESTIONS.map((question) => question.id).filter((id) => Array.isArray(value.contradicted) && value.contradicted.includes(id));
  }
  return state;
}

/** OC-30 step 4 (`sc-5a`): a stored build sight read back (`V1_SIGHT_MAX` parts at most); null when it does not read. */
function sightOf(value: Record<string, unknown>): { build: number; parts: SightPart[] } | null {
  if (!int(value.build, 1, 10_000) || !Array.isArray(value.parts) || value.parts.length > V1_SIGHT_MAX) return null;
  const vec = (raw: unknown): raw is [number, number, number] => Array.isArray(raw) && raw.length === 3 && raw.every(finite);
  // A part that does not read is left out, not the whole sight (code review).
  const parts = value.parts.flatMap((raw) => (isRecord(raw) && typeof raw.name === 'string' && NAME.test(raw.name) && vec(raw.min) && vec(raw.max) && typeof raw.seen === 'boolean'
    ? [{ name: raw.name, min: raw.min, max: raw.max, seen: raw.seen, ...(raw.hidden === true ? { hidden: true } : raw.hidden === false ? { hidden: false } : {}) }] : []));
  return { build: value.build, parts };
}

function rowOf(raw: Record<string, unknown>): MeasureRow {
  const widths = widthReadingsOf(raw.widths);
  return {
    part: raw.part as string, topMm: raw.topMm as number, bottomMm: raw.bottomMm as number, heightMm: raw.heightMm as number, z0Mm: raw.z0Mm as number, photos: photoList(raw.photos, MAX_PHOTOS), single: raw.single === true,
    ...(isTaper(raw.taper) ? { taper: raw.taper } : {}), ...(widths ? { widths } : {}), ...shapeOfStored(raw),
  };
}

/** A stored profile read back; OC-27 `sc-4c`: its part (also when not symmetric), its height and its points. */
function profileOf(raw: Record<string, unknown>): MeasureProfile {
  const named = typeof raw.part === 'string' && NAME.test(raw.part) ? raw.part : null;
  const points = storedPointsOf(raw.pointsMm);
  return {
    edge: raw.edge as string, points: raw.points as number, photos: photoList(raw.photos, MAX_PHOTOS),
    ...(raw.symmetric === true && named !== null ? { symmetric: true as const, part: named } : named !== null ? { part: named } : {}),
    ...(points ? { pointsMm: points } : {}), ...(finite(raw.zMm) ? { zMm: raw.zMm } : {}),
  };
}

function tableOf(value: Record<string, unknown>): MeasureTable | null {
  const scales = Array.isArray(value.scales) ? value.scales.flatMap((raw) => (isRecord(raw) && int(raw.photo, 0, 63) && (raw.known === 'W' || raw.known === 'D' || raw.known === 'H') && finite(raw.px) && finite(raw.mmPerPx)
    ? [{ photo: raw.photo, known: raw.known, px: raw.px, mmPerPx: raw.mmPerPx } as MeasureScale] : [])).slice(0, 64) : [];
  const parts = Array.isArray(value.parts) ? value.parts.flatMap((raw) => (isRecord(raw) && typeof raw.part === 'string' && NAME.test(raw.part) && [raw.topMm, raw.bottomMm, raw.heightMm, raw.z0Mm].every(finite)
    ? [rowOf(raw)] : [])).slice(0, 64) : [];
  const profiles = Array.isArray(value.profiles) ? value.profiles.flatMap((raw): MeasureProfile[] => (isRecord(raw) && typeof raw.edge === 'string' && NAME.test(raw.edge) && int(raw.points, 0, 200)
    ? [profileOf(raw)] : [])).slice(0, 16) : [];
  const thickness = Array.isArray(value.thickness) ? value.thickness.flatMap((raw) => (isRecord(raw) && typeof raw.part === 'string' && NAME.test(raw.part) && isThicknessKind(raw.kind)
    && finite(raw.thicknessMm) && int(raw.photo, 0, 63) && isThicknessMethod(raw.method)
    ? [{ part: raw.part, kind: raw.kind, thicknessMm: raw.thicknessMm, photo: raw.photo, method: raw.method } as ThicknessRow] : [])).slice(0, MEASURE_MAX_PARTS) : [];
  const joints = jointsOfStored(value.joints);
  const marks = marksOfStored(value.marks);
  const camera = marks.length > 0 ? frontCameraOfStored(value.camera) : null;
  return parts.length > 0 ? { scales, parts, profiles, thickness, ...(joints.length > 0 ? { joints } : {}), ...(marks.length > 0 ? { marks } : {}), ...(camera ? { camera } : {}) } : null;
}

/**
 * One gate's decision on a tool use it would refuse: refuse (counted) while under its bound and not near the round's end;
 * else let it through (recorded as bypassed). Returns the state after the decision.
 */
export function gateRefuses(state: GateState, gate: AgentGateName, nearEnd: boolean): { refuse: boolean; state: GateState } {
  const used = state.refusals[gate] ?? 0;
  const total = Object.values(state.refusals).reduce((sum, count) => sum + (count ?? 0), 0);
  if (!nearEnd && used < AGENT_GATE_MAX_REFUSALS[gate] && total < AGENT_GATE_TOTAL_REFUSALS) return { refuse: true, state: { ...state, refusals: { ...state.refusals, [gate]: used + 1 } } };
  return { refuse: false, state: { ...state, bypassed: { ...state.bypassed, [gate]: (state.bypassed[gate] ?? 0) + 1 } } };
}

/** The turn's answered zooms added to the log (`after`: the checks answered before this turn's tool uses were asked for). */
export function withZooms(zooms: GateZooms, made: readonly { photo: number; part: string | null }[], after: number): GateZooms {
  if (made.length === 0) return zooms;
  const photos = new Set(zooms.photos);
  const parts = zooms.parts.map((entry) => ({ part: entry.part, photos: [...entry.photos] }));
  for (const zoom of made) {
    photos.add(zoom.photo);
    if (zoom.part === null) continue;
    const known = parts.find((entry) => entry.part === zoom.part);
    if (known) {
      if (!known.photos.includes(zoom.photo)) known.photos.push(zoom.photo);
    } else if (parts.length < MAX_LABELS) parts.push({ part: zoom.part, photos: [zoom.photo] });
  }
  return { n: zooms.n + made.length, photos: [...photos].slice(0, MAX_PHOTOS), parts, after: Math.max(zooms.after, after) };
}

/** A zoom's `part` label as kept: printable ASCII, trimmed, 1–64 characters; else none. */
export function zoomLabelOf(input: unknown): string | null {
  if (!isRecord(input) || typeof input.part !== 'string') return null;
  const label = input.part.trim().slice(0, 64);
  return NAME.test(label) ? label : null;
}

// ------------------------------------------------------------------------------------------------------- names, loosely

/** A name compared loosely: lower case, letters and digits only, a trailing number and a plural `s` dropped. */
export function looseName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/[0-9]+$/, '').replace(/(?<=..)s$/, '');
}
/** Side and position abbreviations in part names (`door_l`, `leg_fl`). */
const ABBREVIATIONS: Readonly<Record<string, readonly string[]>> = {
  l: ['left'], r: ['right'], f: ['front'], b: ['back'], t: ['top'], fl: ['front', 'left'], fr: ['front', 'right'], bl: ['back', 'left'], br: ['back', 'right'],
  lft: ['left'], rgt: ['right'], rear: ['back'],
};
/** A name's words: split at non-letters and case changes, numbers dropped, abbreviations spelled out, a plural `s` dropped. */
export function nameTokens(name: string): Set<string> {
  const words = name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter((word) => word.length > 0);
  return new Set(words.flatMap((word) => ABBREVIATIONS[word] ?? [word.length > 3 ? word.replace(/s$/, '') : word]));
}
/** Whether two names are the same part's name: the same letters and digits, or the same words (`door_l`, "left door"). Tighter than `sameLoosely`. */
export function sameName(a: string, b: string): boolean {
  if (looseName(a) === looseName(b) && looseName(a).length > 0) return true;
  const p = nameTokens(a), q = nameTokens(b);
  return p.size > 0 && p.size === q.size && [...p].every((word) => q.has(word));
}
/** Whether two names mean the same part, loosely: either contained in the other, or one's words all among the other's (`door_l`, "left door"). */
export function sameLoosely(a: string, b: string): boolean {
  const x = looseName(a), y = looseName(b);
  if (x.length > 0 && y.length > 0 && (x.includes(y) || y.includes(x))) return true;
  const p = nameTokens(a), q = nameTokens(b);
  if (p.size === 0 || q.size === 0) return false;
  const [small, large] = p.size <= q.size ? [p, q] : [q, p];
  return [...small].every((word) => large.has(word));
}

// ---------------------------------------------------------------------------------------------------------- C2 coverage

/** C2: what the first build still lacks, or null. `photoCount` is the set's size; at least min(3, photos) photos must be zoomed. */
export function coverageGap(zooms: { n: number; photos: readonly number[] }, minZooms: number, photoCount: number): string | null {
  const needPhotos = Math.min(3, photoCount);
  if (zooms.n >= minZooms && zooms.photos.length >= needPhotos) return null;
  const seen = zooms.photos.length > 0 ? `photos ${[...zooms.photos].sort((a, b) => a - b).join(', ')}` : 'no photo';
  return `Measure before the first build: zoom at least ${minZooms} regions in at least ${needPhotos} different photos (so far ${zooms.n} zooms, ${seen}). `
    + 'Zoom every visible part, and each shaped edge in two or three photos; give each zoom its part. Zooms asked for in the same turn as a build do not count: you have not seen them yet.';
}

/** OC-29 B2: what the first build still lacks, as numbers (`coverageGap`'s rule), or null when it has its zooms. */
export function coverageNeeds(zooms: { n: number; photos: readonly number[] }, minZooms: number, photoCount: number): { zooms: number; photos: number[]; minZooms: number; needPhotos: number } | null {
  const needPhotos = Math.min(3, photoCount);
  return zooms.n >= minZooms && zooms.photos.length >= needPhotos ? null : { zooms: zooms.n, photos: [...zooms.photos], minZooms, needPhotos };
}

/**
 * C2 at finish: the parts none of whose evidence photos was zoomed with a label for that part (a merged part's members
 * count for it). Empty when every part has one.
 */
export function evidenceZoomGaps(evidence: readonly { part: string; photos: readonly number[] }[], report: Pick<PhotoModelSculptReport, 'parts' | 'merged'>, labelled: readonly { part: string; photos: readonly number[] }[]): string[] {
  const members = new Map<string, string[]>();
  for (const group of report.merged) members.set(group.keep, [...group.members]);
  const gaps: string[] = [];
  for (const part of report.parts.map((entry) => entry.name)) {
    const names = [part, ...(members.get(part) ?? [])];
    const shown = new Set(evidence.filter((entry) => names.includes(entry.part)).flatMap((entry) => entry.photos));
    if (shown.size === 0) continue;
    const zoomed = new Set(labelled.filter((entry) => names.some((name) => sameLoosely(name, entry.part))).flatMap((entry) => entry.photos));
    if (![...shown].some((photo) => zoomed.has(photo))) gaps.push(part);
  }
  return gaps;
}

/**
 * OC-34 (`sc-5g`): the parts none of whose evidence photos was enlarged at all, under any label. The zooms are made before the build, when its
 * part names do not exist, so `evidenceZoomGaps` refused every first finish of the smoke for a word; and nothing changed after it.
 */
export function evidenceUnseen(evidence: readonly { part: string; photos: readonly number[] }[], report: Pick<PhotoModelSculptReport, 'parts' | 'merged'>, zoomed: readonly number[]): string[] {
  const all = report.parts.map((entry) => entry.name);
  return evidenceZoomGaps(evidence, report, all.flatMap((name) => [name, ...(report.merged.find((group) => group.keep === name)?.members ?? [])]).map((part) => ({ part, photos: zoomed })));
}

// -------------------------------------------------------------------------------------------------------- C3 measure

export interface MeasureContext {
  photos: readonly { width: number; height: number }[];
  /** The declared size in millimetres. */
  size: { W: number; D: number; H: number };
  /**
   * OC-21: the agent's labelled zooms of earlier turns (`GateZooms.parts`, the same before and after the turn's tool uses
   * are answered): a thickness row's photo must have been zoomed for its part. Left out, that is not checked.
   */
  zoomed?: readonly { part: string; photos: readonly number[] }[];
  /** OC-27 `sc-4c`: read each part's shape and the profiles' part, height and points, and take `update: true`. */
  shape?: boolean;
  /**
   * OC-27 `sc-4c`: the accepted table an `update: true` is merged into (`work.gates.table` before the turn). The merge replaces
   * by key, so reading the same update against the table it already made gives the same table and answer.
   */
  previous?: MeasureTable | null;
  /** OC-29 B1 (`sc-4c`): the last refused table (`GateState.draft`); when given, an update merges into it instead of `previous`. */
  draft?: MeasureTable | null;
  /** OC-27 §5.0g (`sc-4d`, with `shape`): read the table's `joints` (an update without them keeps the last table's). */
  joints?: boolean;
  /** OC-27 D (§5.0h, `sc-4e`, with `joints`): read `marks` and solve the front camera; the set's frame-view photos (`photoFrameViewsOf`). */
  marks?: { views: readonly PhotoFrameView[] };
  /** OC-30 step 0 (`sc-4f`, S0.5): the `trim` kind, and a row refused for its kind or range in one line with the kinds that hold it. */
  sc4f?: boolean;
  /**
   * OC-27 §5.0i (`sc-4f`, with `marks`): a table sent again without `update` and without marks keeps the accepted table's marks
   * (`previous`; batch 1's M32 wiped its marks so).
   */
  keepMarks?: boolean;
}
const MEASURE_SCALE_TOLERANCE = 0.05;
const MEASURE_MAX_PARTS = 64;
const MEASURE_MAX_PROFILES = 16;
const MEASURE_MIN_POINTS = 8;
const MEASURE_MAX_POINTS = 200;
const MEASURE_PROFILE_COVER = 0.8;
const tolerance = (value: number, ratio: number): number => Math.max(10, ratio * value);

/** OC-27 `sc-4c`: the answers of the update form and of the shape values (texts of `measure`'s answer). */
export const MEASURE_SC4C_TEXT = {
  updateNone: 'update: true changes your last table, and there is none yet: send the whole table (scales, parts, profiles, thickness) without update.',
  /** OC-29 B1: a table refused for its content is kept as the draft an update merges into. */
  kept: 'Your table is kept: to fix these, send measure with update: true and only the rows or lists that change; the rest stays as you gave it.',
  updateLists: 'with update: true, each of scales, parts, profiles and thickness you give is a list (leave out the ones that do not change).',
  updated: (names: readonly string[]): string => `Update merged (${names.length > 0 ? names.slice(0, 24).join(', ') : 'nothing changed'}); the whole table was checked again. `,
  dropped: (lines: readonly string[]): string => `\nShape values not read (left out; the rest of the table stands):\n- ${lines.slice(0, 16).join('\n- ')}`,
  lacking: (parts: readonly string[]): string => `thickness: give a row for every board, panel, seat, backrest and cushion (a top board, its apron listed separately with its height, a seat, a backrest, a shelf, a panel; a soft one is not flat, give its shape too): ${parts.slice(0, 16).join(', ')}`,
} as const;

/** OC-27 §5.0g (`sc-4d`): `measure`'s answers about the joints. */
export const MEASURE_SC4D_TEXT = {
  jointsDropped: (lines: readonly string[]): string => `\nJoints not read (left out; the rest of the table stands):\n- ${lines.slice(0, JOINT_LINES_MAX).join('\n- ')}`,
  joints: (count: number): string => ` Joints (${count}): every build is checked against them.`,
  /** The field is optional, so the answer asks for it once the table stands (the tools JSON has no byte left for an imperative). */
  none: ' No joints yet: give them (measure update: true with joints) for every place two parts meet in the photos, such as a frame member '
    + 'against or flush with the body, a leg under it or a rolled edge on its wall; each is checked on every build.',
} as const;
const JOINT_LINES_MAX = 16;

/** OC-27 D (§5.0h, `sc-4e`): `measure`'s answers about the marks and the front camera (lines only, never a refusal). */
export const MEASURE_SC4E_TEXT = {
  marksDropped: (lines: readonly string[]): string => `\nMarks not read (left out; the rest of the table stands):\n- ${lines.slice(0, 16).join('\n- ')}`,
  fitted: (photo: number, marks: number, rmsMm: number): string => ` Front camera (photo ${photo}): fitted from ${marks} marks, ${mm(rmsMm)} mm off them on average. `
    + 'The first build after a fitted camera (once a round) and the reviewed build show the build\'s outline over that photo.',
  notFitted: (why: string): string => ` Front camera not fitted (${why}), so no outline over the front photo; correct the marks with measure (update: true) to get it.`,
  /** Optional field, so asked for once the table stands (as the joints). */
  none: ' No marks yet: to see your build\'s outline over the front photo, give marks (measure update: true with marks): 8 to 16 sharp points (each foot, '
    + 'joints, corners, the top\'s middle) in the front photo and in every other photo that shows them clearly.',
} as const;

/**
 * C3: `measure`'s input read and checked. The answer is a function of the input, the photos' sizes and the declared size
 * alone (OC-27 `sc-4c`: and, for an update, the accepted table it merges into), so the loop can recompute the same text when
 * it commits the turn later (after a build or a check).
 */
export function parseMeasureInput(input: unknown, ctx: MeasureContext): { table: MeasureTable | null; text: string; draft?: MeasureTable } {
  const errors: string[] = [];
  // OC-27 `sc-4c`: shape values that do not read, each left out with a line (never a refusal).
  const shapeDropped: string[] = [];
  // OC-27 §5.0g (`sc-4d`): joints that do not read, each left out with a line (never a refusal).
  const jointsDropped: string[] = [];
  // OC-27 D (§5.0h, `sc-4e`): marks that do not read, each left out with a line.
  const marksDropped: string[] = [];
  const answer = (text: string): string => `${shapeDropped.length > 0 ? `${text}${MEASURE_SC4C_TEXT.dropped(shapeDropped)}` : text}${jointsDropped.length > 0 ? MEASURE_SC4D_TEXT.jointsDropped(jointsDropped) : ''}`
    + (marksDropped.length > 0 ? MEASURE_SC4E_TEXT.marksDropped(marksDropped) : '');
  const no = (text: string) => ({ table: null, text: `Measurements not accepted:\n- ${text}` });
  // OC-27 `sc-4c` (item 4): `update: true` merges into the accepted table; each list is optional then.
  const update = ctx.shape === true && isRecord(input) && input.update === true;
  // OC-29 B1 (`sc-4c`): the last refused table is newer than the accepted one (accepting clears it), so an update merges into it.
  const previous = update ? ctx.draft ?? ctx.previous ?? null : null;
  if (update && !previous) return no(MEASURE_SC4C_TEXT.updateNone);
  if (update && [input.scales, input.parts, input.profiles, input.thickness].some((list) => list !== undefined && !Array.isArray(list))) return no(MEASURE_SC4C_TEXT.updateLists);
  if (!isRecord(input) || (!update && (!Array.isArray(input.scales) || !Array.isArray(input.parts)))) return no('measure needs scales and parts (and profiles, which may be empty).');
  const inScales: unknown[] = Array.isArray(input.scales) ? input.scales : [];
  const inParts: unknown[] = Array.isArray(input.parts) ? input.parts : [];
  if (inParts.length > MEASURE_MAX_PARTS || inScales.length > 64 || (Array.isArray(input.profiles) && input.profiles.length > MEASURE_MAX_PROFILES)) {
    return no(`at most ${MEASURE_MAX_PARTS} parts, 64 scales and ${MEASURE_MAX_PROFILES} profiles.`);
  }
  const count = ctx.photos.length;
  let scales: MeasureScale[] = [];
  for (const raw of inScales) {
    if (!isRecord(raw) || !int(raw.photo, 0, count - 1) || (raw.known !== 'W' && raw.known !== 'D' && raw.known !== 'H') || !finite(raw.px) || !finite(raw.mm_per_px) || raw.px <= 0 || raw.mm_per_px <= 0) {
      return no(`each scale needs photo (0 to ${count - 1}), known ("W", "D" or "H"), px and mm_per_px (numbers above 0).`);
    }
    scales.push({ photo: raw.photo, known: raw.known, px: raw.px, mmPerPx: raw.mm_per_px });
  }
  let parts: MeasureRow[] = [];
  for (const raw of inParts) {
    if (!isRecord(raw) || typeof raw.part !== 'string' || !NAME.test(raw.part) || ![raw.top_width_mm, raw.bottom_width_mm, raw.height_mm, raw.z0_mm].every(finite) || !Array.isArray(raw.photos)) {
      return no('each part needs part (its name), top_width_mm, bottom_width_mm, height_mm, z0_mm (numbers) and photos (photo numbers).');
    }
    // OC-23: which way it tapers, and its top and bottom width read in each photo.
    if (!isTaper(raw.taper)) return no(`${raw.part}: taper is "outward" (wider at its bottom than at its top), "inward" (narrower at its bottom) or "none".`);
    if (!Array.isArray(raw.widths) || raw.widths.length > MAX_WIDTH_READINGS) {
      return no(`${raw.part}: widths is a list of at most ${MAX_WIDTH_READINGS} readings, one per photo: [{photo, view ("front" or "side"), top_mm, bottom_mm}].`);
    }
    const widths: WidthReading[] = [];
    for (const reading of raw.widths) {
      if (!isRecord(reading) || !int(reading.photo, 0, count - 1) || !isWidthView(reading.view) || !finite(reading.top_mm) || !finite(reading.bottom_mm) || reading.top_mm <= 0 || reading.bottom_mm <= 0) {
        return no(`${raw.part}: each widths reading needs photo (0 to ${count - 1}), view ("front": the width along W, or "side": along D), top_mm and bottom_mm (numbers above 0).`);
      }
      widths.push({ photo: reading.photo, view: reading.view, topMm: reading.top_mm, bottomMm: reading.bottom_mm });
    }
    const row: MeasureRow = {
      part: raw.part, topMm: raw.top_width_mm as number, bottomMm: raw.bottom_width_mm as number, heightMm: raw.height_mm as number, z0Mm: raw.z0_mm as number,
      photos: photoList(raw.photos, count), single: raw.single === true, taper: raw.taper, widths,
    };
    if (ctx.shape) {
      // OC-27 `sc-4c`: the part's shape; a value that does not read is left out with a line.
      const read = shapeOfInput(raw, raw.part, { size: ctx.size, row });
      Object.assign(row, read.shape);
      shapeDropped.push(...read.dropped);
    }
    parts.push(row);
  }
  // OC-27 `sc-4c`: an update's rows replace the accepted ones of the same part (new parts are added).
  const changed = update ? [...parts.map((row) => row.part)] : [];
  if (previous) parts = mergeByKey(previous.parts, parts, (row) => row.part);
  let profiles: MeasureProfile[] = [];
  for (const raw of Array.isArray(input.profiles) ? input.profiles : []) {
    if (!isRecord(raw) || typeof raw.edge !== 'string' || !NAME.test(raw.edge) || !finite(raw.length_mm) || !Array.isArray(raw.points) || !Array.isArray(raw.photos)) {
      return no('each profile needs edge (its name), length_mm, photos and points ([along_mm, depth_mm] pairs).');
    }
    // OC-22: a symmetric profile names its part and traces one half (the part's build is checked for mirror symmetry).
    const symmetric = raw.symmetric === true;
    if (raw.symmetric !== undefined && typeof raw.symmetric !== 'boolean') return no(`profile ${raw.edge}: symmetric is true or false.`);
    if (symmetric && (typeof raw.part !== 'string' || !NAME.test(raw.part))) return no(`profile ${raw.edge}: a symmetric profile needs part (the name of the part whose edge it is).`);
    const points = raw.points.filter((point): point is [number, number] => Array.isArray(point) && point.length === 2 && point.every(finite));
    if (points.length !== raw.points.length) return no(`profile ${raw.edge}: every point is a pair of numbers [along_mm, depth_mm].`);
    if (points.length < MEASURE_MIN_POINTS || points.length > MEASURE_MAX_POINTS) errors.push(`profile ${raw.edge}: ${points.length} points; trace it with ${MEASURE_MIN_POINTS} to ${MEASURE_MAX_POINTS}`);
    else {
      const along = points.map((point) => point[0]);
      const covered = Math.max(...along) - Math.min(...along);
      // A symmetric profile's points cover its half: from the end (along 0) to the centre (along length/2).
      const traced = symmetric ? raw.length_mm / 2 : raw.length_mm;
      if (!(raw.length_mm > 0) || covered < MEASURE_PROFILE_COVER * traced) {
        errors.push(`profile ${raw.edge}: the points cover ${mm(covered)} of its ${symmetric ? `half of ${mm(traced)}` : mm(raw.length_mm)} mm; trace at least ${Math.round(MEASURE_PROFILE_COVER * 100)} % of the ${symmetric ? 'half' : 'edge'}`);
      } else if (symmetric && (Math.min(...along) < -tolerance(traced, 0.05) || Math.max(...along) > traced + tolerance(traced, 0.05))) {
        errors.push(`profile ${raw.edge}: a symmetric profile traces one half only, along 0 (the edge's end) to ${mm(traced)} (its centre); mirror the other half in Python`);
      }
    }
    const part = symmetric ? raw.part as string : null;
    if (part !== null && !parts.some((row) => sameLoosely(row.part, part))) errors.push(`profile ${raw.edge}: its part ${part} is not a part of the table; name the part (as in parts) whose edge it is`);
    // OC-27 `sc-4c`: any profile may name its part (one not in the table is read without it) and the height it was traced at;
    // its points are kept, resampled to at most 64.
    const extra: Partial<MeasureProfile> = {};
    if (ctx.shape) {
      extra.pointsMm = resamplePoints(points);
      if (part === null && raw.part !== undefined) {
        if (typeof raw.part === 'string' && NAME.test(raw.part) && parts.some((row) => sameLoosely(row.part, raw.part as string))) extra.part = raw.part;
        else shapeDropped.push(SHAPE_DROPPED.profilePart(raw.edge, typeof raw.part === 'string' ? raw.part.slice(0, 64) : String(raw.part).slice(0, 16)));
      }
      if (raw.z_mm !== undefined) {
        if (finite(raw.z_mm) && raw.z_mm >= -10 && raw.z_mm <= ctx.size.H + tolerance(ctx.size.H, 0.02)) extra.zMm = Math.round(raw.z_mm * 10) / 10;
        else shapeDropped.push(SHAPE_DROPPED.profileZ(raw.edge, ctx.size.H));
      }
    }
    profiles.push({ edge: raw.edge, points: points.length, photos: photoList(raw.photos, count), ...(part !== null ? { symmetric: true as const, part } : {}), ...extra });
  }
  if (previous) {
    changed.push(...profiles.map((profile) => profile.edge));
    profiles = mergeByKey(previous.profiles, profiles, (profile) => profile.edge);
  }
  if (parts.length === 0) errors.push('no parts: give a row for every visible part');

  // OC-21 A2: the thickness of every flat part, read edge-on in a photo zoomed for that part, within its kind's range.
  if (input.thickness !== undefined && (!Array.isArray(input.thickness) || input.thickness.length > MEASURE_MAX_PARTS)) return no(`thickness is a list of at most ${MEASURE_MAX_PARTS} rows.`);
  let thickness: ThicknessRow[] = [];
  for (const raw of Array.isArray(input.thickness) ? input.thickness : []) {
    // OC-30 step 0: `trim` is an sc-4f kind; before it, the row is refused as any unknown kind (the same text).
    if (!isRecord(raw) || typeof raw.part !== 'string' || !NAME.test(raw.part) || !isThicknessKind(raw.kind) || (raw.kind === 'trim' && !ctx.sc4f) || !finite(raw.thickness_mm) || !int(raw.photo, 0, count - 1) || !isThicknessMethod(raw.method)) {
      return no(`each thickness row needs part (its name), kind (${Object.keys(THICKNESS_KINDS).join(', ')}), thickness_mm (a number), photo (0 to ${count - 1}) and method (edge_on, side_view or hidden).`);
    }
    thickness.push({ part: raw.part, kind: raw.kind, thicknessMm: raw.thickness_mm, photo: raw.photo, method: raw.method });
  }
  if (previous) {
    // The rest of the update merged, then the whole table checked again below (item 4).
    changed.push(...new Set(thickness.map((row) => `${row.part} thickness`)), ...scales.map((scale) => `scale ${scale.known} of photo ${scale.photo}`));
    // Review of step 2: a photo may hold one scale per known side (W, D, H), so a scale's key is its photo and side; a part's
    // thickness rows are replaced together (its identity is the part: no stale row of the part is left beside the new one).
    thickness = replaceByKey(previous.thickness, thickness, (row) => row.part);
    scales = mergeByKey(previous.scales, scales, (scale) => `${scale.photo}:${scale.known}`);
    if (parts.length > MEASURE_MAX_PARTS || scales.length > 64 || profiles.length > MEASURE_MAX_PROFILES || thickness.length > MEASURE_MAX_PARTS) {
      return no(`at most ${MEASURE_MAX_PARTS} parts, 64 scales and ${MEASURE_MAX_PROFILES} profiles.`);
    }
  }
  for (const row of thickness) {
    // The kind is held to the part's name: a part named top is a top (or glass), never "other" or an apron.
    const allowed = kindsForName(row.part, ctx.sc4f === true);
    const range = THICKNESS_RANGES[row.kind];
    const outside = row.thicknessMm < range.min || row.thicknessMm > range.max;
    if (ctx.sc4f && (!allowed.includes(row.kind) || outside)) errors.push(kindLine(row, allowed, range, outside));
    else {
      if (!allowed.includes(row.kind)) errors.push(`${row.part}: kind ${row.kind} does not fit its name; use ${allowed.join(' or ')}`);
      if (outside) {
        errors.push(`${row.part}: a thickness of ${mm(row.thicknessMm)} mm is outside ${range.min}–${range.max} mm for ${range.label}; measure it again edge-on, at the part's own edge, with a scale at the same depth`);
      }
    }
    // A hidden edge cannot be zoomed: a typical value needs no zoom of it.
    if (row.method !== 'hidden' && ctx.zoomed && !ctx.zoomed.some((entry) => sameLoosely(entry.part, row.part) && entry.photos.includes(row.photo))) {
      errors.push(`${row.part}: thickness from photo ${row.photo}, which you have not zoomed for this part; zoom its edge there (give the zoom its part) and measure again`);
    }
  }
  // Matched by the same name (a row for `top` does not cover `top_apron`).
  const lacking = parts.filter((part) => isFlatRow(part) && !thickness.some((row) => sameName(row.part, part.part))).map((part) => part.part);
  if (lacking.length > 0) {
    // OC-27 `sc-4c` (item 1): a seat or a cushion is not called flat.
    errors.push(ctx.shape ? MEASURE_SC4C_TEXT.lacking(lacking)
      : `thickness: give a row for every flat part (a top board, its apron listed separately with its height, a seat, a backrest, a shelf, a panel): ${lacking.slice(0, 16).join(', ')}`);
  }

  // Every scale is the declared size over its pixels; and its pixels fit in the photo.
  for (const scale of scales) {
    const expected = ctx.size[scale.known] / scale.px;
    const photo = ctx.photos[scale.photo]!;
    if (scale.px > Math.hypot(photo.width, photo.height)) errors.push(`scale of photo ${scale.photo}: ${mm(scale.px)} px is more than the photo's diagonal (${photo.width}x${photo.height})`);
    else if (Math.abs(expected - scale.mmPerPx) > MEASURE_SCALE_TOLERANCE * scale.mmPerPx) {
      errors.push(`scale of photo ${scale.photo}: ${scale.known} ${mm(ctx.size[scale.known])} mm over ${mm(scale.px)} px is ${expected.toFixed(3)} mm per px, not ${scale.mmPerPx}`);
    }
  }
  const scaled = new Set(scales.map((scale) => scale.photo));
  const used = [...new Set([...parts.flatMap((part) => [...part.photos, ...(part.widths ?? []).map((reading) => reading.photo)]), ...profiles.flatMap((profile) => profile.photos)])].sort((a, b) => a - b);
  const unscaled = used.filter((photo) => !scaled.has(photo));
  if (unscaled.length > 0) errors.push(`give a scale for every photo you measured in: ${unscaled.join(', ')}`);

  // A part may run diagonally across the footprint (a brace, a rail): up to the footprint's diagonal.
  const widest = Math.hypot(ctx.size.W, ctx.size.D);
  for (const part of parts) {
    if (!(part.topMm > 0) || !(part.bottomMm > 0) || !(part.heightMm > 0)) errors.push(`${part.part}: top_width_mm, bottom_width_mm and height_mm must be above 0 (measure the top and the bottom separately)`);
    if (part.photos.length < 2 && !part.single) errors.push(`${part.part}: measure it in at least two photos, or say single: true if only one photo shows it`);
    if (Math.max(part.topMm, part.bottomMm) > widest + tolerance(widest, 0.02)) errors.push(`${part.part}: a width of ${mm(Math.max(part.topMm, part.bottomMm))} mm is more than the product's diagonal of ${mm(widest)} mm`);
    if (part.z0Mm < -10 || part.z0Mm + part.heightMm > ctx.size.H + tolerance(ctx.size.H, 0.02)) errors.push(`${part.part}: z ${mm(part.z0Mm)}..${mm(part.z0Mm + part.heightMm)} mm is outside 0..${mm(ctx.size.H)} mm`);
    if (part.topMm > 0 && part.bottomMm > 0 && part.taper && part.widths) errors.push(...taperRowErrors({ ...part, taper: part.taper, widths: part.widths }));
  }
  if (parts.length > 0) {
    const top = Math.max(...parts.map((part) => part.z0Mm + part.heightMm));
    const bottom = Math.min(...parts.map((part) => part.z0Mm));
    const slack = tolerance(ctx.size.H, 0.02);
    if (Math.abs(top - ctx.size.H) > slack || Math.abs(bottom) > slack) {
      errors.push(`the parts reach z ${mm(bottom)}..${mm(top)} mm, the declared height is 0..${mm(ctx.size.H)} mm. The declared size is correct: if your measurements do not add up to it, `
        + 'your reading of the perspective is wrong; measure again in a straight-on photo. Never scale one axis to fit');
    }
  }
  // OC-27 §5.0g (`sc-4d`): the declared joints, against the merged table's parts; an update without them keeps the last list.
  let joints: Joint[] = [];
  if (ctx.shape && ctx.joints) {
    if (input.joints !== undefined) {
      const read = jointsOfInput(input.joints, parts.map((row) => row.part), sameLoosely);
      jointsDropped.push(...read.dropped);
      // An update replaces the list; one whose entries all fail to read keeps the last list (a typo never wipes it).
      if (previous && read.joints.length === 0) joints = previous.joints ?? [];
      else {
        joints = read.joints;
        if (previous) changed.push('joints');
      }
    } else if (previous) joints = previous.joints ?? [];
  }
  // OC-27 D (§5.0h, `sc-4e`): the marks (an update with them replaces the list, one whose entries all fail keeps the last), and
  // the front camera solved from them, never from the table.
  let marks: MarkPoint[] = [];
  if (ctx.shape && ctx.joints && ctx.marks) {
    const kept = previous ?? (ctx.keepMarks ? ctx.previous ?? null : null);
    if (input.marks !== undefined) {
      const read = marksOfInput(input.marks, ctx.photos);
      marksDropped.push(...read.dropped);
      if (kept && read.points.length === 0) marks = kept.marks ?? [];
      else {
        marks = read.points;
        if (previous) changed.push('marks');
      }
    } else if (kept) marks = kept.marks ?? [];
  }
  // Solved only for a table that stands (a draft's camera is never used; the next update solves again).
  const fitted = marks.length > 0 && ctx.marks && errors.length === 0 ? frontCameraOf(marks, ctx.marks.views, ctx.photos, ctx.size) : null;
  const withJoints = { ...(joints.length > 0 ? { joints } : {}), ...(marks.length > 0 ? { marks } : {}), ...(fitted && 'camera' in fitted ? { camera: fitted.camera } : {}) };
  const marksText = !(ctx.shape && ctx.joints && ctx.marks) ? '' : !fitted ? MEASURE_SC4E_TEXT.none
    : 'camera' in fitted ? MEASURE_SC4E_TEXT.fitted(fitted.camera.photo, fitted.camera.marks, fitted.camera.rmsMm) : MEASURE_SC4E_TEXT.notFitted(fitted.why);
  if (errors.length > 0) {
    const refused = answer(`Measurements not accepted:\n- ${errors.slice(0, 24).join('\n- ')}`);
    // OC-29 B1 (`sc-4c`): the refused table (merged, for an update) is kept as the draft the next update merges into.
    if (!ctx.shape || parts.length === 0) return { table: null, text: refused };
    return { table: null, text: `${refused}\n${MEASURE_SC4C_TEXT.kept}`, draft: { scales, parts, profiles, thickness, ...withJoints } };
  }
  const single = parts.filter((part) => part.single).map((part) => part.part);
  return {
    table: { scales, parts, profiles, thickness, ...withJoints },
    text: answer(`${previous ? MEASURE_SC4C_TEXT.updated(changed) : ''}Measurements accepted: ${parts.length} parts, ${scales.length} scales, ${profiles.length} profiles, ${thickness.length} thicknesses${single.length > 0 ? ` (single-photo: ${single.join(', ')})` : ''}. `
      + 'Build to them; every build is compared with this table.'
      + acceptedObligations({ parts, profiles })
      + (ctx.shape && ctx.joints ? (joints.length > 0 ? MEASURE_SC4D_TEXT.joints(joints.length) : MEASURE_SC4D_TEXT.none) : '')
      + marksText),
  };
}

/**
 * OC-30 step 0 (`sc-4f`, S0.5): a thickness row refused for its kind, its range or both, in one line with the kinds that fit
 * its name and hold its value (batch 1: M19's `top_band` took three `measure` calls, apron -> other -> glass; M32's `seat_base`
 * two), or saying that none does.
 */
function kindLine(row: ThicknessRow, allowed: readonly (keyof typeof THICKNESS_RANGES)[], range: { min: number; max: number; label: string }, outside: boolean): string {
  const why = [
    ...(allowed.includes(row.kind) ? [] : [`kind ${row.kind} does not fit its name`]),
    ...(outside ? [`${mm(row.thicknessMm)} mm is outside ${range.min}–${range.max} mm for ${range.label}`] : []),
  ].join(', and ');
  const named = (kind: keyof typeof THICKNESS_RANGES) => `${kind} (${THICKNESS_RANGES[kind].min}–${THICKNESS_RANGES[kind].max} mm)`;
  const fitting = allowed.filter((kind) => row.thicknessMm >= THICKNESS_RANGES[kind].min && row.thicknessMm <= THICKNESS_RANGES[kind].max);
  return fitting.length > 0
    ? `${row.part}: ${why}; use ${fitting.map(named).join(' or ')}, which hold ${mm(row.thicknessMm)} mm`
    : `${row.part}: ${why}; no kind that fits its name (${allowed.map(named).join(', ')}) holds ${mm(row.thicknessMm)} mm: measure it again edge-on, at the part's own edge, `
      + 'with a scale at the same depth (a part on a base or a frame is two rows)';
}

/**
 * What an accepted table asks of every build, as its acceptance says it (OC-22 mirror symmetry, OC-23 tapers): each sentence
 * starts with a space; nothing when the table asks neither. OC-29 E: the build phase's seed carries the same sentences.
 */
export function acceptedObligations(table: Pick<MeasureTable, 'parts' | 'profiles'>): string {
  const tapered = table.parts.filter((part) => part.taper && part.taper !== 'none').map((part) => `${part.part} ${part.taper}`);
  const mirrored = [...new Set(table.profiles.flatMap((profile) => (profile.symmetric && profile.part ? [profile.part] : [])))];
  return (mirrored.length > 0 ? ` Mirror-symmetric (one half measured; mirror it in Python, every build is checked): ${mirrored.join(', ')}.` : '')
    + (tapered.length > 0 ? ` Tapered (build its sides sloped from its top to its bottom width; every build is checked): ${tapered.slice(0, 16).join(', ')}.` : '');
}

/** C3 after a build: the table rows the build does not follow (z-range off by more than max(10 mm, 10 %)), or names that are not parts. */
export function measureDeltas(table: MeasureTable, report: Pick<PhotoModelSculptReport, 'parts' | 'merged'>): string[] {
  const lines: string[] = [];
  const kept = new Map<string, string>();
  for (const group of report.merged) for (const member of group.members) kept.set(member, group.keep);
  for (const row of table.parts) {
    const name = report.parts.find((part) => part.name === row.part)?.name ?? kept.get(row.part) ?? report.parts.find((part) => sameLoosely(part.name, row.part))?.name;
    const part = name ? report.parts.find((entry) => entry.name === name) : undefined;
    if (!part) {
      lines.push(`${row.part}: no part of the build has this name`);
      continue;
    }
    const z0 = part.bboxMin[2], height = part.bboxMax[2] - part.bboxMin[2];
    const off: string[] = [];
    if (Math.abs(z0 - row.z0Mm) > Math.max(10, 0.1 * Math.max(row.heightMm, 1))) off.push(`starts at z ${mm(z0)}, measured ${mm(row.z0Mm)}`);
    if (Math.abs(height - row.heightMm) > Math.max(10, 0.1 * row.heightMm)) off.push(`is ${mm(height)} high, measured ${mm(row.heightMm)}`);
    if (off.length > 0) lines.push(`${row.part} ${off.join(' and ')} mm`);
  }
  return lines;
}

/**
 * OC-29 E (lean, architect review B): the accepted table as the build phase's first message carries it, so the new
 * conversation builds from all of it: the part rows and thicknesses (`tableText`), the scales, each profile with its part,
 * height and traced points ([along_mm, depth_mm], as measure takes them), and what acceptance asked of every build
 * (`acceptedObligations`). `tableText` itself stays the reviewer's.
 */
export function seedTableText(table: MeasureTable): string {
  const profile = (row: MeasureProfile): string => `- ${row.edge}${row.part ? ` (part ${row.part})` : ''}${row.symmetric ? ', mirror-symmetric: the points trace one half, from the edge\'s end (along 0) to its centre' : ''}`
    + `${row.zMm !== undefined ? `, traced at z ${mm(row.zMm)} mm` : ''}; photos ${row.photos.join(', ') || 'none'}; `
    + (row.pointsMm && row.pointsMm.length > 0 ? `points [along_mm, depth_mm]: ${row.pointsMm.map(([along, depth]) => `[${mm(along)}, ${mm(depth)}]`).join(' ')}` : `${row.points} points (not kept)`);
  const obligations = acceptedObligations(table).trim();
  return [
    tableText(table),
    ...(table.scales.length > 0 ? ['Scales:', ...table.scales.map((row) => `- photo ${row.photo}: ${row.known} over ${mm(row.px)} px, ${row.mmPerPx} mm per px`)] : []),
    ...(table.profiles.length > 0 ? ['Profiles:', ...table.profiles.map(profile)] : []),
    ...(obligations === '' ? [] : [obligations]),
  ].join('\n');
}

/** The table as the reviewer reads it (C7.2). */
export function tableText(table: MeasureTable): string {
  return [
    ...table.parts.map((row) => `- ${row.part}: top width ${mm(row.topMm)}, bottom width ${mm(row.bottomMm)}, height ${mm(row.heightMm)}, from z ${mm(row.z0Mm)} mm; photos ${row.photos.join(', ') || 'none'}${row.single ? ' (one photo only)' : ''}`
      + (row.taper ? `; taper ${row.taper}` : '')
      + (row.widths && row.widths.length > 0 ? ` (read: ${row.widths.map((reading) => `photo ${reading.photo} ${reading.view} ${mm(reading.topMm)} -> ${mm(reading.bottomMm)}`).join(', ')})` : '')
      // OC-27 `sc-4c`: the row's shape (nothing for a row without one).
      + shapeText(row)),
    ...(table.thickness ?? []).map((row) => `- ${row.part} (${row.kind}): ${row.kind === 'apron' ? 'height' : 'thickness'} ${mm(row.thicknessMm)} mm, photo ${row.photo}, ${row.method === 'hidden' ? 'not visible in any photo (a typical value)' : row.method}`),
    // OC-27 §5.0g (`sc-4d`): the declared joints (only an sc-4d table has them).
    ...(table.joints ?? []).map((joint) => `- joint: ${jointLabel(joint)}`),
  ].join('\n');
}

// --------------------------------------------------------------------------------------------------- C4, C7 reviewer

const OVERALL_WORDS = new Set(['overall', 'whole', 'total', 'entire', 'outer', 'outside', 'bounding', 'general']);
/** Words that name the product itself, never one of its parts ("table height", "total height of the product"). */
const THING_WORDS = new Set(['the', 'of', 'its', 'product', 'model', 'table', 'item', 'piece', 'furniture', 'unit', 'object']);
/** C4: a reviewer difference about the product's overall size (which is the vendor's and correct): dropped. */
export function isOverallSizePart(part: unknown): boolean {
  if (typeof part !== 'string') return false;
  const words = part.toLowerCase().replace(/[^a-z ]/g, ' ').split(' ').filter((word) => word.length > 0);
  const whole = words.some((word) => OVERALL_WORDS.has(word));
  const rest = words.filter((word) => !OVERALL_WORDS.has(word) && !THING_WORDS.has(word));
  if (rest.length === 0) return whole;
  return rest.length === 1 && /^(size|height|width|depth|dimensions?|proportions?|box|scale|footprint)$/.test(rest[0]!);
}

/** The first JSON object of a reviewer's answer, or null. */
function answerObject(answer: string): Record<string, unknown> | null {
  const start = answer.indexOf('{');
  const end = answer.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const value: unknown = JSON.parse(answer.slice(start, end + 1));
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

/** C4: the answer without its overall-size differences (re-serialised only when something was dropped). */
export function dropOverallSizeDifferences(answer: string): { answer: string; dropped: number } {
  const value = answerObject(answer);
  if (!value) return { answer, dropped: 0 };
  let dropped = 0;
  const out: Record<string, unknown> = { ...value };
  for (const key of ['differences', 'parts'] as const) {
    const list = value[key];
    if (!Array.isArray(list)) continue;
    const kept = list.filter((item) => !(isRecord(item) && isOverallSizePart(item.part) && (key === 'differences' || item.verdict !== 'ok')));
    dropped += list.length - kept.length;
    out[key] = kept;
  }
  return dropped > 0 ? { answer: JSON.stringify(out), dropped } : { answer, dropped: 0 };
}

/**
 * OC-21 A3: the code's thickness differences joined to the reviewer's answer, always (a reviewer's own difference for the
 * same part may be about its shape, not its thickness). An answer that does not read gets them as a JSON line after it.
 */
export function withCodeDifferences(answer: string, code: readonly { part: string; model: string; fix: string }[]): string {
  const entries = code.map((entry) => ({ part: entry.part, photos: '', evidence: 'measured in code through the model', model: entry.model, fix: entry.fix }));
  const value = answerObject(answer);
  if (!value) return `${answer}\n${JSON.stringify({ differences: entries })}`;
  const listed = Array.isArray(value.differences) ? value.differences : [];
  return JSON.stringify({ ...value, differences: [...listed, ...entries] });
}

const named = (item: unknown): string | null => (typeof item === 'string' ? item : isRecord(item) && typeof item.part === 'string' ? item.part : null);

/**
 * C7.2: what escalation counts of a part-by-part answer: its differences, or the distinct parts its `differs` verdicts,
 * `missing` and `invented` entries name, whichever is more (a reviewer that lists a part in both is counted once). Parts
 * changed on purpose (a revision) do not count. Null when the answer does not read.
 */
export function reviewCount(answer: string, onPurpose: readonly string[] = []): number | null {
  const value = answerObject(answer);
  // A part-by-part answer that left out its differences list still counts its verdicts.
  if (!value || !(Array.isArray(value.differences) || Array.isArray(value.parts))) return null;
  const listed = Array.isArray(value.differences) ? value.differences : [];
  const skip = (name: string | null) => name !== null && onPurpose.some((own) => own.trim().toLowerCase() === name.trim().toLowerCase());
  const differences = listed.filter((item) => !skip(named(item)));
  const named3 = [
    ...(Array.isArray(value.parts) ? value.parts.filter((item) => isRecord(item) && item.verdict === 'differs') : []),
    ...(Array.isArray(value.missing) ? value.missing : []),
    ...(Array.isArray(value.invented) ? value.invented : []),
  ].map(named).filter((name): name is string => name !== null && !skip(name));
  const distinct: string[] = [];
  for (const name of named3) if (!distinct.some((other) => sameLoosely(other, name))) distinct.push(name);
  return Math.max(differences.length, distinct.length);
}

/**
 * C7.2 (architect review): the reviewer's answer as the agent's tool result: differences first, then missing and invented,
 * then only the `differs` verdicts (an `ok` verdict tells the agent nothing), so the 8 000-character cut keeps what matters.
 * An answer that does not read is kept as it is.
 */
export function agentReviewCopy(answer: string): string {
  const value = answerObject(answer);
  if (!value) return answer;
  const { differences, missing, invented, parts, ...rest } = value;
  return JSON.stringify({
    differences: Array.isArray(differences) ? differences : [], missing: Array.isArray(missing) ? missing : [], invented: Array.isArray(invented) ? invented : [],
    parts: Array.isArray(parts) ? parts.filter((item) => !(isRecord(item) && item.verdict === 'ok')) : [], ...rest,
  });
}

/** C7.2: the reviewer's zooms that coverage asks for: one per part, at most 8. */
export const reviewerZoomsNeeded = (parts: number): number => Math.min(parts, 8);

/** C7.2: why a reviewer's final answer is asked again (parts it skipped, too few zooms), or null. */
export function reviewerAnswerGaps(answer: string, parts: readonly string[], zooms: number): string | null {
  const value = answerObject(answer);
  const listed = value && Array.isArray(value.parts) ? value.parts.map(named).filter((name): name is string => name !== null) : [];
  const skipped = parts.filter((part) => !listed.some((name) => sameLoosely(name, part)));
  const need = reviewerZoomsNeeded(parts.length);
  const lines: string[] = [];
  if (skipped.length > 0) lines.push(`your answer has no verdict for these parts: ${skipped.slice(0, 16).join(', ')}`);
  if (zooms < need) lines.push(`you zoomed ${zooms} regions for ${parts.length} parts; zoom at least ${need}, one per part`);
  if (lines.length === 0) return null;
  return `Not complete: ${lines.join('; ')}. Zoom into the original photos to verify, then answer again with the JSON only, a verdict for every part.`;
}

// ------------------------------------------------------------------------------------------------------- C9, C10, C11

const PATTERNED = /wood|walnut|oak|(^|[^a-z])ash([^a-z]|$)|beech|teak|pine|maple|cherry|birch|elm|mahogany|rattan|cane|wicker|veneer|fabric|linen|velvet|boucl|cotton|wool|textile|upholster|leather|suede|stone|marble|travertine|granite|terrazzo|slate|onyx/i;

/** C9: the build's materials whose names say a patterned material, with no swatch and not listed as plain. */
export function patternedWithoutSwatch(materials: readonly string[], swatches: readonly { material: string }[], plain: readonly string[]): string[] {
  return materials.filter((material) => PATTERNED.test(material) && !swatches.some((swatch) => swatch.material === material) && !plain.includes(material));
}

/**
 * OC-21c (`sc-3`): the swatch size rule. A swatch region must be at least `SWATCH_MIN_REGION_PX` on its shorter side in
 * original pixels, and the texture made of it at least `SWATCH_MIN_TEXTURE_EDGE` on its longer edge (the tile is 0.8 of
 * the region, `SWATCH_BAND`, and never enlarged). Both are for a photo of at least `SWATCH_FULL_PHOTO_SHORT` on its short
 * side; a smaller photo scales both by its short side over that (a 768 px photo: 300 and 256). A square region needs
 * `SWATCH_ADVISED_REGION_PX` (0.8 × 640 = 512) to pass both, so the texts advise that size.
 */
export const SWATCH_MIN_REGION_PX = 600;
export const SWATCH_MIN_TEXTURE_EDGE = 512;
export const SWATCH_ADVISED_REGION_PX = 640;
export const SWATCH_FULL_PHOTO_SHORT = 1536;
/** The photo's factor for the swatch size rule (at most 1); null for a photo of unknown size (no rule then). */
export function swatchSizeFactor(photo: { width: number; height: number } | undefined): number | null {
  const short = photo ? Math.min(photo.width, photo.height) : 0;
  return short > 0 ? Math.min(1, short / SWATCH_FULL_PHOTO_SHORT) : null;
}
/** The rule's three sizes for a photo, rounded to whole pixels; null for a photo of unknown size. */
export function swatchMinimums(photo: { width: number; height: number } | undefined): { region: number; advised: number; edge: number } | null {
  const f = swatchSizeFactor(photo);
  return f === null ? null : { region: Math.round(SWATCH_MIN_REGION_PX * f), advised: Math.ceil(SWATCH_ADVISED_REGION_PX * f), edge: Math.round(SWATCH_MIN_TEXTURE_EDGE * f) };
}
/**
 * The swatches whose region, clamped to its photo, is under the photo's minimum on its shorter side (`sizes` by photo
 * index). Every candidate is held to it: FINISH uses the first that passes the guards, which may be a small one.
 */
export function smallSwatchRegions<T extends { photo: number; x0: number; y0: number; x1: number; y1: number }>(swatches: readonly T[], sizes: readonly { width: number; height: number }[]): T[] {
  return swatches.filter((swatch) => {
    const size = sizes[swatch.photo];
    const min = swatchMinimums(size);
    if (!size || !min) return false;
    const w = Math.min(swatch.x1, size.width) - Math.max(swatch.x0, 0);
    const h = Math.min(swatch.y1, size.height) - Math.max(swatch.y0, 0);
    return Math.min(w, h) < min.region;
  });
}
/**
 * OC-30 step 2 (`sc-4h`, §5.0i 1(b)): a print's swatch box that cannot be used, or null: under `PRINT_SWATCH_MIN_PX` on its shorter
 * side, or on an overview photo over `PRINT_SWATCH_OVERVIEW_SHARE` of the photo's short side (the batch's bad boxes were 0.42 to
 * 0.59). Other materials take no swatch, so the rule costs no turn on a product without a print.
 */
export const PRINT_SWATCH_MIN_PX = 120;
export const PRINT_SWATCH_OVERVIEW_SHARE = 0.4;
export function printSwatchFault(swatch: { photo: number; x0: number; y0: number; x1: number; y1: number }, sizes: readonly { width: number; height: number }[], closeUps: readonly number[]): 'small' | 'large' | null {
  const size = sizes[swatch.photo];
  const f = swatchSizeFactor(size);
  if (!size || f === null) return null;
  const side = Math.min(Math.min(swatch.x1, size.width) - Math.max(swatch.x0, 0), Math.min(swatch.y1, size.height) - Math.max(swatch.y0, 0));
  if (side < PRINT_SWATCH_MIN_PX * f) return 'small';
  return !closeUps.includes(swatch.photo) && side > PRINT_SWATCH_OVERVIEW_SHARE * Math.min(size.width, size.height) ? 'large' : null;
}
/** The photos of the round (by index) whose slot is CLOSEUP. */
export const closeUpPhotos = (slots: readonly (string | null | undefined)[]): number[] => slots.flatMap((slot, index) => (slot === 'CLOSEUP' ? [index] : []));

const namesOf = (value: unknown): string[] => (Array.isArray(value) ? [...new Set(value.filter((name): name is string => typeof name === 'string' && NAME.test(name)))].slice(0, 16) : []);
/** OC-22: a revision's `finish` names the parts it mirrored (`symmetric`), read loosely: names only. */
export const symmetricOf = (input: unknown): string[] => (isRecord(input) ? namesOf(input.symmetric) : []);
/** OC-22: the parts of the table's symmetric profiles. */
export const tableSymmetricParts = (table: MeasureTable | null): string[] => [...new Set((table?.profiles ?? []).flatMap((profile) => (profile.symmetric && profile.part ? [profile.part] : [])))];

/** C9: `finish`'s optional `plain` list (`sc-3`), read loosely: names only. */
export function plainOf(input: unknown): string[] {
  return isRecord(input) && Array.isArray(input.plain) ? input.plain.filter((name): name is string => typeof name === 'string' && NAME.test(name)).slice(0, 16) : [];
}

export const FORMA_ERROR_CLASSES = ['NON_MANIFOLD', 'EXPECTED_MESH', 'EMPTY', 'OTHER'] as const;
export type FormaErrorClass = (typeof FORMA_ERROR_CLASSES)[number];
/** C10: a failed build's error, as a closed class (the message itself is never kept in `work`). */
export function formaErrorClass(message: string | null | undefined): FormaErrorClass {
  const text = message ?? '';
  if (/non-?manifold|overlap|coplanar/i.test(text)) return 'NON_MANIFOLD';
  if (/expected mesh/i.test(text)) return 'EXPECTED_MESH';
  if (/empty/i.test(text)) return 'EMPTY';
  return 'OTHER';
}

/** C8: the build's optional `responses`, counted (the text is never kept). */
export function responsesOf(input: unknown): { apply: number; reject: number } | null {
  if (!isRecord(input) || !Array.isArray(input.responses)) return null;
  let apply = 0, reject = 0;
  for (const raw of input.responses.slice(0, 64)) {
    if (!isRecord(raw)) continue;
    if (raw.action === 'apply') apply += 1;
    else if (raw.action === 'reject') reject += 1;
  }
  return { apply, reject };
}

type Point = [number, number];
const cross = (o: Point, a: Point, b: Point): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
function hull(points: Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (sorted.length <= 2) return sorted;
  const lower: Point[] = [], upper: Point[] = [];
  for (const point of sorted) {
    while (lower.length >= 2 && cross(lower.at(-2)!, lower.at(-1)!, point) <= 0) lower.pop();
    lower.push(point);
  }
  for (const point of [...sorted].reverse()) {
    while (upper.length >= 2 && cross(upper.at(-2)!, upper.at(-1)!, point) <= 0) upper.pop();
    upper.push(point);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}
function segmentDistance(p: Point, a: Point, b: Point): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const length = dx * dx + dy * dy;
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}
export const AGENT_FLOOR_CONTACT_MM = 2;

/**
 * C11 (architect review): whether a revision left what stands on the floor as the base had it (the same floor parts, each
 * within 5 mm in x and y): the stability check is then skipped, the vendor accepted the base as it stands.
 */
export function sameFloorParts(base: readonly { name: string; min: readonly number[]; max: readonly number[] }[], report: Pick<PhotoModelSculptReport, 'parts'>): boolean {
  const before = base.filter((part) => part.min[2]! <= AGENT_FLOOR_CONTACT_MM);
  const now = report.parts.filter((part) => part.bboxMin[2] <= AGENT_FLOOR_CONTACT_MM);
  if (before.length !== now.length) return false;
  const near = (a: number, b: number) => Math.abs(a - b) <= AGENT_STABILITY_TOLERANCE_MM;
  return now.every((part) => before.some((old) => old.name === part.name && [0, 1].every((axis) => near(old.min[axis]!, part.bboxMin[axis]!) && near(old.max[axis]!, part.bboxMax[axis]!))));
}
export const AGENT_STABILITY_TOLERANCE_MM = 5;

/**
 * C11: whether the model stands: the centre of its box (x, y) lies inside the convex hull of the footprints of the parts
 * whose bottom is on the floor (within 2 mm), with 5 mm of tolerance. Null when it stands; else the line the agent reads.
 */
export function stabilityCheck(report: Pick<PhotoModelSculptReport, 'parts'>): string | null {
  if (report.parts.length === 0) return null;
  const floor = report.parts.filter((part) => part.bboxMin[2] <= AGENT_FLOOR_CONTACT_MM);
  const minX = Math.min(...report.parts.map((part) => part.bboxMin[0])), maxX = Math.max(...report.parts.map((part) => part.bboxMax[0]));
  const minY = Math.min(...report.parts.map((part) => part.bboxMin[1])), maxY = Math.max(...report.parts.map((part) => part.bboxMax[1]));
  const centre: Point = [(minX + maxX) / 2, (minY + maxY) / 2];
  const text = (why: string) => `Stability: ${why}. A hidden counterpart of a visible symmetric part (back legs) is modelled by symmetry; say so in the summary. `
    + 'If the photos show the product like this (a weighted base, wall-mounted, hanging), say so in the summary and finish again.';
  if (floor.length === 0) return text('no part stands on the floor');
  const corners = floor.flatMap((part): Point[] => [[part.bboxMin[0], part.bboxMin[1]], [part.bboxMax[0], part.bboxMin[1]], [part.bboxMax[0], part.bboxMax[1]], [part.bboxMin[0], part.bboxMax[1]]]);
  const shape = hull(corners);
  const inside = shape.length >= 3 && shape.every((point, at) => cross(point, shape[(at + 1) % shape.length]!, centre) >= 0);
  if (inside) return null;
  const distance = shape.length === 1 ? Math.hypot(centre[0] - shape[0]![0], centre[1] - shape[0]![1])
    : Math.min(...shape.map((point, at) => segmentDistance(centre, point, shape[(at + 1) % shape.length]!)));
  if (distance <= AGENT_STABILITY_TOLERANCE_MM) return null;
  return text(`the centre of the model (x ${mm(centre[0])}, y ${mm(centre[1])} mm) is outside what stands on the floor (${floor.map((part) => part.name).slice(0, 8).join(', ')}); it would tip over`);
}
