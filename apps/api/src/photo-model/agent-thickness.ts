/**
 * OC-21 (prompt version `sc-3`): the thickness of flat parts and the stretch guard of the DETAILED loop, as pure functions.
 *
 *  - The kinds of flat part and the thickness each may plausibly have (`THICKNESS_KINDS`), which `measure` holds the
 *    agent's thickness rows to and the post-build check holds the build to.
 *  - The post-build check: each part's real material thickness, measured through the build's GLB (rays along the part's
 *    thinnest axis at five inner points, so a 25 mm board over an open apron ring reads 25 mm, a solid block its full
 *    height), compared with the table and the ranges (`partThicknesses`, `thicknessDeltas`).
 *  - The stretch guard: a script that multiplies coordinates by a factor to reach the declared size (`stretchInSource`),
 *    and a build whose parts are all the table's heights times one factor (`stretchAgainstTable`).
 *
 * The GLB is read by hand (its JSON and BIN chunks; no gltf-transform in the loop). Nothing a model wrote is trusted:
 * counts are bounded, a file this cannot read gives no measurement (never a refusal).
 */
import type { PhotoModelSculptReport } from '@keyif/jobs/photo-model';
import { mm } from './agent-prompts';

// ------------------------------------------------------------------------------------------------------------- kinds

/**
 * The kinds of flat part and the plausible thickness of each, mm. Justification (furniture practice and the OC-21 findings):
 *  - top: a table or desk top board. Panels are 18–25 mm, solid wood 20–40 mm, chunky slabs up to 60 mm. The table's
 *    measured board is 22–25 mm; the solid 105–114 mm tops of OC-21 are outside, as they must be.
 *  - glass: tempered glass tops and shelves are 4–19 mm.
 *  - apron: the apron or skirt under a top, listed SEPARATELY from the board; its value is its visible HEIGHT under the
 *    board (a rail 20 mm to a deep skirt 250 mm), never the board's thickness.
 *  - seat: a hard seat slab (bent plywood from 8, plywood 12–20, solid wood 25–50, a thick slab up to 100 mm).
 *  - upholstered_seat: a padded seat with its base, 40–200 mm (OC-21: test8 measured 55–80 mm at the sides).
 *  - backrest: a back panel or padded back, 8–120 mm (a bent plywood back from 8; test6's top roll about 68–80 mm).
 *  - shelf: 12–40 mm (chipboard 16–19, solid wood up to 40).
 *  - panel: a carcass side, door, drawer front, headboard or back panel, 3–50 mm (a hardboard back from 3).
 *  - plate: a metal or base plate, 3–20 mm (a steel base plate 6–12).
 *  - cushion: a loose seat or back cushion, 30–200 mm.
 *  - other: any other flat part (a base plate, a plinth), 3–300 mm: measured and listed, only held to its own row.
 */
export const THICKNESS_KINDS = {
  top: { min: 15, max: 60, label: 'a table or desk top board' },
  glass: { min: 4, max: 19, label: 'a glass top or shelf' },
  apron: { min: 20, max: 250, label: 'an apron or skirt (its height under the board)' },
  seat: { min: 8, max: 100, label: 'a hard seat slab' },
  upholstered_seat: { min: 40, max: 200, label: 'an upholstered seat' },
  backrest: { min: 8, max: 120, label: 'a backrest' },
  shelf: { min: 12, max: 40, label: 'a shelf' },
  panel: { min: 3, max: 50, label: 'a panel, door, drawer front or back panel' },
  plate: { min: 3, max: 20, label: 'a metal or base plate' },
  cushion: { min: 30, max: 200, label: 'a cushion' },
  other: { min: 3, max: 300, label: 'a flat part' },
} as const satisfies Record<string, { min: number; max: number; label: string }>;
/**
 * OC-30 step 0 (`sc-4f`, S0.5): a band, strip, edge or moulding (batch 1's M19 `top_band`, 12 mm, refused as an apron, then as
 * other, then held to top or glass). Only an sc-4f `measure` takes it; older versions read and answer as before.
 */
