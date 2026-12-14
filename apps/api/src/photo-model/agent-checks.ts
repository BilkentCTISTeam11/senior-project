/**
 * OC-17 part A2 (spec §6.2, §6.3): what the DETAILED loop holds a build to before it may become a version, as pure
 * functions: the facts of the build's GLB, the checks of `finish`, and the version's check rows.
 *
 * Units (the trap F0 found: a model wrote its script in metres): the declared size is METRES (the product's), the script
 * and the worker's report are millimetres on forma's axes (X width, Y depth, Z up), and the GLB is METRES with Y up
 * (X width, Y height, Z depth; the front faces +Z). The size is therefore checked on the GLB's own numbers against the
 * declared metres, never on the report: a script written in metres gives a GLB a thousand times too small (or a report
 * that only looks right), and that is refused here with a line that says so.
 *
 * Nothing here is trusted because a model wrote it: the GLB is read by hand (its JSON chunk only; names, counts and the
 * accessors' own min/max), and `finish`'s input is read into closed shapes before anything else sees it.
 */
import type { CheckRow } from '@keyif/photo-model';
import type { PhotoModelSculptReport } from '@keyif/jobs/photo-model';
import { mm } from './agent-prompts';
import { PHOTO_MODEL_GLB_MAX_BYTES } from './storage-keys';

/** Spec §6.2: each axis within max(10 mm, 2 %) of the declared size. */
export const AGENT_SIZE_TOLERANCE_M = 0.010;
export const AGENT_SIZE_TOLERANCE_RATIO = 0.02;
/** The floor within 1 mm of zero; the footprint's centre within 5 mm of the origin. */
export const AGENT_FLOOR_TOLERANCE_M = 0.001;
export const AGENT_CENTRE_TOLERANCE_M = 0.005;
export const AGENT_MAX_TRIANGLES = 50_000;
export const AGENT_MAX_PARTS = 64;
export const AGENT_MAX_MATERIALS = 16;
export const AGENT_MAX_SWATCHES = 4;
export const AGENT_SWATCH_MIN_PX = 64;
export const AGENT_EVIDENCE_MIN_PHOTOS = 2;
export const AGENT_SUMMARY_MAX = 300;

type Vec3 = [number, number, number];
export interface SizeM { width: number; depth: number; height: number }

