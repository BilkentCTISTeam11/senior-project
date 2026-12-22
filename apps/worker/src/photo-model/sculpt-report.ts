/**
 * OC-17 part B1: what the build job reads out of forma (its JSON observation and `out.glb`), the same-material union
 * of spec §6.1, and the report the API's agent loop reads (`photoModelSculptReportSchema`, S0). Pure: no process, no
 * storage, no clock.
 *
 * Everything here is written by a model's script, so nothing is trusted: every field is checked for its type, a name
 * goes into a script only when it is a plain identifier, lists and texts are cut to the report's caps, and the finished
 * report is parsed by the shared schema before the job writes it.
 */
import {
  PHOTO_MODEL_SCULPT_REPORT_MAX_FINDINGS, PHOTO_MODEL_SCULPT_REPORT_MAX_MATERIALS, PHOTO_MODEL_SCULPT_REPORT_MAX_MESSAGE,
  PHOTO_MODEL_SCULPT_REPORT_MAX_NOTE, PHOTO_MODEL_SCULPT_REPORT_MAX_NOTES, PHOTO_MODEL_SCULPT_REPORT_MAX_PARTS,
  type PhotoModelSculptReport,
} from '@keyif/jobs/photo-model';

type Vec3 = [number, number, number];
export type SculptPart = PhotoModelSculptReport['parts'][number];
export type SculptFinding = PhotoModelSculptReport['findings'][number];

/** A part or material name the report can carry (S0: printable ASCII, 1 to 64). */
export const REPORT_NAME = /^[\x20-\x7e]{1,64}$/;
/** A part name that can be written into a forma script as it is. A leading underscore is forma's local, never a part. */
export const FORMA_IDENTIFIER = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
/** More parts than this is not a build the report can describe at all (the cap of its list is cut at 128). */
const OBSERVATION_MAX_PARTS = 4096;
const COUNT_MAX = 100_000_000;

export interface FormaContact { a: string; b: string; kind: string }
export interface FormaObservation {
  ok: boolean;
  /** forma's own message of a failed eval. */
  error: string | null;
  /** In forma's order; without a material yet. */
  parts: Omit<SculptPart, 'material'>[];
  /** False when a part's name cannot be reported (not printable ASCII of 1 to 64). */
  namesOk: boolean;
  contacts: FormaContact[];
  findings: SculptFinding[];
  warnings: string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const count = (value: unknown): number | null => (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= COUNT_MAX ? value : null);
const finite = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const vec3 = (value: unknown): Vec3 | null =>
  Array.isArray(value) && value.length === 3 && value.every((item) => typeof item === 'number' && Number.isFinite(item)) ? (value as Vec3) : null;

/** Text that goes back to the agent: cut to `max` UTF-16 units without splitting a pair, control characters out. */
export function cutText(value: string, max: number): string {
  // eslint-disable-next-line no-control-regex
  const clean = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ');
  // A cut can split a surrogate pair, and a lone surrogate is not text: both become U+FFFD.
  return clean.slice(0, max).replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');
}
/** The END of a text (a traceback's last lines are the ones that say what failed). */
export function cutTail(value: string, max: number): string {
  return cutText(value.length > max ? value.slice(value.length - max) : value, max);
}

/** forma's `--json` observation, or null when stdout is not one. */
export function parseObservation(stdout: Buffer): FormaObservation | null {
  let value: unknown;
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(stdout)); } catch { return null; }
  if (!isRecord(value) || typeof value.ok !== 'boolean') return null;
  const observation: FormaObservation = { ok: value.ok, error: typeof value.error === 'string' ? value.error : null, parts: [], namesOk: true, contacts: [], findings: [], warnings: [] };
  if (isRecord(value.parts)) {
    const entries = Object.entries(value.parts);
    if (entries.length > OBSERVATION_MAX_PARTS) return null;
    for (const [name, raw] of entries) {
      if (!REPORT_NAME.test(name)) { observation.namesOk = false; continue; }
      if (!isRecord(raw)) return null;
      const part = { name, tris: count(raw.tris), watertight: typeof raw.watertight === 'boolean' ? raw.watertight : null, nonManifoldEdges: count(raw.non_manifold_edges),
        boundaryEdges: count(raw.boundary_edges), components: count(raw.components), volume: finite(raw.volume), bboxMin: vec3(raw.bbox_min), bboxMax: vec3(raw.bbox_max) };
      if (Object.values(part).some((field) => field === null)) return null;
      observation.parts.push(part as Omit<SculptPart, 'material'>);
    }
  }
  const lint = isRecord(value.lint) ? value.lint : {};
  if (Array.isArray(lint.contacts)) {
    for (const raw of lint.contacts.slice(0, 100_000)) {
      if (isRecord(raw) && typeof raw.a === 'string' && typeof raw.b === 'string' && typeof raw.kind === 'string') observation.contacts.push({ a: raw.a, b: raw.b, kind: raw.kind });
    }
  }
  if (Array.isArray(lint.findings)) {
    for (const raw of lint.findings) {
      if (observation.findings.length >= PHOTO_MODEL_SCULPT_REPORT_MAX_FINDINGS) break;
      if (!isRecord(raw) || typeof raw.code !== 'string' || !REPORT_NAME.test(raw.code)) continue;
      const severity = typeof raw.severity === 'string' && /^[\x20-\x7e]{1,32}$/.test(raw.severity) ? raw.severity : 'unknown';
      // A finding about two parts names them as `a<->b`, which can be longer than a name: then the part is left out.
      observation.findings.push({ code: raw.code, part: typeof raw.part === 'string' && REPORT_NAME.test(raw.part) ? raw.part : null, severity });
    }
  }
  if (Array.isArray(value.warnings)) {
    for (const raw of value.warnings.slice(0, PHOTO_MODEL_SCULPT_REPORT_MAX_NOTES)) if (typeof raw === 'string') observation.warnings.push(raw);
  }
  return observation;
}

