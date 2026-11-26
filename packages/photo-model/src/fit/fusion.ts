/**
 * OC-12 §21.4 (capture flow v3): the server's fusion of a guided capture whose product may have been turned in place
 * while the phone stayed (§21.3 "Ürünü çevireceğim"). Each view frame's isolated product points, projected on the floor
 * plane, are aligned to the first view frame's by a 2D ICP over yaw and translation; a frame that does not align is left
 * out. Pure arithmetic, no I/O.
 *
 * Conventions: world metres, y up (ARKit). A floor pose `{ yaw, tx, tz }` maps a point of its frame into the first view
 * frame's placement of the product: x' = x·cos(yaw) + z·sin(yaw) + tx, z' = −x·sin(yaw) + z·cos(yaw) + tz, y' = y (R_y,
 * right-handed about +y, the sense of `box.yaw` and of a frame's `productYaw`). A product turned by Δ = productYaw −
 * productYaw₀ is brought back by yaw = −Δ.
 *
 * Rules (§21.3's, applied on the server; deviations marked):
 * - The points: each frame's depth back-projected, above the one floor of all the frames, joined to the product from the
 *   frame's own line of sight (`isolateProduct`), projected on the floor and thinned to one centroid per 2 cm cell.
 * - Deviation: the ICP pairs the outline cells only (a cell with an empty 4-neighbour), and the acceptance is measured on
 *   them. Inside a filled footprint every cell has a neighbour within a cell whatever the pose, so the inside only holds
 *   the ICP back and lets a wrong pose pass (see `alignFloor`).
 * - The reference: the first view frame's cells, and those of each frame already aligned (in capture order), so a walk
 *   around the product is bridged by its neighbours; the frame of reference stays the first frame's.
 * - The initial guess: yaw = −(productYaw − productYaw₀) about the locked box centre when the frame has a `productYaw`
 *   (a missing productYaw₀ is 0). Deviation: without one (the phone lost the turn) the previous aligned frame's pose, as
 *   §21.3's phone starts from the previous yaw (§21.4 says 0). `skeleton.ts` fuses only a capture with a `productYaw`.
 * - At most 30 iterations; the correspondence radius shrinks from 16 cm by 0.85 an iteration to the 4 cm inlier distance.
 * - Accepted when the RMS of the inlier outline cells is ≤ 2 cm, at least 60 % of the outline cells are inliers (a
 *   reference outline cell within 4 cm), and the step from the previous aligned frame's yaw is ≤ 120°. A frame with
 *   fewer than 20 cells does not align.
 * - A result within 1° and 1 cm of an initial guess that is itself accepted keeps the guess: the phone's pose (ARKit, or
 *   its own ICP) is at least as fine as this 2 cm grid.
 *
 * Measured limits (synthetic, 256 × 192 depth, phone 1.5 m high 1.1 m away): started at the exact pose, the ICP settles
 * 9–13 mm off at the footprint's corners (yaw within 0.4°): the far edge of the top is seen at a grazing angle and stops
 * up to one depth row short, so each partial footprint is biased by about half of that. A footprint with a symmetry
 * (a rectangle: 180°) can lock onto the symmetric pose without a `productYaw`.
 */
import { backProject, cameraPose, floorHeight, isolateProduct, type DepthFrame } from './depth.js';
import type { FitVec3 } from './primitives.js';

export const FUSION_GRID = 0.02;
export const FUSION_MAX_ITERATIONS = 30;
export const FUSION_MAX_RMS = 0.02;
export const FUSION_MIN_INLIER_SHARE = 0.6;
export const FUSION_MAX_STEP = (120 * Math.PI) / 180;
/** A cell is an inlier when a reference cell is this close (two grid cells). */
export const FUSION_INLIER_DISTANCE = 0.04;
/** The first correspondence radius; it shrinks by `FUSION_RADIUS_DECAY` each iteration down to the inlier distance. */
export const FUSION_START_RADIUS = 0.16;
export const FUSION_RADIUS_DECAY = 0.85;
export const FUSION_MIN_CELLS = 20;
/** An ICP result this close to an accepted initial guess keeps the guess. */
export const FUSION_KEEP_YAW = (1 * Math.PI) / 180;
export const FUSION_KEEP_SHIFT = 0.01;

export interface FloorPose { yaw: number; tx: number; tz: number }
export const IDENTITY_POSE: FloorPose = { yaw: 0, tx: 0, tz: 0 };

