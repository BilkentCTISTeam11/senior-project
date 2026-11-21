/**
 * CV3-02a §6 — Part list → mesh data. Each Part is a box (6 quads, 12 triangles, flat normals, the `extrude.ts` quad
 * convention); parts are merged per material slot, so a module is at most five meshes (carcass, front, handle, glass, metal; kitchen modules never use metal).
 * UVs are in metres; the texture's U axis follows the grain (the Part's length, or its width when the grain runs across),
 * so wood grain runs the right way on every face that shows it.
 */
import { facingQuad, mergeMeshData, type MeshData } from '../extrude';
import { MATERIAL_SLOTS, type MaterialSlot } from './constants';
import { PART_LENGTH_AXIS, PART_UNITS_PER_METRE, PART_WIDTH_AXIS, type Part, type PartAxis } from './parts';

const AXES: readonly PartAxis[] = ['x', 'y', 'z'];
const INDEX: Readonly<Record<PartAxis, 0 | 1 | 2>> = { x: 0, y: 1, z: 2 };

/**
 * One Part's box: `sizeMm` `[length, width, thickness]` and `positionMm` (centre) in 0.1 mm units along the module axes
 * given by `thicknessAxis` (see `PART_LENGTH_AXIS`), output in metres.
 */
export function boxMesh(
  sizeMm: readonly [number, number, number],
  positionMm: readonly [number, number, number],
  thicknessAxis: PartAxis,
  grainAlongLength: boolean | null,
): MeshData {
  const lengthAxis = PART_LENGTH_AXIS[thicknessAxis];
  const widthAxis = PART_WIDTH_AXIS[thicknessAxis];
  const ext: [number, number, number] = [0, 0, 0];
  ext[INDEX[lengthAxis]] = sizeMm[0] / PART_UNITS_PER_METRE;
  ext[INDEX[widthAxis]] = sizeMm[1] / PART_UNITS_PER_METRE;
  ext[INDEX[thicknessAxis]] = sizeMm[2] / PART_UNITS_PER_METRE;
  const min = positionMm.map((c, i) => c / PART_UNITS_PER_METRE - ext[i]! / 2) as [number, number, number];
  const max = positionMm.map((c, i) => c / PART_UNITS_PER_METRE + ext[i]! / 2) as [number, number, number];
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
      faces.push(
        facingQuad([corner(false, false), corner(true, false), corner(true, true), corner(false, true)], normal, [
          [0, 0],
          [du, 0],
          [du, dv],
          [0, dv],
        ]),
      );
    }
  return mergeMeshData(faces);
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
export function partsToMeshSet(parts: readonly Part[], filter: PartMeshFilter = VISIBLE_PARTS): PartMeshSet {
  const meshes: Partial<Record<MaterialSlot, MeshData>> = {};
  const partRanges: Partial<Record<MaterialSlot, PartRange[]>> = {};
  for (const slot of MATERIAL_SLOTS) {
    const drawn = parts.filter((p) => p.slot === slot && filter(p));
    if (!drawn.length) continue;
    const boxes = drawn.map((p) => boxMesh(p.sizeMm, p.positionMm, p.thicknessAxis, p.grainAlongLength));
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

/** The slot meshes alone (`partsToMeshSet(...).meshes`). */
export const partsToMeshData = (parts: readonly Part[], filter?: PartMeshFilter): Partial<Record<MaterialSlot, MeshData>> =>
  partsToMeshSet(parts, filter).meshes;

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