/** The JSON chunk of a GLB, or null. Read by hand: only names and indices are wanted, no buffer is touched. */
function glbJson(glb: Buffer): Record<string, unknown> | null {
  if (glb.length < 20 || glb.toString('latin1', 0, 4) !== 'glTF') return null;
  const length = glb.readUInt32LE(12);
  if (glb.readUInt32LE(16) !== 0x4e4f534a || length > glb.length - 20 || length > 8 * 1024 * 1024) return null;
  try {
    const value: unknown = JSON.parse(glb.toString('utf8', 20, 20 + length));
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

const GLB_MAX_ENTRIES = 100_000;
const GLB_MAX_ACCESSOR_COUNT = 10_000_000;
/**
 * A build's GLB is stored and later opened by the API and by Blender, so it must be one file and nothing else: no buffer or
 * image may name a `uri` (a path or URL another program would follow), and no list or accessor may claim an absurd size.
 * forma writes neither; a file that has one is refused whole.
 */
export function glbIsSelfContained(json: Record<string, unknown>): boolean {
  for (const key of ['buffers', 'images', 'accessors', 'bufferViews', 'meshes', 'nodes', 'materials', 'textures']) {
    const value = json[key];
    if (value === undefined) continue;
    if (!Array.isArray(value) || value.length > GLB_MAX_ENTRIES) return false;
  }
  const entries = (key: string): unknown[] => (Array.isArray(json[key]) ? (json[key] as unknown[]) : []);
  for (const entry of [...entries('buffers'), ...entries('images')]) if (!isRecord(entry) || 'uri' in entry) return false;
  if (entries('buffers').length > 1) return false;
  for (const accessor of entries('accessors')) {
    if (!isRecord(accessor) || typeof accessor.count !== 'number' || !Number.isInteger(accessor.count) || accessor.count < 0 || accessor.count > GLB_MAX_ACCESSOR_COUNT) return false;
  }
  return true;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** A preview as it may be stored: a PNG whose first chunk is IHDR with exactly `size` x `size` pixels. */
export function isPreviewPng(bytes: Buffer, size: number): boolean {
  return bytes.length >= 33 && bytes.subarray(0, 8).equals(PNG_SIGNATURE) && bytes.readUInt32BE(8) === 13 && bytes.toString('latin1', 12, 16) === 'IHDR'
    && bytes.readUInt32BE(16) === size && bytes.readUInt32BE(20) === size;
}

export interface GlbMaterials {
  /** node name -> the name of its mesh's first primitive's material (null: none, or more than one node of that name disagreeing). */
  byPart: Map<string, string | null>;
  /** The names of the materials some node uses, in the file's order. */
  used: string[];
  /** False when a used material's name cannot be reported. */
  namesOk: boolean;
}

/** The material of every part as `out.glb` holds it (node -> mesh -> primitive -> material; forma's observation has none). */
export function glbMaterials(glb: Buffer): GlbMaterials | null {
  const json = glbJson(glb);
  if (!json || !glbIsSelfContained(json)) return null;
  const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  const materials = list(json.materials).map((material) => (isRecord(material) && typeof material.name === 'string' ? material.name : null));
  const meshes = list(json.meshes).map((mesh) => {
    const primitive = isRecord(mesh) ? list(mesh.primitives)[0] : undefined;
    const index = isRecord(primitive) && Number.isInteger(primitive.material) ? (primitive.material as number) : -1;
    return index >= 0 && index < materials.length ? index : -1;
  });
  const byPart = new Map<string, string | null>();
  const usedIndex = new Set<number>();
  let namesOk = true;
  for (const node of list(json.nodes)) {
    if (!isRecord(node) || typeof node.name !== 'string' || !Number.isInteger(node.mesh)) continue;
    const index = meshes[node.mesh as number] ?? -1;
    const material = index >= 0 ? materials[index] ?? null : null;
    if (index >= 0) {
      usedIndex.add(index);
      if (material === null || !REPORT_NAME.test(material)) namesOk = false;
    }
    byPart.set(node.name, byPart.has(node.name) && byPart.get(node.name) !== material ? null : material);
  }
  const used = [...usedIndex].sort((a, b) => a - b).map((index) => materials[index]).filter((name): name is string => typeof name === 'string');
  return { byPart, used: [...new Set(used)], namesOk };
}

// ---------------------------------------------------------------------------------------------------------------- union

export interface UnionGroup { keep: string; members: string[]; material: string }
/** `groups` are joined; `dropped` overlap too but do not fit the report's caps: they stay un-joined and get the overlap note. */
export interface UnionPlan { groups: UnionGroup[]; dropped: UnionGroup[] }

/**
 * Spec §6.1: the parts are nodes, an edge is an `Intersecting` contact between two parts of ONE material; every connected
 * component of two or more parts becomes one solid, kept under the name of its largest part. Two overlapping solids of one
 * material otherwise leave their hidden faces inside each other (F0's black faces at the sehpa's apron corners).
 * Only parts with a plain identifier for a name are joined: their names go into the script.
 */
export function planUnion(parts: readonly { name: string; volume: number }[], contacts: readonly FormaContact[], materialOf: ReadonlyMap<string, string | null>): UnionPlan {
  const volume = new Map(parts.map((part) => [part.name, part.volume]));
  const parent = new Map<string, string>();
  const find = (name: string): string => {
    let root = name;
    while (parent.get(root) !== undefined && parent.get(root) !== root) root = parent.get(root)!;
    parent.set(name, root);
    return root;
  };
  const joinable = (name: string): boolean => FORMA_IDENTIFIER.test(name) && volume.has(name) && typeof materialOf.get(name) === 'string';
  for (const contact of contacts) {
    if (contact.kind !== 'Intersecting' || contact.a === contact.b || !joinable(contact.a) || !joinable(contact.b)) continue;
    if (materialOf.get(contact.a) !== materialOf.get(contact.b)) continue;
    for (const name of [contact.a, contact.b]) if (!parent.has(name)) parent.set(name, name);
    const [a, b] = [find(contact.a), find(contact.b)];
    if (a !== b) parent.set(a, b);
  }
  const components = new Map<string, string[]>();
  for (const name of parent.keys()) components.set(find(name), [...(components.get(find(name)) ?? []), name]);
  const groups: UnionGroup[] = [];
  for (const names of components.values()) {
    if (names.length < 2) continue;
    // The largest volume keeps its name; ties and the order of the rest by name, so one build gives one script.
    const members = [...names].sort((a, b) => (volume.get(b)! - volume.get(a)!) || (a < b ? -1 : 1));
    groups.push({ keep: members[0]!, members, material: materialOf.get(members[0]!) as string });
  }
  groups.sort((a, b) => (a.keep < b.keep ? -1 : 1));
  // The report's caps: at most 64 groups and 128 members in all; what does not fit stays un-joined.
  const kept: UnionGroup[] = [];
  const dropped: UnionGroup[] = [];
  let total = 0;
  for (const group of groups) {
    if (dropped.length > 0 || kept.length >= PHOTO_MODEL_SCULPT_REPORT_MAX_PARTS / 2 || total + group.members.length > PHOTO_MODEL_SCULPT_REPORT_MAX_PARTS) { dropped.push(group); continue; }
    kept.push(group);
    total += group.members.length;
  }
  return { groups: kept, dropped };
}

/** The lines appended to the script: `<keep> = <keep> | add(<p2>) | …` and `del("<p2>")` …. Names are identifiers only. */
export function unionEpilogue(groups: readonly UnionGroup[]): string {
  const lines: string[] = [];
  for (const group of groups) {
    if (!group.members.every((name) => FORMA_IDENTIFIER.test(name)) || group.members[0] !== group.keep) throw new Error('sculpt union: a name that is not an identifier');
    const rest = group.members.slice(1);
    lines.push(`${group.keep} = ${group.keep}${rest.map((name) => ` | add(${name})`).join('')}`);
    for (const name of rest) lines.push(`del("${name}")`);
  }
  return `${lines.join('\n')}\n`;
}

/** The note of a union that could not be kept (§6.1): one line a group, cut to the note's cap. */
export function overlapNote(group: UnionGroup): string {
  const tail = ` (material ${group.material}) overlap; join them with add() in your script`;
  const names = group.members.join(', ');
  const room = PHOTO_MODEL_SCULPT_REPORT_MAX_NOTE - tail.length - 'parts '.length;
  // The instruction is the part that must survive a cut: a long list of names is shortened, never the sentence.
  return cutText(`parts ${names.length > room ? `${names.slice(0, Math.max(0, room - 4))} ...` : names}${tail}`, PHOTO_MODEL_SCULPT_REPORT_MAX_NOTE);
}

/**
 * OC-27 step 2 part 1 (`mode: 'plan'`, spec §5.0/§5.3): the light clay tones of the preview-only epilogue, one per material
 * in the order of the materials' names (a part without a material takes the first). Light enough that forma's edge lines
 * stay visible (spike §6), different enough to tell the materials apart.
 */
export const CLAY_TONES: readonly (readonly [number, number, number])[] = [
  [0.8, 0.77, 0.72], [0.62, 0.7, 0.78], [0.78, 0.66, 0.56], [0.66, 0.75, 0.62], [0.8, 0.72, 0.78], [0.7, 0.7, 0.7], [0.84, 0.8, 0.58], [0.58, 0.74, 0.72],
];

/**
 * The lines appended to the script for the three previews only: every part with an identifier name becomes its material's
 * clay tone (`<part> = <part> | mat("clay_<k>", color=(r,g,b), roughness=0.9)`). A part whose name is not an identifier
 * cannot be written into a script and keeps its own colour. Empty when no part can be recoloured.
 */
export function clayEpilogue(parts: readonly string[], materialOf: ReadonlyMap<string, string | null>): string {
  const named = parts.filter((name) => FORMA_IDENTIFIER.test(name));
  const materials = [...new Set(named.map((name) => materialOf.get(name) ?? null).filter((material): material is string => material !== null))].sort();
  const lines = named.map((name) => {
    const material = materialOf.get(name) ?? null;
    const k = material === null ? 0 : materials.indexOf(material) % CLAY_TONES.length;
    const [r, g, b] = CLAY_TONES[k]!;
    return `${name} = ${name} | mat("clay_${k}", color=(${r},${g},${b}), roughness=0.9)`;
  });
  return lines.length > 0 ? `${lines.join('\n')}\n` : '';
}

/** Whether the joined build is what the plan says: every kept part is there with its material, every joined one is gone. */
export function unionHeld(groups: readonly UnionGroup[], after: FormaObservation, materials: GlbMaterials): boolean {
  const names = new Set(after.parts.map((part) => part.name));
  return groups.every((group) => names.has(group.keep) && materials.byPart.get(group.keep) === group.material && group.members.slice(1).every((name) => !names.has(name)));
}

// --------------------------------------------------------------------------------------------------------------- report

export interface BuiltModel {
  observation: FormaObservation;
  materials: GlbMaterials;
}

/** The lists of a `BUILT` report, cut to its caps; `notes` gains a line for what was cut. */
export function describeBuilt(model: BuiltModel, notes: string[]): Pick<PhotoModelSculptReport, 'parts' | 'materials' | 'tris' | 'bounds' | 'findings'> {
  const all = model.observation.parts;
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  let tris = 0;
  for (const part of all) {
    tris += part.tris;
    for (const axis of [0, 1, 2] as const) {
      min[axis] = Math.min(min[axis], part.bboxMin[axis]);
      max[axis] = Math.max(max[axis], part.bboxMax[axis]);
    }
  }
  if (all.length > PHOTO_MODEL_SCULPT_REPORT_MAX_PARTS) notes.unshift(`the model has ${all.length} parts; only the first ${PHOTO_MODEL_SCULPT_REPORT_MAX_PARTS} are listed`);
  if (model.materials.used.length > PHOTO_MODEL_SCULPT_REPORT_MAX_MATERIALS) notes.unshift(`the model has ${model.materials.used.length} materials; only the first ${PHOTO_MODEL_SCULPT_REPORT_MAX_MATERIALS} are listed`);
  return {
    parts: all.slice(0, PHOTO_MODEL_SCULPT_REPORT_MAX_PARTS).map((part) => ({ ...part, material: model.materials.byPart.get(part.name) ?? null })),
    materials: model.materials.used.slice(0, PHOTO_MODEL_SCULPT_REPORT_MAX_MATERIALS),
    tris: Math.min(tris, COUNT_MAX),
    bounds: { min, max },
    findings: model.observation.findings,
  };
}

/** The job's own lines first (they say what to do), then forma's warnings, each cut, sixteen at most. */
export const reportNotes = (own: readonly string[], warnings: readonly string[]): string[] =>
  [...own, ...warnings].slice(0, PHOTO_MODEL_SCULPT_REPORT_MAX_NOTES).map((note) => cutText(note, PHOTO_MODEL_SCULPT_REPORT_MAX_NOTE));

export const reportMessage = (text: string): string => cutTail(text, PHOTO_MODEL_SCULPT_REPORT_MAX_MESSAGE);