export interface FloorAlignment {
  pose: FloorPose;
  /** RMS distance of the inlier cells to their nearest reference cell (m). */
  rms: number;
  /** The share of the frame's cells that are inliers. */
  inlierShare: number;
  iterations: number;
  accepted: boolean;
}

export interface FusionFrame {
  frame: DepthFrame;
  /** The frame's `productYaw` (radians), when the phone tracked it. */
  productYaw?: number;
}

export interface FusedFrame {
  /** Position among the frames given. */
  position: number;
  pose: FloorPose;
  /** The product points of this frame, moved by its pose (world metres in the first frame's placement). */
  points: FitVec3[];
  /** The camera's position moved by the pose. */
  camera: FitVec3;
  alignment: FloorAlignment | null;
}

export interface Fusion {
  floor: number;
  /** The aligned frames in their order; the first view frame (the reference) first, with the identity pose. */
  aligned: FusedFrame[];
  /** Positions of the frames that did not align, with their alignment (null: too few cells). */
  dropped: { position: number; alignment: FloorAlignment | null }[];
}

const wrap = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));

export function applyPose(pose: FloorPose, x: number, z: number): { x: number; z: number } {
  const c = Math.cos(pose.yaw), s = Math.sin(pose.yaw);
  return { x: x * c + z * s + pose.tx, z: -x * s + z * c + pose.tz };
}

export function movePoint(pose: FloorPose, p: FitVec3): FitVec3 {
  if (pose.yaw === 0 && pose.tx === 0 && pose.tz === 0) return p;
  const q = applyPose(pose, p.x, p.z);
  return { x: q.x, y: p.y, z: q.z };
}

/** A floor cell: the centroid (x, z) of the points that project into it. */
export interface FloorCell { x: number; z: number }

/** One centroid per occupied `FUSION_GRID` floor cell. */
export function floorCells(points: readonly FitVec3[]): FloorCell[] {
  const cells = new Map<string, { x: number; z: number; n: number }>();
  for (const p of points) {
    const key = `${Math.floor(p.x / FUSION_GRID)},${Math.floor(p.z / FUSION_GRID)}`;
    const cell = cells.get(key);
    if (cell) { cell.x += p.x; cell.z += p.z; cell.n += 1; } else cells.set(key, { x: p.x, z: p.z, n: 1 });
  }
  return [...cells.values()].map((c) => ({ x: c.x / c.n, z: c.z / c.n }));
}

/**
 * The cells on the outline of the occupied set (a 4-neighbour cell empty). The ICP pairs outlines: inside a filled
 * footprint every cell has a neighbour within one cell whatever the pose, so those pairs only hold it back.
 */
export function outlineCells(cells: readonly FloorCell[]): FloorCell[] {
  const key = (i: number, j: number) => `${i},${j}`;
  const at = (c: FloorCell) => [Math.floor(c.x / FUSION_GRID), Math.floor(c.z / FUSION_GRID)] as const;
  const occupied = new Set(cells.map((c) => key(...at(c))));
  return cells.filter((c) => {
    const [i, j] = at(c);
    return !occupied.has(key(i + 1, j)) || !occupied.has(key(i - 1, j)) || !occupied.has(key(i, j + 1)) || !occupied.has(key(i, j - 1));
  });
}

/** Floor cells hashed on the grid for the nearest-cell search. */
export class FloorReference {
  private readonly grid = new Map<string, FloorCell[]>();
  readonly cells: FloorCell[] = [];

  constructor(cells: readonly FloorCell[] = []) { this.add(cells); }

  get size(): number { return this.cells.length; }

  add(cells: readonly FloorCell[]): void {
    for (const c of cells) {
      const key = `${Math.floor(c.x / FUSION_GRID)},${Math.floor(c.z / FUSION_GRID)}`;
      const list = this.grid.get(key);
      if (list) list.push(c); else this.grid.set(key, [c]);
      this.cells.push(c);
    }
  }

