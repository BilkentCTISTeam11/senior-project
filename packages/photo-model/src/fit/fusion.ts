/**
 * OC-12 §21.4/§21.9 (capture flow v3): the server's fusion of a guided capture whose product may have been turned in
 * place while the phone stayed (§21.3 "Ürünü çevireceğim"). Each view frame's product is brought into the placement of
 * one reference still by a floor pose (yaw + translation); a frame whose pose cannot be confirmed is left out. Pure
 * arithmetic, no I/O.
 *
 * Conventions: world metres, y up (ARKit). A floor pose `{ yaw, tx, tz }` maps a point of its frame into the reference
 * placement: x' = x·cos(yaw) + z·sin(yaw) + tx, z' = −x·sin(yaw) + z·cos(yaw) + tz, y' = y (R_y, right-handed about +y,
 * the sense of `box.yaw` and of a frame's `productYaw`).
 *
 * §21.9–21.10:
 * - The points: a connected pixel component above the shared floor. The box clips the component and sets the seed
 *   near its projected centre. Without a box the seed is the nearest valid pixel to the image centre.
 * - The ICP is in the floor plane on edges only, point to line: the floor lines of the vertical faces (points whose
 *   normal is within 66° of horizontal) and the silhouette rims of the horizontal ones (weighted down where the depth rows
 *   are sparse). A top's rim and the other frame's face line are the only thing two views of a box 90° apart share.
 * - The gate is free-space consistency, not outline overlap: each of the frame's points (2 cm voxels), moved by the pose,
 *   is looked up in the depth map of every frame already aligned (and theirs in its map). Seen there within the
 *   tolerance: consistent. That frame saw past it: a violation. Occluded or outside the view: not counted. A pose with at
 *   least `FUSION_MIN_CONSISTENT` consistent points and at most `FUSION_MAX_VIOLATION_SHARE` violations is accepted.
 * - An unverified phone or ARKit prior needs positive agreement, few violations and support in the box. It loses to
 *   any verified candidate, and a verified quarter- or half-turn challenger contradicts it.
 * - Candidates per frame, each refined by the ICP (its first `FUSION_TURN_ONLY_ITERATIONS` turn only, about the
 *   product's centre): the phone's pose (its `productYaw`/`productShift`, else the identity), the identity (ARKit), the
 *   previous aligned frame's pose, and the pose its AI face label implies. The phone's pose is kept while it passes,
 *   unless the ICP's has clearly fewer violations; else the passing candidate that overlaps most. The overlap score
 *   prefers overlap, not truth (a 180° frame of a box overlaps the first still best at the identity), so it only breaks
 *   ties.
 * - A verified half-turn rival within the relative violation margin leaves the front ambiguous. A trusted label can
 *   decide, or an equivalent half-turn can keep an unlabelled phone or ARKit prior for size.
 * - Epochs (segment and `turnEpoch`): a group's reference is its first usable tracked still, or its first usable still. The
 *   epochs are then joined to the first by the same ICP and gate over all their frames, from the identity and the face
 *   labels' pose. An epoch that does not join is left out.
 */
import { cameraPose, DEPTH_MAX, DEPTH_MIN, DEPTH_MIN_CONFIDENCE, floorHeight, FLOOR_CLEARANCE, backProject, type DepthFrame } from './depth.js';
import type { FitVec3 } from './primitives.js';

/** Pixel connectivity of one frame's product: the larger of this and `FUSION_JOIN_SHARE` of the depth. */
export const FUSION_JOIN_MIN = 0.04;
export const FUSION_JOIN_SHARE = 0.03;
/** The gate's points: one per voxel of this edge. */
export const FUSION_VOXEL = 0.02;
/** Edge samples: one per floor cell of this edge. */
export const FUSION_EDGE_CELL = 0.01;
export const FUSION_MAX_ITERATIONS = 30;
/** The first correspondence radius; it shrinks by `FUSION_RADIUS_DECAY` each iteration down to `FUSION_END_RADIUS`. */
export const FUSION_START_RADIUS = 0.16;
export const FUSION_RADIUS_DECAY = 0.85;
/** The ICP's first iterations solve the yaw only. */
export const FUSION_TURN_ONLY_ITERATIONS = 8;
export const FUSION_END_RADIUS = 0.03;
/** A frame with fewer gate points than this is not used. */
export const FUSION_MIN_POINTS = 40;
/** Depth agreement for the gate: the larger of this and `FUSION_TOLERANCE_SHARE` of the depth. */
export const FUSION_TOLERANCE = 0.03;
export const FUSION_TOLERANCE_SHARE = 0.015;
/** Keep the consistency band tight and give uncertain free-space readings a separate dead band. */
const FUSION_VIOLATION_TOLERANCE = 1.5;
export const FUSION_MIN_CONSISTENT = 40;
export const FUSION_MAX_VIOLATION_SHARE = 0.08;
export const FUSION_MAX_UNVERIFIED_VIOLATIONS = 5;
/** The share of a frame's points that must lie in the locked box's circle for an unverified phone pose. */
export const FUSION_BOX_SHARE = 0.9;
export const FUSION_BOX_MARGIN = 0.1;
/** A rival can only settle a half-turn when the gap clears this floor and the relative margin below. */
const FUSION_MIN_FLIP_MARGIN = 0.03;
/** The ICP's pose replaces a passing phone pose only with this many fewer violations (the larger of the two). */
export const FUSION_CLEARER_MIN = 3;
export const FUSION_CLEARER_SHARE = 0.005;
/** A rim sample whose next depth row is farther than this is not used (the far edge of a top seen at a grazing angle). */
export const FUSION_MAX_RIM_GAP = 0.015;
/** At most this many of the aligned frames' points are checked in a new frame's depth map. */
export const FUSION_REVERSE_POINTS = 3000;
/**
 * §22.10 fix 2: the fused floor (the mode of the lowest points) may differ from the locked box's `floorY` (the phone's
 * ARKit floor plane) by at most this; beyond it the box's floor is used. It equals `FLOOR_CLEARANCE`: a floor estimate
 * further off than the clearance moves floor points into the product (or the product's lowest band out of it).
 */
export const FUSION_FLOOR_TOLERANCE = FLOOR_CLEARANCE;
/**
 * §22.10 fix 1: extra seeds about a trusted face label's yaw (degrees). A label names one of four sides, so the true
 * turn lies within ±45° of it; the ICP's turn-only start converges over about ±15° (§21.9), so seeds every 15° cover it.
 */
export const FUSION_FACE_OFFSETS_DEG = [-30, -15, 15, 30] as const;
/** §22.10 fix 1: seeds about the yaw that turns a frame's own depth front onto the reference's (degrees). */
export const FUSION_DEPTH_OFFSETS_DEG = [0, -15, 15] as const;

