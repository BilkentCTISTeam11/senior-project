/**
 * CV3-04 §4.5–§4.6 — run parts → mesh data. One prism per part (top, bottom and the four outer sides, 12 triangles),
 * merged per group and material: `worktop:<key>`, `plinth:<key>` (plinth and returns), `cornice:<key>` (cornice and returns). A worktop with
 * cutouts is split into `u` columns at the cutout edges and those into solid `w` intervals; only the outer faces and the
 * hole walls are emitted, never the internal coplanar faces (m8: they would show while the run fades). UVs are in metres
 * along each piece's length axis. World coordinates.
 */
import type { Vec2 } from '@keyif/scene-schema';
import { facingQuad, mergeMeshData, type MeshData } from '../extrude';
import { PART_UNITS_PER_METRE } from '../carcass/parts';
import type { RunPart, RunPartRole } from './parts';

type V3 = [number, number, number];

const GROUP: Readonly<Record<RunPartRole, string>> = {
  WORKTOP: 'worktop', PLINTH: 'plinth', PLINTH_RETURN: 'plinth', CORNICE: 'cornice', CORNICE_RETURN: 'cornice',
};

/** The mesh group of a part (`worktop`, `plinth` or `cornice`). */
export const runPartGroup = (part: Pick<RunPart, 'role'>): string => GROUP[part.role];

/** The part's plan in its own frame: the two edges parallel to `u` at `w0`/`w1`, the end lines through their ends. */
function localPlan(part: RunPart) {
  const { origin, u, w } = part.frame;
  const local = part.quad.map((p): Vec2 => {
    const rel: Vec2 = [p[0] - origin[0], p[1] - origin[1]];
    return [rel[0] * u[0] + rel[1] * u[1], rel[0] * w[0] + rel[1] * w[1]];
  });
  const byW = [...local].sort((a, b) => a[1] - b[1]);
  const [b0, b1] = [byW[0]!, byW[1]!].sort((a, b) => a[0] - b[0]) as [Vec2, Vec2];
  const [t0, t1] = [byW[2]!, byW[3]!].sort((a, b) => a[0] - b[0]) as [Vec2, Vec2];
  const w0 = (b0[1] + b1[1]) / 2;
  const w1 = (t0[1] + t1[1]) / 2;
  return { w0, w1, lo: [b0[0], t0[0]] as const, hi: [b1[0], t1[0]] as const };
}

/**
 * The mesh of one part. `toWorld` maps the part's local plan (`u`, `w`) to the world; UVs follow `frame.lengthAxis`.
 */
