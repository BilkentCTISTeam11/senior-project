import {
  effectiveAnchor,
  toCaptureKey,
  type AnchorType,
  type CapturedObject,
  type CapturedObjectSource,
  type RoomDocument,
  type SceneDocument,
} from '@keyif/scene-schema';
import { capturedPermissions } from './capturedEdits';
import { normaliseAngle } from './compositions';
import { effectiveRoom } from './effectiveRoom';
import { geometricSize, type ProductWithBounds } from './geometricSize';
import { layoutKinds } from './layout/kinds';
import { wallsOf, type WallSegment } from './polygon';
import { productDimsOf, type ProductDimsSource } from './productDims';
import { structureFaces } from './structures';
import { productKind, type ProductDims } from './validation';

/**
 * M9-7a: which way a matched product faces when it replaces a scanned box ("ön yüz yönü"). Pure; no clock, store or network.
 *
 * The scan's own facing is trusted (RoomPlan's local +Z is the front, and the editor's products are +Z fronted: `proxyPicker.ts`), so the
 * result is one of four yaws, the box yaw plus 0, 90, 180 or 270 degrees, with a confidence. Two things are decided here:
 *
 * 1. a front-less product (coffee table, rug, rectangular chandelier ...) is turned 90 degrees when the matcher scored it sideways
 *    (the proposal has no field for that choice, so it is read back from `box + sizeDeltaCm`, see `candidateOrientation`);
 * 2. a fronted product keeps the scan's front, except when the box has its front to a wall and its back free (180 degrees, medium).
 *
 * Spec: docs/tasks/mobile/M9-7a-front-direction-spec.md (rev 2).
 */

/** Degrees added to the box yaw. */
export type MatchTurn = 0 | 90 | 180 | 270;
export type MatchYawReason =
  | 'WALL_SNAP'
  | 'USER_POSE'
  | 'FOOTPRINT_SWAP'
  | 'FOOTPRINT_DIRECT'
  | 'BACK_TO_WALL'
  | 'FRONT_TO_WALL'
  | 'SEAT_FACES_PARTNER'
  | 'NO_EVIDENCE'
  | 'NO_FACING';
export type MatchYawClass = 'WALL' | 'FRONTLESS' | 'SEAT' | 'FRONTED';
export type CandidateOrientation = 'direct' | 'swapped' | 'unknown';
export interface MatchYaw {
  rotationY: number;
  turn: MatchTurn;
  confidence: 'high' | 'medium' | 'low';
  reason: MatchYawReason;
  cls: MatchYawClass;
}

/** A scanned box as the design has it: the raw room box plus the design's `move`, replacement IGNORED (the `boxPose` pattern). */
export interface MatchYawBox {
  id: string;
  category: string;
  rawCategory?: string;
  source?: CapturedObjectSource;
  width: number;
  depth: number;
  height: number;
  position: { x: number; z: number };
  /** The effective yaw: the raw box yaw plus the design's `move.dRotationY`. */
  rotationY: number;
  /** `effectiveAnchor` of the raw box. */
  anchor: AnchorType;
  /** M9-7b S2 `captureQuality.facing` of a DETECTOR box (where its yaw came from); absent for an older room and for other sources. */
  facing?: 'WALL' | 'VIEW' | 'NONE';
}

export interface MatchYawContext {
  box: MatchYawBox;
  /** `capturedEdits.move.dRotationY` of this box, 0 when none (or when the box may not move). */
  userTurn: number;
  /** `wallsOf(effectiveRoom(room, scene).floorPolygon)` plus `structureFaces(effectiveRoom(room, scene).structures ?? [])`. */
  walls: readonly WallSegment[];
  /** Every other VISIBLE box of the room, same pose rule as `box`, replaced or not (so the result is stable after a partner is replaced). */
  neighbours: readonly MatchYawBox[];
}

type YawProduct = ProductWithBounds & ProductDimsSource;

