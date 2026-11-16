import earcut from 'earcut';
import type { Vec2 } from '@keyif/scene-schema';
import type { MeshData } from './extrude';
import type { MultiPoly2 } from './offsetRing';

/**
 * P3-9 S1: the mesh builder of the envelope files (private, not exported from the package index). A copy in spirit of the shell's `Builder`
 * (`homeShell.ts`, private) with two differences the envelope needs: vertex positions are snapped to 10 micrometres (so faces that share an
 * edge share exactly the same positions: the roof closedness test and the renderer's welding rely on it), and faces may slope (a plane
 * `h = a * x + b * z + c`).
 */
type V3 = [number, number, number];

/** Positions are snapped to this grid (m). */
export const SNAP = 1e-5;
export const snap = (v: number): number => Math.round(v / SNAP) * SNAP;

const EMPTY = (): MeshData => ({ positions: new Float32Array(0), normals: new Float32Array(0), uvs: new Float32Array(0), indices: new Uint32Array(0) });

/** A plane `h = a * x + b * z + c`. */
export type Plane = readonly [number, number, number];

export class EnvelopeBuilder {
  private pos: number[] = [];
  private nor: number[] = [];
  private uv: number[] = [];
  private idx: number[] = [];

  get triangles(): number {
    return this.idx.length / 3;
  }

  private vertex(p: V3, n: V3, u: number, v: number): number {
    const i = this.pos.length / 3;
    this.pos.push(snap(p[0]), snap(p[1]), snap(p[2]));
    this.nor.push(n[0], n[1], n[2]);
    this.uv.push(u, v);
    return i;
  }

  /** A planar quad given in perimeter order, wound so that its front faces along `normal` (a unit vector). Degenerate quads are dropped. */
  quad(a: V3, b: V3, c: V3, d: V3, normal: V3, uv?: [number, number][]): void {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const gx = uy * vz - uz * vy, gy = uz * vx - ux * vz, gz = ux * vy - uy * vx;
    const wx = d[0] - a[0], wy = d[1] - a[1], wz = d[2] - a[2];
    const hx = vy * wz - vz * wy, hy = vz * wx - vx * wz, hz = vx * wy - vy * wx;
    if (Math.hypot(gx, gy, gz) + Math.hypot(hx, hy, hz) < 1e-9) return;
    const forward = gx * normal[0] + gy * normal[1] + gz * normal[2] + (hx * normal[0] + hy * normal[1] + hz * normal[2]) >= 0;
    const u = uv ?? [[0, 0], [1, 0], [1, 1], [0, 1]];
    const i = [a, b, c, d].map((p, k) => this.vertex(p, normal, u[k]![0], u[k]![1])) as [number, number, number, number];
    if (forward) this.idx.push(i[0], i[1], i[2], i[0], i[2], i[3]);
    else this.idx.push(i[0], i[2], i[1], i[0], i[3], i[2]);
  }

  /** One triangle, wound so that its front faces along `normal` (a unit vector); a zero-area triangle is dropped. */
  tri(a: V3, b: V3, c: V3, normal: V3): void {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const gx = uy * vz - uz * vy, gy = uz * vx - ux * vz, gz = ux * vy - uy * vx;
    if (Math.hypot(gx, gy, gz) < 1e-12) return;
    const i = [a, b, c].map((p) => this.vertex(p, normal, p[0], p[2])) as [number, number, number];
    if (gx * normal[0] + gy * normal[1] + gz * normal[2] >= 0) this.idx.push(i[0], i[1], i[2]);
    else this.idx.push(i[0], i[2], i[1]);
  }

  /**
   * A vertical face on the plan edge `p`-`q` between two chains of heights (ascending, at `p` and at `q`; one height = that end is a point):
   * the region between the two vertical lines under the chains' last and over their first heights, triangulated as a ladder, so every
   * chain height is a vertex (the faces above and below it share exactly these vertices). Heights are snapped like the positions; `normal` is a plan unit vector.
   */
  ladder(p: Vec2, q: Vec2, lp: readonly number[], lq: readonly number[], normal: Vec2): void {
    const chain = (c: readonly number[]) => {
      const out: number[] = [];
      for (const y of c) {
        const v = snap(y);
        if (out.length === 0 || v > out[out.length - 1]! + 1e-9) out.push(v);
      }
      return out;
    };
    const a = chain(lp), b = chain(lq);
    if (a.length === 0 || b.length === 0) return;
    const n: V3 = [normal[0], 0, normal[1]];
    const P = (y: number): V3 => [p[0], y, p[1]];
    const Q = (y: number): V3 => [q[0], y, q[1]];
    let i = 0, j = 0;
    while (i < a.length - 1 || j < b.length - 1) {
      const advanceLeft = j === b.length - 1 || (i < a.length - 1 && a[i + 1]! <= b[j + 1]!);
      if (advanceLeft) {
        this.tri(P(a[i]!), Q(b[j]!), P(a[i + 1]!), n);
        i++;
      } else {
        this.tri(P(a[i]!), Q(b[j]!), Q(b[j + 1]!), n);
        j++;
      }
    }
  }