export const THICKNESS_TRIM = { min: 3, max: 40, label: 'a band, strip, edge or moulding (trim)' } as const;
/** Every kind with its range, `trim` too (a stored sc-4f table holds it; `THICKNESS_KINDS` stays the older versions' list). */
export const THICKNESS_RANGES = { ...THICKNESS_KINDS, trim: THICKNESS_TRIM } as const satisfies Record<string, { min: number; max: number; label: string }>;
export type ThicknessKind = keyof typeof THICKNESS_RANGES;
export const THICKNESS_KIND_NAMES = Object.keys(THICKNESS_KINDS) as ThicknessKind[];
/** Any kind a stored table may hold (`trim` included). `measure` refuses `trim` before sc-4f (`parseMeasureInput`). */
export const isThicknessKind = (value: unknown): value is ThicknessKind => typeof value === 'string' && Object.hasOwn(THICKNESS_RANGES, value);

/** How a thickness was read: a view at the part's own height looking at its edge, a side view, or not visible in any photo. */
export const THICKNESS_METHODS = ['edge_on', 'side_view', 'hidden'] as const;
export type ThicknessMethod = (typeof THICKNESS_METHODS)[number];
export const isThicknessMethod = (value: unknown): value is ThicknessMethod => typeof value === 'string' && (THICKNESS_METHODS as readonly string[]).includes(value);

export interface ThicknessRow { part: string; kind: ThicknessKind; thicknessMm: number; photo: number; method: ThicknessMethod }

const words = (name: string): string[] => name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter((word) => word.length > 0)
  .map((word) => (word.length > 3 ? word.replace(/s$/, '') : word));
/** Words of a part that is long and thin, never flat: legs, posts, rails. */
const LINEAR = new Set(['leg', 'foot', 'feet', 'post', 'column', 'pedestal', 'stretcher', 'tube', 'rod', 'arm', 'armrest', 'spindle', 'caster', 'castor', 'rail', 'bar', 'slat', 'shaft', 'handle', 'knob', 'frame']);
/** Words of a flat part, and the kind each suggests. */
const FLAT: Readonly<Record<string, ThicknessKind>> = {
  top: 'top', tabletop: 'top', desktop: 'top', worktop: 'top', countertop: 'top', board: 'top', slab: 'top', plate: 'plate', tray: 'top',
  glass: 'glass', apron: 'apron', skirt: 'apron', seat: 'seat', back: 'backrest', backrest: 'backrest', shelf: 'shelf', shelve: 'shelf',
  panel: 'panel', side: 'panel', door: 'panel', lid: 'panel', headboard: 'panel', cushion: 'cushion', pad: 'cushion',
};

/** The kind a part's name suggests (`seat_cushion` is a cushion, `back_leg` none), or null. */
export function kindOfName(name: string): ThicknessKind | null {
  const list = words(name);
  if (list.some((word) => LINEAR.has(word))) return null;
  if (list.includes('apron') || list.includes('skirt')) return 'apron';
  if (list.includes('cushion') || list.includes('upholster') || list.includes('upholstered')) return list.includes('seat') ? 'upholstered_seat' : 'cushion';
  // The most specific word wins: a back panel is a panel, a base plate a plate.
  if (list.includes('plate')) return 'plate';
  if (list.includes('panel')) return 'panel';
  for (const word of list) if (FLAT[word]) return FLAT[word];
  return null;
}

/** The kinds a row may take when its name suggests `named` (a top may be glass, a seat upholstered, a back a cushion). */
const KIND_FAMILY: Readonly<Record<ThicknessKind, readonly ThicknessKind[]>> = {
  top: ['top', 'glass'], glass: ['glass', 'top', 'shelf', 'panel'], apron: ['apron'], seat: ['seat', 'upholstered_seat', 'cushion'],
  upholstered_seat: ['upholstered_seat', 'seat', 'cushion'], backrest: ['backrest', 'cushion', 'panel', 'upholstered_seat'], shelf: ['shelf', 'glass'],
  panel: ['panel', 'glass', 'backrest', 'plate'], cushion: ['cushion', 'upholstered_seat', 'backrest', 'seat'], plate: ['plate', 'panel', 'other'], other: THICKNESS_KIND_NAMES,
  trim: ['trim'],
};
/** OC-30 step 0: words of a part that is a band, strip or edge (architect review: only such a name may take `trim`). */
const TRIM_WORDS = new Set(['band', 'strip', 'edge', 'edging', 'trim', 'moulding', 'molding', 'lip', 'bead', 'banding', 'fascia']);
/**
 * OC-21 A2: the kinds a thickness row of this part name may take (any, when the name suggests none). OC-30 step 0 (`sc4f`):
 * and `trim` for a name with a band, strip or edge word (a top or a seat keeps its own range).
 */
