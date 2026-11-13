/**
 * OC-01 — the three primitives a blueprint is built from. Output is `MeshData` (metres, outward winding, unit normals,
 * UVs in metres), the same renderer-agnostic shape as the room and carcass geometry.
 */
import type { MeshData } from '../extrude';

export type Point3 = readonly [number, number, number];

const EMPTY: MeshData = {
  positions: new Float32Array(0),
  normals: new Float32Array(0),
  uvs: new Float32Array(0),
  indices: new Uint32Array(0),
};

/** In-plane axes (a, b) of the face whose normal is axis `n`, ordered so that e_a × e_b = e_n. */
const PLANE_AXES: readonly (readonly [number, number])[] = [
  [1, 2],
  [2, 0],
  [0, 1],
];

/** How many segments round one edge quarter-turn, by radius. */
export function bevelSegments(radius: number): number {
  if (radius <= 0) return 0;
  if (radius < 0.01) return 1;
  return radius < 0.04 ? 2 : 3;
}

/** Triangles of a (rounded) box with these extents and radius, without building it. */
export function boxTriangleCount(size: Point3, bevel: number): number {
  const radius = Math.min(bevel, Math.min(size[0], size[1], size[2]) / 2);
  const lines = size.map((extent) => profile(extent / 2, radius, bevelSegments(radius)).length);
  let quads = 0;
  for (const [a, b] of PLANE_AXES) quads += 2 * (lines[a]! - 1) * (lines[b]! - 1);
  return quads * 2;
}

/**
 * Outer-surface coordinates along one axis of half extent `half`: the two ends of the flat part and, inside each
 * rounded zone, points spaced by r·tan θ so that their projections sit at equal angles on the arc.
 */
function profile(half: number, radius: number, segments: number): number[] {
  if (radius <= 0 || segments === 0) return [-half, half];
  const flat = half - radius;
  const out: number[] = [];
  for (let j = segments; j >= 0; j--) out.push(-flat - radius * Math.tan((Math.PI / 4) * (j / segments)));
  for (let j = 0; j <= segments; j++) out.push(flat + radius * Math.tan((Math.PI / 4) * (j / segments)));
  // A fully round axis (radius = half) repeats the centre line; drop the zero-width interval.
  return out.filter((value, index) => index === 0 || value - out[index - 1]! > 1e-9);
}

/**
 * A box between `min` and `max`. With `bevel` > 0 every edge and corner is rounded with that radius (clamped to the
 * smallest half extent): each face is a grid, and each grid vertex is pushed from the sharp box onto the rounded one.
 */
export function roundedBoxMesh(min: Point3, max: Point3, bevel = 0): MeshData {
  const half = [0, 1, 2].map((i) => (max[i]! - min[i]!) / 2);
  if (half.some((h) => !(h > 0))) return EMPTY;
  const centre = [0, 1, 2].map((i) => (max[i]! + min[i]!) / 2);
  const radius = Math.max(0, Math.min(bevel, Math.min(half[0]!, half[1]!, half[2]!)));
  const segments = bevelSegments(radius);
  const lines = half.map((h) => profile(h, radius, segments));

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (let n = 0; n < 3; n++) {
    const [a, b] = PLANE_AXES[n]!;
    const la = lines[a]!;
    const lb = lines[b]!;
    for (const sign of [1, -1] as const) {
      const base = positions.length / 3;
      for (const vb of lb) {
        for (const va of la) {
          const outer = [0, 0, 0];
          outer[n] = sign * half[n]!;
          outer[a] = va;
          outer[b] = vb;
          const normal = [0, 0, 0];
          const point = [0, 0, 0];
          if (radius > 0) {
            const inner = outer.map((value, i) => Math.max(-(half[i]! - radius), Math.min(half[i]! - radius, value)));
            const d = outer.map((value, i) => value - inner[i]!);
            const length = Math.hypot(d[0]!, d[1]!, d[2]!);
            for (let i = 0; i < 3; i++) {
              normal[i] = d[i]! / length;
              point[i] = inner[i]! + normal[i]! * radius;
            }
          } else {
            normal[n] = sign;
            for (let i = 0; i < 3; i++) point[i] = outer[i]!;
          }
          positions.push(point[0]! + centre[0]!, point[1]! + centre[1]!, point[2]! + centre[2]!);
          normals.push(normal[0]!, normal[1]!, normal[2]!);
          // U and V are metres along the box. On an upright face V is the height, so a pattern stands the same way
          // on the front and on the sides; on the top and the bottom V runs front to back.
          const [uAxis, vAxis] = n === 0 ? [2, 1] : n === 1 ? [0, 2] : [0, 1];
          uvs.push(outer[uAxis]! + half[uAxis]!, outer[vAxis]! + half[vAxis]!);
        }
      }
      const columns = la.length;
      for (let j = 0; j < lb.length - 1; j++) {
        for (let i = 0; i < columns - 1; i++) {
          const p00 = base + j * columns + i;
          const p10 = p00 + 1;
          const p01 = p00 + columns;
          const p11 = p01 + 1;
          // (a, b) is right-handed about +n, so this order faces +n; the −n face is reversed.
          if (sign > 0) indices.push(p00, p10, p11, p00, p11, p01);
          else indices.push(p00, p11, p10, p00, p01, p11);
        }
      }
    }
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    indices: new Uint32Array(indices),
  };
}

