/**
 * OC-12 S5: keyframes with LiDAR depth and camera poses → the product's metric point cloud in the fit's frame (glTF
 * metres, y up, the product on y = 0, centred in x and z, its front towards +z). Pure arithmetic, no I/O.
 *
 * ARKit conventions: world y is up (gravity); the camera looks along its −z with +x right and +y up; image pixels have
 * their origin at the top left; intrinsics are given for the colour image and scaled here to the depth map's size.
 */
import type { FitVec3 } from './primitives.js';

export interface DepthFrame {
  depth: Float32Array;
  /** ARKit confidence per depth pixel (0 low, 1 medium, 2 high), or null. */
  confidence: Uint8Array | null;
  depthWidth: number;
  depthHeight: number;
  imageWidth: number;
  imageHeight: number;
  /** fx, fy, cx, cy in colour-image pixels. */
  intrinsics: readonly [number, number, number, number];
  /** Camera to world, 16 numbers, column-major (ARKit's simd_float4x4). */
  transform: readonly number[];
}

export const DEPTH_MIN = 0.2;
export const DEPTH_MAX = 4;
/** Only ARKit's high-confidence depth is used when a confidence map is present. */
export const DEPTH_MIN_CONFIDENCE = 2;
/** Points this close above the floor are the floor. */
export const FLOOR_CLEARANCE = 0.01;
/** The voxel that joins points into one product (m). */
export const PRODUCT_VOXEL = 0.02;

const apply = (m: readonly number[], x: number, y: number, z: number): FitVec3 => ({
  x: m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
  y: m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
  z: m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
});

/** Every valid depth pixel of one frame as a world point (every `step`-th pixel in both directions). */
export function backProject(frame: DepthFrame, step = 1): FitVec3[] {
  const { depthWidth: w, depthHeight: h } = frame;
  if (frame.depth.length !== w * h) throw new Error('The depth map does not match its size');
  if (frame.confidence && frame.confidence.length !== w * h) throw new Error('The confidence map does not match its size');
  if (frame.transform.length !== 16 || frame.transform.some((v) => !Number.isFinite(v))) throw new Error('The transform must be 16 finite numbers');
  const sx = w / frame.imageWidth;
  const sy = h / frame.imageHeight;
  const [fx, fy, cx, cy] = frame.intrinsics;
  const fxd = fx * sx, fyd = fy * sy, cxd = cx * sx, cyd = cy * sy;
  const out: FitVec3[] = [];
  for (let v = 0; v < h; v += step) {
    for (let u = 0; u < w; u += step) {
      const i = v * w + u;
      const d = frame.depth[i]!;
      if (!(d >= DEPTH_MIN && d <= DEPTH_MAX)) continue;
      if (frame.confidence && frame.confidence[i]! < DEPTH_MIN_CONFIDENCE) continue;
      // Pixel centre → camera space (x right, y up, looking along −z).
      const x = ((u + 0.5 - cxd) / fxd) * d;
      const y = -((v + 0.5 - cyd) / fyd) * d;
      out.push(apply(frame.transform, x, y, -d));
    }
  }
  return out;
}

/** The camera's position and its viewing direction (−z) in the world. */
export function cameraPose(transform: readonly number[]): { position: FitVec3; forward: FitVec3 } {
  return { position: { x: transform[12]!, y: transform[13]!, z: transform[14]! }, forward: { x: -transform[8]!, y: -transform[9]!, z: -transform[10]! } };
}

/** The floor's height: the most populated 5 mm band among the lowest 30 % of the points. */
export function floorHeight(points: readonly FitVec3[]): number {
  if (points.length === 0) throw new Error('No points');
  const ys = points.map((p) => p.y).sort((a, b) => a - b);
  const low = ys.slice(0, Math.max(1, Math.floor(ys.length * 0.3)));
  const bins = new Map<number, number>();
  for (const y of low) bins.set(Math.round(y / 0.005), (bins.get(Math.round(y / 0.005)) ?? 0) + 1);
  let best = 0, count = -1;
  for (const [bin, n] of bins) if (n > count || (n === count && bin < best)) { best = bin; count = n; }
  return best * 0.005;
}