export interface GlbFacts {
  /** The whole model's box in the GLB's own units (metres), Y up. */
  min: Vec3;
  max: Vec3;
  triangles: number;
  /** The names of the nodes that carry a mesh (a part each), in file order. */
  parts: string[];
  /** The names of the materials a primitive uses. */
  materials: string[];
  /** The file's length: FINISH stores it as the version's `build.glb`, which may be at most `PHOTO_MODEL_GLB_MAX_BYTES`. */
  bytes: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const vec3 = (value: unknown): Vec3 | null =>
  (Array.isArray(value) && value.length === 3 && value.every((item) => typeof item === 'number' && Number.isFinite(item)) ? (value as Vec3) : null);
const index = (value: unknown, list: unknown[]): Record<string, unknown> | null => {
  const entry = typeof value === 'number' && Number.isInteger(value) && value >= 0 ? list[value] : undefined;
  return isRecord(entry) ? entry : null;
};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** A node that moves, turns or scales its mesh: forma writes none, and a file that has one is not measured by hand. */
function transformed(node: Record<string, unknown>): boolean {
  const same = (value: unknown, identity: number[]): boolean => value === undefined || (Array.isArray(value) && value.length === identity.length && value.every((item, at) => item === identity[at]));
  return !same(node.translation, [0, 0, 0]) || !same(node.rotation, [0, 0, 0, 1]) || !same(node.scale, [1, 1, 1])
    || !same(node.matrix, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}

/**
 * What a build's GLB holds, read from its JSON chunk: the box of all meshes (from the POSITION accessors' own min and
 * max, which glTF requires), the triangles, the parts and the materials. Null for a file that is not a binary glTF this
 * can read: no JSON chunk, a node with a transform, a mesh without positions or bounds, no mesh at all.
 */
export function glbFacts(glb: Uint8Array): GlbFacts | null {
  const bytes = Buffer.from(glb.buffer, glb.byteOffset, glb.byteLength);
  if (bytes.length < 20 || bytes.toString('latin1', 0, 4) !== 'glTF') return null;
  const length = bytes.readUInt32LE(12);
  if (bytes.readUInt32LE(16) !== 0x4e4f534a || length > bytes.length - 20 || length > 8 * 1024 * 1024) return null;
  let json: unknown;
  try { json = JSON.parse(bytes.toString('utf8', 20, 20 + length)); } catch { return null; }
  if (!isRecord(json)) return null;
  const nodes = list(json.nodes);
  const meshes = list(json.meshes);
  const accessors = list(json.accessors);
  const materialList = list(json.materials);
  if (nodes.length > 10_000 || meshes.length > 10_000) return null;

  const facts: GlbFacts = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity], triangles: 0, parts: [], materials: [], bytes: bytes.length };
  const materials = new Set<string>();
  for (const [at, raw] of nodes.entries()) {
    if (!isRecord(raw)) return null;
    if (transformed(raw)) return null;
    if (raw.mesh === undefined) continue;
    const mesh = index(raw.mesh, meshes);
    if (!mesh) return null;
    facts.parts.push(typeof raw.name === 'string' && raw.name.length > 0 ? raw.name : typeof mesh.name === 'string' && mesh.name.length > 0 ? mesh.name : `node${at}`);
    const primitives = list(mesh.primitives);
    if (primitives.length < 1) return null;
    for (const primitive of primitives) {
      if (!isRecord(primitive) || !isRecord(primitive.attributes)) return null;
      // Triangles only (mode 4, the default): anything else is not a solid's surface.
      if (primitive.mode !== undefined && primitive.mode !== 4) return null;
      const position = index(primitive.attributes.POSITION, accessors);
      const low = position ? vec3(position.min) : null;
      const high = position ? vec3(position.max) : null;
      if (!position || !low || !high || typeof position.count !== 'number') return null;
      for (const axis of [0, 1, 2] as const) {
        facts.min[axis] = Math.min(facts.min[axis], low[axis]);
        facts.max[axis] = Math.max(facts.max[axis], high[axis]);
      }
      const indices = primitive.indices === undefined ? null : index(primitive.indices, accessors);
      const count = indices ? indices.count : position.count;
      if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) return null;
      facts.triangles += Math.floor(count / 3);
      if (primitive.material !== undefined) {
        const material = index(primitive.material, materialList);
        if (!material) return null;
        materials.add(typeof material.name === 'string' && material.name.length > 0 ? material.name : `material${String(primitive.material)}`);
      }
    }
  }
  if (facts.parts.length < 1 || !facts.min.every(Number.isFinite) || !facts.max.every(Number.isFinite)) return null;
  facts.materials = [...materials];
  return facts;
}

// ------------------------------------------------------------------------------------------------------ finish's input

export interface FinishSwatch { material: string; photo: number; x0: number; y0: number; x1: number; y1: number; widthMm: number }
export interface FinishEvidence { part: string; photos: number[] }
export interface FinishInput {
  swatches: FinishSwatch[];
  evidence: FinishEvidence[];
  summary: string;
}

const NAME = /^[\x20-\x7e]{1,64}$/;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/**
 * `finish`'s input as the model wrote it, read into closed shapes (nothing of it is stored as it came), or the text the
 * tool answers with. Names are printable ASCII as the report's; photo numbers are integers; the summary is cut to 300.
 */