/** Triangles of a frustum with these radii and side count. */
export function frustumTriangleCount(radiusFrom: number, radiusTo: number, sides: number): number {
  return sides * 2 + (radiusFrom > 1e-6 ? sides : 0) + (radiusTo > 1e-6 ? sides : 0);
}

/**
 * A cylinder or cone frustum from `from` (radius `radiusFrom`) to `to` (radius `radiusTo`): smooth sides, flat caps.
 * A cap of zero radius is left out (a cone tip).
 */
export function frustumMesh(from: Point3, to: Point3, radiusFrom: number, radiusTo: number, sides = 20): MeshData {
  const axis = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const length = Math.hypot(axis[0]!, axis[1]!, axis[2]!);
  if (!(length > 0) || sides < 3 || (radiusFrom <= 1e-6 && radiusTo <= 1e-6)) return EMPTY;
  const w = axis.map((value) => value / length);
  // u, v, w is right-handed: angles grow counter-clockwise when seen from the `to` end.
  const helper = Math.abs(w[1]!) < 0.99 ? [0, 1, 0] : [1, 0, 0];
  const cross = (p: number[], q: number[]) => [
    p[1]! * q[2]! - p[2]! * q[1]!,
    p[2]! * q[0]! - p[0]! * q[2]!,
    p[0]! * q[1]! - p[1]! * q[0]!,
  ];
  const hu = cross(helper, w);
  const hl = Math.hypot(hu[0]!, hu[1]!, hu[2]!);
  const u = hu.map((value) => value / hl);
  const v = cross(w, u);

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const mean = (radiusFrom + radiusTo) / 2;
  const slope = radiusFrom - radiusTo;
  for (let k = 0; k <= sides; k++) {
    const angle = (2 * Math.PI * k) / sides;
    const dir = [0, 1, 2].map((i) => Math.cos(angle) * u[i]! + Math.sin(angle) * v[i]!);
    const n = [0, 1, 2].map((i) => dir[i]! * length + w[i]! * slope);
    const nl = Math.hypot(n[0]!, n[1]!, n[2]!);
    for (const [end, radius, along] of [
      [from, radiusFrom, 0],
      [to, radiusTo, length],
    ] as const) {
      positions.push(end[0] + dir[0]! * radius, end[1] + dir[1]! * radius, end[2] + dir[2]! * radius);
      normals.push(n[0]! / nl, n[1]! / nl, n[2]! / nl);
      uvs.push(angle * mean, along);
    }
  }
  for (let k = 0; k < sides; k++) {
    const b0 = k * 2;
    const t0 = b0 + 1;
    const b1 = b0 + 2;
    const t1 = b0 + 3;
    indices.push(b0, b1, t1, b0, t1, t0);
  }
  const cap = (end: Point3, radius: number, facing: 1 | -1) => {
    if (radius <= 1e-6) return;
    const centre = positions.length / 3;
    positions.push(end[0], end[1], end[2]);
    normals.push(w[0]! * facing, w[1]! * facing, w[2]! * facing);
    uvs.push(0, 0);
    for (let k = 0; k < sides; k++) {
      const angle = (2 * Math.PI * k) / sides;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      positions.push(
        end[0] + (cos * u[0]! + sin * v[0]!) * radius,
        end[1] + (cos * u[1]! + sin * v[1]!) * radius,
        end[2] + (cos * u[2]! + sin * v[2]!) * radius,
      );
      normals.push(w[0]! * facing, w[1]! * facing, w[2]! * facing);
      uvs.push(cos * radius, sin * radius);
    }
    for (let k = 0; k < sides; k++) {
      const p = centre + 1 + k;
      const q = centre + 1 + ((k + 1) % sides);
      if (facing > 0) indices.push(centre, p, q);
      else indices.push(centre, q, p);
    }
  };
  cap(from, radiusFrom, -1);
  cap(to, radiusTo, 1);
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    indices: new Uint32Array(indices),
  };
}

/**
 * Splits a mesh into its flat front (+Z) triangles and the rest. A triangle is front when all three vertex normals
 * are +Z, so the rounded rim of a bevelled box stays with the rest. Vertices are not shared between the two parts.
 */