/**
 * The product: the points above the floor joined through 2 cm voxels (26-neighbourhood) to the seed, the point nearest
 * to the first camera's line of sight. Walls and other furniture not touching it are left out.
 */
export function isolateProduct(points: readonly FitVec3[], floor: number, sight: { position: FitVec3; forward: FitVec3 }): FitVec3[] {
  const above = points.filter((p) => p.y > floor + FLOOR_CLEARANCE);
  if (above.length === 0) return [];
  const key = (p: FitVec3) => `${Math.floor(p.x / PRODUCT_VOXEL)},${Math.floor(p.y / PRODUCT_VOXEL)},${Math.floor(p.z / PRODUCT_VOXEL)}`;
  const cells = new Map<string, FitVec3[]>();
  for (const p of above) {
    const k = key(p);
    const list = cells.get(k);
    if (list) list.push(p); else cells.set(k, [p]);
  }
  // Seed: the point closest to the sight line, ahead of the camera.
  const f = sight.forward, o = sight.position;
  const fl = Math.hypot(f.x, f.y, f.z) || 1;
  let seed = above[0]!, bestDistance = Infinity;
  for (const p of above) {
    const dx = p.x - o.x, dy = p.y - o.y, dz = p.z - o.z;
    const t = (dx * f.x + dy * f.y + dz * f.z) / fl;
    if (t <= 0) continue;
    const off = Math.hypot(dx - (t * f.x) / fl, dy - (t * f.y) / fl, dz - (t * f.z) / fl);
    if (off < bestDistance) { bestDistance = off; seed = p; }
  }
  const seen = new Set<string>([key(seed)]);
  const queue = [key(seed)];
  while (queue.length) {
    const [i, j, k] = queue.pop()!.split(',').map(Number) as [number, number, number];
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
      const n = `${i + a},${j + b},${k + c}`;
      if (!seen.has(n) && cells.has(n)) { seen.add(n); queue.push(n); }
    }
  }
  return [...seen].flatMap((k) => cells.get(k) ?? []);
}

export interface ProductCloud {
  points: FitVec3[];
  /** World → product frame: the yaw turned (radians), the floor height and the centre that were removed. */
  yaw: number;
  floor: number;
  centre: { x: number; z: number };
  /** The world point (x, z) the yaw turns about (the product points' mean). */
  pivot: { x: number; z: number };
}

/**
 * World → the product frame of `cloud`, for a point: turned by `yaw` about `pivot`, the floor to y = 0, less `centre`.
 * The same map `toProductFrame` applies to the points.
 */
export function worldToProduct(cloud: Pick<ProductCloud, 'yaw' | 'floor' | 'centre' | 'pivot'>, p: FitVec3): FitVec3 {
  const cos = Math.cos(cloud.yaw), sin = Math.sin(cloud.yaw);
  const dx = p.x - cloud.pivot.x, dz = p.z - cloud.pivot.z;
  return { x: dx * cos - dz * sin - cloud.centre.x, y: p.y - cloud.floor, z: dx * sin + dz * cos - cloud.centre.z };
}

/**
 * A camera-to-world transform (16 numbers, column-major) as camera-to-product-frame: its axes turned by the yaw, its
 * position mapped by `worldToProduct`. S5c needs the photos' poses in the fit's frame.
 */
export function productFrameTransform(cloud: Pick<ProductCloud, 'yaw' | 'floor' | 'centre' | 'pivot'>, transform: readonly number[]): number[] {
  if (transform.length !== 16 || transform.some((v) => !Number.isFinite(v))) throw new Error('The transform must be 16 finite numbers');
  const cos = Math.cos(cloud.yaw), sin = Math.sin(cloud.yaw);
  const turn = (x: number, y: number, z: number): [number, number, number] => [x * cos - z * sin, y, x * sin + z * cos];
  const out = [...transform];
  for (const c of [0, 4, 8]) {
    const [x, y, z] = turn(transform[c]!, transform[c + 1]!, transform[c + 2]!);
    out[c] = x; out[c + 1] = y; out[c + 2] = z;
  }
  const p = worldToProduct(cloud, { x: transform[12]!, y: transform[13]!, z: transform[14]! });
  out[12] = p.x; out[13] = p.y; out[14] = p.z;
  return out;
}