export function kindsForName(name: string, sc4f = false): readonly ThicknessKind[] {
  const named = kindOfName(name);
  const kinds = named ? KIND_FAMILY[named] : THICKNESS_KIND_NAMES;
  return sc4f && !kinds.includes('trim') && words(name).some((word) => TRIM_WORDS.has(word)) ? [...kinds, 'trim'] : kinds;
}

/**
 * Whether a row of the measurement table is a flat part that needs a thickness row: its name says so (`top`, `seat`,
 * `shelf`, `apron`), or it is a horizontal slab (height at most a quarter of its width and at most 150 mm). A part named
 * as long and thin (a leg, a post, a rail) never is.
 */
export function isFlatRow(row: { part: string; topMm: number; bottomMm: number; heightMm: number }): boolean {
  const list = words(row.part);
  if (list.some((word) => LINEAR.has(word))) return false;
  if (kindOfName(row.part) !== null) return true;
  return row.heightMm <= 150 && row.heightMm <= 0.25 * Math.max(row.topMm, row.bottomMm);
}

// ------------------------------------------------------------------------------------------------------- GLB geometry

type Vec3 = [number, number, number];
export interface PartMesh {
  name: string;
  /** Nine numbers per triangle: millimetres on the script's axes (X width, Y depth, Z up). */
  tri: Float64Array;
  min: Vec3;
  max: Vec3;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const nonNegInt = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;
/** The most triangles the thickness check reads (the build is held to 50 000). */
export const THICKNESS_MAX_TRIANGLES = 200_000;

/**
 * Each mesh node's triangles, read by hand from a binary glTF: float positions, unsigned indices (or none), no node
 * transforms (the worker bakes forma's instancing out before storing the file, OC-26; a node with one is left out). Null
 * for a file this cannot read.
 */
export function glbPartMeshes(glb: Uint8Array, onSkip: (name: string) => void = () => {}): PartMesh[] | null {
  const bytes = Buffer.from(glb.buffer, glb.byteOffset, glb.byteLength);
  if (bytes.length < 28 || bytes.toString('latin1', 0, 4) !== 'glTF') return null;
  const jsonLength = bytes.readUInt32LE(12);
  if (bytes.readUInt32LE(16) !== 0x4e4f534a || jsonLength > bytes.length - 28 || jsonLength > 8 * 1024 * 1024) return null;
  let json: unknown;
  try { json = JSON.parse(bytes.toString('utf8', 20, 20 + jsonLength)); } catch { return null; }
  if (!isRecord(json)) return null;
  const binAt = 20 + jsonLength;
  if (binAt + 8 > bytes.length || bytes.readUInt32LE(binAt + 4) !== 0x004e4942) return null;
  const binLength = bytes.readUInt32LE(binAt);
  if (binAt + 8 + binLength > bytes.length) return null;
  const bin = bytes.subarray(binAt + 8, binAt + 8 + binLength);
  const views = list(json.bufferViews);
  const accessors = list(json.accessors);
  const meshes = list(json.meshes);

  const read = (index: unknown, kind: 'position' | 'index'): number[] | null => {
    const accessor = nonNegInt(index) ? accessors[index] : undefined;
    if (!isRecord(accessor) || !nonNegInt(accessor.count) || !nonNegInt(accessor.bufferView)) return null;
    const view = views[accessor.bufferView];
    if (!isRecord(view) || (view.buffer !== undefined && view.buffer !== 0)) return null;
    const viewOffset = nonNegInt(view.byteOffset) ? view.byteOffset : 0;
    const offset = viewOffset + (nonNegInt(accessor.byteOffset) ? accessor.byteOffset : 0);
    const out: number[] = [];
    if (kind === 'position') {
      if (accessor.componentType !== 5126 || accessor.type !== 'VEC3') return null;
      const stride = nonNegInt(view.byteStride) && view.byteStride > 0 ? view.byteStride : 12;
      if (offset + stride * (accessor.count - 1) + 12 > bin.length && accessor.count > 0) return null;
      for (let v = 0; v < accessor.count; v++) for (let c = 0; c < 3; c++) out.push(bin.readFloatLE(offset + v * stride + c * 4));
      return out;
    }
    const size = accessor.componentType === 5121 ? 1 : accessor.componentType === 5123 ? 2 : accessor.componentType === 5125 ? 4 : 0;
    if (size === 0 || accessor.type !== 'SCALAR' || offset + size * accessor.count > bin.length) return null;
    for (let i = 0; i < accessor.count; i++) out.push(size === 1 ? bin.readUInt8(offset + i) : size === 2 ? bin.readUInt16LE(offset + i * 2) : bin.readUInt32LE(offset + i * 4));
    return out;
  };

  const parts = new Map<string, number[]>();
  let triangles = 0;
  for (const [at, node] of list(json.nodes).entries()) {
    if (!isRecord(node) || node.mesh === undefined) continue;
    if (node.translation !== undefined || node.rotation !== undefined || node.scale !== undefined || node.matrix !== undefined) {
      onSkip(typeof node.name === 'string' ? node.name.slice(0, 64) : `node${at}`);
      continue;
    }
    const mesh = nonNegInt(node.mesh) ? meshes[node.mesh] : undefined;
    if (!isRecord(mesh)) return null;
    const name = typeof node.name === 'string' && node.name.length > 0 ? node.name : typeof mesh.name === 'string' && mesh.name.length > 0 ? mesh.name : `node${at}`;
    const into = parts.get(name) ?? [];
    for (const primitive of list(mesh.primitives)) {
      if (!isRecord(primitive) || !isRecord(primitive.attributes) || (primitive.mode !== undefined && primitive.mode !== 4)) return null;
      const position = read(primitive.attributes.POSITION, 'position');
      if (!position) return null;
      const order = primitive.indices === undefined ? position.map((_v, i) => i).filter((i) => i < position.length / 3) : read(primitive.indices, 'index');
      if (!order || order.length % 3 !== 0) return null;
      triangles += order.length / 3;
      if (triangles > THICKNESS_MAX_TRIANGLES) return null;
      for (const vertex of order) {
        if (vertex * 3 + 2 >= position.length) return null;
        // glTF (metres, Y up, the front +Z) to the script's millimetres (X width, Y depth with the front -Y, Z up).
        into.push(position[vertex * 3]! * 1000, -position[vertex * 3 + 2]! * 1000, position[vertex * 3 + 1]! * 1000);
      }
    }
    parts.set(name, into);
  }
  const out: PartMesh[] = [];
  for (const [name, values] of parts) {
    if (values.length === 0) continue;
    const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < values.length; i++) {
      const axis = i % 3;
      min[axis] = Math.min(min[axis]!, values[i]!);
      max[axis] = Math.max(max[axis]!, values[i]!);
    }
    if (![...min, ...max].every(Number.isFinite)) return null;
    out.push({ name, tri: Float64Array.from(values), min, max });
  }
  return out.length > 0 ? out : null;
}