/**
 * M9-7b: which axes of the scanned box were measured, `[w, h, d]` (the worker's `AxisMask`, carried on the proposal entry as `axisMask`; absent =
 * every axis). A DETECTOR box has a default depth (a flat key a default height) and an axis the normaliser clamped is a bound, not a measurement.
 * An unmeasured axis is never compared with a product, never counts as evidence for a w/d swap and never locates a face of the box.
 */
export type MatchAxisMask = readonly [boolean, boolean, boolean];
const isMeasured = (mask: MatchAxisMask | undefined, axis: 0 | 1 | 2): boolean => mask === undefined || mask[axis];
/** A fronted box's width and depth both have to be measured before the matcher's w/d orientation says anything about it. */
const swapEvidence = (mask: MatchAxisMask | undefined): boolean => isMeasured(mask, 0) && isMeasured(mask, 2);

// ---- Mirrors of worker constants (apps/worker parity test, spec 7.1 T27) ----

/** = `WALL_PREFIXES` of `apps/worker/src/room-match/core/objects.ts`. */
export const MATCH_WALL_PREFIXES: readonly string[] = [
  'decor.mirror',
  'decor.wall_art',
  'appliances.range_hood',
  'climate.air_conditioner',
  'textiles.curtain',
  'kitchen.wall_cabinet',
  'textiles.blind',
];
/** = `FIT_TOL` of `core/score.ts`, order [w, h, d]. */
export const MATCH_FIT_TOL: readonly [number, number, number] = [0.15, 0.5, 0.15];
/** = `FIT_ABS` of `core/score.ts`. */
export const MATCH_FIT_ABS = 0.04;
/** = `SIZE_AUTO_MAX_DELTA_M` of `core/size-auto.ts`. */
export const MATCH_EXACT_MAX_M = 0.03;
/** = `SIZE_AUTO_MAX_REL` of `core/size-auto.ts`. */
export const MATCH_EXACT_MAX_REL = 0.05;
/** = `BOUNDS_AGREEMENT` of `catalogue.ts`. */
export const MATCH_BOUNDS_AGREEMENT = 0.05;

// ---- Tuning (spec 4.3) ----

/** A face counts as "at a wall" within this signed gap (metres): scan boxes poke into a wall by a few cm. */
const WALL_GAP_MIN = -0.1;
const WALL_GAP_MAX = 0.3;
const WALL_END_TOL = 0.05;
/** The face must face the wall within this angle. */
const WALL_ALIGN_COS = Math.cos((10 * Math.PI) / 180);
/** R5: a box this far from every wall (plus half its depth) has no wall to have taken its yaw from. */
const NO_FACING_WALL_M = 0.3;
const YAW_EPS = 1e-6;
/** The tolerance when reading the matcher's orientation back from `box + sizeDeltaCm` (metres). */
const ORIENTATION_TOL = 0.0015;
/** The geometric footprint swap needs to be this much better than the direct orientation (R1 fallback). */
const SWAP_MARGIN = 0.03;

/** Catalogue slugs that have no front (a coffee table looks the same from either end). */
const FRONTLESS_SLUGS: ReadonlySet<string> = new Set([
  'sehpa',
  'yan-sehpa',
  'yemek-masasi',
  'toplanti-masasi',
  'hali',
  'bitki',
  'puf',
  'armut-koltuk',
  'bar-arabasi',
  // Owner decision (review L1): stools, floor lamps, vases / objects and baskets have no front.
  'tabure',
  'lambader',
  'vazo-obje',
  'kutu-sepet',
]);

const DINING_PARTNERS: ReadonlySet<string> = new Set(['tables.dining', 'tables', 'office.desk']);
const COFFEE_PARTNERS: ReadonlySet<string> = new Set(['tables.coffee']);
const TV_PARTNERS: ReadonlySet<string> = new Set(['electronics.television', 'storage.tv_unit']);
const SOFA_KEYS: ReadonlySet<string> = new Set(['seating.sofa', 'seating.corner_sofa']);