export interface FloorPose { yaw: number; tx: number; tz: number }
export const IDENTITY_POSE: FloorPose = { yaw: 0, tx: 0, tz: 0 };

export type FusionCandidate = 'phone' | 'identity' | 'previous' | 'face' | 'depth' | 'flip';

export interface FloorAlignment {
  pose: FloorPose;
  candidate: FusionCandidate;
  /** Gate points seen within the tolerance by another frame, seen through by one, and all the points tested. */
  consistent: number;
  violations: number;
  tested: number;
  /** (consistent − 4 · violations) / tested. */
  score: number;
  /** Enough consistent points to check the pose (else it rests on the phone's pose). */
  verified: boolean;
  /** RMS of the edge residuals of the last ICP iteration (m), or null when nothing paired. */
  rms: number | null;
  iterations: number;
  accepted: boolean;
  /** The 180° flip scored within the margin (§21.9); the face label decided, or the frame was left out. */
  ambiguous?: boolean;
  /**
   * §21.10: the pose and its 180° turn both fit and no trusted label tells them apart; the phone's (or ARKit's) pose was
   * kept, since on a footprint symmetric under 180° both give the same size. The frame says nothing about the front.
   */
  frontUnknown?: boolean;
}

export interface FusionFrame {
  frame: DepthFrame;
  /** The frame's `productYaw` (radians, relative to the first still of its epoch), when the phone tracked it. */
  productYaw?: number;
  /** The frame's `productShift` [x, z] (metres, relative to the first still of its epoch). */
  productShift?: readonly [number, number];
  /** The frame's `turnEpoch` (absent: 0). */
  turnEpoch?: number;
  /** §21.2: the camera's angle around the product from its front (degrees, +90 the product's right) of a trusted label. */
  faceYawDeg?: number;
  /** §21.10: the frame's ARKit session (`segment`, absent 0); epochs are keyed by (segment, turnEpoch). */
  segment?: number;
  /** §21.10: the floor point [x, z] its `productYaw` turns about (the lock centre of its epoch); absent: the fusion's pivot. */
  turnPivot?: readonly [number, number];
  /** The phone attempted to track this still and could not report its yaw. */
  turnUnresolved?: true;
}

export interface FusedFrame {
  /** Position among the frames given. */
  position: number;
  epoch: number;
  pose: FloorPose;
  /** The product points of this frame, moved by its pose (world metres in the reference placement). */
  points: FitVec3[];
  /** The camera's position moved by the pose. */
  camera: FitVec3;
  /** Null for the reference still. */
  alignment: FloorAlignment | null;
}

export type FusionDropReason = 'points' | 'gate' | 'ambiguous' | 'epoch';

/** §21.10: one frame's line of the fusion's diagnostics (no points). */
export interface FusionFrameSummary {
  position: number;
  epoch: number;
  status: 'reference' | 'aligned' | 'dropped';
  reason?: FusionDropReason;
  candidate?: FusionCandidate;
  consistent?: number;
  violations?: number;
  tested?: number;
  verified?: boolean;
  ambiguous?: boolean;
  frontUnknown?: boolean;
  /** The product points the frame kept after the clip (§21.10). */
  points: number;
}

export interface Fusion {
  /** The floor the product's heights are measured from: the fused floor, or the box's `floorY` (§22.10 fix 2). */
  floor: number;
  /** §22.10 fix 2: the fused floor (the mode of the lowest points), and which of the two `floor` is. */
  floorFused: number;
  floorSource: 'fused' | 'box';
  /** Position of the reference still for the common placement, if one is usable. */
  reference: number | null;
  /** The aligned frames in their order. */
  aligned: FusedFrame[];
  /** The frames left out, with why and their best alignment (null: too few points, or an epoch that did not join). */
  dropped: { position: number; epoch: number; reason: FusionDropReason; alignment: FloorAlignment | null }[];
  /** §21.10: every frame given, in order, with its gate counts and candidate (for the route's diagnostics). */
  frames: FusionFrameSummary[];
  /**
   * §22.8 P2.2: set by the skeleton run (`skeleton.ts`) once the fused cloud is made: the front it used and its source
   * (`ai`, `camera` or `depth`), for the route's diagnostics. Absent from `fuseFrames`' own answer.
   */
  front?: { source: 'ai' | 'camera' | 'depth'; labelsDeg: number; depthDeg: number | null; disagreeDeg: number | null };
}

