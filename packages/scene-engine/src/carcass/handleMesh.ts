/**
 * CV3-09r-5 — hardware meshes. The Part list keeps every handle a plain box (feasibility, cut lists and the raycast ranges
 * stay as they are); the mesh swaps the box for a small template that fills the same bounds: a round bar on two posts, a
 * mushroom knob, or an L-section gola grip. Pure and deterministic, metres, module axes, no randomness.
 * Triangles per handle: bar 56, knob 96, gola 24 (the 100 budget of CV3-09r §6).
 */
import { facingQuad, mergeMeshData, type MeshData } from '../extrude';
import type { PartRole } from './partFormat';

type V3 = [number, number, number];
const AXES = [0, 1, 2] as const;

/** Tuning (metres). */
export const HANDLE_LOOK = {
  barSides: 8,
  postSides: 6,
  /** Post radius and its distance from each end of the bar. */
  postRadius: 0.0035,
  postInset: 0.012,
  knobSides: 12,
  stemRadius: 0.005,
  /** Share of the knob height taken by the stem (the rest is the head). */
  stemShare: 0.4,
  golaWall: 0.004,
} as const;

/** `[u, v]` basis (right-handed: u × v = axis) for a cylinder along `axis`. */
const BASIS: Record<0 | 1 | 2, [0 | 1 | 2, 0 | 1 | 2]> = { 0: [1, 2], 1: [2, 0], 2: [0, 1] };

interface Cylinder {
  axis: 0 | 1 | 2;
  /** Centre of the start cap. */
  from: V3;
  length: number;
  radius: number;
  /** Radius at the far end (default = radius). */
  radiusEnd?: number;
  sides: number;
  capStart: boolean;
  capEnd: boolean;
}

/** A cylinder (or cone frustum) with smooth radial side normals and flat caps, wound outward. */
export function cylinderMesh(c: Cylinder): MeshData {
  const [iu, iv] = BASIS[c.axis];
  const n = c.sides;
  const rEnd = c.radiusEnd ?? c.radius;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const point = (angle: number, t: number, r: number): V3 => {
    const p: V3 = [...c.from];
    p[c.axis] += t;
    p[iu] += r * Math.cos(angle);
    p[iv] += r * Math.sin(angle);
    return p;
  };
  // Side: two rings with n + 1 vertices each (the seam repeats for the UVs).
  const slope = (c.radius - rEnd) / Math.max(c.length, 1e-9);
  for (let ring = 0; ring < 2; ring++)
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI * 2;
      positions.push(...point(a, ring * c.length, ring ? rEnd : c.radius));
      const nr: V3 = [0, 0, 0];
      nr[iu] = Math.cos(a);
      nr[iv] = Math.sin(a);
      nr[c.axis] = slope;
      const len = Math.hypot(...nr);
      normals.push(nr[0] / len, nr[1] / len, nr[2] / len);
      uvs.push((i / n) * Math.PI * 2 * c.radius, ring * c.length);
    }
  for (let i = 0; i < n; i++) {
    const a0 = i;
    const a1 = i + 1;
    const b0 = i + n + 1;
    const b1 = i + n + 2;
    indices.push(a0, a1, b1, a0, b1, b0);
  }
  const cap = (t: number, r: number, sign: 1 | -1) => {
    const centre = positions.length / 3;
    positions.push(...point(0, t, 0));
    const nc: V3 = [0, 0, 0];
    nc[c.axis] = sign;
    normals.push(...nc);
    uvs.push(0, 0);
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI * 2;
      positions.push(...point(a, t, r));
      normals.push(...nc);
      uvs.push(r * Math.cos(a), r * Math.sin(a));
    }
    for (let i = 0; i < n; i++) indices.push(...(sign > 0 ? [centre, centre + 1 + i, centre + 2 + i] : [centre, centre + 2 + i, centre + 1 + i]));
  };
  if (c.capStart) cap(0, c.radius, -1);
  if (c.capEnd) cap(c.length, rEnd, 1);
  return { positions: new Float32Array(positions), normals: new Float32Array(normals), uvs: new Float32Array(uvs), indices: new Uint32Array(indices) };
}

/** An axis-aligned box `[min, max]`, six flat quads (12 triangles), UVs in metres per face. */
export function aaBoxMesh(min: V3, max: V3): MeshData {
  const faces: MeshData[] = [];
  for (const n of AXES)
    for (const sign of [-1, 1] as const) {
      const [a, b] = AXES.filter((x) => x !== n) as [0 | 1 | 2, 0 | 1 | 2];
      const corner = (ah: boolean, bh: boolean): V3 => {
        const p: V3 = [0, 0, 0];
        p[n] = sign > 0 ? max[n] : min[n];
        p[a] = ah ? max[a] : min[a];
        p[b] = bh ? max[b] : min[b];
        return p;
      };
      const normal: V3 = [0, 0, 0];
      normal[n] = sign;
      const du = max[a] - min[a];
      const dv = max[b] - min[b];
      faces.push(facingQuad([corner(false, false), corner(true, false), corner(true, true), corner(false, true)], normal, [[0, 0], [du, 0], [du, dv], [0, dv]]));
    }
  return mergeMeshData(faces);
}