/** Two yaws are equal modulo 2 pi (a yaw of -pi and one of pi are the same direction). */
export function sameYaw(a: number, b: number): boolean {
  return Math.abs(normaliseAngle(a - b)) < YAW_EPS;
}

// ---- The context ----

const captureKeyOf = (box: Pick<MatchYawBox, 'category' | 'rawCategory'>): string => toCaptureKey(box.category, undefined, box.rawCategory);

/** The raw box plus the design's `move` (a box that may not move ignores it); replacement is NOT applied. */
function poseOf(raw: CapturedObject, scene: Pick<SceneDocument, 'capturedEdits'>): { box: MatchYawBox; userTurn: number } {
  const move = scene.capturedEdits?.find((edit) => edit.capturedId === raw.id)?.move;
  const moves = move !== undefined && capturedPermissions(raw).move;
  const userTurn = moves ? move.dRotationY : 0;
  return {
    userTurn,
    box: {
      id: raw.id,
      category: raw.category,
      ...(raw.rawCategory !== undefined ? { rawCategory: raw.rawCategory } : {}),
      ...(raw.source !== undefined ? { source: raw.source } : {}),
      width: raw.width,
      depth: raw.depth,
      height: raw.height,
      position: { x: raw.position.x + (moves ? move.dx : 0), z: raw.position.z + (moves ? move.dz : 0) },
      rotationY: raw.rotationY + userTurn,
      anchor: effectiveAnchor(raw),
      ...(raw.source === 'DETECTOR' && raw.captureQuality?.facing ? { facing: raw.captureQuality.facing } : {}),
    },
  };
}

/** The context of every captured id of one room and design, built lazily: the shared parts (effective walls, every pose) are computed once. */
export type MatchYawContexts = (capturedId: string) => MatchYawContext | undefined;

/**
 * `matchYawContext` for many ids of the same room and scene (the match sheet and the apply read one per row, entry or pick; the effective room, its walls and
 * every box pose are the same for all of them, so they are computed once and a context is built, then cached, on first use). Same answers as `matchYawContext`.
 */
export function matchYawContexts(room: RoomDocument, scene: SceneDocument): MatchYawContexts {
  const effective = effectiveRoom(room, scene);
  const walls: readonly WallSegment[] = [...wallsOf(effective.floorPolygon), ...structureFaces(effective.structures ?? [])];
  const poses = new Map<string, { box: MatchYawBox; userTurn: number }>();
  for (const raw of room.capturedObjects) if (raw.visible) poses.set(raw.id, poseOf(raw, scene));
  const cache = new Map<string, MatchYawContext>();
  return (capturedId) => {
    const hit = cache.get(capturedId);
    if (hit) return hit;
    const pose = poses.get(capturedId);
    if (!pose) return undefined;
    const ctx: MatchYawContext = {
      box: pose.box,
      userTurn: pose.userTurn,
      walls,
      neighbours: [...poses.values()].filter((p) => p.box.id !== capturedId).map((p) => p.box),
    };
    cache.set(capturedId, ctx);
    return ctx;
  };
}

/**
 * The context of one captured id; undefined when the box is not in the room or not visible in the room document. It reads the RAW boxes with
 * the design's moves applied and ignores replacement, so it gives the same answer at apply and at every later render (a partner that was
 * replaced by a MATCH item still counts). For several ids of one room use `matchYawContexts`.
 */
export function matchYawContext(room: RoomDocument, scene: SceneDocument, capturedId: string): MatchYawContext | undefined {
  return matchYawContexts(room, scene)(capturedId);
}

// ---- Geometry ----

type P2 = readonly [number, number];
const frontOf = (yaw: number): P2 => [Math.sin(yaw), Math.cos(yaw)];