// --------------------------------------------------------------------------------------------------------- thickness

export interface PartThickness {
  part: string;
  /** The part's material thickness along `axis`, mm (0.1 mm). */
  mm: number;
  axis: 'x' | 'y' | 'z';
  /** `ray`: measured through the material at inner points; `bbox`: no ray met material (a ring, a frame), the box's thin side. */
  method: 'ray' | 'bbox';
  /** Whether the part is plate-like: its thinnest side at most `PLATE_RATIO` of its middle one. */
  plate: boolean;
  /** The part's box extent along z, mm (an apron's height). */
  heightMm: number;
}
export const PLATE_RATIO = 0.35;
const AXES = ['x', 'y', 'z'] as const;
/** The inner points the rays go through, as shares of the part's box on the two other axes (off-centre, so no ray runs along a diagonal edge). */
const SAMPLES: readonly [number, number][] = [[0.503, 0.497], [0.27, 0.51], [0.73, 0.49], [0.49, 0.27], [0.51, 0.73]];
const HIT_EPSILON = 0.01;

/**
 * Where one axis-aligned line through the point (`pa` on axis `a`, `pb` on axis `b`) crosses the mesh's surface along
 * `axis`: sorted, a crossing met twice (on a shared edge) once. OC-22's symmetry check reads the first and the last.
 */