/** Round bar on two round posts: bounds are the Part's box, the bar runs along its longer horizontal or vertical side, projecting along z. */
function barMesh(min: V3, max: V3): MeshData {
  const along: 0 | 1 = max[0] - min[0] >= max[1] - min[1] ? 0 : 1;
  const across = along === 0 ? 1 : 0;
  const radius = Math.min(max[across] - min[across], max[2] - min[2]) / 2;
  const centre: V3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, max[2] - radius];
  const from: V3 = [...centre];
  from[along] = min[along];
  const parts: MeshData[] = [
    cylinderMesh({ axis: along, from, length: max[along] - min[along], radius, sides: HANDLE_LOOK.barSides, capStart: true, capEnd: true }),
  ];
  for (const end of [min[along] + HANDLE_LOOK.postInset, max[along] - HANDLE_LOOK.postInset]) {
    const start: V3 = [...centre];
    start[along] = end;
    start[2] = min[2];
    parts.push(cylinderMesh({ axis: 2, from: start, length: centre[2] - min[2], radius: HANDLE_LOOK.postRadius, sides: HANDLE_LOOK.postSides, capStart: false, capEnd: false }));
  }
  return mergeMeshData(parts);
}

/** Knob: a thin stem and a rounded-off head (a short cone then a disc), filling the Part's cube. */
function knobMesh(min: V3, max: V3): MeshData {
  const height = max[2] - min[2];
  const headRadius = Math.min(max[0] - min[0], max[1] - min[1]) / 2;
  const centre: V3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, min[2]];
  const stem = height * HANDLE_LOOK.stemShare;
  const bevel = height * 0.18;
  const head: V3 = [centre[0], centre[1], min[2] + stem];
  const top: V3 = [centre[0], centre[1], min[2] + height - bevel];
  return mergeMeshData([
    cylinderMesh({ axis: 2, from: centre, length: stem, radius: HANDLE_LOOK.stemRadius, sides: HANDLE_LOOK.knobSides, capStart: false, capEnd: false }),
    cylinderMesh({ axis: 2, from: head, length: height - stem - bevel, radius: headRadius, sides: HANDLE_LOOK.knobSides, capStart: true, capEnd: false }),
    cylinderMesh({ axis: 2, from: top, length: bevel, radius: headRadius, radiusEnd: headRadius * 0.78, sides: HANDLE_LOOK.knobSides, capStart: false, capEnd: true }),
  ]);
}

/**
 * Gola grip: an L section extruded along the rail's longer horizontal side (x for a front run, z for the corner rail),
 * a back wall at the low end of the short side and a lip at the bottom reaching forward, inside the Part's bounds.
 */
function golaMesh(min: V3, max: V3): MeshData {
  const w = HANDLE_LOOK.golaWall;
  const depth: 0 | 2 = max[0] - min[0] >= max[2] - min[2] ? 2 : 0;
  const wallMax: V3 = [...max];
  wallMax[depth] = min[depth] + w;
  return mergeMeshData([aaBoxMesh(min, wallMax), aaBoxMesh(min, [max[0], min[1] + w, max[2]])]);
}

/** The mesh mirrored across the x = z plane (x and z swapped), winding reversed so the faces still point outwards. */
function swapXZ(m: MeshData): MeshData {
  const swap = (a: Float32Array) => {
    const out = new Float32Array(a);
    for (let i = 0; i < out.length; i += 3) [out[i], out[i + 2]] = [a[i + 2]!, a[i]!];
    return out;
  };
  const indices = new Uint32Array(m.indices);
  for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [m.indices[i + 2]!, m.indices[i + 1]!];
  return { ...m, positions: swap(m.positions), normals: swap(m.normals), indices };
}

const swapped = (v: V3): V3 => [v[2], v[1], v[0]];

/**
 * The hardware template for a HANDLE part, or a gola RAIL in the handle slot, within `[min, max]` (metres). A bar or knob stands
 * out of its front towards +`out` (the part's thickness axis): z for a front on the Z plane, x for a front turned a quarter turn
 * (leaf B of the storage corner module).
 */
export function handleMesh(role: PartRole, min: V3, max: V3, out: 'x' | 'z' = 'z'): MeshData {
  if (role === 'RAIL') return golaMesh(min, max);
  if (out === 'x') return swapXZ(handleMesh(role, swapped(min), swapped(max), 'z'));
  const e = AXES.map((i) => max[i] - min[i]);
  const cube = Math.abs(e[0]! - e[1]!) < 1e-6 && Math.abs(e[0]! - e[2]!) < 1e-6;
  return cube ? knobMesh(min, max) : barMesh(min, max);
}