/** The face's midpoint `m` with outward normal `u` lies at one wall segment (spec 4.3: aligned, signed gap in [-0.10, 0.30], projection on the segment). */
function faceAtWall(m: P2, u: P2, walls: readonly WallSegment[]): boolean {
  for (const s of walls) {
    const [nx, nz] = s.inwardNormal;
    if (u[0] * nx + u[1] * nz > -WALL_ALIGN_COS) continue;
    const vx = m[0] - s.start[0];
    const vz = m[1] - s.start[1];
    const gap = vx * nx + vz * nz;
    if (gap < WALL_GAP_MIN || gap > WALL_GAP_MAX) continue;
    const t = vx * s.dir[0] + vz * s.dir[1];
    if (t < -WALL_END_TOL || t > s.length + WALL_END_TOL) continue;
    return true;
  }
  return false;
}

function faces(box: MatchYawBox, walls: readonly WallSegment[]): { back: boolean; front: boolean } {
  const f = frontOf(box.rotationY);
  const { x, z } = box.position;
  const h = box.depth / 2;
  return {
    back: faceAtWall([x - f[0] * h, z - f[1] * h], [-f[0], -f[1]], walls),
    front: faceAtWall([x + f[0] * h, z + f[1] * h], f, walls),
  };
}

function distanceToSegment(p: P2, s: WallSegment): number {
  const vx = p[0] - s.start[0];
  const vz = p[1] - s.start[1];
  const t = Math.max(0, Math.min(s.length, vx * s.dir[0] + vz * s.dir[1]));
  return Math.hypot(vx - t * s.dir[0], vz - t * s.dir[1]);
}

// ---- Classes ----

/**
 * Spec 4.2: the front-less test, shared with the matcher (`apps/worker` `rankGroup` allows a w/d swap only for a front-less product, M9-7a S5), so the
 * orientation the matcher scores is the one the editor places. A wall-type key is never front-less (the worker never swaps it, and a ceiling hood or
 * AC box still has a front). Otherwise front-less when the box hangs from the ceiling, the product slug is one of `FRONTLESS_SLUGS`, or the product is a
 * rug by kind. `height` is the product's height (a rug is a flat product); `boxAnchor` is `effectiveAnchor` of the scanned box.
 */
export function matchFrontless(input: { captureKey: string; boxAnchor: AnchorType; categorySlug?: string; height: number }): boolean {
  if (MATCH_WALL_PREFIXES.some((p) => input.captureKey.startsWith(p))) return false;
  if (input.boxAnchor === 'CEILING' || FRONTLESS_SLUGS.has(input.categorySlug ?? '')) return true;
  return productKind({ categorySlug: input.categorySlug, height: input.height } as ProductDims, 'FLOOR') === 'rug';
}

/** Slug-and-key classification (spec 4.2). The classes are tested in order: front-less wins over seating (puf, armut-koltuk). */
export function matchYawClass(box: MatchYawBox, product: YawProduct): MatchYawClass {
  if (box.anchor === 'WALL') return 'WALL';
  const dims = productDimsOf(product);
  if (matchFrontless({ captureKey: captureKeyOf(box), boxAnchor: box.anchor, categorySlug: product.categorySlug, height: dims.height })) return 'FRONTLESS';
  const kinds = layoutKinds(dims, 'FLOOR');
  if (kinds.includes('seating') || kinds.includes('tuckingSeat') || kinds.includes('solidSeat')) return 'SEAT';
  return 'FRONTED';
}

/** The nearest partner of a seat (spec 4.3 R4): exact capture keys, nearest centre wins, ties by id. */
function nearestPartner(box: MatchYawBox, kinds: readonly string[], neighbours: readonly MatchYawBox[]): MatchYawBox | undefined {
  const seatKey = captureKeyOf(box);
  const rules: Array<{ keys: ReadonlySet<string>; max: number }> = [];
  if (kinds.includes('tuckingSeat') || kinds.includes('solidSeat')) rules.push({ keys: DINING_PARTNERS, max: 1.2 });
  if (kinds.includes('seating')) {
    if (SOFA_KEYS.has(seatKey)) rules.push({ keys: COFFEE_PARTNERS, max: 1.2 });
    rules.push({ keys: TV_PARTNERS, max: 4 });
  }
  let best: { box: MatchYawBox; dist: number } | undefined;
  for (const n of neighbours) {
    const key = captureKeyOf(n);
    const dist = Math.hypot(n.position.x - box.position.x, n.position.z - box.position.z);
    if (!rules.some((r) => r.keys.has(key) && dist <= r.max)) continue;
    if (!best || dist < best.dist || (dist === best.dist && n.id < best.box.id)) best = { box: n, dist };
  }
  return best?.box;
}