export function hitsAlong(mesh: PartMesh, axis: 0 | 1 | 2, a: 0 | 1 | 2, b: 0 | 1 | 2, pa: number, pb: number): number[] {
  const hits: number[] = [];
  const t = mesh.tri;
  for (let i = 0; i < t.length; i += 9) {
    const ax = t[i + a]!, ay = t[i + b]!, bx = t[i + 3 + a]!, by = t[i + 3 + b]!, cx = t[i + 6 + a]!, cy = t[i + 6 + b]!;
    const det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(det) < 1e-9) continue;
    const l1 = ((by - cy) * (pa - cx) + (cx - bx) * (pb - cy)) / det;
    const l2 = ((cy - ay) * (pa - cx) + (ax - cx) * (pb - cy)) / det;
    const l3 = 1 - l1 - l2;
    if (l1 < -1e-9 || l2 < -1e-9 || l3 < -1e-9) continue;
    hits.push(l1 * t[i + axis]! + l2 * t[i + 3 + axis]! + l3 * t[i + 6 + axis]!);
  }
  hits.sort((x, y) => x - y);
  const unique: number[] = [];
  for (const hit of hits) if (unique.length === 0 || hit - unique[unique.length - 1]! > HIT_EPSILON) unique.push(hit);
  return unique;
}

/** The material along one axis-aligned line through `point` (on axes `a`, `b`): the longest inside interval, or null (an odd crossing count). */
function materialAlong(mesh: PartMesh, axis: 0 | 1 | 2, a: 0 | 1 | 2, b: 0 | 1 | 2, pa: number, pb: number): number | null {
  const unique = hitsAlong(mesh, axis, a, b, pa, pb);
  if (unique.length === 0 || unique.length % 2 !== 0) return null;
  let longest = 0;
  for (let i = 0; i < unique.length; i += 2) longest = Math.max(longest, unique[i + 1]! - unique[i]!);
  return longest;
}

const tenth = (value: number): number => Math.round(value * 10) / 10;

/** One part's thickness (see `PartThickness`). */
export function partThickness(mesh: PartMesh): PartThickness {
  const extent = [0, 1, 2].map((axis) => mesh.max[axis]! - mesh.min[axis]!);
  const order = ([0, 1, 2] as const).slice().sort((p, q) => extent[p]! - extent[q]!);
  const axis = order[0]!, a = order[1]!, b = order[2]!;
  const plate = extent[axis]! <= PLATE_RATIO * extent[a]!;
  const found: number[] = [];
  for (const [ua, ub] of SAMPLES) {
    const value = materialAlong(mesh, axis, a, b, mesh.min[a]! + ua * extent[a]!, mesh.min[b]! + ub * extent[b]!);
    if (value !== null && value > 0) found.push(value);
  }
  found.sort((x, y) => x - y);
  const median = found.length > 0 ? found[Math.floor((found.length - 1) / 2)]! : null;
  return { part: mesh.name, mm: tenth(median ?? extent[axis]!), axis: AXES[axis], method: median === null ? 'bbox' : 'ray', plate, heightMm: tenth(extent[2]!) };
}

/** Every part's thickness from a build's GLB; null when the file cannot be read (then nothing is said about thickness). */
export function partThicknesses(glb: Uint8Array | null, onSkip?: (name: string) => void): PartThickness[] | null {
  if (!glb) return null;
  const meshes = glbPartMeshes(glb, onSkip);
  return meshes ? meshes.slice(0, 64).map(partThickness) : null;
}

