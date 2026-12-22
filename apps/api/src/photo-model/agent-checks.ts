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
import { PIECE_NAME, pieceGroups, type PieceGroup } from './agent-pieces';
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
/** Swatches name at most 4 materials (§7: ≤ 4 swatches), with up to 3 candidate regions each (the texture fixes, §17). */
export const AGENT_MAX_SWATCH_MATERIALS = 4;
/**
 * OC-33 (`sc-5g`): colour regions are read for this many materials. The 4 of the photo swatches cost the smoke's M60 the colour of its
 * legs (5 materials). Older versions read 4 at the finish call (`parseFinishInput`), so nothing they stored holds more.
 */
export const AGENT_MAX_REGION_MATERIALS = 8;
export const AGENT_MAX_SWATCH_CANDIDATES = 3;
export const AGENT_MAX_SWATCHES = AGENT_MAX_SWATCH_MATERIALS * AGENT_MAX_SWATCH_CANDIDATES;
/** OC-27 §4.2a correction 5 (`sc-4a`): `finish`'s colour regions, at most this many per material (`COLOUR_REGION_MAX`). */
export const AGENT_MAX_COLOUR_REGIONS = 3;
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

/**
 * A node that moves, turns or scales its mesh: a file that has one is not measured by hand. forma 0.4.6 does write them (it
 * instances identical parts); the worker bakes them into the vertices before `out.glb` is stored (OC-26, `sculpt-glb.ts`).
 */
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
/** OC-27 §4.2a (`sc-4a`): a patch of a material on an overview photo whose measured colour B1 gives its swatch (ORIGINAL pixels). */
export interface FinishColourRegion { material: string; photo: number; x0: number; y0: number; x1: number; y1: number;
  /** OC-30 step 6b (`sc-5f`): the part it lies on, as the agent names it. Only read, never a reason to leave a region out. */
  part?: string }
/**
 * OC-27 decision (review of step 1): why a colour region of `finish` was left out before it could be measured. Its shape
 * (`REGION_SHAPE`: not a region; `REGION_EXTRA`: past `AGENT_MAX_COLOUR_REGIONS` of its material; `REGION_MATERIALS`: past
 * `AGENT_MAX_SWATCH_MATERIALS` materials), or what it names (`REGION_NO_MATERIAL`, `REGION_NO_PHOTO`, `REGION_OUTSIDE`).
 */
export type ColourRegionDropCode = 'REGION_SHAPE' | 'REGION_EXTRA' | 'REGION_MATERIALS' | 'REGION_NO_MATERIAL' | 'REGION_NO_PHOTO' | 'REGION_OUTSIDE';
export const COLOUR_REGION_DROP_CODES: readonly ColourRegionDropCode[] = ['REGION_SHAPE', 'REGION_EXTRA', 'REGION_MATERIALS', 'REGION_NO_MATERIAL', 'REGION_NO_PHOTO', 'REGION_OUTSIDE'];
/** A colour region left out (closed shape): its material (null: none could be read), its box (null: none could be read) and why. */
export interface DroppedColourRegion { material: string | null; region: Omit<FinishColourRegion, 'material'> | null; code: ColourRegionDropCode }
export interface FinishEvidence { part: string; photos: number[] }
export interface FinishInput {
  swatches: FinishSwatch[];
  evidence: FinishEvidence[];
  summary: string;
  /** OC-27 `sc-4a` only: the colour regions the agent gave (absent before `sc-4a`, and when it gave none). */
  colourRegions?: FinishColourRegion[];
  /**
   * Part A5: in a revision round, the parts the agent says it changed, added or removed for the vendor's request (the drift
   * check holds the build to it). Absent in a first round, and when the agent did not give one.
   */
  changed?: string[];
}