export interface FusionOptions {
  /**
   * The locked box: its x, z centre, its footprint's half-diagonal plus `FUSION_BOX_MARGIN` (`radius`), and its height
   * (m above the floor). §21.10: with it, each frame's product is only the pixels inside that circle (about the frame's
   * own centre: its `turnPivot`, else the box centre, plus its `productShift`) and below the height plus
   * `FUSION_BOX_MARGIN`, seeded nearest the projection of that centre; and unverified phone poses must stay in it.
   */
  box?: { x: number; z: number; radius: number; height?: number } | null;
  /** An epoch can be present on a manifest still that is not among the usable depth frames. */
  hasTurnEpoch?: boolean;
  /**
   * §22.10 fix 2: the locked box's floor (`box.floorY`, the phone's floor plane). When the fused floor is more than
   * `FUSION_FLOOR_TOLERANCE` from it, it is the floor the heights are measured from; points are kept above the higher of
   * the two plus `FLOOR_CLEARANCE`, and the clip (its top and seed height) is built from that higher floor too (B1).
   */
  floorY?: number | null;
  /**
   * §22.10 fix 1: a frame's own front from its depth (a unit floor direction, or null), e.g. a chair's backrest normal
   * signed towards its seat (`depthFront`). With it, each frame also starts from the yaw that turns its front onto the
   * reference's. The caller sets it for the templates whose front depth can tell.
   */
  frontOf?: (points: readonly FitVec3[], floor: number) => { x: number; z: number } | null;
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

/** `a` after `b`. */
export function composePose(a: FloorPose, b: FloorPose): FloorPose {
  const t = applyPose(a, b.tx, b.tz);
  return { yaw: wrap(a.yaw + b.yaw), tx: t.x, tz: t.z };
}

export function invertPose(pose: FloorPose): FloorPose {
  const c = Math.cos(pose.yaw), s = Math.sin(pose.yaw);
  // R(−yaw)·(−t)
  return { yaw: wrap(-pose.yaw), tx: -(pose.tx * c - pose.tz * s), tz: -(pose.tx * s + pose.tz * c) };
}

/** The turn by `yaw` about `pivot`. */
export function poseAbout(yaw: number, pivot: { x: number; z: number }): FloorPose {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return { yaw: wrap(yaw), tx: pivot.x - (pivot.x * c + pivot.z * s), tz: pivot.z - (-pivot.x * s + pivot.z * c) };
}

/** The R_y angle of a floor direction (R_y(θ) adds θ to it). */
const angleOf = (x: number, z: number) => Math.atan2(x, z);

// MARK: - One frame's product

interface Edge { x: number; z: number; nx: number; nz: number; w: number }

interface Prepared {
  frame: DepthFrame;
  /** Every product point (world). */
  points: FitVec3[];
  /** One product point per `FUSION_VOXEL` voxel (world), for the gate. */
  sample: FitVec3[];
  edges: Edge[];
  camera: FitVec3;
  /** World → camera, and the depth intrinsics. */
  view: { m: readonly number[]; fx: number; fy: number; cx: number; cy: number; w: number; h: number };
}

const viewOf = (frame: DepthFrame): Prepared['view'] => {
  const sx = frame.depthWidth / frame.imageWidth, sy = frame.depthHeight / frame.imageHeight;
  const [fx, fy, cx, cy] = frame.intrinsics;
  return { m: frame.transform, fx: fx * sx, fy: fy * sy, cx: cx * sx, cy: cy * sy, w: frame.depthWidth, h: frame.depthHeight };
};

/** A world point in a frame's depth map: the pixel and the point's depth, or null outside the view. */
function project(view: Prepared['view'], p: FitVec3): { u: number; v: number; z: number } | null {
  const { m } = view;
  const dx = p.x - m[12]!, dy = p.y - m[13]!, dz = p.z - m[14]!;
  const x = dx * m[0]! + dy * m[1]! + dz * m[2]!;
  const y = dx * m[4]! + dy * m[5]! + dz * m[6]!;
  const z = -(dx * m[8]! + dy * m[9]! + dz * m[10]!);
  if (z < DEPTH_MIN) return null;
  const u = Math.round((x / z) * view.fx + view.cx - 0.5), v = Math.round((-y / z) * view.fy + view.cy - 0.5);
  if (u < 1 || v < 1 || u >= view.w - 1 || v >= view.h - 1) return null;
  return { u, v, z };
}

const validDepth = (frame: DepthFrame, i: number) => {
  const d = frame.depth[i]!;
  return d >= DEPTH_MIN && d <= DEPTH_MAX && (!frame.confidence || frame.confidence[i]! >= DEPTH_MIN_CONFIDENCE);
};

/** §21.10: the volume a frame's product is clipped to (the locked box's circle about the frame's centre, and a top). */
interface Clip { x: number; z: number; radius: number; top: number; seedY: number }

/**
 * The frame's product: the pixels above the floor connected to the seed, with their normals, the gate's voxel sample
 * and the floor-plane edges. Without a clip the seed is the valid pixel nearest the image centre (§21.9). With one
 * (§21.10) only the pixels inside it count, and the seed is the one nearest the projection of its centre: a wall behind
 * the product, or the camera aimed above or beside it, no longer becomes the product.
 */
function prepare(frame: DepthFrame, floor: number, clip: Clip | null): Prepared {
  const view = viewOf(frame);
  const { w, h, m } = view;
  const camera = cameraPose(frame.transform).position;
  const at: (FitVec3 | null)[] = new Array<FitVec3 | null>(w * h).fill(null);
  // The pixel the seed is chosen nearest: the clip centre's projection (when it is in front of the camera), else the
  // image centre.
  let su = view.cx, sv = view.cy;
  if (clip) {
    const dx = clip.x - m[12]!, dy = clip.seedY - m[13]!, dz = clip.z - m[14]!;
    const x = dx * m[0]! + dy * m[1]! + dz * m[2]!, y = dx * m[4]! + dy * m[5]! + dz * m[6]!, z = -(dx * m[8]! + dy * m[9]! + dz * m[10]!);
    if (z > DEPTH_MIN) { su = (x / z) * view.fx + view.cx; sv = (-y / z) * view.fy + view.cy; }
  }
  let seed = -1, best = Infinity;
  for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) {
    const i = v * w + u;
    if (!validDepth(frame, i)) continue;
    const d = frame.depth[i]!;
    const x = ((u + 0.5 - view.cx) / view.fx) * d, y = -((v + 0.5 - view.cy) / view.fy) * d, z = -d;
    const p = { x: m[0]! * x + m[4]! * y + m[8]! * z + m[12]!, y: m[1]! * x + m[5]! * y + m[9]! * z + m[13]!, z: m[2]! * x + m[6]! * y + m[10]! * z + m[14]! };
    if (p.y <= floor + FLOOR_CLEARANCE) continue;
    if (clip && (p.y > clip.top || Math.hypot(p.x - clip.x, p.z - clip.z) > clip.radius)) continue;
    at[i] = p;
    const r = (u + 0.5 - su) ** 2 + (v + 0.5 - sv) ** 2;
    if (r < best) { best = r; seed = i; }
  }
  const inside = new Uint8Array(w * h);
  const points: FitVec3[] = [];
  const order: number[] = [];
  if (seed >= 0) {
    const stack = [seed];
    inside[seed] = 1;
    while (stack.length) {
      const i = stack.pop()!, p = at[i]!;
      points.push(p); order.push(i);
      const u = i % w, v = (i - u) / w;
      const reach = Math.max(FUSION_JOIN_MIN, FUSION_JOIN_SHARE * frame.depth[i]!);
      for (const [du, dv] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const a = u + du, b = v + dv;
        if (a < 0 || b < 0 || a >= w || b >= h) continue;
        const j = b * w + a, q = at[j];
        if (!q || inside[j] || Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z) > reach) continue;
        if (clip) {
          const step = frame.depth[j]! - frame.depth[i]!;
          if (Math.abs(step) > 0.02) {
            // A grazing surface can span several centimetres per row. A jump to a nearby wall lacks that slope.
            const continues = (x: number, y: number, expected: number) => x >= 0 && x < w && y >= 0 && y < h
              && at[y * w + x] && Math.abs(frame.depth[y * w + x]! - expected) <= Math.abs(step) * 0.5;
            if (!continues(u - du, v - dv, frame.depth[i]! - step)
              && !continues(a + du, b + dv, frame.depth[j]! + step)) continue;
          }
        }
        inside[j] = 1;
        stack.push(j);
      }
    }
  }
  const pointAt = (u: number, v: number) => (u >= 0 && v >= 0 && u < w && v < h && inside[v * w + u] ? at[v * w + u]! : null);
  // Normals from the pixel neighbours (±2, else ±1, else one-sided).
  const diff = (u: number, v: number, du: number, dv: number): FitVec3 | null => {
    for (const k of [2, 1]) {
      const a = pointAt(u + du * k, v + dv * k), b = pointAt(u - du * k, v - dv * k);
      if (a && b) return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
    }
    const c = pointAt(u, v)!, a = pointAt(u + du, v + dv), b = pointAt(u - du, v - dv);
    if (a) return { x: a.x - c.x, y: a.y - c.y, z: a.z - c.z };
    if (b) return { x: c.x - b.x, y: c.y - b.y, z: c.z - b.z };
    return null;
  };
  const cells = new Map<string, { x: number; z: number; nx: number; nz: number; w: number; n: number }>();
  const addEdge = (p: FitVec3, nx: number, nz: number, weight: number) => {
    const l = Math.hypot(nx, nz);
    if (l < 1e-9 || weight <= 0) return;
    nx /= l; nz /= l;
    // One sample per cell and outward direction (eighths): the two faces of a thin part stay apart.
    const key = `${Math.floor(p.x / FUSION_EDGE_CELL)},${Math.floor(p.z / FUSION_EDGE_CELL)},${(Math.round(Math.atan2(nx, nz) / (Math.PI / 4)) + 8) % 8}`;
    const cell = cells.get(key);
    if (!cell) { cells.set(key, { x: p.x, z: p.z, nx, nz, w: weight, n: 1 }); return; }
    cell.x += p.x; cell.z += p.z; cell.nx += nx; cell.nz += nz; cell.n += 1;
    cell.w = Math.max(cell.w, weight);
  };
  for (const i of order) {
    const u = i % w, v = (i - u) / w, p = at[i]!;
    const a = diff(u, v, 1, 0), b = diff(u, v, 0, 1);
    if (!a || !b) continue;
    let nx = a.y * b.z - a.z * b.y, ny = a.z * b.x - a.x * b.z, nz = a.x * b.y - a.y * b.x;
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-12) continue;
    nx /= l; ny /= l; nz /= l;
    // A face seen faces the camera: its normal, turned towards the camera, points out of the product.
    if (Math.abs(ny) < 0.4) {
      const toward = (camera.x - p.x) * nx + (camera.y - p.y) * ny + (camera.z - p.z) * nz < 0 ? -1 : 1;
      addEdge(p, toward * nx, toward * nz, 1);
      continue;
    }
    if (Math.abs(ny) < 0.85) continue;
    // A rim of a horizontal surface: a 4-neighbour outside the product that is not nearer the camera (not an occluder).
    for (const [du, dv] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const a2 = u + du, b2 = v + dv;
      if (a2 < 0 || b2 < 0 || a2 >= w || b2 >= h || inside[b2 * w + a2]) continue;
      const j = b2 * w + a2;
      if (validDepth(frame, j) && frame.depth[j]! < frame.depth[i]! - FUSION_TOLERANCE) continue;
      const inner = pointAt(u - du, v - dv);
      if (!inner) continue;
      const gap = Math.hypot(p.x - inner.x, p.y - inner.y, p.z - inner.z);
      if (gap <= FUSION_MAX_RIM_GAP) addEdge(p, p.x - inner.x, p.z - inner.z, 1);
    }
  }
  const edges = [...cells.values()].map((c) => {
    const l = Math.hypot(c.nx, c.nz) || 1;
    return { x: c.x / c.n, z: c.z / c.n, nx: c.nx / l, nz: c.nz / l, w: c.w };
  });
  const voxels = new Map<string, FitVec3>();
  for (const p of points) {
    const key = `${Math.floor(p.x / FUSION_VOXEL)},${Math.floor(p.y / FUSION_VOXEL)},${Math.floor(p.z / FUSION_VOXEL)}`;
    if (!voxels.has(key)) voxels.set(key, p);
  }
  return { frame, points, sample: [...voxels.values()], edges, camera, view };
}

