/**
 * CV3-09 §4.10 / §7.5 — the two low-poly base geometries of the interior fill, as engine mesh data. Both are centred on the
 * origin and fit the unit cube `[-0.5, 0.5]^3`; an instance scales them by its `sizeMm` (metres), so one geometry serves every
 * book, folded stack, storage box and garment. UVs are in metres of the unit mesh (the fill is untextured, flat colour per tint).
 *  - `BOX`: the unit box, 12 triangles (books, lying stacks, folded stacks, storage boxes).
 *  - `GARMENT`: CV3-09r-8: a body with a neck, sloping shoulders and a slightly narrower hem (a convex outline extruded through
 *    the thickness), 20 triangles; its hanger is a `BOX` instance. Local axes: X is the thickness along the rail, Y the length,
 *    Z the width across the shoulders.
 */
import { facingQuad, mergeMeshData, type MeshData } from '../extrude';
import { boxMesh } from '../carcass/mesh';

type V3 = [number, number, number];

/** A box between two corners as 12 triangles with flat normals. */
function box(min: V3, max: V3): MeshData {
  // `boxMesh` sizes are [length, width, thickness]; with thickness on Y that is [x, z, y].
  return boxMesh([max[0] - min[0], max[2] - min[2], max[1] - min[1]].map((n) => Math.round(n * 10_000)) as V3, [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2].map((n) => n * 10_000) as V3, 'y', null);
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (v: V3): V3 => {
  const l = Math.hypot(...v);
  return [v[0] / l, v[1] / l, v[2] / l];
};

/** The unit box: 12 triangles. */
export const FILL_BOX_MESH: MeshData = box([-0.5, -0.5, -0.5], [0.5, 0.5, 0.5]);

/**
 * CV3-09r-8: the garment's outline across the shoulders (z) and down its length (y), convex, clockwise seen from +X: the neck at the
 * top, sloping shoulders, then sides that narrow slightly to the hem. Extruded through the full thickness (x).
 */
const NECK_HALF_Z = 0.14;
const SHOULDER_Y = 0.4;
const HEM_HALF_Z = 0.42;
const OUTLINE: readonly [number, number][] = [
  [-NECK_HALF_Z, 0.5],
  [NECK_HALF_Z, 0.5],
  [0.5, SHOULDER_Y],
  [HEM_HALF_Z, -0.5],
  [-HEM_HALF_Z, -0.5],
  [-0.5, SHOULDER_Y],
];

/** A garment on its hanger (the hanger itself is a separate `BOX` instance, 09r-8): the outline extruded along X, 20 triangles. */
function garment(): MeshData {
  const faces: MeshData[] = [];
  const at = (x: number, [z, y]: [number, number]): V3 => [x, y, z];
  const uv = (a: number, b: number): [number, number] => [a, b];
  // The rim: one quad per outline edge, outward normal from the quad (the outline is convex around the origin).
  for (let i = 0; i < OUTLINE.length; i++) {
    const a = OUTLINE[i]!;
    const b = OUTLINE[(i + 1) % OUTLINE.length]!;
    const quad: [V3, V3, V3, V3] = [at(-0.5, a), at(0.5, a), at(0.5, b), at(-0.5, b)];
    let n = norm(cross(sub(quad[1], quad[0]), sub(quad[3], quad[0])));
    const mid: V3 = [0, (a[1] + b[1]) / 2, (a[0] + b[0]) / 2];
    if (n[1] * mid[1] + n[2] * mid[2] < 0) n = [-n[0], -n[1], -n[2]];
    faces.push(facingQuad(quad, n, [uv(0, 0), uv(1, 0), uv(1, 1), uv(0, 1)]));
  }
  // The two flat sides (x = ±0.5): the hexagon as two quads (convex, so any split works).
  for (const x of [-0.5, 0.5]) {
    const p = OUTLINE.map((o) => at(x, o));
    const n: V3 = [Math.sign(x), 0, 0];
    const uvOf = (v: V3): [number, number] => [v[2] + 0.5, v[1] + 0.5];
    for (const q of [[p[0]!, p[1]!, p[2]!, p[5]!], [p[5]!, p[2]!, p[3]!, p[4]!]] as [V3, V3, V3, V3][]) faces.push(facingQuad(q, n, q.map(uvOf) as [[number, number], [number, number], [number, number], [number, number]]));
  }
  return mergeMeshData(faces);
}

export const FILL_GARMENT_MESH: MeshData = garment();

export const FILL_GEOMETRIES = { BOX: FILL_BOX_MESH, GARMENT: FILL_GARMENT_MESH } as const;

/** Triangle count of a mesh. */
export const fillMeshTriangles = (m: MeshData): number => m.indices.length / 3;