const NAME = /^[\x20-\x7e]{1,64}$/;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/**
 * `finish`'s input as the model wrote it, read into closed shapes (nothing of it is stored as it came), or the text the
 * tool answers with. Names are printable ASCII as the report's; photo numbers are integers; the summary is cut to 300.
 * OC-27 `sc-4a` (`colourRegions`): `colour_regions` is read too (at most `AGENT_MAX_COLOUR_REGIONS` per material); before
 * `sc-4a` it is ignored, as any other key the tool does not have. A colour region that does not read never refuses here:
 * it is left out and returned in `droppedRegions` (the loop decides whether the agent is told, `colourRegionsOf`).
 */
export function parseFinishInput(input: unknown, options: { colourRegions?: boolean; regionParts?: boolean; regionMaterials?: number } = {}): { finish: FinishInput; droppedRegions?: DroppedColourRegion[] } | { error: string } {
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
  const perMaterial = new Map<string, number>();
  for (const swatch of swatches) perMaterial.set(swatch.material, (perMaterial.get(swatch.material) ?? 0) + 1);
  if (perMaterial.size > AGENT_MAX_SWATCH_MATERIALS) return { error: `Swatches for at most ${AGENT_MAX_SWATCH_MATERIALS} materials.` };
  if ([...perMaterial.values()].some((count) => count > AGENT_MAX_SWATCH_CANDIDATES)) return { error: `At most ${AGENT_MAX_SWATCH_CANDIDATES} swatches of one material.` };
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
  const regions = options.colourRegions === true ? colourRegionsOf(input.colour_regions, options.regionParts === true, options.regionMaterials ?? AGENT_MAX_SWATCH_MATERIALS) : { list: [], dropped: [] };
  const colourRegions = regions.list.length > 0 ? { colourRegions: regions.list } : {};
  const droppedRegions = regions.dropped.length > 0 ? { droppedRegions: regions.dropped } : {};
  if (input.changed === undefined) return { finish: { swatches, evidence, summary, ...colourRegions }, ...droppedRegions };
  if (!Array.isArray(input.changed) || input.changed.length > AGENT_MAX_PARTS * 2 || !input.changed.every((name) => typeof name === 'string' && NAME.test(name))) {
    return { error: 'changed is a list of the part names you changed, added or removed.' };
  }
  return { finish: { swatches, evidence, summary, changed: [...new Set(input.changed as string[])], ...colourRegions }, ...droppedRegions };
}

/** A region's part name when it reads. */
const partOf = (value: unknown): { part?: string } => (typeof value === 'string' && NAME.test(value) ? { part: value } : {});

/** At most this many entries of `colour_regions` are read (kept or left out); the rest are not looked at. */
const COLOUR_REGIONS_READ_MAX = 32;

/**
 * OC-27 `sc-4a`: `finish`'s `colour_regions` as the model wrote it (absent: none): the regions that read, in its order, and
 * those left out with why (an entry that is not a region; past `AGENT_MAX_COLOUR_REGIONS` of one material; past
 * `AGENT_MAX_SWATCH_MATERIALS` materials, the first ones kept). Never refuses: a colour region never costs the finish.
 */
function colourRegionsOf(value: unknown, parts: boolean, materials: number): { list: FinishColourRegion[]; dropped: DroppedColourRegion[] } {
  if (value === undefined) return { list: [], dropped: [] };
  if (!Array.isArray(value)) return { list: [], dropped: [{ material: null, region: null, code: 'REGION_SHAPE' }] };
  const list: FinishColourRegion[] = [];
  const dropped: DroppedColourRegion[] = [];
  const perMaterial = new Map<string, number>();
  for (const raw of value.slice(0, COLOUR_REGIONS_READ_MAX)) {
    if (!isRecord(raw) || typeof raw.material !== 'string' || !NAME.test(raw.material) || !Number.isInteger(raw.photo) || ![raw.x0, raw.y0, raw.x1, raw.y1].every(finite)) {
      dropped.push({ material: isRecord(raw) && typeof raw.material === 'string' && NAME.test(raw.material) ? raw.material : null, region: null, code: 'REGION_SHAPE' });
      continue;
    }
    const region = { photo: raw.photo as number, x0: Math.trunc(raw.x0 as number), y0: Math.trunc(raw.y0 as number), x1: Math.trunc(raw.x1 as number), y1: Math.trunc(raw.y1 as number) };
    const n = perMaterial.get(raw.material) ?? 0;
    if (n === 0 && perMaterial.size >= materials) { dropped.push({ material: raw.material, region, code: 'REGION_MATERIALS' }); continue; }
    if (n >= AGENT_MAX_COLOUR_REGIONS) { dropped.push({ material: raw.material, region, code: 'REGION_EXTRA' }); continue; }
    perMaterial.set(raw.material, n + 1);
    list.push({ material: raw.material, ...region, ...(parts ? partOf(raw.part) : {}) });
  }
  return { list, dropped };
}