  /** The nearest cell within `radius`, or null. */
  nearest(x: number, z: number, radius: number): { cell: FloorCell; distance: number } | null {
    const reach = Math.ceil(radius / FUSION_GRID);
    const i0 = Math.floor(x / FUSION_GRID), j0 = Math.floor(z / FUSION_GRID);
    let best: FloorCell | null = null, bestD2 = radius * radius;
    for (let i = i0 - reach; i <= i0 + reach; i++) {
      for (let j = j0 - reach; j <= j0 + reach; j++) {
        const list = this.grid.get(`${i},${j}`);
        if (!list) continue;
        for (const c of list) {
          const d2 = (c.x - x) ** 2 + (c.z - z) ** 2;
          if (d2 <= bestD2) { bestD2 = d2; best = c; }
        }
      }
    }
    return best ? { cell: best, distance: Math.sqrt(bestD2) } : null;
  }

  centroid(): FloorCell {
    let x = 0, z = 0;
    for (const c of this.cells) { x += c.x; z += c.z; }
    return { x: x / (this.size || 1), z: z / (this.size || 1) };
  }
}

/** The RMS distance of the inlier cells and their share (a cell is an inlier with a reference cell within `inlier`). */
export function floorFit(source: readonly FloorCell[], reference: FloorReference, pose: FloorPose, inlier = FUSION_INLIER_DISTANCE): { rms: number; inlierShare: number } {
  let sum = 0, inliers = 0;
  for (const s of source) {
    const p = applyPose(pose, s.x, s.z);
    const hit = reference.nearest(p.x, p.z, inlier);
    if (hit) { inliers += 1; sum += hit.distance ** 2; }
  }
  return { rms: inliers > 0 ? Math.sqrt(sum / inliers) : Infinity, inlierShare: source.length > 0 ? inliers / source.length : 0 };
}

/** The floor pose that best maps `from` onto `to` (least squares, pairs in order). */
function rigid(from: readonly FloorCell[], to: readonly FloorCell[]): FloorPose {
  let fx = 0, fz = 0, tx = 0, tz = 0;
  for (let i = 0; i < from.length; i++) { fx += from[i]!.x; fz += from[i]!.z; tx += to[i]!.x; tz += to[i]!.z; }
  const n = from.length;
  fx /= n; fz /= n; tx /= n; tz /= n;
  let dot = 0, cross = 0;
  for (let i = 0; i < n; i++) {
    const ax = from[i]!.x - fx, az = from[i]!.z - fz, bx = to[i]!.x - tx, bz = to[i]!.z - tz;
    dot += bx * ax + bz * az;
    cross += bx * az - bz * ax;
  }
  const yaw = Math.atan2(cross, dot);
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return { yaw, tx: tx - (fx * c + fz * s), tz: tz - (-fx * s + fz * c) };
}

const passes = (fit: { rms: number; inlierShare: number }) => fit.rms <= FUSION_MAX_RMS && fit.inlierShare >= FUSION_MIN_INLIER_SHARE;

/**
 * The 2D ICP of §21.3/§21.4: `source` cells onto the reference from `initial`, pairing the source's outline cells with
 * the reference's outline cells. The RMS and the inlier share are of the outline cells too: a filled footprint turned
 * 29° off still has 78 % of its cells over the reference's (and an RMS of 9 mm, as at the true pose), but only 39 % of
 * its outline (measured on the synthetic turned cabinet; 10° off: 75 %, RMS 22 mm).
 * `previousYaw` is the yaw of the previous aligned frame (the step rule). `keepGuess` false: never keep the guess as is.
 */
