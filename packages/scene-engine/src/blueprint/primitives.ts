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
 * A cap of zero radius is left out (a cone tip). UVs are metres: on the sides U runs round and V along the axis, so a
 * leg's grain runs up it as on the upright faces of a box; `alongU` swaps them, U along and V round, as on a ring, so a
 * cord and a hoop of one rope material show its pattern the same way.
 */
export function frustumMesh(from: Point3, to: Point3, radiusFrom: number, radiusTo: number, sides = 20, alongU = false): MeshData {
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
      if (alongU) uvs.push(along, angle * mean);
      else uvs.push(angle * mean, along);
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

/** A plane through a point: `u` and `v` are unit vectors in it at right angles; their order may be either hand. */
export interface PlaneFrame {
  centre: Point3;
  u: Point3;
  v: Point3;
}

const crossV = (p: readonly number[], q: readonly number[]): [number, number, number] => [
  p[1]! * q[2]! - p[2]! * q[1]!,
  p[2]! * q[0]! - p[0]! * q[2]!,
  p[0]! * q[1]! - p[1]! * q[0]!,
];

/**
 * The in-plane axes of a ring or a panel whose plane is square to `normal`: `u` is its right and `v` its top (the
 * direction in the plane nearest straight up). A plane that lies flat has `u` = +X and `v` = normal × u (towards the back
 * when it faces up). Null for a zero normal.
 */
export function planeAxes(normal: Point3): { u: Point3; v: Point3; n: Point3 } | null {
  const length = Math.hypot(normal[0], normal[1], normal[2]);
  if (!(length > 1e-9)) return null;
  const n: Point3 = [normal[0] / length, normal[1] / length, normal[2] / length];
  if (Math.abs(n[1]) > 0.999) {
    const u: Point3 = [1, 0, 0];
    return { u, v: crossV(n, u), n };
  }
  const up = [-n[1] * n[0], 1 - n[1] * n[1], -n[1] * n[2]];
  const ul = Math.hypot(up[0]!, up[1]!, up[2]!);
  const v: Point3 = [up[0]! / ul, up[1]! / ul, up[2]! / ul];
  return { u: crossV(v, n), v, n };
}

/** Puts every triangle on the side its vertex normals point to, so winding is outward whatever the hand of the frame. */
function windOutward(positions: number[], normals: number[], indices: number[]): void {
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t]!, indices[t + 1]!, indices[t + 2]!];
    const p = (i: number) => [positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!];
    const [pa, pb, pc] = [p(a), p(b), p(c)];
    const face = crossV([pb[0]! - pa[0]!, pb[1]! - pa[1]!, pb[2]! - pa[2]!], [pc[0]! - pa[0]!, pc[1]! - pa[1]!, pc[2]! - pa[2]!]);
    let facing = 0;
    for (const i of [a, b, c]) facing += face[0] * normals[i * 3]! + face[1] * normals[i * 3 + 1]! + face[2] * normals[i * 3 + 2]!;
    if (facing < 0) {
      indices[t + 1] = c;
      indices[t + 2] = b;
    }
  }
}

const meshOf = (positions: number[], normals: number[], uvs: number[], indices: number[]): MeshData => {
  windOutward(positions, normals, indices);
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    indices: new Uint32Array(indices),
  };
};

/** Segments along a ring's centre line (for its whole arc) and round its tube, by size. */
export function ringSegments(radius: number, tube: number, arc: number): { segments: number; sides: number } {
  const full = Math.max(16, Math.min(96, Math.round((2 * Math.PI * radius) / 0.03)));
  const segments = Math.max(3, Math.ceil((full * Math.min(arc, 2 * Math.PI)) / (2 * Math.PI)));
  const sides = tube < 0.006 ? 6 : tube < 0.02 ? 10 : 16;
  return { segments, sides };
}

const isFullArc = (arc: number) => arc >= 2 * Math.PI - 1e-9;

/** Triangles of a ring mesh: the tube, and two capping fans when the arc is not whole. */
export function ringTriangleCount(segments: number, sides: number, arc: number): number {
  return segments * sides * 2 + (isFullArc(arc) ? 0 : sides * 2);
}

/**
 * A tube of radius `tube` round the circle of radius `radius` (an oval of half extent `radiusV` along `v`) in the plane `frame`, from angle `start` over `arc`
 * radians (towards `v` from `u`). A whole ring closes on itself; a part ring ends in flat caps. Smooth normals, UVs in
 * metres (along the centre line, round the tube).
 */