/**
 * OC-27 decision (review of step 1): `finish`'s colour regions held to the build and the photos: each names a material of
 * the build and lies inside its photo (`kept`); the others are left out with why (`dropped`). Its size, a close-up photo
 * and its content are judged when it is measured (under `f2`). Never refuses by itself: the loop decides whether the agent
 * is told (once per material, never near the round's end); FINISH gets only the kept regions.
 */
export function colourRegionChecks(regions: readonly FinishColourRegion[], report: PhotoModelSculptReport, photos: readonly { width: number; height: number }[]): { kept: FinishColourRegion[]; dropped: DroppedColourRegion[] } {
  const kept: FinishColourRegion[] = [];
  const dropped: DroppedColourRegion[] = [];
  for (const { material, part, ...region } of regions) {
    const photo = photos[region.photo];
    const code: ColourRegionDropCode | null = !report.materials.includes(material) ? 'REGION_NO_MATERIAL'
      : region.photo < 0 || !photo ? 'REGION_NO_PHOTO'
        : region.x0 < 0 || region.y0 < 0 || region.x1 > photo.width || region.y1 > photo.height || region.x1 <= region.x0 || region.y1 <= region.y0 ? 'REGION_OUTSIDE' : null;
    if (code) dropped.push({ material, region: { ...region }, code });
    else kept.push({ material, ...region, ...(part !== undefined ? { part } : {}) });
  }
  return { kept, dropped };
}

/** OC-27: a stored record of colour regions left out (`DroppedColourRegion`), read back into closed shapes, at most 32. */
export function droppedColourRegionsOf(value: unknown): DroppedColourRegion[] {
  if (!Array.isArray(value)) return [];
  const side = (v: unknown): boolean => Number.isInteger(v) && (v as number) >= -100_000 && (v as number) <= 100_000;
  return value.flatMap((raw): DroppedColourRegion[] => {
    if (!isRecord(raw) || !(COLOUR_REGION_DROP_CODES as readonly unknown[]).includes(raw.code)) return [];
    const material = typeof raw.material === 'string' && NAME.test(raw.material) ? raw.material : null;
    const box = isRecord(raw.region) && [raw.region.photo, raw.region.x0, raw.region.y0, raw.region.x1, raw.region.y1].every(side)
      ? { photo: raw.region.photo as number, x0: raw.region.x0 as number, y0: raw.region.y0 as number, x1: raw.region.x1 as number, y1: raw.region.y1 as number } : null;
    return [{ material, region: box, code: raw.code as ColourRegionDropCode }];
  }).slice(0, COLOUR_REGIONS_READ_MAX);
}

/**
 * OC-27 §4.2a correction 4: stored colour regions (a draft's, a work's) read back into closed shapes, at most
 * `AGENT_MAX_COLOUR_REGIONS` per material and `AGENT_MAX_REGION_MATERIALS` materials (`parseFinishInput` took no more).
 */