export function parseFinishInput(input: unknown): { finish: FinishInput } | { error: string } {
  if (!isRecord(input)) return { error: 'finish needs swatches, evidence and summary.' };
  const swatches: FinishSwatch[] = [];
  for (const raw of list(input.swatches)) {
    if (!isRecord(raw) || typeof raw.material !== 'string' || !NAME.test(raw.material) || !Number.isInteger(raw.photo) || ![raw.x0, raw.y0, raw.x1, raw.y1, raw.width_mm].every(finite)) {
      return { error: 'Each swatch needs material (a material name of the script), photo (an integer), x0, y0, x1, y1 and width_mm (numbers).' };
    }
    swatches.push({
      material: raw.material, photo: raw.photo as number, x0: Math.trunc(raw.x0 as number), y0: Math.trunc(raw.y0 as number), x1: Math.trunc(raw.x1 as number), y1: Math.trunc(raw.y1 as number),
      widthMm: Math.round((raw.width_mm as number) * 10) / 10,
    });
  }
  if (swatches.length > AGENT_MAX_SWATCHES) return { error: `At most ${AGENT_MAX_SWATCHES} swatches.` };
  if (!Array.isArray(input.evidence)) return { error: 'finish needs evidence: for every part, at least two different photos that show it.' };
  const evidence: FinishEvidence[] = [];
  for (const raw of input.evidence.slice(0, 256)) {
    if (!isRecord(raw) || typeof raw.part !== 'string' || !NAME.test(raw.part) || !Array.isArray(raw.photos) || !raw.photos.every((photo) => Number.isInteger(photo))) {
      return { error: 'Each evidence entry needs part (a part name of the script) and photos (photo numbers).' };
    }
    evidence.push({ part: raw.part, photos: [...new Set(raw.photos as number[])].slice(0, 64) });
  }
  // eslint-disable-next-line no-control-regex
  const summary = typeof input.summary === 'string' ? input.summary.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, AGENT_SUMMARY_MAX) : '';
  return { finish: { swatches, evidence, summary } };
}

// ------------------------------------------------------------------------------------------------------------- checks

export interface SizeDeltas {
  /** The GLB's extent less the declared size, per axis, in millimetres. */
  widthMm: number;
  depthMm: number;
  heightMm: number;
}
export interface GeometryCheck {
  ok: boolean;
  /** What is wrong, as the agent reads it (millimetres, the script's axes). */
  failures: string[];
  deltas: SizeDeltas | null;
}

const toMm = (metres: number): number => Math.round(metres * 10_000) / 10;

/** The GLB's extents as the product's sides: X is the width, Z the depth, Y the height (metres). */
export const extentsOf = (facts: GlbFacts): SizeM => ({ width: facts.max[0] - facts.min[0], depth: facts.max[2] - facts.min[2], height: facts.max[1] - facts.min[1] });

/**
 * Spec §6.2, the part that needs no `finish` input: the build passed forma's strict check and every part is watertight;
 * the GLB's box is the declared size (metres against metres), stands on the floor and is centred; triangles, parts and
 * materials are within their bounds; the file is not over the version's `build.glb` limit. A build that passes is a "passing build": the one a round falls back to.
 */