const result = (box: MatchYawBox, turn: MatchTurn, confidence: MatchYaw['confidence'], reason: MatchYawReason, cls: MatchYawClass): MatchYaw => ({
  rotationY: normaliseAngle(box.rotationY + (turn * Math.PI) / 180),
  turn,
  confidence,
  reason,
  cls,
});

/**
 * SEAM (M9-7a R5, review A4). "This box has no facing": a detector or manual box that stands away from every wall has yaw 0 only because nothing set
 * it (a detector box near a wall takes the wall's yaw). Today this is INFERRED from `rotationY == 0`, which cannot tell "no facing" from a real yaw of 0.
 * M9-7b S2: `captureQuality.facing` is read first (`MatchYawBox.facing`); the inference above stays for rooms scanned before the field existed and for MANUAL boxes.
 */
export function boxCarriesNoFacing(box: MatchYawBox, walls: readonly WallSegment[]): boolean {
  // S2: the capture's own record of where the yaw came from wins: NONE is no facing (whatever the yaw number is), WALL and VIEW are one.
  if (box.facing !== undefined) return box.facing === 'NONE';
  return (
    (box.source === 'DETECTOR' || box.source === 'MANUAL') &&
    Math.abs(box.rotationY) <= 1e-9 &&
    walls.every((s) => distanceToSegment([box.position.x, box.position.z], s) > NO_FACING_WALL_M + box.depth / 2)
  );
}

/**
 * The yaw a product replacing this box is placed at (spec 4.3). `orientation` is what the matcher scored (`candidateOrientation`); it only
 * matters for a front-less product. First match wins inside each class: WALL > FRONTLESS (R1) > user pose (R0) > no facing (R5) >
 * back to wall (R2) > front to wall (R3) > seat faces partner (R4, never turned) > no evidence (R6).
 */
export function resolveMatchYaw(ctx: MatchYawContext, product: YawProduct, orientation: CandidateOrientation, axisMask?: MatchAxisMask): MatchYaw {
  const { box } = ctx;
  const cls = matchYawClass(box, product);
  if (cls === 'WALL') return result(box, 0, 'high', 'WALL_SNAP', cls);

  if (cls === 'FRONTLESS') {
    let swap = orientation === 'swapped';
    if (orientation === 'unknown') {
      // Manual replace or a product the run no longer describes: the geometric test on what will really be placed.
      // An unmeasured axis (a detector box's default depth) takes no part: with both w and d unmeasured there is nothing to swap on.
      const g = geometricSize(product);
      const wOk = isMeasured(axisMask, 0);
      const dOk = isMeasured(axisMask, 2);
      const eD = Math.max(wOk ? Math.abs(g.width - box.width) : 0, dOk ? Math.abs(g.depth - box.depth) : 0);
      const eS = Math.max(wOk ? Math.abs(g.depth - box.width) : 0, dOk ? Math.abs(g.width - box.depth) : 0);
      swap = (wOk || dOk) && eS + SWAP_MARGIN < eD;
    }
    return result(box, swap ? 90 : 0, 'high', swap ? 'FOOTPRINT_SWAP' : 'FOOTPRINT_DIRECT', cls);
  }

  // FRONTED and SEAT.
  if (Math.abs(ctx.userTurn) > YAW_EPS) return result(box, 0, 'high', 'USER_POSE', cls);
  // R5: a box that carries no facing at all (see `boxCarriesNoFacing`).
  if (boxCarriesNoFacing(box, ctx.walls)) return result(box, 0, 'low', 'NO_FACING', cls);

  const kinds = layoutKinds(productDimsOf(product), 'FLOOR');
  // R2 and R3 place the box's faces with its depth. A detector box's depth is a default: the faces are guesses, so neither rule may speak (above all
  // not R3's 180 degree turn); the seat's partner (R4) or "no evidence" (R6, low) decides instead. M9-7b review A1.
  if (isMeasured(axisMask, 2)) {
    const at = faces(box, ctx.walls);
    if (at.back) return result(box, 0, 'high', 'BACK_TO_WALL', cls);
    if (at.front && (cls === 'FRONTED' || kinds.includes('seating'))) return result(box, 180, 'medium', 'FRONT_TO_WALL', cls);
  }

  if (cls === 'SEAT') {
    const partner = nearestPartner(box, kinds, ctx.neighbours);
    if (partner) {
      // The seat's frame: lz is the partner's distance along the seat's front. A partner behind never turns the seat, it only lowers confidence.
      const f = frontOf(box.rotationY);
      const lz = (partner.position.x - box.position.x) * f[0] + (partner.position.z - box.position.z) * f[1];
      return result(box, 0, lz >= 0 ? 'high' : 'low', 'SEAT_FACES_PARTNER', cls);
    }
  }
  return result(box, 0, 'low', 'NO_EVIDENCE', cls);
}