export function finishColourRegionsOf(value: unknown): FinishColourRegion[] {
  if (!Array.isArray(value)) return [];
  const count = new Map<string, number>();
  return value.flatMap((raw): FinishColourRegion[] => {
    if (!isRecord(raw) || typeof raw.material !== 'string' || raw.material.length < 1 || raw.material.length > 64 || ![raw.photo, raw.x0, raw.y0, raw.x1, raw.y1].every((side) => Number.isInteger(side) && (side as number) >= 0 && (side as number) <= 100_000)) return [];
    const n = (count.get(raw.material) ?? 0) + 1;
    if (n > AGENT_MAX_COLOUR_REGIONS || (n === 1 && count.size >= AGENT_MAX_REGION_MATERIALS)) return [];
    count.set(raw.material, n);
    return [{ material: raw.material, photo: raw.photo as number, x0: raw.x0 as number, y0: raw.y0 as number, x1: raw.x1 as number, y1: raw.y1 as number, ...partOf(raw.part) }];
  });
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
 * a region of at least 64 px a side inside its photo. Returns what is wrong, as the agent reads it. OC-27: the colour
 * regions are not held here (`colourRegionChecks`): a colour region never costs the finish.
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

// ---------------------------------------------------------------------------------------------------- revision drift

/**
 * Part A5: one part of a build as the drift check compares it: its name, its material and its box on the script's axes in
 * millimetres (X width, Y depth, Z up), as the worker's report gives them (`parts[].bboxMin/bboxMax`), rounded to 0.1 mm.
 * FINISH records the version's parts in this shape (`buildReport.partBoxes`), so the next revision has its baseline.
 */
export interface PartBox { name: string; material: string | null; min: Vec3; max: Vec3 }

const tenth = (value: number): number => Math.round(value * 10) / 10;
const vecOf = (value: unknown): Vec3 | null => {
  const vec = vec3(value);
  return vec && vec.every((item) => Math.abs(item) <= 100_000) ? (vec.map(tenth) as Vec3) : null;
};

/** At most 64 parts (spec §6.2's bound, `AGENT_MAX_PARTS`): a build with more is never a passing build, so nothing is lost. */
export function partBoxesOf(report: Pick<PhotoModelSculptReport, 'parts'>): PartBox[] {
  return report.parts.slice(0, AGENT_MAX_PARTS).map((part) => ({ name: part.name, material: part.material ?? null, min: part.bboxMin.map(tenth) as Vec3, max: part.bboxMax.map(tenth) as Vec3 }));
}

/** A stored `partBoxes` list read back into closed shapes; null when it is not one (a version made before part A5). */
export function partBoxesFrom(value: unknown): PartBox[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > AGENT_MAX_PARTS) return null;
  const parts: PartBox[] = [];
  for (const raw of value) {
    if (!isRecord(raw) || typeof raw.name !== 'string' || !NAME.test(raw.name) || !(raw.material === null || (typeof raw.material === 'string' && NAME.test(raw.material)))) return null;
    const min = vecOf(raw.min);
    const max = vecOf(raw.max);
    if (!min || !max) return null;
    parts.push({ name: raw.name, material: raw.material, min, max });
  }
  return new Set(parts.map((part) => part.name)).size === parts.length ? parts : null;
}

/** The whole of a part list's box, as a size in metres (X width, Y depth, Z height). */
export function sizeOfParts(parts: readonly PartBox[]): SizeM {
  const low = (axis: 0 | 1 | 2) => Math.min(...parts.map((part) => part.min[axis]));
  const high = (axis: 0 | 1 | 2) => Math.max(...parts.map((part) => part.max[axis]));
  return { width: (high(0) - low(0)) / 1000, depth: (high(1) - low(1)) / 1000, height: (high(2) - low(2)) / 1000 };
}

/** Whether two sizes are the same within the size check's tolerance (`geometryCheck`'s max(10 mm, 2 %)). */
export function sameSize(a: SizeM, b: SizeM): boolean {
  return (['width', 'depth', 'height'] as const).every((side) => Math.abs(a[side] - b[side]) <= Math.max(AGENT_SIZE_TOLERANCE_M, AGENT_SIZE_TOLERANCE_RATIO * b[side]));
}