// MARK: - The edge ICP (floor plane, point to line)

class EdgeIndex {
  private readonly grid = new Map<string, Edge[]>();
  readonly edges: Edge[] = [];
  constructor(private readonly cell = FUSION_START_RADIUS / 2) {}
  add(edges: readonly Edge[]): void {
    for (const e of edges) {
      const key = `${Math.floor(e.x / this.cell)},${Math.floor(e.z / this.cell)}`;
      const list = this.grid.get(key);
      if (list) list.push(e); else this.grid.set(key, [e]);
      this.edges.push(e);
    }
  }
  /** The nearest edge within `radius` whose outward direction is within 37° of (nx, nz). */
  nearest(x: number, z: number, nx: number, nz: number, radius: number): Edge | null {
    const reach = Math.ceil(radius / this.cell);
    const i0 = Math.floor(x / this.cell), j0 = Math.floor(z / this.cell);
    let best: Edge | null = null, bestD2 = radius * radius;
    for (let i = i0 - reach; i <= i0 + reach; i++) for (let j = j0 - reach; j <= j0 + reach; j++) {
      const list = this.grid.get(`${i},${j}`);
      if (!list) continue;
      for (const e of list) {
        if (e.nx * nx + e.nz * nz < 0.8) continue;
        const d2 = (e.x - x) ** 2 + (e.z - z) ** 2;
        if (d2 <= bestD2) { bestD2 = d2; best = e; }
      }
    }
    return best;
  }
}

const moveEdge = (pose: FloorPose, e: Edge): Edge => {
  const p = applyPose(pose, e.x, e.z), c = Math.cos(pose.yaw), s = Math.sin(pose.yaw);
  return { x: p.x, z: p.z, nx: e.nx * c + e.nz * s, nz: -e.nx * s + e.nz * c, w: e.w };
};