export function geometryCheck(report: PhotoModelSculptReport, facts: GlbFacts | null, declared: SizeM): GeometryCheck {
  const failures: string[] = [];
  if (report.status !== 'BUILT') return { ok: false, failures: ['the last build failed; build again'], deltas: null };
  if (!facts) return { ok: false, failures: ['the model file of this build could not be measured; build again'], deltas: null };
  const leaky = report.parts.filter((part) => !part.watertight).map((part) => part.name);
  if (leaky.length > 0) failures.push(`not watertight: ${leaky.slice(0, 8).join(', ')}`);

  const extents = extentsOf(facts);
  const deltas: SizeDeltas = { widthMm: toMm(extents.width - declared.width), depthMm: toMm(extents.depth - declared.depth), heightMm: toMm(extents.height - declared.height) };
  const sides: [keyof SizeM, string][] = [['width', 'W (x)'], ['depth', 'D (y)'], ['height', 'H (z)']];
  const off = sides.filter(([side]) => Math.abs(extents[side] - declared[side]) > Math.max(AGENT_SIZE_TOLERANCE_M, AGENT_SIZE_TOLERANCE_RATIO * declared[side]));
  if (off.length > 0) {
    // The model wrote metres (or centimetres) where the script's unit is millimetres: say so, the numbers alone look absurd.
    const ratios = sides.map(([side]) => extents[side] / declared[side]);
    const scale = [0.001, 0.01, 0.1, 10, 100, 1000].find((factor) => ratios.every((ratio) => Math.abs(ratio / factor - 1) < 0.05));
    if (scale !== undefined) {
      failures.push(`the model is ${scale < 1 ? `${Math.round(1 / scale)} times too small` : `${scale} times too large`}: write every length in millimetres with units("mm") `
        + `(the size is W ${mm(declared.width * 1000)} x D ${mm(declared.depth * 1000)} x H ${mm(declared.height * 1000)} mm)`);
    } else {
      for (const [side, label] of off) {
        failures.push(`${label} is ${mm(extents[side] * 1000)} mm, must be ${mm(declared[side] * 1000)} mm`);
      }
    }
  }
  if (Math.abs(facts.min[1]) > AGENT_FLOOR_TOLERANCE_M) failures.push(`the lowest point is at z = ${mm(facts.min[1] * 1000)} mm, must be 0`);
  // glTF +Z is forma -Y: the centre is reported on the script's axes.
  const centreX = (facts.min[0] + facts.max[0]) / 2;
  const centreY = -(facts.min[2] + facts.max[2]) / 2;
  if (Math.abs(centreX) > AGENT_CENTRE_TOLERANCE_M || Math.abs(centreY) > AGENT_CENTRE_TOLERANCE_M) {
    failures.push(`the footprint's centre is at x = ${mm(centreX * 1000)} mm, y = ${mm(centreY * 1000)} mm, must be 0, 0`);
  }
  if (facts.triangles > AGENT_MAX_TRIANGLES) failures.push(`${facts.triangles} triangles, at most ${AGENT_MAX_TRIANGLES}`);
  if (facts.parts.length > AGENT_MAX_PARTS) failures.push(`${facts.parts.length} parts, at most ${AGENT_MAX_PARTS}`);
  if (facts.materials.length > AGENT_MAX_MATERIALS) failures.push(`${facts.materials.length} materials, at most ${AGENT_MAX_MATERIALS}`);
  // BUILD_TOO_LARGE at FINISH: a file over the limit is never a passing build, and the agent hears why.
  if (facts.bytes > PHOTO_MODEL_GLB_MAX_BYTES) failures.push(`the model file is ${(facts.bytes / 1048576).toFixed(1)} MiB, at most ${PHOTO_MODEL_GLB_MAX_BYTES / 1048576} MiB: use fewer segments or parts`);
  return { ok: failures.length === 0, failures, deltas };
}

/**
 * Spec §6.2, what `finish` adds: every part has at least two different photos of the set as evidence and every evidence
 * part exists (the photos of a joined part's members count for it, §6.1); every swatch names a material of the build and
 * a region of at least 64 px a side inside its photo. Returns what is wrong, as the agent reads it.
 */