/** A part counts as moved or resized when any face of its box moved by more than max(2 mm, 1 % of the product's side on that axis). */
export const AGENT_DRIFT_TOLERANCE_MM = 2;
export const AGENT_DRIFT_TOLERANCE_RATIO = 0.01;
/** At most this many parts may differ from the base in one revision: max(4, half the base's parts). Four legs change together. */
export const driftLimit = (baseParts: number): number => Math.max(4, Math.ceil(baseParts / 2));

/**
 * The revision's baseline, frozen at PREPARE: the base version's parts, or only their number when the version did not
 * record its parts (made before part A5). When the declared size changed since the base, the base's boxes are scaled per
 * axis by the new size over the old one (`scaleParts`), so `changed` stays enforced.
 */
export interface DriftBase {
  parts: PartBox[] | null;
  count: number;
  /** Why only the number is compared: `BASE_UNRECORDED`; null with parts. */
  countOnly: 'BASE_UNRECORDED' | null;
  /** The parts were scaled from the base's declared size to the round's. */
  scaled?: boolean;
}

/**
 * Part A5 review (4): the base's boxes on a product whose declared size changed, scaled per axis by new over old (x and y
 * about the footprint's centre, z from the floor: the script's origin), rounded to 0.1 mm.
 */
export function scaleParts(parts: readonly PartBox[], from: SizeM, to: SizeM): PartBox[] {
  const factor = [to.width / from.width, to.depth / from.depth, to.height / from.height] as const;
  const scale = (vec: Vec3): Vec3 => vec.map((value, axis) => tenth(value * factor[axis]!)) as Vec3;
  return parts.map((part) => ({ ...part, min: scale(part.min), max: scale(part.max) }));
}

/** Part A5 review (1): whether two declared sizes are the same declared size (to a tenth of a millimetre), not the size check's tolerance. */
export const sameDeclaredSize = (a: SizeM, b: SizeM): boolean => (['width', 'depth', 'height'] as const).every((side) => Math.abs(a[side] - b[side]) < 0.0001);

export interface RevisionDrift {
  /** Parts of both whose box or material differ. */
  changed: string[];
  added: string[];
  removed: string[];
  /** How many parts differ (with a count-only base: the difference in number). */
  differing: number;
  limit: number;
  countOnly: DriftBase['countOnly'];
  scaled: boolean;
  /**
   * OC-27 `sc-4b` (review of step 2): the drift was read on the parts as their pieces make them up (`unitedPartBoxes`), and
   * the build's parts made of pieces. Absent before `sc-4b` (never stored: the version records the fields above by name).
   */
  pieces?: PieceGroup[];
}

/** A part list's box of these parts together, as one part named `name` (the first material named). */
function unitedBox(name: string, parts: readonly PartBox[]): PartBox {
  const min = [0, 1, 2].map((axis) => Math.min(...parts.map((part) => part.min[axis]!))) as Vec3;
  const max = [0, 1, 2].map((axis) => Math.max(...parts.map((part) => part.max[axis]!))) as Vec3;
  return { name, material: parts.find((part) => part.material !== null)?.material ?? null, min, max };
}
/** The parts of a list named `<family>_<k>`, when no part of the list is named `<family>` itself (`pieceGroups`'s pieces). */
const familyMembers = (parts: readonly PartBox[], family: string): PartBox[] =>
  (parts.some((part) => part.name === family) ? [] : parts.filter((part) => PIECE_NAME.exec(part.name)?.[1] === family));
/** A part list with the members of each of `families` as one part named after the family, at the first member's place. */
function unitedFamilies(parts: readonly PartBox[], families: ReadonlySet<string>): PartBox[] {
  const out: PartBox[] = [];
  for (const part of parts) {
    const family = PIECE_NAME.exec(part.name)?.[1];
    const members = family !== undefined && families.has(family) ? familyMembers(parts, family) : [];
    if (members.length === 0) out.push(part);
    else if (members[0] === part) out.push(unitedBox(family!, members));
  }
  return out;
}
const piecesOf = (parts: readonly PartBox[]) => pieceGroups(parts.map((part) => ({ name: part.name, bboxMin: part.min, bboxMax: part.max })));