/** The point-to-line ICP of `edges` onto `reference` from `initial` (yaw and floor translation). */
function alignEdges(edges: readonly Edge[], reference: EdgeIndex, initial: FloorPose, pivot: { x: number; z: number }): { pose: FloorPose; rms: number | null; iterations: number } {
  let pose = initial;
  let rms: number | null = null;
  let iterations = 0;
  for (let it = 0; it < FUSION_MAX_ITERATIONS; it++) {
    const radius = Math.max(FUSION_END_RADIUS, FUSION_START_RADIUS * FUSION_RADIUS_DECAY ** it);
    const pairs: { p: Edge; q: Edge; w: number }[] = [];
    // Turned about the product's centre: a direction nothing constrains then keeps the guess's translation.
    const gx = pivot.x, gz = pivot.z;
    let gw = 0;
    for (const e of edges) {
      const p = moveEdge(pose, e);
      const q = reference.nearest(p.x, p.z, p.nx, p.nz, radius);
      if (!q) continue;
      const w = p.w * q.w;
      pairs.push({ p, q, w });
      gw += w;
    }
    iterations = it + 1;
    if (pairs.length < 6 || gw <= 0) break;
    // Normal equations of Σ w (r + a·dθ + nx·dtx + nz·dtz)², r = n·(p − q), a = nx·(pz − gz) − nz·(px − gx).
    const A = [0, 0, 0, 0, 0, 0, 0, 0, 0], b = [0, 0, 0];
    let sum = 0;
    for (const { p, q, w } of pairs) {
      const r = q.nx * (p.x - q.x) + q.nz * (p.z - q.z);
      sum += w * r * r;
      const row = [q.nx * (p.z - gz) - q.nz * (p.x - gx), q.nx, q.nz];
      for (let i = 0; i < 3; i++) {
        b[i]! -= w * row[i]! * r;
        for (let j = 0; j < 3; j++) A[i * 3 + j]! += w * row[i]! * row[j]!;
      }
    }
    rms = Math.sqrt(sum / gw);
    // Damping keeps a direction nothing constrains (one face seen) where it was.
    const damp = 1e-2 * gw;
    A[0]! += damp * 0.1; A[4]! += damp; A[8]! += damp;
    // The first iterations turn only (about the product's centre): a phone pose is off mostly in yaw, and a wrong pair
    // while it is far off would otherwise slide it along a face nothing else holds.
    const step: [number, number, number] | null = it < FUSION_TURN_ONLY_ITERATIONS ? (A[0]! > 0 ? [b[0]! / A[0]!, 0, 0] : null) : solve3(A, b);
    if (!step) break;
    const [dyaw, dtx, dtz] = step;
    const increment = composePose({ yaw: 0, tx: dtx + gx, tz: dtz + gz }, composePose({ yaw: dyaw, tx: 0, tz: 0 }, { yaw: 0, tx: -gx, tz: -gz }));
    pose = composePose(increment, pose);
    if (radius === FUSION_END_RADIUS && Math.abs(dyaw) < 1e-6 && Math.hypot(dtx, dtz) < 1e-6) break;
  }
  return { pose: { ...pose, yaw: wrap(pose.yaw) }, rms, iterations };
}

function solve3(A: readonly number[], b: readonly number[]): [number, number, number] | null {
  const [a, b1, c, d, e, f, g, h, i] = A as [number, number, number, number, number, number, number, number, number];
  const det = a * (e * i - f * h) - b1 * (d * i - f * g) + c * (d * h - e * g);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-18) return null;
  const x = (b[0]! * (e * i - f * h) - b1 * (b[1]! * i - f * b[2]!) + c * (b[1]! * h - e * b[2]!)) / det;
  const y = (a * (b[1]! * i - f * b[2]!) - b[0]! * (d * i - f * g) + c * (d * b[2]! - b[1]! * g)) / det;
  const z = (a * (e * b[2]! - b[1]! * h) - b1 * (d * b[2]! - b[1]! * g) + b[0]! * (d * h - e * g)) / det;
  return [x, y, z];
}

// MARK: - The free-space gate

interface Placed { prepared: Prepared; pose: FloorPose }

/** 1 consistent, −2 clear violation, −1 near the violation threshold, 0 no evidence. */
function seenAs(target: Prepared, p: FitVec3): number {
  const hit = project(target.view, p);
  if (!hit) return 0;
  const tolerance = Math.max(FUSION_TOLERANCE, FUSION_TOLERANCE_SHARE * hit.z);
  let beyond = 0, wellBeyond = 0, valid = 0;
  for (let dv = -1; dv <= 1; dv++) for (let du = -1; du <= 1; du++) {
    const i = (hit.v + dv) * target.view.w + hit.u + du;
    if (!validDepth(target.frame, i)) continue;
    valid += 1;
    const d = target.frame.depth[i]!;
    if (Math.abs(d - hit.z) <= tolerance) return 1;
    if (d > hit.z + tolerance) beyond += 1;
    if (d > hit.z + FUSION_VIOLATION_TOLERANCE * tolerance) wellBeyond += 1;
  }
  return valid >= 5 && beyond === valid ? (wellBeyond === valid ? -2 : -1) : 0;
}

/** Each point (in the reference placement) against the placed frames: consistent if one saw it, else seen through by one. */
function checkPoints(points: readonly FitVec3[], targets: readonly Placed[]) {
  let consistent = 0, violations = 0, nearViolations = 0;
  const back = targets.map((t) => invertPose(t.pose));
  for (const p of points) {
    let result = 0;
    for (let k = 0; k < targets.length; k++) {
      const s = seenAs(targets[k]!.prepared, movePoint(back[k]!, p));
      if (s === 1) { result = 1; break; }
      result = Math.min(result, s);
    }
    if (result === 1) consistent += 1;
    if (result === -2) violations += 1;
    if (result < 0) nearViolations += 1;
  }
  return { consistent, violations, nearViolations };
}

interface Group {
  /** The frames placed in this group's placement. */
  placed: Placed[];
  edges: EdgeIndex;
}

/**
 * The gate of `members` (their own poses composed with `pose`) against the group: their points in its frames, and (a
 * stride of) the group's points in theirs.
 */
function gate(members: readonly Placed[], pose: FloorPose, group: Group) {
  const moved = members.map((m) => ({ prepared: m.prepared, pose: composePose(pose, m.pose) }));
  const forward = moved.flatMap((m) => m.prepared.sample.map((p) => movePoint(m.pose, p)));
  const own = group.placed.flatMap((g) => g.prepared.sample.map((p) => movePoint(g.pose, p)));
  const stride = Math.max(1, Math.ceil(own.length / FUSION_REVERSE_POINTS));
  const reverse = own.filter((_, i) => i % stride === 0);
  const a = checkPoints(forward, group.placed), b = checkPoints(reverse, moved);
  const consistent = a.consistent + b.consistent, violations = a.violations + b.violations, tested = forward.length + reverse.length;
  return { consistent, violations, tested, score: tested > 0 ? (consistent - 4 * violations) / tested : -Infinity,
    verified: consistent >= FUSION_MIN_CONSISTENT, nearViolations: a.nearViolations + b.nearViolations };
}

const passesVerified = (g: { consistent: number; violations: number; verified: boolean }) =>
  g.verified && g.violations <= FUSION_MAX_VIOLATION_SHARE * (g.consistent + g.violations);

function insideBox(members: readonly Placed[], pose: FloorPose, box: FusionOptions['box']): boolean {
  if (!box) return false;
  let inside = 0, total = 0;
  for (const m of members) {
    const p = composePose(pose, m.pose);
    for (const s of m.prepared.sample) {
      const q = applyPose(p, s.x, s.z);
      total += 1;
      if (Math.hypot(q.x - box.x, q.z - box.z) <= box.radius) inside += 1;
    }
  }
  return total > 0 && inside >= FUSION_BOX_SHARE * total;
}

interface Start { pose: FloorPose; candidate: FusionCandidate; prior?: boolean }

/**
 * The best accepted pose of `members` (already placed among themselves) onto `group` from these starts, with the 180°
 * check. `faceYaw` is the pose the labels imply (null: none); `pivot` the point a flip turns about.
 */