// ---- The matcher's size decision, read back ----

type Dims3 = readonly [number, number, number];
const round1 = (n: number): number => Math.round(n * 10) / 10;

/**
 * The size the matcher scored: the declared size, unless the GLB bounds are all measured and disagree by more than 5 % on some axis
 * (a port of `boundsAgree` and `makeCatalogueReader`, `apps/worker/src/room-match/catalogue.ts`), in which case the bounds.
 */
export function matcherDims(product: ProductWithBounds): { width: number; height: number; depth: number } {
  const declared: Dims3 = [product.width, product.height, product.depth];
  const asset = product.asset?.glbUrl === null ? null : product.asset;
  const bounds = [asset?.boundsWidth, asset?.boundsHeight, asset?.boundsDepth];
  const measured = bounds.every((b) => typeof b === 'number' && Number.isFinite(b) && b > 0);
  const agree = !measured || declared.every((d, i) => Number.isFinite(d) && Math.abs(d - (bounds[i] as number)) <= MATCH_BOUNDS_AGREEMENT * (bounds[i] as number) + 1e-12);
  return agree ? { width: declared[0], height: declared[1], depth: declared[2] } : { width: bounds[0] as number, height: bounds[1] as number, depth: bounds[2] as number };
}

/**
 * Which orientation the worker scored, read back from `box + sizeDeltaCm` against `matcherDims` (1.5 mm). 'unknown': neither or both match
 * (a square product, or a catalogue edit since the run). An unmeasured axis (`axisMask`) is not compared: the worker chose the orientation on
 * the measured axes only, so a mismatch on a default depth is no evidence either way (with both w and d unmeasured the answer is always 'unknown').
 */
export function candidateOrientation(
  box: { width: number; depth: number },
  delta: { w: number; d: number },
  product: ProductWithBounds,
  axisMask?: MatchAxisMask,
): CandidateOrientation {
  const p = matcherDims(product);
  const bw = box.width + delta.w / 100;
  const bd = box.depth + delta.d / 100;
  const wOk = isMeasured(axisMask, 0);
  const dOk = isMeasured(axisMask, 2);
  const direct = (!wOk || Math.abs(bw - p.width) <= ORIENTATION_TOL) && (!dOk || Math.abs(bd - p.depth) <= ORIENTATION_TOL);
  const swapped = (!wOk || Math.abs(bw - p.depth) <= ORIENTATION_TOL) && (!dOk || Math.abs(bd - p.width) <= ORIENTATION_TOL);
  return direct === swapped ? 'unknown' : direct ? 'direct' : 'swapped';
}