/** A thickness difference the code found, in the reviewer's difference shape. */
export interface ThicknessDifference { part: string; model: string; fix: string }

export const THICKNESS_TOLERANCE_MM = 3;
export const THICKNESS_TOLERANCE_RATIO = 0.1;

/**
 * OC-21 A3: the build's parts against the table's thickness rows and the kinds' ranges. A row's part is found by name (a
 * joined part's members count for it); an apron row is compared with its own part's height; only plate-like parts are
 * compared (a joined group that is not one, such as a seat with its legs, has no thickness axis of its own). A plate-like part with a flat
 * name and no row is held to its name's range. Returns the agent's lines and the same as reviewer differences.
 */
export function thicknessDeltas(rows: readonly ThicknessRow[], measured: readonly PartThickness[], report: Pick<PhotoModelSculptReport, 'merged'>): { lines: string[]; differences: ThicknessDifference[] } {
  const lines: string[] = [];
  const differences: ThicknessDifference[] = [];
  const kept = new Map<string, string>();
  for (const group of report.merged) for (const member of group.members) kept.set(member, group.keep);
  const seen = new Set<string>();
  const find = (name: string) => measured.find((part) => part.part === name) ?? measured.find((part) => part.part === kept.get(name)) ?? measured.find((part) => sameWords(part.part, name));
  const valueOf = (part: PartThickness, kind: ThicknessKind) => (kind === 'apron' ? part.heightMm : part.mm);
  const how = (part: PartThickness, kind: ThicknessKind) => (kind === 'apron' ? 'high' : `thick (along ${part.axis}, ${part.method === 'ray' ? 'measured through the material' : 'its box'})`);
  for (const row of rows) {
    // An apron joined into the top by the union has no height of its own: it is not compared (the board still is).
    const part = row.kind === 'apron' ? measured.find((entry) => entry.part === row.part) ?? measured.find((entry) => sameWords(entry.part, row.part)) : find(row.part);
    if (!part) continue;
    // Only a plate-like part has a thickness to measure (an apron row reads its height). A part that is not one (a seat
    // joined with its legs by the union, a console's carcass in one solid) has no axis of its own: not compared.
    if (row.kind !== 'apron' && !part.plate) continue;
    seen.add(part.part);
    const value = valueOf(part, row.kind);
    const range = THICKNESS_RANGES[row.kind];
    if (Math.abs(value - row.thicknessMm) > Math.max(THICKNESS_TOLERANCE_MM, THICKNESS_TOLERANCE_RATIO * row.thicknessMm)) {
      lines.push(`${part.part}: the build is ${mm(value)} mm ${how(part, row.kind)}; your table says ${mm(row.thicknessMm)} mm (photo ${row.photo}, ${row.method})`);
      differences.push({ part: part.part, model: `${mm(value)} mm ${row.kind === 'apron' ? 'high' : 'thick'}`, fix: `${mm(row.thicknessMm)} mm as measured (photo ${row.photo}, ${row.method})` });
    } else if (value < range.min || value > range.max) {
      lines.push(`${part.part}: ${mm(value)} mm is outside ${range.min}–${range.max} mm for ${range.label}`);
      differences.push({ part: part.part, model: `${mm(value)} mm`, fix: `${range.min}–${range.max} mm for ${range.label}` });
    }
  }
  for (const part of measured) {
    if (seen.has(part.part) || !part.plate) continue;
    const kind = kindOfName(part.part);
    if (!kind || kind === 'apron') continue;
    const range = THICKNESS_RANGES[kind];
    if (part.mm < range.min || part.mm > range.max) {
      lines.push(`${part.part}: ${mm(part.mm)} mm ${how(part, kind)} is outside ${range.min}–${range.max} mm for ${range.label}, and your table has no thickness for it`);
      differences.push({ part: part.part, model: `${mm(part.mm)} mm thick`, fix: `${range.min}–${range.max} mm for ${range.label}; measure it edge-on` });
    }
  }
  if (lines.length > 0) {
    lines.push('A top over an apron is a board plus a thin apron ring with an open underside unless a photo of the underside shows it solid; '
      + 'never make a part thicker to reach the declared height.');
  }
  return { lines, differences };
}