export function finishInputFailures(finish: FinishInput, report: PhotoModelSculptReport, photos: readonly { width: number; height: number }[]): string[] {
  const failures: string[] = [];
  const parts = report.parts.map((part) => part.name);
  // A part the union removed stands for the part that kept its solid.
  const keptAs = new Map<string, string>();
  for (const group of report.merged) for (const member of group.members) keptAs.set(member, group.keep);
  const shown = new Map<string, Set<number>>();
  const unknown: string[] = [];
  for (const entry of finish.evidence) {
    const part = parts.includes(entry.part) ? entry.part : keptAs.get(entry.part);
    if (!part) {
      unknown.push(entry.part);
      continue;
    }
    const set = shown.get(part) ?? new Set<number>();
    for (const photo of entry.photos) if (photo >= 0 && photo < photos.length) set.add(photo);
    shown.set(part, set);
  }
  if (unknown.length > 0) failures.push(`evidence names parts the build does not have: ${unknown.slice(0, 8).join(', ')}`);
  const thin = parts.filter((part) => (shown.get(part)?.size ?? 0) < AGENT_EVIDENCE_MIN_PHOTOS);
  if (thin.length > 0) failures.push(`evidence: these parts need at least ${AGENT_EVIDENCE_MIN_PHOTOS} different photos (0 to ${photos.length - 1}) that show them: ${thin.slice(0, 16).join(', ')}`);
  for (const swatch of finish.swatches) {
    const photo = photos[swatch.photo];
    if (!report.materials.includes(swatch.material)) failures.push(`swatch: the build has no material "${swatch.material}"`);
    else if (swatch.photo < 0 || !photo) failures.push(`swatch of ${swatch.material}: there is no photo ${swatch.photo}`);
    else if (swatch.x0 < 0 || swatch.y0 < 0 || swatch.x1 > photo.width || swatch.y1 > photo.height) failures.push(`swatch of ${swatch.material}: the region is outside photo ${swatch.photo} (${photo.width}x${photo.height})`);
    else if (swatch.x1 - swatch.x0 < AGENT_SWATCH_MIN_PX || swatch.y1 - swatch.y0 < AGENT_SWATCH_MIN_PX) failures.push(`swatch of ${swatch.material}: the region must be at least ${AGENT_SWATCH_MIN_PX} px on each side`);
    else if (!(swatch.widthMm > 0)) failures.push(`swatch of ${swatch.material}: width_mm must be above 0`);
  }
  return failures;
}

// ---------------------------------------------------------------------------------------------------------------- rows

const row = (code: string, layer: CheckRow['layer'], level: CheckRow['level'], independent: CheckRow['independent'], detail: CheckRow['detail'] = {}): CheckRow =>
  ({ code, layer, level, independent, calibrated: true, question: false, reshoot: false, detail });

/**
 * Spec §6.3: the check rows of a DETAILED version. Only a build that passed `geometryCheck` becomes a version, so the
 * three rows of the loop are OK rows (an OK row needs no vendor sentence; no FLAG and no FAIL row is ever written here).
 *  - `SIZE_MEASURED` OK, `independent: 'no'`: the size was held to the declared one by the loop itself;
 *  - `SIZE_UNCHECKED` NOT_CHECKED: nothing independent measured the product, so the accept keeps its size tick (the
 *    owner's open decision 4; an existing row and sentence);
 *  - `WATERTIGHT` and `TRIANGLE_BUDGET` OK; `GLB_VALIDATION` NOT_CHECKED until the render job has validated the file
 *    (as a FAST version).
 */
export function detailedCheckRows(facts: GlbFacts, deltas: SizeDeltas): CheckRow[] {
  return [
    row('SIZE_MEASURED', 'size', 'OK', 'no', { widthMm: deltas.widthMm, depthMm: deltas.depthMm, heightMm: deltas.heightMm }),
    row('SIZE_UNCHECKED', 'size', 'NOT_CHECKED', 'no', { reason: 'NO_SCAN' }),
    row('WATERTIGHT', 'structure', 'OK', 'partly', { parts: facts.parts.length }),
    row('TRIANGLE_BUDGET', 'structure', 'OK', 'yes', { triangles: facts.triangles, max: AGENT_MAX_TRIANGLES }),
    row('GLB_VALIDATION', 'file', 'NOT_CHECKED', 'yes', { reason: 'NOT_RUN' }),
  ];
}