/** The matcher's `fits` (`core/score.ts`): every MEASURED axis within max(tolerance x product, 4 cm). */
function fitsBar(o: Dims3, q: Dims3, mask?: MatchAxisMask): boolean {
  return [0, 1, 2].every((i) => (mask && !mask[i]) || Math.abs(o[i]! - q[i]!) <= Math.max(MATCH_FIT_TOL[i]! * q[i]!, MATCH_FIT_ABS) + 1e-12);
}

/** The matcher's exact size-AUTO bar (`core/size-auto.ts`): every measured axis within 3 cm and 5 % of the scanned box. */
function exactBar(o: Dims3, q: Dims3, mask?: MatchAxisMask): boolean {
  return [0, 1, 2].every((i) => {
    if (mask && !mask[i]) return true;
    const delta = Math.abs(o[i]! - q[i]!);
    return delta <= MATCH_EXACT_MAX_M + 1e-9 && delta <= MATCH_EXACT_MAX_REL * o[i]! + 1e-9;
  });
}

type BoxDims = { width: number; depth: number; height: number };
const boxDims3 = (box: BoxDims): Dims3 => [box.width, box.height, box.depth];
const directDims3 = (product: ProductWithBounds): Dims3 => {
  const p = matcherDims(product);
  return [p.width, p.height, p.depth];
};

/**
 * The product as it will be placed against the box: its size difference in cm and `fits`. FRONTED and SEAT products are placed in the direct
 * orientation (the front decides), so when the matcher scored them swapped the numbers are recomputed for the direct orientation. Everything
 * else (front-less, wall, and a candidate scored direct or unknown) keeps the worker's numbers. `fits` skips the axes the scan did not measure.
 */
export function placedSize(
  cls: MatchYawClass,
  orientation: CandidateOrientation,
  box: BoxDims,
  candidate: { sizeDeltaCm: { w: number; d: number; h: number }; fits: boolean },
  product: ProductWithBounds,
  axisMask?: MatchAxisMask,
): { sizeDeltaCm: { w: number; d: number; h: number }; fits: boolean } {
  if ((cls !== 'FRONTED' && cls !== 'SEAT') || orientation !== 'swapped') return { sizeDeltaCm: candidate.sizeDeltaCm, fits: candidate.fits };
  const p = matcherDims(product);
  return {
    sizeDeltaCm: { w: round1((p.width - box.width) * 100), d: round1((p.depth - box.depth) * 100), h: candidate.sizeDeltaCm.h },
    fits: fitsBar(boxDims3(box), directDims3(product), axisMask),
  };
}

/**
 * R7 (owner Q2a): true when this AUTO entry needed the swap to pass the bar the worker used (the exact bar, or the `fits` bar for `autoLoose`)
 * and its class keeps the front. Size-basis only (photo basis is not vetoed in S1). Unmeasured axes (`axisMask`) are not compared, and a box with an
 * unmeasured width or depth is never vetoed (no swap evidence; the entry can only be `autoLoose`).
 */
export function frontVeto(
  entry: { tier: string; autoBasis?: 'photo' | 'size'; autoLoose?: true },
  cls: MatchYawClass,
  orientation: CandidateOrientation,
  box: BoxDims,
  product: ProductWithBounds,
  axisMask?: MatchAxisMask,
): boolean {
  if (entry.tier !== 'AUTO' || entry.autoBasis !== 'size') return false;
  if (cls !== 'FRONTED' && cls !== 'SEAT') return false;
  if (orientation !== 'swapped') return false;
  // A box whose width or depth was not measured gives no w/d swap evidence (the worker chose the orientation on one axis, or on none): no veto.
  if (!swapEvidence(axisMask)) return false;
  const o = boxDims3(box);
  const q = directDims3(product);
  return !(entry.autoLoose ? fitsBar(o, q, axisMask) : exactBar(o, q, axisMask));
}
