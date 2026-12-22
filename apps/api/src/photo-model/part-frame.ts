/**
 * OC-30 step 1 (finish `f4`, spec S7): a part's own frame for box UVs, from the principal axes of its surface.
 *
 * f2's box projection (`boxProjectUvs`) reads a part in the world's axes. That is right for boards and wrong for a splayed leg,
 * a leaning back slat or a diagonal brace, whose grain should follow the part (C §4.3). Here the area-weighted second moment
 * of the part's triangles gives its principal axes; an elongated part (λ1 ≥ `FRAME_LONG_RATIO` λ2) is anchored on its long
 * axis, a flat one (λ2 ≥ `FRAME_FLAT_RATIO` λ3) on its normal, anything else keeps the world frame. The anchor replaces the
 * world axis nearest to it and the other two world axes are made orthonormal to it (Gram-Schmidt), so the frame stays as close
 * to the world's as the part allows and "up" stays up for a fabric's vertical rule. An anchor within `FRAME_SNAP_DEG` of its
 * world axis is the world frame exactly: axis-aligned parts keep f2's projection bit for bit.
 *
 * `boxProjectUvs` itself is unchanged: f4 passes it the part's world matrix composed with this frame (and a per-part offset),
 * so it projects in the part's frame. Pure; deterministic (Jacobi eigen-solver, fixed sweeps).
 */
import type { mat4 } from '@gltf-transform/core';

export const FRAME_LONG_RATIO = 2;
export const FRAME_FLAT_RATIO = 4;
export const FRAME_SNAP_DEG = 3;

export type Vec3 = [number, number, number];
export type FrameKind = 'world' | 'long' | 'flat' | 'slat';
/** Rows: the frame's x, y and z axes in world coordinates (orthonormal, right-handed). */
export interface PartFrame { kind: FrameKind; axes: [Vec3, Vec3, Vec3] }

const WORLD: [Vec3, Vec3, Vec3] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const dot = (a: readonly number[], b: readonly number[]): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const cross = (a: readonly number[], b: readonly number[]): Vec3 => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
const norm = (a: readonly number[]): Vec3 => { const l = Math.hypot(a[0]!, a[1]!, a[2]!); return l > 0 ? [a[0]! / l, a[1]! / l, a[2]! / l] : [0, 0, 0]; };

/** Eigen-decomposition of a symmetric 3×3 matrix (Jacobi), eigenvalues descending with unit eigenvectors. */
export function symmetricEigen(m: readonly number[][]): { values: [number, number, number]; vectors: [Vec3, Vec3, Vec3] } {
  const a = m.map((row) => [...row]);
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 32; sweep++) {
    const off = a[0]![1]! ** 2 + a[0]![2]! ** 2 + a[1]![2]! ** 2;
    if (off < 1e-30) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]] as const) {
      if (Math.abs(a[p]![q]!) < 1e-300) continue;
      const theta = (a[q]![q]! - a[p]![p]!) / (2 * a[p]![q]!);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 3; k++) {
        const akp = a[k]![p]!, akq = a[k]![q]!;
        a[k]![p] = c * akp - s * akq; a[k]![q] = s * akp + c * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p]![k]!, aqk = a[q]![k]!;
        a[p]![k] = c * apk - s * aqk; a[q]![k] = s * apk + c * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = v[k]![p]!, vkq = v[k]![q]!;
        v[k]![p] = c * vkp - s * vkq; v[k]![q] = s * vkp + c * vkq;
      }
    }
  }
  const pairs = [0, 1, 2].map((i) => ({ value: a[i]![i]!, vector: norm([v[0]![i]!, v[1]![i]!, v[2]![i]!]) })).sort((x, y) => y.value - x.value);
  return { values: pairs.map((p) => p.value) as [number, number, number], vectors: pairs.map((p) => p.vector) as [Vec3, Vec3, Vec3] };
}

/**
 * The area-weighted covariance of a triangle soup (positions in any unit, `order` the triangles' vertex indices): the second
 * moment of the surface about its area centroid. Null when the surface has no area.
 */
export function surfaceCovariance(positions: ArrayLike<number>, order: readonly number[]): number[][] | null {
  let area = 0;
  const c = [0, 0, 0];
  const s = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const p = (i: number): Vec3 => [positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!];
  for (let t = 0; t + 2 < order.length; t += 3) {
    const a = p(order[t]!), b = p(order[t + 1]!), d = p(order[t + 2]!);
    const n = cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [d[0] - a[0], d[1] - a[1], d[2] - a[2]]);
    const w = Math.hypot(n[0], n[1], n[2]) / 2;
    if (!(w > 0)) continue;
    const m = [(a[0] + b[0] + d[0]) / 3, (a[1] + b[1] + d[1]) / 3, (a[2] + b[2] + d[2]) / 3];
    area += w;
    for (let i = 0; i < 3; i++) {
      c[i]! += w * m[i]!;
      // ∫ x xᵀ over a triangle = A/12 (a aᵀ + b bᵀ + d dᵀ + 9 m mᵀ).
      for (let j = 0; j < 3; j++) s[i]![j]! += (w / 12) * (a[i]! * a[j]! + b[i]! * b[j]! + d[i]! * d[j]! + 9 * m[i]! * m[j]!);
    }
  }
  if (!(area > 0)) return null;
  const mean = c.map((v) => v / area);
  return s.map((row, i) => row.map((v, j) => v / area - mean[i]! * mean[j]!));
}

