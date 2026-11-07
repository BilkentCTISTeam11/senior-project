/**
 * CV3-02a §6 — Part list → mesh data. Each Part is a box (6 quads, 12 triangles, flat normals, the `extrude.ts` quad
 * convention); parts are merged per material slot, so a module is at most four meshes (carcass, front, handle, glass).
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

/** One merged mesh per material slot that has visible parts; slots without parts are absent (never an empty mesh). */
export function partsToMeshData(parts: readonly Part[]): Partial<Record<MaterialSlot, MeshData>> {
  const out: Partial<Record<MaterialSlot, MeshData>> = {};
  for (const slot of MATERIAL_SLOTS) {
    const boxes = parts.filter((p) => p.visible && p.slot === slot).map((p) => boxMesh(p.sizeMm, p.positionMm, p.thicknessAxis, p.grainAlongLength));
    if (boxes.length) out[slot] = mergeMeshData(boxes);
  }
  return out;
}

/** Triangles of a slot mesh set (budget checks, the dev overlay). */
export const meshTriangles = (meshes: Partial<Record<MaterialSlot, MeshData>>): number =>
  Object.values(meshes).reduce((sum, mesh) => sum + (mesh ? mesh.indices.length / 3 : 0), 0);