const sameWords = (a: string, b: string): boolean => {
  const x = a.toLowerCase().replace(/[^a-z0-9]/g, ''), y = b.toLowerCase().replace(/[^a-z0-9]/g, '');
  return x.length > 0 && x === y;
};

// ---------------------------------------------------------------------------------------------------------- stretch

/** A name that reads as a scale factor (`k`, `kz`, `sz`, `SY`, `DS`, `scale_z`, `stretch`, `h_factor`). */
const SCALE_NAME = /^(?:[kK][xyzhXYZH]?|[sS][xyzXYZ]|[dD][sS]|[xyzhXYZH]_?(?:scale|fac|factor|mult|stretch|k)|(?:v|h|z)?scale(?:_?[xyzh])?|SCALE(?:_?[XYZH])?|stretch\w*|STRETCH\w*|fit_?(?:k|scale|factor)|(?:scale|stretch)_?factor|FACTOR|factor)$/;
/** A name of the declared size in a script (`H`, `DECL_D`, `HEIGHT`, `target_h`). */
const DECLARED_NAME = /\b(?:[WDH]|DECL\w*|decl\w*|HEIGHT|WIDTH|DEPTH|declared\w*|target\w*|TARGET\w*)\b/;
const NUMBER = /^\s*\(?\s*(\d+(?:\.\d+)?)\s*\)?\s*$/;
const STRETCH_MIN = 0.6;
const STRETCH_MAX = 1.7;
const STRETCH_SAME = 0.05;
const near1 = (value: number): boolean => Math.abs(value - 1) <= STRETCH_SAME;
/** A count in a denominator: a spacing (`W / (n - 1)`), never a scale. */
const SPACING = /-\s*1\b|\b(?:n|N|count|num\w*|steps?|segments?|seg|divisions?|len)\b/;
/** A line that applies a factor to a radius or a width: a taper or a proportion. */
const TAPER = /\b(?:r|rad|radius|r[0-9]|w|width|wid|top_w|bottom_w|half_w|taper\w*|diameter|dia)\s*\*|\*\s*(?:r|rad|radius|w|width|wid|diameter|dia)\b/;
/** A line in photo pixels (a px-to-mm scale). */
const PIXELS = /\bpx\b|pixel|_px\b|\bpx_|\bu_?px|\bv_?px/i;
/** A line of heights or coordinates: z, a height, a point list, vertices, the declared size's name or a profile. */
const COORDINATES = /\b(?:z\w*|h|hh|height\w*|hgt|[yY]|pts|points?|verts?|vertices|coords?|prof\w*|p|v|H|HEIGHT|DECL\w*)\b/;
const escape = (name: string): string => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * OC-21 A4: whether a build's source multiplies coordinates by a factor to reach the declared size. Caught:
 *  - a scale-named variable (`k`, `sz`, `SY`, `DS`, `scale_z`) set to a number between 0.6 and 1.7 that is not within 5 % of
 *    1 (`k=1.43`, `sz=1.25`, `DS = 1.2`), or to a ratio (`630/440`, `DECL_D / (Y_REAR - Y_FRONT)`, `H / measured`), and used as
 *    a multiplier (`* k`, `k *`);
 *  - forma `scale(...)` stages that stretch one axis only, by the same kind of factor, on two or more stages.
 * Returns what was found (the agent's line names it), or null. Ordinary arithmetic (`W/2`, a camera model) is not caught.
 */
export function stretchInSource(code: string): string | null {
  const assignment = /^[ \t]*([A-Za-z_]\w*)[ \t]*=(?!=)[ \t]*([^\n#]+)$/gm;
  for (const match of code.matchAll(assignment)) {
    const name = match[1]!;
    if (!SCALE_NAME.test(name)) continue;
    const expression = match[2]!.split(';')[0]!.trim();
    let factor: number | null = null;
    let ratio = false;
    const literal = NUMBER.exec(expression);
    if (literal) factor = Number(literal[1]);
    else {
      const parts = /^\(?\s*(\d+(?:\.\d+)?)\s*\)?\s*\/\s*\(?\s*(\d+(?:\.\d+)?)\s*\)?$/.exec(expression);
      if (parts) factor = Number(parts[1]) / Number(parts[2]);
      else if (expression.includes('/')) {
        // A ratio of the declared size to something measured: the declared size above the line, and a denominator that is
        // neither a small constant (`W/2` is a half) nor a count (`(n - 1)`, `count`, `len(...)`: a spacing).
        const at = expression.indexOf('/');
        const denominator = expression.slice(at + 1).trim();
        const small = NUMBER.exec(denominator);
        ratio = DECLARED_NAME.test(expression.slice(0, at)) && !(small && Number(small[1]) <= 10) && !SPACING.test(denominator);
      }
    }
    if (factor !== null && (!(factor >= STRETCH_MIN && factor <= STRETCH_MAX) || near1(factor))) continue;
    if (factor === null && !ratio) continue;
    const used = new RegExp(`\\*\\s*${escape(name)}\\b|\\b${escape(name)}\\s*\\*(?!\\*)`);
    const rest = code.slice(0, match.index) + code.slice(match.index + match[0].length);
    const uses = rest.split('\n').filter((line) => used.test(line));
    // A factor on one radius or width (a taper, a proportion) or on pixels (a photo scale) is shaping, not a stretch. A
    // stretch feeds heights or coordinates: used on two or more lines, or on a line of z, heights, points or the declared size.
    const shaping = (line: string) => TAPER.test(line) || PIXELS.test(line);
    const fed = uses.filter((line) => !shaping(line));
    if (fed.length >= 2 || fed.some((line) => COORDINATES.test(line))) {
      return factor !== null ? `${name} = ${Math.round(factor * 1000) / 1000} multiplies coordinates` : `${name} = ${expression.slice(0, 40)} multiplies coordinates`;
    }
  }
  let stretched = 0;
  for (const match of code.matchAll(/\bscale\(\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\)/g)) {
    const factors = [Number(match[1]), Number(match[2]), Number(match[3])];
    if (!factors.every(Number.isFinite)) continue;
    const off = factors.filter((value) => !near1(value));
    if (off.length === 1 && off[0]! >= STRETCH_MIN && off[0]! <= STRETCH_MAX) stretched += 1;
  }
  return stretched >= 2 ? `${stretched} scale(...) stages stretch one axis` : null;
}

/**
 * OC-21 A4: whether the build's parts are the table's heights times one factor (the table was right, the build stretched
 * it): at least two rows of 20 mm or more, at least 60 % of them within 4 % of the median ratio, and that ratio at least
 * 8 % from 1. Returns the factor, or null.
 */
export function stretchAgainstTable(rows: readonly { part: string; heightMm: number }[], report: Pick<PhotoModelSculptReport, 'parts' | 'merged'>): number | null {
  const kept = new Map<string, string>();
  for (const group of report.merged) for (const member of group.members) kept.set(member, group.keep);
  const ratios: number[] = [];
  for (const row of rows) {
    if (!(row.heightMm >= 20)) continue;
    const part = report.parts.find((entry) => entry.name === row.part) ?? report.parts.find((entry) => entry.name === kept.get(row.part)) ?? report.parts.find((entry) => sameWords(entry.name, row.part));
    if (!part) continue;
    ratios.push((part.bboxMax[2] - part.bboxMin[2]) / row.heightMm);
  }
  if (ratios.length < 2) return null;
  const sorted = [...ratios].sort((x, y) => x - y);
  const k = sorted[Math.floor((sorted.length - 1) / 2)]!;
  const agreeing = ratios.filter((ratio) => Math.abs(ratio / k - 1) <= 0.04).length;
  return Math.abs(k - 1) >= 0.08 && agreeing >= Math.max(2, Math.ceil(0.6 * ratios.length)) ? Math.round(k * 100) / 100 : null;
}