export function ringMesh(
  frame: PlaneFrame,
  radius: number,
  tube: number,
  start: number,
  arc: number,
  segments: number,
  sides: number,
  radiusV: number = radius,
): MeshData {
  const sweep = Math.min(arc, 2 * Math.PI);
  if (!(radius > 0) || !(radiusV > 0) || !(tube > 0) || !(sweep > 0) || segments < 1 || sides < 3) return EMPTY;
  const { centre: c, u, v } = frame;
  const n = crossV(u, v);
  const full = isFullArc(sweep);
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const spine = (k: number) => {
    const angle = start + (sweep * k) / segments;
    // The outward direction square to the centre line in the plane: radial on a circle, (rv·cos, ru·sin) on an oval.
    const [nu, nv] = [radiusV * Math.cos(angle), radius * Math.sin(angle)];
    const length = Math.hypot(nu, nv);
    const radial = [0, 1, 2].map((i) => (nu * u[i]! + nv * v[i]!) / length);
    const point = [0, 1, 2].map((i) => c[i]! + radius * Math.cos(angle) * u[i]! + radiusV * Math.sin(angle) * v[i]!);
    return { radial, point, along: (sweep * k * (radius + radiusV)) / 2 / segments };
  };
  // Every cross-section has a seam vertex (the first one again), and a whole ring ends on a copy of its first
  // cross-section: U and V then grow without a jump, so a tile repeats round the tube and along it without a squeezed
  // stripe. The seam round the tube is on its inner side (towards the ring's centre), where it is least seen.
  const column = sides + 1;
  for (let k = 0; k <= segments; k++) {
    const { radial, point, along } = spine(k);
    for (let j = 0; j <= sides; j++) {
      const phi = (2 * Math.PI * j) / sides;
      const turn = Math.PI + phi;
      const d = [0, 1, 2].map((i) => Math.cos(turn) * radial[i]! + Math.sin(turn) * n[i]!);
      positions.push(point[0]! + d[0]! * tube, point[1]! + d[1]! * tube, point[2]! + d[2]! * tube);
      normals.push(d[0]!, d[1]!, d[2]!);
      uvs.push(along, phi * tube);
    }
  }
  for (let k = 0; k < segments; k++) {
    for (let j = 0; j < sides; j++) {
      const a = k * column + j;
      const b = (k + 1) * column + j;
      const cc = (k + 1) * column + j + 1;
      const d = k * column + j + 1;
      indices.push(a, b, cc, a, cc, d);
    }
  }
  if (!full) {
    for (const [k, sign] of [
      [0, -1],
      [segments, 1],
    ] as const) {
      const angle = start + (sweep * k) / segments;
      // The tangent of the centre line at this end: the cap faces along it, away from the tube.
      const [tu, tv] = [-radius * Math.sin(angle), radiusV * Math.cos(angle)];
      const tl = Math.hypot(tu, tv);
      const tangent = [0, 1, 2].map((i) => (sign * (tu * u[i]! + tv * v[i]!)) / tl);
      const { point } = spine(k);
      const hub = positions.length / 3;
      positions.push(point[0]!, point[1]!, point[2]!);
      normals.push(tangent[0]!, tangent[1]!, tangent[2]!);
      uvs.push(0, 0);
      for (let j = 0; j < sides; j++) {
        const i = k * column + j;
        positions.push(positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!);
        normals.push(tangent[0]!, tangent[1]!, tangent[2]!);
        uvs.push(uvs[i * 2 + 1]!, 0);
      }
      for (let j = 0; j < sides; j++) indices.push(hub, hub + 1 + j, hub + 1 + ((j + 1) % sides));
    }
  }
  return meshOf(positions, normals, uvs, indices);
}

/** Sides round the rim of a flat disc or ellipse, by its larger radius. */
export function discSides(radiusU: number, radiusV: number): number {
  return Math.max(24, Math.min(96, Math.round((2 * Math.PI * Math.max(radiusU, radiusV)) / 0.03)));
}

/** Concentric rows of vertices from the centre out to the rim in each face of a domed disc. */
export const DOME_RINGS = 6;