/**
 * OC-27 `sc-4b` (review of step 2): a part list with each part's pieces (`pieceGroups`; a revision round has no table) as one
 * part: the pieces' boxes together, the first material named. A list without pieces is returned as it is.
 */
export function unitedPartBoxes(parts: readonly PartBox[]): { parts: PartBox[]; groups: PieceGroup[] } {
  const groups = piecesOf(parts);
  return { parts: groups.length === 0 ? [...parts] : unitedFamilies(parts, new Set(groups.map((group) => group.part))), groups };
}

/**
 * OC-27 `sc-4b` (review of step 2): base and build with the same families united on both sides. A family is united when one
 * side builds it in pieces (one chain, `pieceGroups`) and on the other side it is pieces too, one part named `<family>_<k>`,
 * a part named `<family>`, or absent; else (its `_<k>` parts do not make one chain on a side) it is compared part by part on
 * both sides, as before, so uniting never makes a drift larger than reading the parts as built. `pieces`: the build's raw
 * names of each united family.
 */
function unitedSides(base: readonly PartBox[], next: readonly PartBox[]): { base: PartBox[]; next: PartBox[]; pieces: PieceGroup[] } {
  const sides = [base, next].map((parts) => ({ parts, grouped: new Set(piecesOf(parts).map((group) => group.part)) }));
  const families = new Set([...sides[0]!.grouped, ...sides[1]!.grouped].filter((family) => sides.every((side) => {
    const members = familyMembers(side.parts, family);
    const plain = side.parts.some((part) => part.name === family);
    const loose = side.parts.some((part) => PIECE_NAME.exec(part.name)?.[1] === family);
    // A side with a part named <family> and parts named <family>_<k> holds separate parts: never united.
    if (plain) return !loose;
    return members.length <= 1 || side.grouped.has(family);
  })));
  const order = (name: string) => Number(PIECE_NAME.exec(name)?.[2] ?? 0);
  const pieces = [...families].sort().flatMap((family) => {
    const members = familyMembers(next, family).map((part) => part.name).sort((a, b) => order(a) - order(b) || (a < b ? -1 : 1));
    return members.length > 0 ? [{ part: family, pieces: members }] : [];
  });
  return { base: unitedFamilies(base, families), next: unitedFamilies(next, families), pieces };
}

/**
 * Part A5: what a build changed against the base version (pure). `declared` is the size the round holds the model to (metres).
 * OC-27 `sc-4b` (`pieces`, review of step 2): base and build are compared as their pieces make up their parts (an edge
 * re-swept as roll_1..5 where the base had roll_1..2 is one part that may have changed, never five; `unitedSides`), and the
 * bound stays the base's raw part count; without `pieces` the result is as before, field for field.
 */
export function revisionDrift(base: DriftBase, next: readonly PartBox[], declared: SizeM, pieces = false): RevisionDrift {
  const limit = driftLimit(base.count);
  if (!base.parts) {
    const built = pieces ? unitedPartBoxes(next) : null;
    return { changed: [], added: [], removed: [], differing: Math.abs((built ? built.parts : next).length - base.count), limit, countOnly: 'BASE_UNRECORDED', scaled: false, ...(built ? { pieces: built.groups } : {}) };
  }
  const sides = pieces ? unitedSides(base.parts, next) : { base: base.parts, next, pieces: null };
  const after = sides.next;
  const tolerance = [declared.width, declared.depth, declared.height].map((side) => Math.max(AGENT_DRIFT_TOLERANCE_MM, AGENT_DRIFT_TOLERANCE_RATIO * side * 1000));
  const before = new Map(sides.base.map((part) => [part.name, part]));
  const afterNames = new Map(after.map((part) => [part.name, part]));
  const changed: string[] = [];
  for (const part of after) {
    const old = before.get(part.name);
    if (!old) continue;
    const moved = ([0, 1, 2] as const).some((axis) => Math.abs(part.min[axis] - old.min[axis]) > tolerance[axis]! || Math.abs(part.max[axis] - old.max[axis]) > tolerance[axis]!);
    if (moved || (part.material ?? null) !== (old.material ?? null)) changed.push(part.name);
  }
  const added = after.filter((part) => !before.has(part.name)).map((part) => part.name);
  const removed = sides.base.filter((part) => !afterNames.has(part.name)).map((part) => part.name);
  return { changed, added, removed, differing: changed.length + added.length + removed.length, limit, countOnly: null, scaled: base.scaled === true, ...(sides.pieces ? { pieces: sides.pieces } : {}) };
}