export function runPartMesh(part: RunPart): MeshData {
  const { origin, u: U, w: W, lengthAxis } = part.frame;
  const [y0, y1] = part.y;
  const world = (u: number, w: number, y: number): V3 => [origin[0] + U[0] * u + W[0] * w, y, origin[1] + U[1] * u + W[1] * w];
  const uv = (u: number, w: number): Vec2 => (lengthAxis === 'u' ? [u, w] : [w, u]);
  const plan = localPlan(part);
  const { w0, w1 } = plan;
  const at = (line: readonly [number, number], w: number) => line[0] + ((line[1] - line[0]) * (w - w0)) / (w1 - w0 || 1);
  const holes = part.cutouts.map((c) => ({
    u0: c.uMm[0] / PART_UNITS_PER_METRE,
    u1: c.uMm[1] / PART_UNITS_PER_METRE,
    w0: w0 + c.wMm[0] / PART_UNITS_PER_METRE,
    w1: w0 + c.wMm[1] / PART_UNITS_PER_METRE,
  }));
  const faces: MeshData[] = [];
  /** A horizontal quad (u-left line, u-right line, between wa and wb) on the top and the bottom. */
  const cap = (left: readonly [number, number] | number, right: readonly [number, number] | number, wa: number, wb: number) => {
    const l = (w: number) => (typeof left === 'number' ? left : at(left, w));
    const r = (w: number) => (typeof right === 'number' ? right : at(right, w));
    const pts: [number, number][] = [[l(wa), wa], [r(wa), wa], [r(wb), wb], [l(wb), wb]];
    for (const [y, ny] of [[y1, 1], [y0, -1]] as const)
      faces.push(facingQuad(pts.map(([u, w]) => world(u, w, y)) as [V3, V3, V3, V3], [0, ny, 0], pts.map(([u, w]) => uv(u, w)) as [Vec2, Vec2, Vec2, Vec2]));
  };
  // Top and bottom: columns between the cutout edges, each split into its solid w intervals.
  const xs = [...new Set(holes.flatMap((h) => [h.u0, h.u1]))].sort((a, b) => a - b);
  if (!xs.length) cap(plan.lo, plan.hi, w0, w1);
  else {
    cap(plan.lo, xs[0]!, w0, w1);
    for (let i = 0; i < xs.length - 1; i++) {
      const [ca, cb] = [xs[i]!, xs[i + 1]!];
      const inside = holes.filter((h) => h.u0 <= ca + 1e-9 && h.u1 >= cb - 1e-9).sort((a, b) => a.w0 - b.w0);
      let w = w0;
      for (const h of inside) {
        if (h.w0 > w + 1e-9) cap(ca, cb, w, h.w0);
        w = Math.max(w, h.w1);
      }
      if (w1 > w + 1e-9) cap(ca, cb, w, w1);
    }
    cap(xs[xs.length - 1]!, plan.hi, w0, w1);
  }
  // Sides: a vertical quad from plan point a to b, its normal pointing away from `inner`.
  const side = (a: Vec2, b: Vec2, inner: Vec2) => {
    const pa = world(a[0], a[1], 0);
    const pb = world(b[0], b[1], 0);
    const dx = pb[0] - pa[0], dz = pb[2] - pa[2];
    const len = Math.hypot(dx, dz);
    if (len < 1e-9) return;
    let normal: V3 = [dz / len, 0, -dx / len];
    const ci = world(inner[0], inner[1], 0);
    if ((ci[0] - pa[0]) * normal[0] + (ci[2] - pa[2]) * normal[2] > 0) normal = [-normal[0], 0, -normal[2]];
    const corners: [V3, V3, V3, V3] = [[pa[0], y0, pa[2]], [pb[0], y0, pb[2]], [pb[0], y1, pb[2]], [pa[0], y1, pa[2]]];
    faces.push(facingQuad(corners, normal, [[0, 0], [len, 0], [len, y1 - y0], [0, y1 - y0]]));
  };
  const centre: Vec2 = [(plan.lo[0] + plan.lo[1] + plan.hi[0] + plan.hi[1]) / 4, (w0 + w1) / 2];
  const loW0: Vec2 = [plan.lo[0], w0], hiW0: Vec2 = [plan.hi[0], w0], hiW1: Vec2 = [plan.hi[1], w1], loW1: Vec2 = [plan.lo[1], w1];
  side(loW0, hiW0, centre);
  side(hiW0, hiW1, centre);
  side(hiW1, loW1, centre);
  side(loW1, loW0, centre);
  // Hole walls face into the hole: their "inner" side is away from the hole centre.
  for (const h of holes) {
    const c: Vec2 = [(h.u0 + h.u1) / 2, (h.w0 + h.w1) / 2];
    const corners: Vec2[] = [[h.u0, h.w0], [h.u1, h.w0], [h.u1, h.w1], [h.u0, h.w1]];
    for (let i = 0; i < 4; i++) {
      const a = corners[i]!, b = corners[(i + 1) % 4]!;
      const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      side(a, b, [2 * mid[0] - c[0], 2 * mid[1] - c[1]]);
    }
  }
  return mergeMeshData(faces);
}

/** §4.6: one mesh per `group:materialKey` (≤ 2 per BASE run, ≤ 1 per WALL run); groups without parts are absent. */
export function runPartsToMeshData(parts: readonly RunPart[]): Map<string, MeshData> {
  const groups = new Map<string, MeshData[]>();
  for (const part of parts) {
    const key = `${runPartGroup(part)}:${part.materialKey}`;
    const list = groups.get(key) ?? [];
    list.push(runPartMesh(part));
    groups.set(key, list);
  }
  return new Map([...groups].map(([key, meshes]) => [key, mergeMeshData(meshes)]));
}