/** The frame of a part (see the file's comment) from its surface covariance (null: the world frame). */
export function partFrameOf(covariance: number[][] | null): PartFrame {
  if (!covariance) return { kind: 'world', axes: WORLD };
  const { values, vectors } = symmetricEigen(covariance);
  const [l1, l2, l3] = values.map((v) => Math.max(0, v)) as [number, number, number];
  const long = l1 > 0 && l1 >= FRAME_LONG_RATIO * l2;
  const flat = l2 > 0 && l2 >= FRAME_FLAT_RATIO * l3;
  // Architect A9: a slat (elongated and flat) takes its full frame: long axis, normal and their cross product, each on the
  // world axis nearest to it (greedy by |cos|), signs towards those axes, made right-handed by the last cross product.
  if (long && flat) {
    const assigned: (Vec3 | null)[] = [null, null, null];
    const pairs: { e: number; w: number; d: number }[] = [];
    for (const e of [0, 2]) for (let w = 0; w < 3; w++) pairs.push({ e, w, d: Math.abs(dot(vectors[e]!, WORLD[w]!)) });
    pairs.sort((a, b) => b.d - a.d || a.e - b.e || a.w - b.w);
    const usedE = new Set<number>(), usedW = new Set<number>();
    for (const pair of pairs) {
      if (usedE.has(pair.e) || usedW.has(pair.w)) continue;
      const v = vectors[pair.e]!;
      assigned[pair.w] = dot(v, WORLD[pair.w]!) < 0 ? [-v[0], -v[1], -v[2]] : [...v];
      usedE.add(pair.e); usedW.add(pair.w);
    }
    const free = [0, 1, 2].find((w) => !usedW.has(w))!;
    const a = assigned as Vec3[];
    a[free] = free === 0 ? cross(a[1]!, a[2]!) : free === 1 ? cross(a[2]!, a[0]!) : cross(a[0]!, a[1]!);
    const snapped = [0, 1, 2].every((w) => Math.abs(dot(a[w]!, WORLD[w]!)) >= Math.cos((FRAME_SNAP_DEG * Math.PI) / 180));
    return snapped ? { kind: 'slat', axes: WORLD } : { kind: 'slat', axes: a as [Vec3, Vec3, Vec3] };
  }
  let kind: FrameKind = 'world';
  let anchor: Vec3 | null = null;
  if (long) { kind = 'long'; anchor = vectors[0]; }
  else if (flat) { kind = 'flat'; anchor = vectors[2]; }
  if (!anchor) return { kind: 'world', axes: WORLD };
  // The world axis nearest to the anchor (ties: the lower index), and the anchor's sign towards it.
  const dots = WORLD.map((axis) => Math.abs(dot(axis, anchor!)));
  let k = 0;
  for (let i = 1; i < 3; i++) if (dots[i]! > dots[k]! + 1e-12) k = i;
  if (dot(WORLD[k]!, anchor) < 0) anchor = [-anchor[0], -anchor[1], -anchor[2]];
  if (dots[k]! >= Math.cos((FRAME_SNAP_DEG * Math.PI) / 180)) return { kind, axes: WORLD };
  // Gram-Schmidt of the other world axes against the anchor, in index order; the third by a cross product (right-handed).
  const axes: Vec3[] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  axes[k] = anchor;
  const others = [0, 1, 2].filter((i) => i !== k);
  const first = others[0]!, second = others[1]!;
  const w = WORLD[first]!;
  axes[first] = norm([w[0] - dot(w, anchor) * anchor[0], w[1] - dot(w, anchor) * anchor[1], w[2] - dot(w, anchor) * anchor[2]]);
  // x = y × z, y = z × x, z = x × y.
  axes[second] = second === 0 ? cross(axes[1]!, axes[2]!) : second === 1 ? cross(axes[2]!, axes[0]!) : cross(axes[0]!, axes[1]!);
  return { kind, axes: axes as [Vec3, Vec3, Vec3] };
}

/**
 * The column-major matrix that takes a part's local positions to its frame's coordinates (metres): frame rotation × `world`,
 * then `offsetMm` added in the frame (a per-part shift of the pattern). `world` null is the identity.
 */
export function frameMatrix(frame: PartFrame, world: mat4 | null, offsetMm: readonly [number, number, number] = [0, 0, 0]): mat4 {
  const w = world ?? ([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] as unknown as mat4);
  const r = frame.axes;
  const out = new Array<number>(16).fill(0);
  // out = R · W, R's rows the frame's axes (column-major storage: m[col*4+row]).
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 3; row++) {
      out[col * 4 + row] = r[row]![0] * w[col * 4]! + r[row]![1] * w[col * 4 + 1]! + r[row]![2] * w[col * 4 + 2]!;
    }
    out[col * 4 + 3] = w[col * 4 + 3]!;
  }
  for (let row = 0; row < 3; row++) out[12 + row]! += offsetMm[row]! / 1000;
  return out as unknown as mat4;
}

/** A deterministic per-part offset in [0, repeat) mm on each frame axis, from the part's (node's) name (FNV-1a). */
export function partOffsetMm(name: string, repeatMm: readonly [number, number]): [number, number, number] {
  let h = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) { h ^= name.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  const unit = (shift: number): number => (((h >>> shift) & 0x3ff) / 1024);
  const r = Math.max(repeatMm[0], repeatMm[1]);
  return [Math.round(unit(0) * r * 100) / 100, Math.round(unit(10) * r * 100) / 100, Math.round(unit(20) * r * 100) / 100];
}