  /** A vertical rectangle along `a`-`b` (plan points) from `y0` to `y1`, facing `normal` (plan unit vector); UVs are metres. */
  wall(a: Vec2, b: Vec2, y0: number, y1: number, normal: Vec2): void {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-6 || !(y1 - y0 > 1e-6)) return;
    this.quad([a[0], y0, a[1]], [b[0], y0, b[1]], [b[0], y1, b[1]], [a[0], y1, a[1]], [normal[0], 0, normal[1]], [[0, y0], [len, y0], [len, y1], [0, y1]]);
  }

  /**
   * A polygon with holes as a face over a plane (`h = a x + b z + c`), facing up or down, triangulated with `tris` (earcut indices into the
   * concatenated rings) when given. Returns the triangulation so the opposite face can reuse it. `ys`: the height of every ring vertex when it is
   * not the plane's (a winged roof shares one height per plan vertex between its faces).
   */
  face(rings: readonly (readonly Vec2[])[], plane: Plane, up: boolean, lift = 0, tris?: number[], exact = false, ys?: readonly number[]): number[] {
    const flat: number[] = [];
    const holes: number[] = [];
    let count = 0;
    rings.forEach((ring, ri) => {
      if (ri > 0) holes.push(count);
      for (const [x, z] of ring) flat.push(x, z);
      count += ring.length;
    });
    // `exact`: every ring vertex is used (earcut drops collinear ones, which would leave a T-junction against a neighbour face that has a vertex there)
    const t = tris ?? (exact && holes.length === 0 ? triangulateRing(rings[0]!) : earcut(flat, holes.length ? holes : null, 2));
    const base = this.pos.length / 3;
    const [pa, pb, pc] = plane;
    const len = Math.hypot(pa, 1, pb);
    const n: V3 = up ? [-pa / len, 1 / len, -pb / len] : [pa / len, -1 / len, pb / len];
    for (let i = 0; i < flat.length; i += 2) {
      const x = flat[i]!, z = flat[i + 1]!;
      this.vertex([x, ys ? ys[i / 2]! : pa * x + pb * z + pc + lift, z], n, x, z);
    }
    for (let i = 0; i + 2 < t.length; i += 3) {
      const a = t[i]!, b = t[i + 1]!, c = t[i + 2]!;
      const cr = (flat[b * 2 + 1]! - flat[a * 2 + 1]!) * (flat[c * 2]! - flat[a * 2]!) - (flat[b * 2]! - flat[a * 2]!) * (flat[c * 2 + 1]! - flat[a * 2 + 1]!);
      if (Math.abs(cr) < 1e-14) continue;
      const flip = up ? cr < 0 : cr > 0;
      this.idx.push(base + a, base + (flip ? c : b), base + (flip ? b : c));
    }
    return t;
  }

  /** A flat multi-polygon at height `y` facing up or down. */
  plane(mp: MultiPoly2, y: number, up: boolean): void {
    for (const poly of mp) this.face(poly, [0, 0, y], up);
  }

  /** Appends another mesh (positions are used as they are). */
  append(m: MeshData): void {
    const base = this.pos.length / 3;
    for (let i = 0; i < m.positions.length; i++) this.pos.push(m.positions[i]!);
    for (let i = 0; i < m.normals.length; i++) this.nor.push(m.normals[i]!);
    for (let i = 0; i < m.uvs.length; i++) this.uv.push(m.uvs[i]!);
    for (let i = 0; i < m.indices.length; i++) this.idx.push(base + m.indices[i]!);
  }

  build(): MeshData | null {
    if (this.idx.length === 0) return null;
    return { positions: new Float32Array(this.pos), normals: new Float32Array(this.nor), uvs: new Float32Array(this.uv), indices: new Uint32Array(this.idx) };
  }
}

/**
 * Ear clipping of one simple ring (either winding) that keeps EVERY vertex, collinear ones included: an ear is a strictly convex vertex whose
 * triangle holds no other ring vertex (inside or on its boundary). Returns triangle index triples (counter-clockwise). When no ear is found (a
 * degenerate ring) it falls back to earcut on what is left, which may drop collinear vertices.
 */
