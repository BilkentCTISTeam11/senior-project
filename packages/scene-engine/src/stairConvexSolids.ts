import { STAIR_SOLID_EPSILON, type SolidBounds, type SolidWitness } from './stairSolidPrimitives';

type V3 = readonly [number, number, number];
/** Vertices and consistently wound convex faces; indices refer to vertices. */
export interface ConvexSolid { vertices: readonly V3[]; faces: readonly (readonly number[])[] }
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 | null => { const l = Math.hypot(...a); return l > 1e-10 ? [a[0] / l, a[1] / l, a[2] / l] : null; };
interface Plane { n: V3; d: number }
interface Prepared { planes: Plane[]; edges: [V3, V3][]; bounds: SolidBounds }
const prepared = new WeakMap<ConvexSolid, Prepared>();
/** Fail closed when malformed faces or non-convex vertices are supplied. Cached per solid object (solids are immutable). */
function prepare(s: ConvexSolid): Prepared {
  const hit = prepared.get(s);
  if (hit) return hit;
  const made = prepareUncached(s);
  prepared.set(s, made);
  return made;
}
function prepareUncached(s: ConvexSolid): Prepared {
  if (s.vertices.length < 4 || s.faces.length < 4 || s.vertices.some((v) => v.length !== 3 || !v.every(Number.isFinite))) throw new Error('SOLID_INVALID');
  const center: V3 = [0, 1, 2].map((axis) => s.vertices.reduce((sum, v) => sum + v[axis]!, 0) / s.vertices.length) as unknown as V3;
  const planes: Plane[] = [], edges: [V3, V3][] = [];
  for (const face of s.faces) {
    if (face.length < 3 || face.some((i) => !Number.isInteger(i) || i < 0 || i >= s.vertices.length)) throw new Error('SOLID_INVALID');
    const a = s.vertices[face[0]!]!;
    let n: V3 | null = null;
    for (let i = 1; i + 1 < face.length && !n; i++) n = unit(cross(sub(s.vertices[face[i]!]!, a), sub(s.vertices[face[i + 1]!]!, a)));
    if (!n) throw new Error('SOLID_INVALID');
    if (dot(n, sub(center, a)) > 0) n = [-n[0], -n[1], -n[2]];
    const d = dot(n, a);
    if (face.some((i) => Math.abs(dot(n!, s.vertices[i]!) - d) > 1e-7) || s.vertices.some((v) => dot(n!, v) > d + 1e-7)) throw new Error('SOLID_INVALID');
    planes.push({ n, d });
    for (let i = 0; i < face.length; i++) edges.push([s.vertices[face[i]!]!, s.vertices[face[(i + 1) % face.length]!]!]);
  }
  const coordinates = (i: number) => s.vertices.map((v) => v[i]!);
  return { planes, edges, bounds: { minX: Math.min(...coordinates(0)), maxX: Math.max(...coordinates(0)), minY: Math.min(...coordinates(1)), maxY: Math.max(...coordinates(1)), minZ: Math.min(...coordinates(2)), maxZ: Math.max(...coordinates(2)) } };
}
export function convexSolidBounds(s: ConvexSolid): SolidBounds { return prepare(s).bounds; }
/** SAT with normalized face and edge-cross-edge axes, plus a witness in the convex intersection. */
export function intersectConvexSolids(a: ConvexSolid, b: ConvexSolid): SolidWitness | null {
  const pa = prepare(a), pb = prepare(b);
  const axes: V3[] = [...pa.planes.map((p) => p.n), ...pb.planes.map((p) => p.n)];
  for (const ea of pa.edges) for (const eb of pb.edges) {
    const axis = unit(cross(sub(ea[1], ea[0]), sub(eb[1], eb[0])));
    if (axis) axes.push(axis);
  }
  for (const axis of axes) {
    const projections = (s: ConvexSolid) => s.vertices.map((v) => dot(axis, v));
    const x = projections(a), y = projections(b);
    if (Math.min(Math.max(...x), Math.max(...y)) - Math.max(Math.min(...x), Math.min(...y)) <= STAIR_SOLID_EPSILON) return null;
  }
  const inside = (v: V3, planes: Plane[]) => planes.every((p) => dot(p.n, v) <= p.d + 1e-8);
  const points: V3[] = [...a.vertices.filter((v) => inside(v, pb.planes)), ...b.vertices.filter((v) => inside(v, pa.planes))];
  const addCrossings = (edges: [V3, V3][], planes: Plane[], all: Plane[]) => {
    for (const [start, end] of edges) for (const plane of planes) {
      const line = sub(end, start), denom = dot(plane.n, line);
      if (Math.abs(denom) < 1e-12) continue;
      const t = (plane.d - dot(plane.n, start)) / denom;
      if (t < 0 || t > 1) continue;
      const v: V3 = [start[0] + t * line[0], start[1] + t * line[1], start[2] + t * line[2]];
      if (inside(v, all)) points.push(v);
    }
  };
  addCrossings(pa.edges, pb.planes, [...pa.planes, ...pb.planes]);
  addCrossings(pb.edges, pa.planes, [...pa.planes, ...pb.planes]);
  if (!points.length) throw new Error('SOLID_WITNESS_UNRESOLVED');
  return [0, 1, 2].map((i) => points.reduce((sum, p) => sum + p[i]!, 0) / points.length) as SolidWitness;
}

/**
 * A modeled zero-thickness surface conflicts only where positive area enters the obstacle interior,
 * inset by the same linear 1 mm tolerance on each face. No artificial surface thickness is added.
 */
export function intersectSolidSurface(triangle: readonly [V3, V3, V3], obstacle: ConvexSolid): SolidWitness | null {
  const shape = prepare(obstacle);
  const twiceArea = Math.hypot(...cross(sub(triangle[1], triangle[0]), sub(triangle[2], triangle[0])));
  if (!Number.isFinite(twiceArea) || twiceArea < 1e-12) throw new Error('SURFACE_INVALID');
  let polygon: V3[] = [...triangle];
  for (const { n, d } of shape.planes) {
    const limit = d - STAIR_SOLID_EPSILON;
    const clipped: V3[] = [];
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i]!, b = polygon[(i + 1) % polygon.length]!;
      const da = dot(n, a) - limit, db = dot(n, b) - limit;
      if (da <= 0) clipped.push(a);
      if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
        const t = da / (da - db);
        clipped.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
      }
    }
    polygon = clipped;
    if (polygon.length < 3) return null;
  }
  let area = 0;
  for (let i = 1; i + 1 < polygon.length; i++) area += Math.hypot(...cross(sub(polygon[i]!, polygon[0]!), sub(polygon[i + 1]!, polygon[0]!))) / 2;
  if (area < 1e-12) return null;
  return [0, 1, 2].map((i) => polygon.reduce((sum, p) => sum + p[i]!, 0) / polygon.length) as SolidWitness;
}
