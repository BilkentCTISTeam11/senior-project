import { type Vec2 } from '@keyif/scene-schema';
import { type MeshData, type RoomGeometry } from './extrude';

/** LV-8k test kit: every mesh the room shell draws around the wall bodies, labelled. */
export function shellMeshes(g: RoomGeometry): { name: string; mesh: MeshData }[] {
  const out: { name: string; mesh: MeshData }[] = [];
  g.walls.forEach((w, i) => {
    out.push({ name: `wall${i}.inner`, mesh: w });
    for (const k of ['outer', 'cap', 'startCap', 'endCap', 'reveals'] as const) out.push({ name: `wall${i}.${k}`, mesh: w[k] });
    (w.nicheBacks ?? []).forEach((b, j) => out.push({ name: `wall${i}.nicheBack${j}`, mesh: b.mesh }));
  });
  g.corners.forEach((c) => {
    for (const k of ['prev', 'next', 'roof', 'roofPrevSide', 'roofNextSide', 'floor', 'floorPrevSide', 'floorNextSide'] as const) out.push({ name: `corner${c.vertexIndex}.${k}`, mesh: c[k] });
  });
  g.roofBands.forEach((b, i) => out.push({ name: `roof${i}.mesh`, mesh: b.mesh }, { name: `roof${i}.side`, mesh: b.side }));
  g.floorBands.forEach((b, i) => out.push({ name: `floorBand${i}.mesh`, mesh: b.mesh }, { name: `floorBand${i}.side`, mesh: b.side }));
  return out;
}

/** The reasons a mesh is unusable: a NaN / infinite value, an index out of range, or a face whose winding disagrees with its normal. */
export function meshProblems(name: string, m: MeshData): string[] {
  const problems: string[] = [];
  const bad = (a: ArrayLike<number>) => Array.from(a).some((v) => !Number.isFinite(v));
  if (bad(m.positions) || bad(m.normals) || bad(m.uvs)) problems.push(`${name}: non-finite value`);
  const count = m.positions.length / 3;
  for (let i = 0; i < m.indices.length; i++) if (m.indices[i]! >= count) problems.push(`${name}: index out of range`);
  for (let i = 0; i + 2 < m.indices.length; i += 3) {
    const p = (k: number) => [m.positions[m.indices[i + k]! * 3]!, m.positions[m.indices[i + k]! * 3 + 1]!, m.positions[m.indices[i + k]! * 3 + 2]!] as const;
    const [a, b, c] = [p(0), p(1), p(2)];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
    const len = Math.hypot(n[0]!, n[1]!, n[2]!);
    if (len < 1e-9) continue; // a degenerate face (a collinear chord block) draws nothing
    const k = m.indices[i]! * 3;
    const dot = (n[0]! * m.normals[k]! + n[1]! * m.normals[k + 1]! + n[2]! * m.normals[k + 2]!) / len;
    if (dot < 0.99) problems.push(`${name}: winding disagrees with the normal (${dot.toFixed(3)})`);
  }
  return problems;
}

export const vertices = (m: MeshData): Vec2[] => Array.from({ length: m.positions.length / 3 }, (_, i) => [m.positions[i * 3]!, m.positions[i * 3 + 2]!] as Vec2);
export const ys = (m: MeshData): number[] => Array.from({ length: m.positions.length / 3 }, (_, i) => m.positions[i * 3 + 1]!);

/** Area of a mesh seen from above (sum of the triangles' plan areas, absolute). */
export function planArea(m: MeshData): number {
  let sum = 0;
  for (let i = 0; i + 2 < m.indices.length; i += 3) {
    const p = (k: number) => [m.positions[m.indices[i + k]! * 3]!, m.positions[m.indices[i + k]! * 3 + 2]!] as const;
    const [a, b, c] = [p(0), p(1), p(2)];
    sum += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
  }
  return sum;
}

/** Plan area covered by the wall caps and the corner blocks' top triangles (the footprint of all wall bodies). */
export function bodyFootprint(g: RoomGeometry): number {
  let sum = g.walls.reduce((s, w) => s + planArea(w.cap), 0);
  for (const c of g.corners) {
    // A wedge's first triangle (a, b, c) is its top face.
    for (const half of [c.prev, c.next]) sum += planArea({ ...half, indices: half.indices.slice(0, 3) });
  }
  return sum;
}
