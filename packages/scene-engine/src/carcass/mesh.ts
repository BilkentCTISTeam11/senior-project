/**
 * CV3-02a §6 — Part list → mesh data. Each Part is a box (6 quads, 12 triangles, flat normals, the `extrude.ts` quad
 * convention); parts are merged per material slot, so a module is at most five meshes (carcass, front, handle, glass, metal; kitchen modules never use metal).
 * UVs are in metres; the texture's U axis follows the grain (the Part's length, or its width when the grain runs across),
 * so wood grain runs the right way on every face that shows it.
 */
import { facingQuad, mergeMeshData, type MeshData } from '../extrude';
import { AO_RADIUS, createAoContext, type AoContext, type AoOptions } from './ao';
import { handleMesh } from './handleMesh';
import { MATERIAL_SLOTS, type MaterialSlot } from './constants';
import { PART_LENGTH_AXIS, PART_UNITS_PER_METRE, PART_WIDTH_AXIS, type Part, type PartAxis } from './parts';

const AXES: readonly PartAxis[] = ['x', 'y', 'z'];
const INDEX: Readonly<Record<PartAxis, 0 | 1 | 2>> = { x: 0, y: 1, z: 2 };

/** A Part's extent `ext` and corners `min`, `max` in metres along the module axes. */
export function partBounds(sizeMm: readonly [number, number, number], positionMm: readonly [number, number, number], thicknessAxis: PartAxis) {
  const ext: [number, number, number] = [0, 0, 0];
  ext[INDEX[PART_LENGTH_AXIS[thicknessAxis]]] = sizeMm[0] / PART_UNITS_PER_METRE;
  ext[INDEX[PART_WIDTH_AXIS[thicknessAxis]]] = sizeMm[1] / PART_UNITS_PER_METRE;
  ext[INDEX[thicknessAxis]] = sizeMm[2] / PART_UNITS_PER_METRE;
  const min = positionMm.map((c, i) => c / PART_UNITS_PER_METRE - ext[i]! / 2) as [number, number, number];
  const max = positionMm.map((c, i) => c / PART_UNITS_PER_METRE + ext[i]! / 2) as [number, number, number];
  return { ext, min, max };
}

/**
 * One Part's box: `sizeMm` `[length, width, thickness]` and `positionMm` (centre) in 0.1 mm units along the module axes
 * given by `thicknessAxis` (see `PART_LENGTH_AXIS`), output in metres.
 */
export function boxMesh(
  sizeMm: readonly [number, number, number],
  positionMm: readonly [number, number, number],
  thicknessAxis: PartAxis,
  grainAlongLength: boolean | null,
  shade?: { ctx: AoContext; self: string },
  edge = false,
  grainShift?: GrainShift,
): MeshData {
  const { min, max, ext } = partBounds(sizeMm, positionMm, thicknessAxis);
  const lengthAxis = PART_LENGTH_AXIS[thicknessAxis];
  const widthAxis = PART_WIDTH_AXIS[thicknessAxis];
  const grainAxis = grainAlongLength === false ? widthAxis : lengthAxis;
  const faces: MeshData[] = [];
  for (const normalAxis of AXES)
    for (const sign of [-1, 1] as const) {
      const [a, b] = AXES.filter((axis) => axis !== normalAxis) as [PartAxis, PartAxis];
      // U follows the grain when the grain lies in this face, V is the other in-plane axis.
      const [u, v] = b === grainAxis ? [b, a] : [a, b];
      const n = INDEX[normalAxis];
      const plane = sign > 0 ? max[n] : min[n];
      const corner = (uHigh: boolean, vHigh: boolean): [number, number, number] => {
        const p: [number, number, number] = [0, 0, 0];
        p[n] = plane;
        p[INDEX[u]] = uHigh ? max[INDEX[u]] : min[INDEX[u]];
        p[INDEX[v]] = vHigh ? max[INDEX[v]] : min[INDEX[v]];
        return p;
      };
      const normal: [number, number, number] = [0, 0, 0];
      normal[n] = sign;
      const du = ext[INDEX[u]];
      const dv = ext[INDEX[v]];
      if (shade) {
        const shaded = shadedFace(shade, { min, max, n, normal, u: INDEX[u], v: INDEX[v], plane, du, dv });
        faces.push(edge ? withEdge(shaded, du, dv) : shaded);
        continue;
      }
      const quad = facingQuad([corner(false, false), corner(true, false), corner(true, true), corner(false, true)], normal, [
        [0, 0],
        [du, 0],
        [du, dv],
        [0, dv],
      ]);
      faces.push(edge ? withEdge(quad, du, dv) : quad);
    }
  return mergeMeshData(grainShift ? faces.map((face) => shiftUvs(face, grainShift)) : faces);
}

/**
 * CV3-09r-4: where on the shared wood texture one part starts, so neighbouring panels do not show the same pattern. `u`, `v` in metres
 * (any value works, the texture repeats), `flip` mirrors the grain across U. Never turns the grain: it keeps running along the part.
 */