/**
 * `memo` keeps each start's run: a second call with more starts (§22.10 fix 1) runs only the new ones and decides over all
 * of them, as one call would. Valid only while `members` and `group` are unchanged.
 */
function bestPose(members: readonly Placed[], group: Group, starts: readonly Start[], faceYaw: number | null, pivot: { x: number; z: number }, box: FusionOptions['box'], memo?: Map<Start, FloorAlignment>): FloorAlignment | null {
  const edges = members.flatMap((m) => m.prepared.edges.map((e) => moveEdge(m.pose, e)));
  const tried: FloorAlignment[] = [];
  const priors = new Set<FloorAlignment>();
  const run = (start: Start): FloorAlignment => {
    const icp = alignEdges(edges, group.edges, start.pose, pivot);
    const refined = gate(members, icp.pose, group);
    const out = (pose: FloorPose, { nearViolations: _near, ...g }: ReturnType<typeof gate>, accepted: boolean): FloorAlignment =>
      ({ pose, candidate: start.candidate, ...g, rms: icp.rms, iterations: icp.iterations, accepted });
    if (!start.prior) return out(icp.pose, refined, passesVerified(refined));
    // The phone's pose stays unless the ICP's is clearly cleaner: the edges of a partial view are coarser than its tracker.
    const raw = gate(members, start.pose, group);
    // Use the tighter band only to choose between two passing poses. It distinguishes small yaw errors in a close view.
    const clear = Math.max(FUSION_CLEARER_MIN, FUSION_CLEARER_SHARE * raw.tested);
    if (passesVerified(raw) && !(passesVerified(refined) && refined.nearViolations < raw.nearViolations - clear)) return out(start.pose, raw, true);
    if (passesVerified(refined)) return out(icp.pose, refined, true);
    // Nothing can check it: the phone's own pose if it is not contradicted and stays in the box.
    if (!raw.verified && raw.consistent > 0 && raw.violations <= FUSION_MAX_UNVERIFIED_VIOLATIONS
      && insideBox(members, start.pose, box)) return out(start.pose, raw, true);
    return out(icp.pose, refined, false);
  };
  const seen: FloorPose[] = [];
  for (const start of starts) {
    if (seen.some((pose) => samePose(pose, start.pose))) continue;
    seen.push(start.pose);
    const result = memo?.get(start) ?? run(start);
    memo?.set(start, result);
    tried.push(result);
    if (start.prior) priors.add(result);
  }
  const accepted = tried.filter((t) => t.accepted);
  if (accepted.length === 0) return tried.sort((a, b) => b.score - a.score)[0] ?? null;
  // The phone's own pose (refined) when it passes; else the verified one that overlaps most. The score prefers overlap,
  // not truth (a 180° frame of a box overlaps the first still best at the identity), so it only breaks ties.
  // §21.10 finding 2: an unverified prior never beats a verified candidate (the tracker can be off by a quarter turn).
  const anyVerified = accepted.some((t) => t.verified);
  const prior = accepted.find((t) => priors.has(t) && (t.verified || !anyVerified));
  let best = prior ?? accepted.sort((a, b) => Number(b.verified) - Number(a.verified) || b.score - a.score)[0]!;
  const near = (a: FloorAlignment) => (faceYaw === null ? 0 : Math.abs(wrap(a.pose.yaw - faceYaw)));
  const halfTurn = (a: FloorAlignment) => {
    const relative = composePose(a.pose, invertPose(best.pose));
    const centre = applyPose(relative, pivot.x, pivot.z);
    return Math.abs(Math.abs(relative.yaw) - Math.PI) <= toRad(10)
      && Math.hypot(centre.x - pivot.x, centre.z - pivot.z) <= 0.03;
  };
  if (!best.verified) {
    // The unchecked prior turned a quarter or a half about the pivot: one of those passing the gate contradicts it.
    const contradicted = [Math.PI / 2, -Math.PI / 2, Math.PI].some((yaw) => {
      const pose = composePose(poseAbout(yaw, pivot), best.pose);
      return passesVerified(gate(members, pose, group)) || run({ pose, candidate: 'flip' }).accepted;
    });
    return contradicted ? { ...best, accepted: false, ambiguous: true } : best;
  }
  // §21.9: the 180° flip about the pivot, and any other passing candidate more than 90° away. A flip that passes about as
  // cleanly makes the frame ambiguous: the face label decides; without one a half turn of the phone's (or ARKit's) pose
  // keeps that pose with the front unknown (§21.10), anything else is left out.
  const flip = composePose(poseAbout(Math.PI, pivot), best.pose);
  const { nearViolations: _near, ...flipGate } = gate(members, flip, group);
  const flips = [{ pose: flip, candidate: 'flip' as const, ...flipGate, rms: null, iterations: 0, accepted: passesVerified(flipGate) },
    run({ pose: flip, candidate: 'flip' }), ...accepted];
  const plausible = flips.filter((t) => t.accepted && t.verified && share(t) <= share(best) + Math.max(FUSION_MIN_FLIP_MARGIN, share(best) * 0.5));
  const rivals = plausible.filter((t) => Math.abs(wrap(t.pose.yaw - best.pose.yaw)) > Math.PI / 2);
  if (rivals.length > 0) {
    if (faceYaw === null) {
      const keptPrior = starts.some((start) => start.prior && samePose(start.pose, best.pose));
      if (keptPrior && rivals.every(halfTurn)) return { ...best, ambiguous: true, frontUnknown: true };
      return { ...best, accepted: false, ambiguous: true };
    }
    const byLabel = plausible.sort((a, b) => near(a) - near(b) || share(a) - share(b))[0]!;
    if (near(byLabel) + toRad(2) < near(best)) best = byLabel;
    return { ...best, ambiguous: true };
  }
  return best;
}

const share = (a: Pick<FloorAlignment, 'consistent' | 'violations'>) => a.violations / Math.max(1, a.consistent + a.violations);

const samePose = (a: FloorPose, b: FloorPose) => Math.abs(wrap(a.yaw - b.yaw)) < 1e-6 && Math.hypot(a.tx - b.tx, a.tz - b.tz) < 1e-6;

// MARK: - Labels

const toRad = (deg: number) => (deg * Math.PI) / 180;

/** The product's front direction (R_y angle) a labelled frame implies under its pose: its camera's direction turned back by the label. */
function frontOf(prepared: Prepared, pose: FloorPose, faceYawDeg: number, centre: { x: number; z: number }): number {
  const cam = applyPose(pose, prepared.camera.x, prepared.camera.z);
  return wrap(angleOf(cam.x - centre.x, cam.z - centre.z) - toRad(faceYawDeg));
}