/** Triangles of a disc mesh: the rim and two caps (flat fans, or `DOME_RINGS` rows each when domed). */
export function discTriangleCount(sides: number, dome = 0): number {
  return dome > 0 ? sides * 2 + 2 * sides * (2 * DOME_RINGS - 1) : sides * 4;
}

/**
 * A flat elliptic slab: half extents `radiusU` along `u` and `radiusV` along `v`, `thickness` across the plane, centred
 * on it. Flat caps, a smooth rim; UVs in metres. With `dome` > 0 both faces bulge out into a lens: at a point that is the
 * share ρ of the way from the centre to the rim, each face stands `dome`·(1 − ρ²) beyond the flat slab.
 */
export function discMesh(frame: PlaneFrame, radiusU: number, radiusV: number, thickness: number, sides: number, dome = 0): MeshData {
  if (!(radiusU > 0) || !(radiusV > 0) || !(thickness > 0) || sides < 3) return EMPTY;
  if (dome > 0) return domedDiscMesh(frame, radiusU, radiusV, thickness, sides, dome);
  const { centre: c, u, v } = frame;
  const n = crossV(u, v);
  const half = thickness / 2;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const at = (angle: number, h: number) => [0, 1, 2].map((i) => c[i]! + Math.cos(angle) * radiusU * u[i]! + Math.sin(angle) * radiusV * v[i]! + h * n[i]!);
  // Rim: a column of two vertices per side, normals square to the ellipse; the first column again closes it, so U
  // grows without a jump.
  for (let k = 0; k <= sides; k++) {
    const angle = (2 * Math.PI * k) / sides;
    const nu = Math.cos(angle) / radiusU;
    const nv = Math.sin(angle) / radiusV;
    const nl = Math.hypot(nu, nv);
    const rim = [0, 1, 2].map((i) => (nu * u[i]! + nv * v[i]!) / nl);
    for (const h of [-half, half]) {
      const p = at(angle, h);
      positions.push(p[0]!, p[1]!, p[2]!);
      normals.push(rim[0]!, rim[1]!, rim[2]!);
      uvs.push(angle * Math.max(radiusU, radiusV), h + half);
    }
  }
  for (let k = 0; k < sides; k++) {
    const k1 = k + 1;
    indices.push(k * 2, k1 * 2, k1 * 2 + 1, k * 2, k1 * 2 + 1, k * 2 + 1);
  }
  for (const facing of [-1, 1]) {
    const hub = positions.length / 3;
    const p = [0, 1, 2].map((i) => c[i]! + facing * half * n[i]!);
    positions.push(p[0]!, p[1]!, p[2]!);
    normals.push(n[0] * facing, n[1] * facing, n[2] * facing);
    uvs.push(radiusU, radiusV);
    for (let k = 0; k < sides; k++) {
      const angle = (2 * Math.PI * k) / sides;
      const q = at(angle, facing * half);
      positions.push(q[0]!, q[1]!, q[2]!);
      normals.push(n[0] * facing, n[1] * facing, n[2] * facing);
      uvs.push(radiusU + Math.cos(angle) * radiusU, radiusV + Math.sin(angle) * radiusV);
    }
    for (let k = 0; k < sides; k++) indices.push(hub, hub + 1 + k, hub + 1 + ((k + 1) % sides));
  }
  return meshOf(positions, normals, uvs, indices);
}