export function triangulateRing(ring: readonly Vec2[]): number[] {
  const n = ring.length;
  const area = ring.reduce((a, p, i) => a + p[0] * ring[(i + 1) % n]![1] - ring[(i + 1) % n]![0] * p[1], 0);
  const idx = Array.from({ length: n }, (_, i) => i);
  if (area < 0) idx.reverse();
  const out: number[] = [];
  const crs = (a: Vec2, b: Vec2, c: Vec2) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  while (idx.length > 3) {
    let found = -1;
    for (let k = 0; k < idx.length && found < 0; k++) {
      const ia = idx[(k + idx.length - 1) % idx.length]!, ib = idx[k]!, ic = idx[(k + 1) % idx.length]!;
      const a = ring[ia]!, b = ring[ib]!, c = ring[ic]!;
      const area2 = crs(a, b, c);
      if (!(area2 > 1e-12)) continue;
      let blocked = false;
      for (const iq of idx) {
        if (iq === ia || iq === ib || iq === ic) continue;
        const q = ring[iq]!;
        if (crs(a, b, q) >= -1e-12 && crs(b, c, q) >= -1e-12 && crs(c, a, q) >= -1e-12) {
          blocked = true;
          break;
        }
      }
      if (!blocked) found = k;
    }
    if (found < 0) {
      const rest = idx.map((i) => ring[i]!);
      const flat = rest.flatMap((p) => [p[0], p[1]]);
      const t = earcut(flat, null, 2);
      for (let i = 0; i < t.length; i++) out.push(idx[t[i]!]!);
      return out;
    }
    const ia = idx[(found + idx.length - 1) % idx.length]!, ib = idx[found]!, ic = idx[(found + 1) % idx.length]!;
    out.push(ia, ib, ic);
    idx.splice(found, 1);
  }
  if (idx.length === 3 && Math.abs(crs(ring[idx[0]!]!, ring[idx[1]!]!, ring[idx[2]!]!)) > 1e-12) out.push(idx[0]!, idx[1]!, idx[2]!);
  return out;
}

/** Empty mesh (for tests that need one). */
export const emptyMesh = EMPTY;

/**
 * A vertical box along the run `a`-`b` (plan) from `y0` to `y1`: its outer face on the line facing `nOut`, its inner face `thick` metres
 * toward `-nOut`, a top and two end faces.
 */
export function boxAlong(b: EnvelopeBuilder, a: Vec2, c: Vec2, nOut: Vec2, y0: number, y1: number, thick: number): void {
  const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
  if (len < 1e-6 || !(y1 - y0 > 1e-6)) return;
  const a2: Vec2 = [a[0] - nOut[0] * thick, a[1] - nOut[1] * thick];
  const c2: Vec2 = [c[0] - nOut[0] * thick, c[1] - nOut[1] * thick];
  b.wall(a, c, y0, y1, nOut);
  b.wall(a2, c2, y0, y1, [-nOut[0], -nOut[1]]);
  b.quad([a[0], y1, a[1]], [c[0], y1, c[1]], [c2[0], y1, c2[1]], [a2[0], y1, a2[1]], [0, 1, 0]);
  const dx = (c[0] - a[0]) / len, dz = (c[1] - a[1]) / len;
  b.quad([a[0], y0, a[1]], [a2[0], y0, a2[1]], [a2[0], y1, a2[1]], [a[0], y1, a[1]], [-dx, 0, -dz]);
  b.quad([c[0], y0, c[1]], [c2[0], y0, c2[1]], [c2[0], y1, c2[1]], [c[0], y1, c[1]], [dx, 0, dz]);
}

/** A rectangle `[u0, u1] x [y0, y1]` of a facade segment. */
export interface Rect {
  u0: number;
  u1: number;
  y0: number;
  y1: number;
}

/**
 * The part of the rectangle `[u0, u1] x [ya, yb]` that none of the `holes` covers, as rectangles: horizontal bands cut at every hole edge,
 * the solid pieces of each band between the holes, equal consecutive bands merged. Exact (stacked or elevated apertures included).
 */
export function solidRects(u0: number, u1: number, ya: number, yb: number, holes: readonly Rect[]): Rect[] {
  if (!(u1 - u0 > 1e-6) || !(yb - ya > 1e-6)) return [];
  const ys = new Set<number>([ya, yb]);
  for (const h of holes) {
    if (h.y0 > ya && h.y0 < yb) ys.add(h.y0);
    if (h.y1 > ya && h.y1 < yb) ys.add(h.y1);
  }
  const cuts = [...ys].sort((p, q) => p - q);
  const out: Rect[] = [];
  let prev: { y0: number; spans: [number, number][] } | null = null;
  const flush = (yEnd: number) => {
    if (!prev) return;
    for (const [s0, s1] of prev.spans) out.push({ u0: s0, u1: s1, y0: prev.y0, y1: yEnd });
  };
  for (let i = 0; i + 1 < cuts.length; i++) {
    const lo = cuts[i]!, hi = cuts[i + 1]!;
    if (hi - lo < 1e-6) continue;
    const mid = (lo + hi) / 2;
    const gaps = holes
      .filter((h) => h.y0 <= mid && h.y1 >= mid && h.u1 > u0 && h.u0 < u1)
      .map((h) => [Math.max(u0, h.u0), Math.min(u1, h.u1)] as [number, number])
      .sort((p, q) => p[0] - q[0]);
    const spans: [number, number][] = [];
    let at = u0;
    for (const [g0, g1] of gaps) {
      if (g0 > at + 1e-6) spans.push([at, g0]);
      at = Math.max(at, g1);
    }
    if (u1 > at + 1e-6) spans.push([at, u1]);
    const same = prev !== null && prev.spans.length === spans.length && prev.spans.every((s, k) => Math.abs(s[0] - spans[k]![0]) < 1e-9 && Math.abs(s[1] - spans[k]![1]) < 1e-9);
    if (!same) {
      flush(lo);
      prev = { y0: lo, spans };
    }
  }
  flush(cuts[cuts.length - 1]!);
  return out;
}