export function alignFloor(source: readonly FloorCell[], reference: FloorReference, initial: FloorPose, options: { previousYaw?: number; keepGuess?: boolean } = {}): FloorAlignment {
  const previousYaw = options.previousYaw ?? 0;
  const stepOk = (yaw: number) => Math.abs(wrap(yaw - previousYaw)) <= FUSION_MAX_STEP;
  if (source.length < FUSION_MIN_CELLS || reference.size < FUSION_MIN_CELLS) {
    return { pose: initial, rms: Infinity, inlierShare: 0, iterations: 0, accepted: false };
  }
  const edge = outlineCells(source);
  const outline = new FloorReference(outlineCells(reference.cells));
  let pose = initial;
  let iterations = 0;
  for (let it = 0; it < FUSION_MAX_ITERATIONS; it++) {
    const radius = Math.max(FUSION_INLIER_DISTANCE, FUSION_START_RADIUS * FUSION_RADIUS_DECAY ** it);
    const from: FloorCell[] = [], to: FloorCell[] = [];
    for (const s of edge) {
      const p = applyPose(pose, s.x, s.z);
      const hit = outline.nearest(p.x, p.z, radius);
      if (hit) { from.push(s); to.push(hit.cell); }
    }
    iterations = it + 1;
    if (from.length < 3) break;
    const next = rigid(from, to);
    const moved = Math.abs(wrap(next.yaw - pose.yaw)) + Math.hypot(next.tx - pose.tx, next.tz - pose.tz);
    pose = next;
    if (radius === FUSION_INLIER_DISTANCE && moved < 1e-5) break;
  }
  pose = { ...pose, yaw: wrap(pose.yaw) };
  const fit = floorFit(edge, outline, pose);
  if (options.keepGuess ?? true) {
    // Keep the phone's pose when the grid only moved it within its own noise.
    let cx = 0, cz = 0;
    for (const s of source) { cx += s.x; cz += s.z; }
    cx /= source.length; cz /= source.length;
    const a = applyPose(pose, cx, cz), b = applyPose(initial, cx, cz);
    if (Math.abs(wrap(pose.yaw - initial.yaw)) <= FUSION_KEEP_YAW && Math.hypot(a.x - b.x, a.z - b.z) <= FUSION_KEEP_SHIFT && stepOk(initial.yaw)) {
      const start = floorFit(edge, outline, initial);
      if (passes(start)) return { pose: initial, ...start, iterations, accepted: true };
    }
  }
  return { pose, ...fit, iterations, accepted: passes(fit) && stepOk(pose.yaw) };
}

/**
 * The frames' product points aligned to the first frame's (§21.4). `pivot` is the locked box centre (x, z), the point a
 * `productYaw` turns about; without it a turned initial guess maps the frame's cell centroid onto the reference's.
 * Throws when there are no frames.
 */
export function fuseFrames(frames: readonly FusionFrame[], pivot: { x: number; z: number } | null): Fusion {
  if (frames.length === 0) throw new Error('No frames');
  const world = frames.map((f) => backProject(f.frame));
  const floor = floorHeight(world.flat());
  const products = frames.map((f, i) => isolateProduct(world[i]!, floor, cameraPose(f.frame.transform)));
  const cells = products.map(floorCells);
  const yaw0 = frames[0]!.productYaw ?? 0;
  const reference = new FloorReference(cells[0]!);
  const cameraOf = (i: number, pose: FloorPose) => movePoint(pose, cameraPose(frames[i]!.frame.transform).position);
  const aligned: FusedFrame[] = [];
  const dropped: Fusion['dropped'] = [];
  if (cells[0]!.length < FUSION_MIN_CELLS) dropped.push({ position: 0, alignment: null });
  else aligned.push({ position: 0, pose: IDENTITY_POSE, points: products[0]!, camera: cameraOf(0, IDENTITY_POSE), alignment: null });
  let previousYaw = 0;
  for (let i = 1; i < frames.length; i++) {
    if (aligned.length === 0 || cells[i]!.length < FUSION_MIN_CELLS) { dropped.push({ position: i, alignment: null }); continue; }
    const productYaw = frames[i]!.productYaw;
    // Without a productYaw (the phone lost the turn) the guess is the previous aligned frame's pose (§21.3's start).
    let initial = aligned[aligned.length - 1]!.pose;
    if (productYaw !== undefined) initial = IDENTITY_POSE;
    if (productYaw !== undefined && productYaw !== yaw0) {
      const yaw = wrap(-(productYaw - yaw0));
      const c = Math.cos(yaw), s = Math.sin(yaw);
      if (pivot) initial = { yaw, tx: pivot.x - (pivot.x * c + pivot.z * s), tz: pivot.z - (-pivot.x * s + pivot.z * c) };
      else {
        let x = 0, z = 0;
        for (const cell of cells[i]!) { x += cell.x; z += cell.z; }
        x /= cells[i]!.length; z /= cells[i]!.length;
        const r = reference.centroid();
        initial = { yaw, tx: r.x - (x * c + z * s), tz: r.z - (-x * s + z * c) };
      }
    }
    const alignment = alignFloor(cells[i]!, reference, initial, { previousYaw });
    if (!alignment.accepted) { dropped.push({ position: i, alignment }); continue; }
    const pose = alignment.pose;
    reference.add(cells[i]!.map((cell) => applyPose(pose, cell.x, cell.z)));
    aligned.push({ position: i, pose, points: products[i]!.map((p) => movePoint(pose, p)), camera: cameraOf(i, pose), alignment });
    previousYaw = pose.yaw;
  }
  return { floor, aligned, dropped };
}