/** A disc whose faces bulge into a lens (see `discMesh`): rows of vertices from the centre out, smooth normals. */
function domedDiscMesh(frame: PlaneFrame, radiusU: number, radiusV: number, thickness: number, sides: number, dome: number): MeshData {
  const { centre: c, u, v } = frame;
  const n = crossV(u, v);
  const half = thickness / 2;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const at = (angle: number, rho: number, facing: number) => {
    const [x, y] = [Math.cos(angle) * rho * radiusU, Math.sin(angle) * rho * radiusV];
    const h = facing * (half + dome * (1 - rho * rho));
    return { p: [0, 1, 2].map((i) => c[i]! + x * u[i]! + y * v[i]! + h * n[i]!), x, y };
  };
  for (let k = 0; k <= sides; k++) {
    const angle = (2 * Math.PI * k) / sides;
    const nu = Math.cos(angle) / radiusU;
    const nv = Math.sin(angle) / radiusV;
    const nl = Math.hypot(nu, nv);
    const rim = [0, 1, 2].map((i) => (nu * u[i]! + nv * v[i]!) / nl);
    for (const h of [-half, half]) {
      const p = at(angle, 1, Math.sign(h)).p;
      positions.push(p[0]!, p[1]!, p[2]!);
      normals.push(rim[0]!, rim[1]!, rim[2]!);
      uvs.push(angle * Math.max(radiusU, radiusV), h + half);
    }
  }
  for (let k = 0; k < sides; k++) indices.push(k * 2, (k + 1) * 2, (k + 1) * 2 + 1, k * 2, (k + 1) * 2 + 1, k * 2 + 1);
  for (const facing of [-1, 1]) {
    // The face's height above the slab is dome·(1 − (x/ru)² − (y/rv)²); its outward normal is facing·n minus the slope.
    const centre = positions.length / 3;
    const top = at(0, 0, facing).p;
    positions.push(top[0]!, top[1]!, top[2]!);
    normals.push(n[0] * facing, n[1] * facing, n[2] * facing);
    uvs.push(radiusU, radiusV);
    for (let r = 1; r <= DOME_RINGS; r++) {
      const rho = r / DOME_RINGS;
      for (let k = 0; k < sides; k++) {
        const angle = (2 * Math.PI * k) / sides;
        const { p, x, y } = at(angle, rho, facing);
        const [gu, gv] = [(2 * dome * x) / (radiusU * radiusU), (2 * dome * y) / (radiusV * radiusV)];
        const normal = [0, 1, 2].map((i) => facing * n[i]! + gu * u[i]! + gv * v[i]!);
        const length = Math.hypot(normal[0]!, normal[1]!, normal[2]!);
        positions.push(p[0]!, p[1]!, p[2]!);
        normals.push(normal[0]! / length, normal[1]! / length, normal[2]! / length);
        uvs.push(radiusU + x, radiusV + y);
      }
    }
    const row = (r: number, k: number) => centre + 1 + (r - 1) * sides + (k % sides);
    for (let k = 0; k < sides; k++) indices.push(centre, row(1, k), row(1, k + 1));
    for (let r = 1; r < DOME_RINGS; r++) {
      for (let k = 0; k < sides; k++) indices.push(row(r, k), row(r + 1, k), row(r + 1, k + 1), row(r, k), row(r + 1, k + 1), row(r, k + 1));
    }
  }
  return meshOf(positions, normals, uvs, indices);
}

/**
 * The axis-aligned extent of a ring (`tube` > 0) or a flat disc (`tube` 0, `halfThickness` > 0) in `frame`: the exact
 * extremes of the centre line or the rim on each axis, plus the tube or half the thickness. Exact for a whole ring and
 * a disc; for a part ring it counts a whole tube round each end, a little more than its flat caps reach.
 */
export function roundExtent(
  frame: PlaneFrame,
  radiusU: number,
  radiusV: number,
  start: number,
  arc: number,
  reach: { tube: number; halfThickness: number },
): { min: Point3; max: Point3 } {
  const { centre: c, u, v } = frame;
  const n = crossV(u, v);
  const sweep = Math.min(arc, 2 * Math.PI);
  const angles = [start, start + sweep];
  // Where each coordinate of the centre line peaks: atan2 of its components, and the opposite angle.
  for (let i = 0; i < 3; i++) {
    const peak = Math.atan2(v[i]! * radiusV, u[i]! * radiusU);
    for (const base of [peak, peak + Math.PI]) {
      for (let turn = -2; turn <= 2; turn++) {
        const angle = base + turn * 2 * Math.PI;
        if (angle >= start - 1e-12 && angle <= start + sweep + 1e-12) angles.push(angle);
      }
    }
  }
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const angle of angles) {
    for (let i = 0; i < 3; i++) {
      const value = c[i]! + Math.cos(angle) * radiusU * u[i]! + Math.sin(angle) * radiusV * v[i]!;
      min[i] = Math.min(min[i]!, value);
      max[i] = Math.max(max[i]!, value);
    }
  }
  for (let i = 0; i < 3; i++) {
    const extra = reach.tube + reach.halfThickness * Math.abs(n[i]!);
    min[i] = min[i]! - extra;
    max[i] = max[i]! + extra;
  }
  return { min: [min[0]!, min[1]!, min[2]!], max: [max[0]!, max[1]!, max[2]!] };
}