export function splitFrontFaces(mesh: MeshData): { front: MeshData; rest: MeshData } {
  const isFront = (vertex: number) => mesh.normals[vertex * 3 + 2]! > 0.9999;
  const pick = (wanted: boolean): MeshData => {
    const remap = new Map<number, number>();
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const tri = [mesh.indices[t]!, mesh.indices[t + 1]!, mesh.indices[t + 2]!];
      if (tri.every(isFront) !== wanted) continue;
      for (const vertex of tri) {
        let mapped = remap.get(vertex);
        if (mapped === undefined) {
          mapped = positions.length / 3;
          remap.set(vertex, mapped);
          positions.push(mesh.positions[vertex * 3]!, mesh.positions[vertex * 3 + 1]!, mesh.positions[vertex * 3 + 2]!);
          normals.push(mesh.normals[vertex * 3]!, mesh.normals[vertex * 3 + 1]!, mesh.normals[vertex * 3 + 2]!);
          uvs.push(mesh.uvs[vertex * 2]!, mesh.uvs[vertex * 2 + 1]!);
        }
        indices.push(mapped);
      }
    }
    return {
      positions: new Float32Array(positions),
      normals: new Float32Array(normals),
      uvs: new Float32Array(uvs),
      indices: new Uint32Array(indices),
    };
  };
  return { front: pick(true), rest: pick(false) };
}

/** Triangles of a square bar: four sides and up to two caps. */
export function squareBarTriangleCount(halfFrom: number, halfTo: number): number {
  return 8 + (halfFrom > 1e-6 ? 2 : 0) + (halfTo > 1e-6 ? 2 : 0);
}

/**
 * A four-sided bar from `from` (half side `halfFrom`) to `to` (half side `halfTo`), flat-shaded. On an upright axis its
 * flats face ±X and ±Z, so a square leg lines up with the furniture; different half sides taper it.
 */
export function squareBarMesh(from: Point3, to: Point3, halfFrom: number, halfTo: number): MeshData {
  const axis = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const length = Math.hypot(axis[0]!, axis[1]!, axis[2]!);
  if (!(length > 0) || (halfFrom <= 1e-6 && halfTo <= 1e-6)) return EMPTY;
  const w = axis.map((value) => value / length);
  const cross = (p: number[], q: number[]) => [
    p[1]! * q[2]! - p[2]! * q[1]!,
    p[2]! * q[0]! - p[0]! * q[2]!,
    p[0]! * q[1]! - p[1]! * q[0]!,
  ];
  // u is the world axis nearest to square with the bar, made exactly square with it: X for a leg (however it is
  // splayed), Y for a rail. So a splayed leg keeps its flats towards the furniture's sides instead of turning.
  const helper = Math.abs(w[1]!) > 0.7 ? [1, 0, 0] : [0, 1, 0];
  const along = helper[0]! * w[0]! + helper[1]! * w[1]! + helper[2]! * w[2]!;
  const hu = helper.map((value, i) => value - along * w[i]!);
  const hl = Math.hypot(hu[0]!, hu[1]!, hu[2]!);
  const u = hu.map((value) => value / hl);
  const v = cross(w, u);
  // Corners sit on the diagonals of (u, v), so the flats face ±u and ±v.
  const corner = (end: Point3, half: number, k: number): number[] => {
    const angle = Math.PI / 4 + (Math.PI / 2) * k;
    const reach = half * Math.SQRT2;
    return [0, 1, 2].map((i) => end[i]! + (Math.cos(angle) * u[i]! + Math.sin(angle) * v[i]!) * reach);
  };
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const quad = (a: number[], b: number[], c: number[], d: number[], uv: readonly (readonly [number, number])[]) => {
    const e1 = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
    const e2 = [d[0]! - a[0]!, d[1]! - a[1]!, d[2]! - a[2]!];
    let n = cross(e1, e2);
    let nl = Math.hypot(n[0]!, n[1]!, n[2]!);
    if (nl < 1e-12) {
      // One end is a point: take the normal from the other triangle.
      n = cross([c[0]! - b[0]!, c[1]! - b[1]!, c[2]! - b[2]!], [d[0]! - b[0]!, d[1]! - b[1]!, d[2]! - b[2]!]);
      nl = Math.hypot(n[0]!, n[1]!, n[2]!);
    }
    const base = positions.length / 3;
    [a, b, c, d].forEach((p, i) => {
      positions.push(p[0]!, p[1]!, p[2]!);
      normals.push(n[0]! / nl, n[1]! / nl, n[2]! / nl);
      uvs.push(uv[i]![0], uv[i]![1]);
    });
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  for (let k = 0; k < 4; k++) {
    const side = Math.max(halfFrom, halfTo) * 2;
    quad(corner(from, halfFrom, k), corner(from, halfFrom, k + 1), corner(to, halfTo, k + 1), corner(to, halfTo, k), [
      [0, 0],
      [side, 0],
      [side, length],
      [0, length],
    ]);
  }
  const cap = (end: Point3, half: number, facing: 1 | -1) => {
    if (half <= 1e-6) return;
    const order = facing > 0 ? [0, 1, 2, 3] : [3, 2, 1, 0];
    const [a, b, c, d] = order.map((k) => corner(end, half, k)) as [number[], number[], number[], number[]];
    quad(a, b, c, d, [
      [0, 0],
      [half * 2, 0],
      [half * 2, half * 2],
      [0, half * 2],
    ]);
  };
  cap(from, halfFrom, -1);
  cap(to, halfTo, 1);
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    indices: new Uint32Array(indices),
  };
}