export interface GrainShift {
  u: number;
  v: number;
  flip: boolean;
}

/** Texture offset of one part, from a seed (an item) and the part key: deterministic, no randomness, no state. */
export function grainShiftOf(seed: string, partKey: string): GrainShift {
  let h = 2166136261;
  for (const ch of `${seed}|${partKey}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 3266489909) >>> 0;
  h ^= h >>> 16;
  const unit = (n: number) => ((h >>> n) & 0xfff) / 0x1000;
  return { u: unit(0) * 6.4, v: unit(12) * 6.4, flip: ((h >>> 24) & 1) === 1 };
}

/** UVs moved (and mirrored) per `shift`; the edge-band data keeps the face's own coordinates. */
function shiftUvs(face: MeshData, shift: GrainShift): MeshData {
  const uvs = new Float32Array(face.uvs.length);
  for (let i = 0; i < uvs.length; i += 2) {
    uvs[i] = (shift.flip ? -face.uvs[i]! : face.uvs[i]!) + shift.u;
    uvs[i + 1] = face.uvs[i + 1]! + shift.v;
  }
  return { ...face, uvs };
}

/** CV3-09r-2: the face's own UVs (0..du, 0..dv in metres) and its extent per vertex, for the shader's edge band. */
function withEdge(face: MeshData, du: number, dv: number): MeshData {
  const count = face.positions.length / 3;
  const edge = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) edge.set([face.uvs[i * 2]!, face.uvs[i * 2 + 1]!, du, dv], i * 4);
  return { ...face, edge };
}

interface FaceFrame {
  min: number[];
  max: number[];
  n: number;
  normal: [number, number, number];
  u: number;
  v: number;
  plane: number;
  du: number;
  dv: number;
}

/** Fractions along one in-plane axis where a cavity face gets vertices: the ends and, when the face is long enough, one `AO_RADIUS` in from each. */
const gridLines = (size: number): number[] => (size > 2 * AO_RADIUS * 1.2 ? [0, AO_RADIUS / size, 1 - AO_RADIUS / size, 1] : size > AO_RADIUS * 0.5 ? [0, 0.5, 1] : [0, 1]);

/**
 * One face of a box with baked occlusion (CV3-09r-3). A face that looks into a closed-in cavity becomes a grid with a vertex
 * every `AO_RADIUS` from its edges (UVs follow the original quad), any other face stays the plain quad with factor 1.
 */
function shadedFace(shade: { ctx: AoContext; self: string }, f: FaceFrame): MeshData {
  const point = (s: number, t: number): [number, number, number] => {
    const p: [number, number, number] = [0, 0, 0];
    p[f.n] = f.plane;
    p[f.u] = f.min[f.u]! + s * (f.max[f.u]! - f.min[f.u]!);
    p[f.v] = f.min[f.v]! + t * (f.max[f.v]! - f.min[f.v]!);
    return p;
  };
  const centre = point(0.5, 0.5);
  const xy: [number, number, number, number] = [Math.min(f.min[0]!, f.max[0]!), Math.min(f.min[1]!, f.max[1]!), Math.max(f.min[0]!, f.max[0]!), Math.max(f.min[1]!, f.max[1]!)];
  const lit = shade.ctx.cavityFace(centre, f.normal, xy);
  const S = lit ? gridLines(f.max[f.u]! - f.min[f.u]!) : [0, 1];
  const T = lit ? gridLines(f.max[f.v]! - f.min[f.v]!) : [0, 1];
  const nu = S.length;
  const positions = new Float32Array(nu * T.length * 3);
  const normals = new Float32Array(nu * T.length * 3);
  const uvs = new Float32Array(nu * T.length * 2);
  const ao = new Float32Array(nu * T.length).fill(1);
  T.forEach((t, j) =>
    S.forEach((s, i) => {
      const k = j * nu + i;
      const p = point(s, t);
      positions.set(p, k * 3);
      normals.set(f.normal, k * 3);
      uvs.set([s * f.du, t * f.dv], k * 2);
      if (lit) ao[k] = shade.ctx.factor(p, f.normal, shade.self);
    }),
  );
  // Winding as `facingQuad` decides it for the first cell.
  const q = facingQuad([point(S[0]!, T[0]!), point(S[1]!, T[0]!), point(S[1]!, T[1]!), point(S[0]!, T[1]!)], f.normal, [[0, 0], [1, 0], [1, 1], [0, 1]]);
  const forward = q.indices[1] === 1;
  const idx: number[] = [];
  for (let j = 0; j < T.length - 1; j++)
    for (let i = 0; i < nu - 1; i++) {
      const a = j * nu + i;
      const b = a + 1;
      const c = b + nu;
      const d = a + nu;
      idx.push(...(forward ? [a, b, c, a, c, d] : [a, c, b, a, d, c]));
    }
  return { positions, normals, uvs, indices: new Uint32Array(idx), ao };
}

/** Which triangles of a slot mesh belong to a Part: `start` and `count` are in triangles (index buffer / 3). */
export interface PartRange {
  key: string;
  start: number;
  count: number;
}

export type PartMeshFilter = (part: Part) => boolean;

/** CV3-02 default: only parts marked visible are drawn. */
export const VISIBLE_PARTS: PartMeshFilter = (p) => p.visible;

/** The slot meshes of a Part list and, per slot, the triangle range of every part (CV3-09 §4.4, review R6). */
export interface PartMeshSet {
  meshes: Partial<Record<MaterialSlot, MeshData>>;
  /** Per slot, sorted by `start`, contiguous: the ranges cover the slot's index buffer exactly. Parts appear in Part order. */
  partRanges: Partial<Record<MaterialSlot, PartRange[]>>;
}

/**
 * One merged mesh per material slot that has drawn parts; slots without parts are absent (never an empty mesh). `filter`
 * replaces the visibility test (default `p => p.visible`; review R12), so the web can build the closed, static and
 * per-group meshes of one Part list, drawing hidden drawer boxes only while their group is open. `partRanges` lets a
 * raycast `faceIndex` on a merged mesh resolve to a part key (and through it `Part.group`).
 */
export function partsToMeshSet(parts: readonly Part[], filter: PartMeshFilter = VISIBLE_PARTS, options: PartMeshOptions = {}): PartMeshSet {
  const ao = options.ao ? createAoContext(parts, options.ao === true ? {} : options.ao) : null;
  const meshes: Partial<Record<MaterialSlot, MeshData>> = {};
  const partRanges: Partial<Record<MaterialSlot, PartRange[]>> = {};
  for (const slot of MATERIAL_SLOTS) {
    const drawn = parts.filter((p) => p.slot === slot && filter(p));
    if (!drawn.length) continue;
    // Only the static carcass panels are shaded: parts of a motion group move, so their occlusion would be wrong.
    const banded = !!options.edge && EDGE_BAND_SLOTS.includes(slot);
    const hardware = !!options.handles && slot === 'handle';
    const boxes = drawn.map((p) => hardware ? handleMeshOf(p) : boxMesh(p.sizeMm, p.positionMm, p.thicknessAxis, p.grainAlongLength, ao && slot === 'carcass' && p.group === undefined ? { ctx: ao, self: p.key } : undefined, banded, options.grainSeed !== undefined && GRAIN_SLOTS.includes(slot) ? grainShiftOf(options.grainSeed, p.key) : undefined));
    meshes[slot] = mergeMeshData(boxes);
    let start = 0;
    partRanges[slot] = drawn.map((p, i) => {
      const count = boxes[i]!.indices.length / 3;
      const range = { key: p.key, start, count };
      start += count;
      return range;
    });
  }
  return { meshes, partRanges };
}

/** `ao`: bake the cavity occlusion into the carcass mesh (`MeshData.ao`; `true` = the parts being meshed are the whole module). */
export interface PartMeshOptions {
  ao?: boolean | AoOptions;
  /** CV3-09r-2: give the carcass and front meshes `MeshData.edge` (per-vertex face position and extent) for the shader's edge band. */
  edge?: boolean;
  /** CV3-09r-4: a seed (the item id) that gives every carcass and front part its own place on the wood texture; omitted = every part starts at the origin. */
  grainSeed?: string;
  /** CV3-09r-5: draw handle-slot parts (bars, knobs, gola grips) as small templates in the part's bounds instead of boxes; triangle ranges stay one per part. */
  handles?: boolean;
}

function handleMeshOf(p: Part): MeshData {
  const { min, max } = partBounds(p.sizeMm, p.positionMm, p.thicknessAxis);
  return handleMesh(p.role, min, max, p.thicknessAxis === 'x' ? 'x' : 'z');
}

/** The slots whose panels are wood: they get a per-part texture offset. */
const GRAIN_SLOTS: readonly MaterialSlot[] = ['carcass', 'front'];

/** The slots whose panels get an edge band (handles, glass and metal parts are small or see-through). */
export const EDGE_BAND_SLOTS: readonly MaterialSlot[] = ['carcass', 'front'];

/** The slot meshes alone (`partsToMeshSet(...).meshes`). */
export const partsToMeshData = (parts: readonly Part[], filter?: PartMeshFilter, options?: PartMeshOptions): Partial<Record<MaterialSlot, MeshData>> =>
  partsToMeshSet(parts, filter, options).meshes;

/** The part whose triangle range holds `faceIndex` (binary search over `partRanges` of one slot), or undefined. */
export function partAtFace(ranges: readonly PartRange[], faceIndex: number): PartRange | undefined {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = ranges[mid]!;
    if (faceIndex < r.start) hi = mid - 1;
    else if (faceIndex >= r.start + r.count) lo = mid + 1;
    else return r;
  }
  return undefined;
}

/** Triangles of a slot mesh set (budget checks, the dev overlay). */
export const meshTriangles = (meshes: Partial<Record<MaterialSlot, MeshData>>): number =>
  Object.values(meshes).reduce((sum, mesh) => sum + (mesh ? mesh.indices.length / 3 : 0), 0);
