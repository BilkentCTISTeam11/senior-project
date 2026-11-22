/**
 * CV3-09 §4.10 / §7.5 — the two low-poly base geometries of the interior fill, as engine mesh data. Both are centred on the
 * origin and fit the unit cube `[-0.5, 0.5]^3`; an instance scales them by its `sizeMm` (metres), so one geometry serves every
 * book, folded stack, storage box and garment. UVs are in metres of the unit mesh (the fill is untextured, flat colour per tint).
 *  - `BOX`: the unit box, 12 triangles (books, lying stacks, folded stacks, storage boxes).
 *  - `GARMENT`: a hanger bar across the top (a box) plus a tapered body (a frustum, wider at the shoulders), 24 triangles.
 *    Local axes: X is the thickness along the rail, Y the length, Z the width across the shoulders.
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

/** Hanger bar height, and the frustum's top and bottom half widths (fractions of the unit cube). */
const BAR_BOTTOM = 0.44;
const TOP_HALF_Z = 0.5;
const HEM_HALF_Z = 0.4;

function garment(): MeshData {
  const bar = box([-0.5, BAR_BOTTOM, -TOP_HALF_Z], [0.5, 0.5, TOP_HALF_Z]);
  // Frustum: the shoulders just under the bar, the hem at the bottom, full thickness; the front and back faces lean in.
  const top = BAR_BOTTOM;
  const t: V3[] = [[-0.5, top, -TOP_HALF_Z], [0.5, top, -TOP_HALF_Z], [0.5, top, TOP_HALF_Z], [-0.5, top, TOP_HALF_Z]];
  const h: V3[] = [[-0.5, -0.5, -HEM_HALF_Z], [0.5, -0.5, -HEM_HALF_Z], [0.5, -0.5, HEM_HALF_Z], [-0.5, -0.5, HEM_HALF_Z]];
  const uv = (a: number, b: number): [number, number] => [a, b];
  const faces: MeshData[] = [];
  // Four sides: edge i of the ring, outward normal from the quad itself (the centre of the frustum is the origin line x = z = 0).
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    const quad: [V3, V3, V3, V3] = [t[i]!, t[j]!, h[j]!, h[i]!];
    let n = norm(cross(sub(quad[1], quad[0]), sub(quad[3], quad[0])));
    const mid: V3 = [(quad[0][0] + quad[2][0]) / 2, 0, (quad[0][2] + quad[2][2]) / 2];
    if (n[0] * mid[0] + n[2] * mid[2] < 0) n = [-n[0], -n[1], -n[2]];
    faces.push(facingQuad(quad, n, [uv(0, 0), uv(1, 0), uv(1, 1), uv(0, 1)]));
  }
  faces.push(facingQuad([h[0]!, h[1]!, h[2]!, h[3]!], [0, -1, 0], [uv(0, 0), uv(1, 0), uv(1, 1), uv(0, 1)]));
  faces.push(facingQuad([t[3]!, t[2]!, t[1]!, t[0]!], [0, 1, 0], [uv(0, 0), uv(1, 0), uv(1, 1), uv(0, 1)]));
  return mergeMeshData([bar, ...faces]);
}

export const FILL_GARMENT_MESH: MeshData = garment();

export const FILL_GEOMETRIES = { BOX: FILL_BOX_MESH, GARMENT: FILL_GARMENT_MESH } as const;

/** Triangle count of a mesh. */
export const fillMeshTriangles = (m: MeshData): number => m.indices.length / 3;