/** The mean front direction of the labelled placed frames, or null. */
function meanFront(items: readonly { prepared: Prepared; pose: FloorPose; faceYawDeg?: number }[], centre: { x: number; z: number }): number | null {
  let x = 0, z = 0;
  for (const it of items) {
    if (it.faceYawDeg === undefined) continue;
    const a = frontOf(it.prepared, it.pose, it.faceYawDeg, centre);
    x += Math.sin(a); z += Math.cos(a);
  }
  return Math.hypot(x, z) > 1e-6 ? Math.atan2(x, z) : null;
}

// MARK: - The fusion

/**
 * §21.10 finding 5: the turn group of each frame, keyed by (segment, turnEpoch). When no frame has a `turnEpoch`, every
 * frame is epoch 0 of its segment (the d5b6d433 phones); when some do, a frame without one is a group of its own.
 */
export function turnGroupKeys(frames: readonly { segment?: number; turnEpoch?: number }[], hasTurnEpoch = frames.some((f) => f.turnEpoch !== undefined)): string[] {
  return frames.map((f, i) => (hasTurnEpoch && f.turnEpoch === undefined ? `solo:${i}` : `${f.segment ?? 0}:${f.turnEpoch ?? 0}`));
}

/** §21.10 finding 5: a group's reference: its first frame (of `usable`) with a `productYaw` when any has one, else its first. */
function turnReference(positions: readonly number[], frames: readonly { productYaw?: number }[]): number | undefined {
  return positions.find((i) => frames[i]!.productYaw !== undefined) ?? positions[0];
}

/**
 * The frames' product points aligned into the placement of the first usable still (§21.4/§21.9). `pivot` is the locked
 * box centre (x, z), the point a `productYaw` turns about; without it, the reference still's points' centre. Throws when
 * there are no frames.
 */
export function fuseFrames(frames: readonly FusionFrame[], pivot: { x: number; z: number } | null, options: FusionOptions = {}): Fusion {
  return fuse(frames, pivot, options, false)!;
}

/** Fuse only if a used still reports unresolved tracking after its group's usable reference. */
export function fuseUnresolvedFrames(frames: readonly FusionFrame[], pivot: { x: number; z: number } | null, options: FusionOptions): Fusion | null {
  return fuse(frames, pivot, options, true);
}

