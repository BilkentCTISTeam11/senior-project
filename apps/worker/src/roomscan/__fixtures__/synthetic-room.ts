import { invertRigid, type MeasuredBox, rotateY, transformPoints, type Vec3 } from '../gen-align.js';
import type { GenView } from '../gen-chain.js';
import type { RoomObject } from '../dedupe.js';
import type { Intrinsics } from '../visual-hull.js';
import type { BenchObject } from './bench-fixture.js';

/**
 * RS-04 test fixtures: synthetic rooms of solid boxes (analytic ray-cast masks and depth, the same construction as visual-hull.test.ts)
 * and rigid copies of the recorded bench objects. Injected embeddings: no model, no network, no user data.
 */
export const pose = (yaw: number, t: Vec3): number[] => {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, t[0], t[1], t[2], 1];
};

/** Column-major 4x4 product a * b. */
export function mul(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r]! += a[k * 4 + r]! * b[c * 4 + k]!;
  return out;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const norm = (a: Vec3): Vec3 => { const n = Math.hypot(...a); return [a[0] / n, a[1] / n, a[2] / n]; };
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function lookAt(eye: Vec3, at: Vec3): number[] {
  const back = norm(sub(eye, at));
  const right = norm(cross([0, 1, 0], back));
  const up = cross(back, right);
  return [...right, 0, ...up, 0, ...back, 0, ...eye, 1];
}

const K: Intrinsics = { fx: 150, fy: 150, cx: 80, cy: 60, width: 160, height: 120 };

/** Mask (and depth) of a solid box seen from `c2w`. */
function render(solid: MeasuredBox, c2w: number[], withDepth: boolean): Pick<GenView, 'mask' | 'depth'> {
  const w2b = invertRigid(solid.boxToWorld);
  const mask = new Uint8Array(K.width * K.height);
  const depth = new Float32Array(K.width * K.height);
  const eye = transformPoints(w2b, Float64Array.from([c2w[12]!, c2w[13]!, c2w[14]!]));
  for (let v = 0; v < K.height; v++) for (let u = 0; u < K.width; u++) {
    const dc: Vec3 = [(u + 0.5 - K.cx) / K.fx, -(v + 0.5 - K.cy) / K.fy, -1];
    const dw: Vec3 = [0, 1, 2].map((r) => c2w[r]! * dc[0] + c2w[4 + r]! * dc[1] + c2w[8 + r]! * dc[2]) as Vec3;
    const dl: Vec3 = [0, 1, 2].map((r) => w2b[r]! * dw[0] + w2b[4 + r]! * dw[1] + w2b[8 + r]! * dw[2]) as Vec3;
    let t0 = -Infinity, t1 = Infinity;
    for (let k = 0; k < 3; k++) {
      const h = solid.size[k]! / 2;
      const a = (-h - eye[k]!) / dl[k]!, b = (h - eye[k]!) / dl[k]!;
      t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b));
    }
    if (t1 >= t0 && t0 > 0) { mask[v * K.width + u] = 1; depth[v * K.width + u] = t0; }
  }
  return { mask: { width: K.width, height: K.height, data: mask }, ...(withDepth ? { depth: { width: K.width, height: K.height, depth, intrinsics: K } } : {}) };
}

/** Surface samples of a box (deterministic). */
export function boxSurface(size: Vec3, n = 1500): Float64Array {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const p = [0, 1, 2].map((k) => (((i * [0.618, 0.414, 0.732][k]!) % 1) - 0.5) * size[k]!);
    const ax = i % 3;
    p[ax] = (i % 2 ? 0.5 : -0.5) * size[ax]!;
    out.push(...p);
  }
  return Float64Array.from(out);
}

/** A unit embedding in `dim` dims: axis `base` plus `noise` along a second axis `jitter` (cosine to the base = 1/sqrt(1 + noise^2)). */
export function embedding(base: number, jitter = 0, noise = 0, dim = 32): Float32Array {
  const v = new Float32Array(dim);
  v[base % dim] = 1;
  if (noise) v[jitter % dim]! += noise;
  const n = Math.hypot(...v);
  return v.map((x) => x / n);
}

export interface SyntheticSpec {
  id: string;
  category: string;
  size: Vec3;
  /** Room position of the box centre (y = size[1] / 2 puts it on the floor) and yaw. */
  at: [number, number];
  yaw: number;
  embeddings: Float32Array[];
  colourLab?: [number, number, number] | null;
  depth?: boolean;
  /** The real solid seen by the cameras when it differs from the measured box (a wrong RoomPlan box, for QA tests). */
  solid?: Vec3;
  /** No GEN photo at all (40/61 real objects in LOCAL_GPU section 6). */
  noGen?: boolean;
}

/** A synthetic object: measured box + 4 posed GEN views around it with analytic masks (and depth). */
export function syntheticObject(s: SyntheticSpec): RoomObject {
  const box: MeasuredBox = { size: s.size, boxToWorld: pose(s.yaw, [s.at[0], s.size[1] / 2, s.at[1]]) };
  const solidSize = s.solid ?? s.size;
  const solid: MeasuredBox = { size: solidSize, boxToWorld: pose(s.yaw, [s.at[0], solidSize[1] / 2, s.at[1]]) };
  const centre: Vec3 = [s.at[0], s.size[1] / 2, s.at[1]];
  const r = 1.6 + Math.max(...s.size);
  const views: GenView[] = s.noGen ? [] : [0, 1, 2, 3].map((i) => {
    const a = s.yaw + 0.4 + (i * Math.PI) / 2;
    const c2w = lookAt([centre[0] + r * Math.sin(a), 1.3, centre[2] + r * Math.cos(a)], centre);
    return { index: i, kind: 'GEN' as const, meta: { score: 1, sharpness: 1 - i * 0.05, visibility: 1, azimuthDeg: null, cameraToWorld: c2w, intrinsics: K }, ...render(solid, c2w, s.depth ?? false) };
  });
  return { id: s.id, category: s.category, box, views, embeddings: s.embeddings, colourLab: s.colourLab ?? null };
}

/** A "generated mesh" for a synthetic box object: its surface in an arbitrary export frame (scale, yaw, offset), as SAM 3D returns it. */
export function generatedBox(size: Vec3): Float64Array {
  const p = rotateY(boxSurface(size), 0.37);
  for (let i = 0; i < p.length; i++) p[i] = p[i]! * 0.8 + (i % 3 === 1 ? 0.1 : 0);
  return p;
}

/** A rigid copy of a recorded bench object at another place/yaw in the room, with a per-axis box size jitter (RoomPlan noise). */
export function benchCopy(o: BenchObject, id: string, yaw: number, t: Vec3, jitter: Vec3 = [0, 0, 0]): { object: RoomObject; gt: Float64Array; transform: number[] } {
  const T = pose(yaw, t);
  const object: RoomObject = {
    id, category: o.cls,
    box: { size: [o.box.size[0] * (1 + jitter[0]), o.box.size[1] * (1 + jitter[1]), o.box.size[2] * (1 + jitter[2])], boxToWorld: mul(T, o.box.boxToWorld) },
    views: o.views.map((v) => ({ ...v, meta: { ...v.meta, cameraToWorld: mul(T, v.meta.cameraToWorld) } })),
    embeddings: [], colourLab: null,
  };
  return { object, gt: transformPoints(T, o.gt), transform: T };
}