/**
 * The product points in the fit's frame: the floor to y = 0; turned about y so the footprint's sides lie along x and z
 * (the turn whose bounding rectangle of the points seen from above has the least area, 0.5° steps) and the side facing
 * the cameras most is +z, the front; centred on the middle of its extent in x and z. The centre is the middle of what
 * was seen: with an unseen back it lies nearer the front than the product's true centre (the fit keeps the declared size
 * on an unmeasured axis and reports it; S5 open point).
 */
export function toProductFrame(product: readonly FitVec3[], floor: number, cameras: readonly FitVec3[], declared?: { width: number; depth: number }): ProductCloud {
  if (product.length === 0) return { points: [], yaw: 0, floor, centre: { x: 0, z: 0 }, pivot: { x: 0, z: 0 } };
  let mx = 0, mz = 0;
  for (const p of product) { mx += p.x; mz += p.z; }
  mx /= product.length; mz /= product.length;
  const turnedBy = (angle: number) => {
    const cos = Math.cos(angle), sin = Math.sin(angle);
    return (p: { x: number; z: number }) => ({ x: (p.x - mx) * cos - (p.z - mz) * sin, z: (p.x - mx) * sin + (p.z - mz) * cos });
  };
  const sample = product.length > 4000 ? product.filter((_, i) => i % Math.ceil(product.length / 4000) === 0) : product;
  let best = 0, bestArea = Infinity;
  for (let step = 0; step < 180; step++) {
    const angle = (step * 0.5 * Math.PI) / 180;
    const turn = turnedBy(angle);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of sample) { const q = turn(p); minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x); minZ = Math.min(minZ, q.z); maxZ = Math.max(maxZ, q.z); }
    const area = (maxX - minX) * (maxZ - minZ);
    if (area < bestArea - 1e-12) { bestArea = area; best = angle; }
  }
  // Of the four sides of that frame, the front is the one the cameras look at most.
  let cx = 0, cz = 0;
  for (const c of cameras) { const l = Math.hypot(c.x - mx, c.z - mz) || 1; cx += (c.x - mx) / l; cz += (c.z - mz) / l; }
  const toCamera = turnedBy(best)({ x: mx + cx, z: mz + cz });
  // Quarter turns that bring the front to +z. With a declared size whose width and depth differ by more than 10 %, the
  // footprint side matching the declared width is the front's axis (a vendor may shoot mostly from a side); the cameras
  // then only say which way it faces. Without it, the side the cameras look at most is the front.
  let frontAlongZ = Math.abs(toCamera.z) >= Math.abs(toCamera.x);
  if (declared && Math.abs(declared.width - declared.depth) > 0.1 * Math.max(declared.width, declared.depth)) {
    const turn0 = turnedBy(best);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of sample) { const q = turn0(p); minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x); minZ = Math.min(minZ, q.z); maxZ = Math.max(maxZ, q.z); }
    // The front's axis is z when the x extent is the width (the wider side matches the wider declared side).
    frontAlongZ = (maxX - minX >= maxZ - minZ) === (declared.width >= declared.depth);
  }
  const quarter = frontAlongZ ? (toCamera.z >= 0 ? 0 : 2) : toCamera.x >= 0 ? 3 : 1;
  const yaw = best + (quarter * Math.PI) / 2;
  const turn = turnedBy(yaw);
  const turned = product.map((p) => ({ ...turn(p), y: p.y - floor }));
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of turned) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z); }
  const cxm = (minX + maxX) / 2, czm = (minZ + maxZ) / 2;
  return { points: turned.map((p) => ({ x: p.x - cxm, y: p.y, z: p.z - czm })), yaw, floor, centre: { x: cxm, z: czm }, pivot: { x: mx, z: mz } };
}

/** Frames → the product's cloud in the fit's frame. */
export function productCloud(frames: readonly DepthFrame[], step = 1, declared?: { width: number; depth: number }): ProductCloud {
  if (frames.length === 0) throw new Error('No frames');
  const all = frames.flatMap((f) => backProject(f, step));
  const floor = floorHeight(all);
  const product = isolateProduct(all, floor, cameraPose(frames[0]!.transform));
  return toProductFrame(product, floor, frames.map((f) => cameraPose(f.transform).position), declared);
}