function fuse(frames: readonly FusionFrame[], pivot: { x: number; z: number } | null, options: FusionOptions, requireUnresolved: boolean): Fusion | null {
  if (frames.length === 0) throw new Error('No frames');
  const world = frames.map((f) => backProject(f.frame));
  const points = world.flat();
  const floorFused = points.length > 0 ? floorHeight(points) : 0;
  // §22.10 fix 2: the box's floor plane when the fused floor is further from it than the clearance.
  const floorY = options.floorY ?? null;
  const floorSource: Fusion['floorSource'] = floorY !== null && Number.isFinite(floorY) && Math.abs(floorFused - floorY) > FUSION_FLOOR_TOLERANCE ? 'box' : 'fused';
  const floor = floorSource === 'box' ? floorY! : floorFused;
  const box = options.box ?? null;
  // Points within the clearance of either floor estimate are taken as floor: the clip is the higher one's (a raised fused
  // floor is the floor's own depth returns; a raised box floor is the phone's plane above them).
  const clipFloor = Math.max(floor, floorFused);
  // §21.10 finding 1: each frame's product is clipped to the locked box's circle about the frame's own centre.
  // §22.10 B1: the clip's top and seed height are from the clip floor, not from `floor`: a box floor below the fused one
  // moved the seed pixel, so the flood fill started on another part of a chair (the component changed). `floor` is only
  // for heights (the front, the product frame).
  const clipOf = (f: FusionFrame): Clip | null => {
    if (!box) return null;
    const x = (f.turnPivot?.[0] ?? box.x) + (f.productShift?.[0] ?? 0), z = (f.turnPivot?.[1] ?? box.z) + (f.productShift?.[1] ?? 0);
    const height = box.height ?? null;
    return { x, z, radius: box.radius, top: height === null ? Infinity : clipFloor + height + FUSION_BOX_MARGIN, seedY: clipFloor + (height === null ? 0.45 : height / 2) };
  };
  const prepared = frames.map((f) => prepare(f.frame, clipFloor, clipOf(f)));
  // §22.10 fix 1: each frame's own depth front (null: none, or no `frontOf`).
  const ownFront = prepared.map((p) => (options.frontOf && p.points.length > 0 ? options.frontOf(p.points, floor) : null));
  const epochOf = (i: number) => frames[i]!.turnEpoch ?? 0;
  const keys = turnGroupKeys(frames, options.hasTurnEpoch);
  const dropped: Fusion['dropped'] = [];
  const groups = [...new Set(keys)].map((key) => {
    const positions = keys.flatMap((frameKey, i) => frameKey === key ? [i] : []);
    const usable = positions.filter((i) => prepared[i]!.sample.length >= FUSION_MIN_POINTS);
    return { positions, usable, ref: turnReference(usable, frames) };
  });
  if (requireUnresolved && !groups.some(({ positions, ref }) => ref !== undefined
    && positions.some((i) => i > ref && frames[i]!.turnUnresolved))) return null;

  interface EpochResult { items: { position: number; pose: FloorPose; alignment: FloorAlignment | null }[]; group: Group; centre: { x: number; z: number } }
  const centreOf = (p: Prepared) => {
    let x = 0, z = 0;
    for (const s of p.sample) { x += s.x; z += s.z; }
    return { x: x / (p.sample.length || 1), z: z / (p.sample.length || 1) };
  };

  const results: EpochResult[] = [];
  for (const { positions, usable, ref } of groups) {
    for (const i of positions) if (!usable.includes(i)) dropped.push({ position: i, epoch: epochOf(i), reason: 'points', alignment: null });
    if (ref === undefined) continue;
    const rest = usable.filter((i) => i !== ref);
    const refClip = clipOf(frames[ref]!);
    const refPivot = frames[ref]!.turnPivot;
    const centre = refClip ?? (refPivot ? { x: refPivot[0], z: refPivot[1] } : pivot ?? centreOf(prepared[ref]!));
    const epochBox = box && { ...box, x: centre.x, z: centre.z };
    // The phone's map of the reference still's product into frame i: R(yaw)·(p − c) + c + shift, relative to the
    // reference; c is each frame's `turnPivot` when it has one (§21.10: a re-lock moves the centre).
    const phoneOf = (i: number): FloorPose | null => {
      const f = frames[i]!, r = frames[ref]!;
      if (f.productYaw === undefined && f.productShift === undefined) return null;
      const of = (g: FusionFrame) => composePose({ yaw: 0, tx: g.productShift?.[0] ?? 0, tz: g.productShift?.[1] ?? 0 },
        poseAbout(g.productYaw ?? 0, g.turnPivot ? { x: g.turnPivot[0], z: g.turnPivot[1] } : pivot ?? centre));
      return composePose(of(r), invertPose(of(f)));
    };
    const group: Group = { placed: [{ prepared: prepared[ref]!, pose: IDENTITY_POSE }], edges: new EdgeIndex() };
    group.edges.add(prepared[ref]!.edges);
    const items: EpochResult['items'] = [{ position: ref, pose: IDENTITY_POSE, alignment: null }];
    const labelled = () => items.filter((it) => !it.alignment?.frontUnknown)
      .map((it) => ({ prepared: prepared[it.position]!, pose: it.pose, faceYawDeg: frames[it.position]!.faceYawDeg }));
    for (const i of rest) {
      const phone = phoneOf(i);
      const previous = items[items.length - 1]!.pose;
      const front = meanFront(labelled(), centre);
      const face = frames[i]!.faceYawDeg;
      let faceYaw: number | null = null;
      const starts: Start[] = [];
      if (phone) starts.push({ pose: phone, candidate: 'phone', prior: true });
      starts.push({ pose: IDENTITY_POSE, candidate: 'identity', prior: !phone });
      starts.push({ pose: previous, candidate: 'previous' });
      if (front !== null && face !== undefined) {
        // The yaw that puts this camera at the label's angle from the front.
        const own = angleOf(prepared[i]!.camera.x - centre.x, prepared[i]!.camera.z - centre.z);
        faceYaw = wrap(front + toRad(face) - own);
        starts.push({ pose: poseAbout(faceYaw, centre), candidate: 'face' });
      }
      // §22.10 fix 1: more starts, tried only when none of the above is accepted (a frame that aligned before keeps its
      // pose): about the label's yaw (a label names a side, ±45°), and the turn that puts this frame's own depth front on
      // the reference's (R_y adds its angle). The gate decides as for any candidate.
      const more: Start[] = [];
      if (faceYaw !== null) for (const off of FUSION_FACE_OFFSETS_DEG) more.push({ pose: poseAbout(faceYaw + toRad(off), centre), candidate: 'face' });
      const refDepth = ownFront[ref], ownDepth = ownFront[i];
      if (refDepth && ownDepth) {
        const depthYaw = wrap(angleOf(refDepth.x, refDepth.z) - angleOf(ownDepth.x, ownDepth.z));
        for (const off of FUSION_DEPTH_OFFSETS_DEG) more.push({ pose: poseAbout(depthYaw + toRad(off), centre), candidate: 'depth' });
      }
      const member: Placed[] = [{ prepared: prepared[i]!, pose: IDENTITY_POSE }];
      const memo = new Map<Start, FloorAlignment>();
      let alignment = bestPose(member, group, starts, faceYaw, centre, epochBox, memo);
      if ((!alignment || !alignment.accepted) && more.length > 0) alignment = bestPose(member, group, [...starts, ...more], faceYaw, centre, epochBox, memo);
      if (!alignment || !alignment.accepted) {
        dropped.push({ position: i, epoch: epochOf(i), reason: alignment?.ambiguous ? 'ambiguous' : 'gate', alignment });
        continue;
      }
      group.placed.push({ prepared: prepared[i]!, pose: alignment.pose });
      group.edges.add(prepared[i]!.edges.map((e) => moveEdge(alignment.pose, e)));
      items.push({ position: i, pose: alignment.pose, alignment });
    }
    results.push({ items, group, centre });
  }

  // §21.9: the epochs joined to the first one that has frames.
  const aligned: FusedFrame[] = [];
  const place = (position: number, pose: FloorPose, alignment: FloorAlignment | null) => {
    const p = prepared[position]!;
    aligned.push({ position, epoch: epochOf(position), pose, points: p.points.map((q) => movePoint(pose, q)), camera: movePoint(pose, p.camera), alignment });
  };
  const base = results[0];
  if (base) {
    for (const it of base.items) place(it.position, it.pose, it.alignment);
    const joined: Group = { placed: [...base.group.placed], edges: new EdgeIndex() };
    joined.edges.add(base.group.edges.edges);
    const joinedLabels = () => aligned.filter((a) => !a.alignment?.frontUnknown)
      .map((a) => ({ prepared: prepared[a.position]!, pose: a.pose, faceYawDeg: frames[a.position]!.faceYawDeg }));
    for (const result of results.slice(1)) {
      const members = result.group.placed;
      const baseFront = meanFront(joinedLabels(), base.centre);
      const ownFront = meanFront(result.items.filter((it) => !it.alignment?.frontUnknown)
        .map((it) => ({ prepared: prepared[it.position]!, pose: it.pose, faceYawDeg: frames[it.position]!.faceYawDeg })), result.centre);
      const starts: Start[] = [{ pose: IDENTITY_POSE, candidate: 'identity', prior: baseFront === null || ownFront === null }];
      let faceYaw: number | null = null;
      if (baseFront !== null && ownFront !== null) {
        faceYaw = wrap(baseFront - ownFront);
        for (const off of [0, -20, 20]) starts.push({ pose: poseAbout(faceYaw + toRad(off), result.centre), candidate: 'face' });
      }
      const join = bestPose(members, joined, starts, faceYaw, base.centre, null);
      if (!join || !join.accepted || !join.verified) {
        for (const it of result.items) dropped.push({ position: it.position, epoch: epochOf(it.position), reason: 'epoch', alignment: join });
        continue;
      }
      for (const it of result.items) {
        const pose = composePose(join.pose, it.pose);
        place(it.position, pose, it.alignment ?? join);
        joined.placed.push({ prepared: prepared[it.position]!, pose });
        joined.edges.add(prepared[it.position]!.edges.map((e) => moveEdge(pose, e)));
      }
    }
  }
  aligned.sort((a, b) => a.position - b.position);
  dropped.sort((a, b) => a.position - b.position);
  const summary = (position: number, status: FusionFrameSummary['status'], alignment: FloorAlignment | null, reason?: FusionDropReason): FusionFrameSummary => ({
    position, epoch: epochOf(position), status, ...(reason ? { reason } : {}),
    ...(alignment ? {
      candidate: alignment.candidate, consistent: alignment.consistent, violations: alignment.violations, tested: alignment.tested, verified: alignment.verified,
      ...(alignment.ambiguous ? { ambiguous: true } : {}), ...(alignment.frontUnknown ? { frontUnknown: true } : {}),
    } : {}),
    points: prepared[position]!.points.length,
  });
  const out = [...aligned.map((a) => summary(a.position, a.alignment ? 'aligned' : 'reference', a.alignment)),
    ...dropped.map((d) => summary(d.position, 'dropped', d.alignment, d.reason))].sort((a, b) => a.position - b.position);
  return { floor, floorFused, floorSource, reference: base?.items[0]?.position ?? null, aligned, dropped, frames: out };
}