/**
 * The raw part names a drift's changed and new parts stand for: the names themselves and, when the drift was read on pieces,
 * the pieces of each (the embedding probe and the thickness read the build's parts as built).
 */
export function driftChangedParts(drift: RevisionDrift): Set<string> {
  const names = new Set([...drift.changed, ...drift.added]);
  for (const group of drift.pieces ?? []) if (names.has(group.part)) for (const piece of group.pieces) names.add(piece);
  return names;
}

/** Whether a build is within the revision's bound (a passing build of a revision round must be). */
export const driftWithinLimit = (drift: RevisionDrift): boolean => drift.differing <= drift.limit;

/**
 * Part A5: what the drift check refuses, as the agent reads it. Over the bound: too much changed for one request. With
 * `declared` (finish's `changed`): every part that differs must be named there.
 */
export function driftFailures(drift: RevisionDrift, declared: readonly string[] | null): string[] {
  const failures: string[] = [];
  if (!driftWithinLimit(drift)) {
    failures.push(drift.countOnly
      ? `the number of parts differs from the current model's by ${drift.differing}; at most ${drift.limit} parts may change for one request: keep the other parts of the current model`
      : `${drift.differing} parts differ from the current model, at most ${drift.limit} may change for one request: keep the parts the request does not touch as they were`);
  }
  if (declared && !drift.countOnly) {
    const named = new Set(declared);
    // OC-27 `sc-4b` (review of step 2): read on pieces, a named piece covers its part and a named part covers its pieces.
    const baseOf = (name: string): string | null => PIECE_NAME.exec(name)?.[1] ?? null;
    const covered = drift.pieces
      ? (name: string) => named.has(name) || named.has(baseOf(name) ?? '') || declared.some((entry) => baseOf(entry) === name)
      : (name: string) => named.has(name);
    const unnamed = [...drift.changed, ...drift.added, ...drift.removed].filter((name) => !covered(name));
    if (unnamed.length > 0) {
      failures.push(`these parts differ from the current model but are not in "changed": ${unnamed.slice(0, 16).join(', ')}. Put them back as they were, or name them in "changed" if the request needs them changed`);
    }
  }
  return failures;
}

/** The drift as one line under a build's result. */
export function driftText(drift: RevisionDrift): string {
  if (drift.countOnly) return `Against the current model: ${drift.differing === 0 ? 'the same number of parts' : `the part count differs by ${drift.differing}`} (only the count is compared).`;
  const scaled = drift.scaled ? ' (its parts scaled to the new declared size)' : '';
  if (drift.differing === 0) return `Against the current model${scaled}: no part moved, changed size or material, appeared or disappeared.`;
  const list = (label: string, names: string[]) => (names.length > 0 ? [`${label}: ${names.slice(0, 16).join(', ')}`] : []);
  return `Against the current model${scaled} (${drift.differing} of at most ${drift.limit} parts differ): ${[...list('moved, resized or re-coloured', drift.changed), ...list('new', drift.added), ...list('gone', drift.removed)].join('; ')}.`;
}
