import {
  DETECTOR_GROUND_CAP_DEFAULT,
  DETECTOR_GROUND_CAPS,
  detectedSizeBounds,
  detectorClusterRadius,
  effectiveAnchor,
  FLAT_DETECTED_KEYS,
  getCaptureKeyDef,
  toCaptureKey,
  type AnchorType,
  type CapturedObject,
  type CaptureQuality,
  type RoomDocument,
  type RoomOpening,
  type Vec2,
} from '@keyif/scene-schema';
import { capturedBoxBackPoint, wallForCapturedBox } from './capturedBoxWall';
import { levelSharesOfFootprint, type LevelIndex } from './floorPlacement';
import { footprintCorners, polygonsOverlapArea } from './geometry';
import { pointInPolygon, wallsOf } from './polygon';
import type { MatchAxisMask } from './matchYaw';

/**
 * M9-7b S1a-1: apply-side hints for DETECTOR objects (docs/tasks/mobile/M9-7b-detector-box-accuracy-spec.md, section 3.2, rev 3).
 *
 * A detector box is saved with structural zeros (flush, wall-parallel, y = 0 on the floor, against the ceiling), so the saved numbers say
 * nothing about the detector's own error. What they do show: fragments, sizes stuck at a clamp bound, twin boxes, boxes inside RoomPlan
 * boxes, floor items on raised areas saved at floor level, curtains with no opening. This module reads those from the room document alone.
 *
 * Pure and deterministic, no I/O, never mutates the room. Room-level only: it reads `source`, `visible` and `userCorrected`. The design-level
 * skips (a moved, hidden or replaced object) stay in `planMatchApply`. RoomPlan and MANUAL objects are never hinted.
 */

/** Bumped when the rules change; the worker records it in its run params. */
export const DETECTED_HINTS_VERSION = 2;
/** A curtain binds to an opening whose span lies within this gap of the curtain's span: rod overhang (10 to 20 cm a side) plus fragment offsets. */
export const DETECTED_CURTAIN_OPENING_REACH = 0.4;
/** Owner Q2 (a): a curtain bound to an opening is as wide as the opening plus this much on each side. */
export const DETECTED_CURTAIN_OVERHANG = 0.15;
/** A curtain whose bottom is higher than this and whose height is under `DETECTED_FRAGMENT_HEIGHT_RATIO` of the ceiling floats: a fragment. */
export const DETECTED_FRAGMENT_BOTTOM_M = 0.3;
export const DETECTED_FRAGMENT_HEIGHT_RATIO = 0.6;
/** The normaliser drops a wall mark further than this from its wall (`normalizeCapture.ts`); a saved wall box further away has no usable wall. */
export const DETECTED_WALL_REACH_M = 0.3;
/** `detectedMarkSize` writes a bound exactly; this is float slack. The ceiling cap gets a looser one (heights are rounded by the capture). */
export const DETECTED_CLAMP_EPS = 1e-4;
export const DETECTED_CEILING_EPS = 1e-3;
/** The grow of R4 (`NESTED_GROW_M`, worker) for the 3D "inside a RoomPlan box" tests. */
export const DETECTED_NESTED_GROW_M = 0.05;
/** R5: two ground clusters of one key further apart than this in height are two levels, never one object (native `detectorGroundRelated`). */
export const DETECTED_DUPLICATE_DY_M = 0.5;
/**
 * S2: a stored `captureQuality` below these bars makes the box LOW (`LOW_SCORE`, `FEW_OBS`). They are the native mark bars (`n >= 3`, class threshold 0.5 to 1) plus a margin; to be
 * re-tuned after scan day (the LOW share of a room's detector boxes is in the run counts: above 40 % the bars are revisited before anything relies on them).
 */
export const DETECTED_LOW_SCORE = 0.6;
export const DETECTED_FEW_OBSERVATIONS = 5;
/** R5 (b): the overlap of the two boxes, as a share of the smaller volume. */
export const DETECTED_DUPLICATE_OVERLAP = 0.5;

/**
 * Rule 1, area-share fit. A detector box's depth is a default and its centre is ray-biased, so the validator's 2 mm straddle tolerance is
 * too strict for it: a plant with 98 % of its footprint on a podium is on the podium. A level that holds at least `FULL` of the footprint
 * is the level; else the level under the centre when it holds at least `CENTRE`; else the room floor when no raised level holds `FLOOR_MAX`
 * or more; anything else straddles.
 */
export const DETECTED_LEVEL_SHARE_FULL = 0.8;
export const DETECTED_LEVEL_SHARE_CENTRE = 0.6;
export const DETECTED_LEVEL_SHARE_FLOOR_MAX = 0.2;

export type DetectedReason =
  | 'DUPLICATE'
  | 'STRADDLES_LEVEL'
  | 'LIFTED_TO_LEVEL'
  | 'PAST_WALL_END'
  | 'INSIDE_ROOMPLAN'
  | 'FRAGMENT'
  | 'NO_OPENING'
  | 'CLAMPED_W'
  | 'CLAMPED_H'
  | 'CLAMPED_D'
  /** S2 (`captureQuality`): the stored best score is under `DETECTED_LOW_SCORE`. */
  | 'LOW_SCORE'
  /** S2: fewer than `DETECTED_FEW_OBSERVATIONS` observations. */
  | 'FEW_OBS';

/**
 * The order `reasons` is always listed in. The worker shows the Turkish line of the FIRST one, so the most telling reason leads.
 * `CLAMPED_D` is an addition to the spec's list: a flat key (rug, ceiling light, spot, track) measures width and depth, not height.
 */
export const DETECTED_REASON_ORDER: readonly DetectedReason[] = [
  'DUPLICATE', 'STRADDLES_LEVEL', 'LIFTED_TO_LEVEL', 'PAST_WALL_END', 'INSIDE_ROOMPLAN', 'FRAGMENT', 'NO_OPENING',
  'CLAMPED_W', 'CLAMPED_H', 'CLAMPED_D', 'LOW_SCORE', 'FEW_OBS',
];

export interface DetectedHint {
  /** `LOW` exactly when `reasons` is not empty. Named `hintQuality` so it does not clash with the native A1c `tier: 'LOW'`. */
  hintQuality: 'OK' | 'LOW';
  reasons: DetectedReason[];
  /** FLOOR, rule 1: the raised level the whole footprint stands on. Absent for the room floor, a flat room and a straddler. */
  level?: { levelId: string | null; y: number };
  /** WALL curtains, rule 3: the room opening the curtain is bound to (`from`/`to` are the opening's span along the wall). */
  opening?: { wallIndex: number; openingId: string; from: number; to: number };
  /** Rule 4 (R5): the captured id of the kept twin. Set on the twin, never on the kept object. */
  duplicateOf?: string;
  /** WALL, rule 2: the wall the box belongs to and its centre along that wall after the end clamp (unchanged when it fits). */
  along?: { wallIndex: number; clamped: number };
}

export interface DetectedHintRoom {
  floorPolygon: RoomDocument['floorPolygon'];
  ceilingHeight: number;
  capturedObjects: RoomDocument['capturedObjects'];
  openings?: RoomDocument['openings'];
  raisedAreas?: RoomDocument['raisedAreas'];
}

interface Box {
  object: CapturedObject;
  id: string;
  key: string;
  anchor: AnchorType;
  x: number;
  y: number;
  z: number;
  w: number;
  d: number;
  h: number;
  r: number;
  volume: number;
  quality?: CaptureQuality;
}

const EMPTY_AREAS: RoomDocument['raisedAreas'] = [];
const EMPTY_OPENINGS: RoomDocument['openings'] = [];
const TYPE_RANK: Record<RoomOpening['type'], number> = { WINDOW: 0, DOOR: 1, OPENING: 2 };
const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function boxOf(object: CapturedObject): Box {
  return {
    object, id: object.id, key: toCaptureKey(object.category, undefined, object.rawCategory), anchor: effectiveAnchor(object),
    x: object.position.x, y: object.position.y, z: object.position.z, w: object.width, d: object.depth, h: object.height,
    r: object.rotationY, volume: object.width * object.depth * object.height,
    ...(object.captureQuality ? { quality: object.captureQuality } : {}),
  };
}
const corners = (b: Box, grow = 0): Vec2[] => footprintCorners({ cx: b.x, cz: b.z, width: b.w + 2 * grow, depth: b.d + 2 * grow, rotationY: b.r });
const near = (a: number, b: number, eps: number) => Math.abs(a - b) <= eps;

/** Rule 6 for one box: the sides that sit on a `detectedMarkSize` bound (or a full-height upright box) were clamped by the normaliser. */
function clampReasonsOf(b: Pick<Box, 'key' | 'anchor' | 'w' | 'h' | 'd'> & { quality?: CaptureQuality }, ceiling: number): Set<DetectedReason> {
  const found = new Set<DetectedReason>();
  // S2: the normaliser's own record of what it clamped beats the inference from the saved size.
  if (b.quality) {
    if (b.quality.size.w === 'CLAMPED') found.add('CLAMPED_W');
    if (b.quality.size.h === 'CLAMPED') found.add('CLAMPED_H');
    if (b.quality.size.d === 'CLAMPED') found.add('CLAMPED_D');
    return found;
  }
  const bounds = detectedSizeBounds(b.key, b.anchor, ceiling);
  const onBound = (value: number, range: readonly number[]) => range.some((bound) => near(value, bound, DETECTED_CLAMP_EPS));
  if (onBound(b.w, bounds.width)) found.add('CLAMPED_W');
  if (bounds.flat) {
    if (onBound(b.d, bounds.second)) found.add('CLAMPED_D');
  } else if (b.key !== 'textiles.curtain') {
    // A curtain's height is not compared (FLEX width only) and a full-height curtain is normal.
    if (onBound(b.h, bounds.second) || near(b.h, ceiling, DETECTED_CEILING_EPS)) found.add('CLAMPED_H');
  }
  return found;
}

/**
 * The measured axes `[w, h, d]` of a DETECTOR box, from its capture key and its hint reasons: a detector box has a default depth (a flat key a default
 * height) and an axis the normaliser clamped is a bound, not a measurement. Other sources have every axis (undefined). The worker's `axisMaskFor`
 * calls this with the reasons of `detectedPlacementHints`; the editor's manual replace uses `capturedAxisMask`.
 */
export function detectorAxisMask(source: string | undefined, key: string, reasons: readonly DetectedReason[], quality?: CaptureQuality): MatchAxisMask | undefined {
  if (source !== 'DETECTOR') return undefined;
  // S2: a stored per-axis status says exactly which axes the detector measured (DEFAULT and CLAMPED are not).
  if (quality) return [quality.size.w === 'MEASURED', quality.size.h === 'MEASURED', quality.size.d === 'MEASURED'];
  const flat = FLAT_DETECTED_KEYS.includes(key);
  return [!reasons.includes('CLAMPED_W'), !flat && !reasons.includes('CLAMPED_H'), flat && !reasons.includes('CLAMPED_D')];
}

/**
 * `detectorAxisMask` of one captured object, clamps inferred from its own size (no hints needed). A `userCorrected` box has no mask: its size is the
 * user's. This is what the editor's manual replace uses (no proposal entry, so no `axisMask` on it).
 */
export function capturedAxisMask(object: CapturedObject, ceilingHeight: number): MatchAxisMask | undefined {
  if (object.source !== 'DETECTOR' || object.userCorrected) return undefined;
  const b = boxOf(object);
  return detectorAxisMask(object.source, b.key, [...clampReasonsOf(b, ceilingHeight)], object.captureQuality);
}

/** The hints of a room, by captured-object id. Only visible, uncorrected DETECTOR objects of anchor WALL, FLOOR or CEILING have an entry. */
export interface DetectedHintOptions {
  /** A prebuilt `createLevelIndex(room)`; must come from the same `raisedAreas`. */
  index?: LevelIndex;
  /**
   * Openings a curtain must not bind to, decided by the caller for the curtain's span `[start, end]` along its wall. The worker passes R3 here (an
   * interior door narrower than 1.2 m under at least half of the curtain), so a curtain that also reaches a window binds to the window instead of
   * being given up. The next-best opening that is not rejected wins; none left means `NO_OPENING`.
   */
  rejectOpening?: (opening: RoomOpening, span: { start: number; end: number }) => boolean;
}

export function detectedPlacementHints(room: DetectedHintRoom, opts?: DetectedHintOptions): Map<string, DetectedHint> {
  const objects = room.capturedObjects;
  const eligible = objects
    .filter((o) => o.source === 'DETECTOR' && o.visible && !o.userCorrected)
    .map(boxOf)
    .filter((b) => b.anchor !== 'SURFACE')
    .sort(byId);
  const walls = wallsOf(room.floorPolygon);
  const openings = room.openings ?? EMPTY_OPENINGS;
  const ceiling = room.ceilingHeight;
  const reasons = new Map<string, Set<DetectedReason>>();
  const hints = new Map<string, DetectedHint>();
  for (const b of eligible) {
    reasons.set(b.id, new Set());
    hints.set(b.id, { hintQuality: 'OK', reasons: [] });
  }
  const add = (id: string, reason: DetectedReason) => void reasons.get(id)!.add(reason);

  // Rule 6: a measured side sitting on a `detectedMarkSize` bound was clamped by the normaliser (an already-saved room has no flag for it).
  const clamps = new Map<string, Set<DetectedReason>>();
  for (const b of eligible) clamps.set(b.id, clampReasonsOf(b, ceiling));

  // Rule 2: the wall of a WALL box and its centre along it after the end clamp.
  const placed = new Map<string, { wallIndex: number; length: number; centre: number; start: number; end: number }>();
  for (const b of eligible) {
    if (b.anchor !== 'WALL') continue;
    const pick = wallForCapturedBox(walls, capturedBoxBackPoint({ x: b.x, z: b.z, depth: b.d, rotationY: b.r }), b.r);
    if (!pick || pick.distance > DETECTED_WALL_REACH_M + 1e-6) continue;
    const { wall, rawAlong } = pick;
    let centre = rawAlong;
    if (b.w > wall.length) add(b.id, 'PAST_WALL_END');
    else centre = Math.max(b.w / 2, Math.min(wall.length - b.w / 2, rawAlong));
    placed.set(b.id, { wallIndex: wall.index, length: wall.length, centre, start: centre - b.w / 2, end: centre + b.w / 2 });
    hints.get(b.id)!.along = { wallIndex: wall.index, clamped: round6(centre) };
  }

  // Rule 3: a curtain binds to the room opening it hangs at. A fragment that binds is fine: the opening gives the width.
  for (const b of eligible) {
    if (b.key !== 'textiles.curtain') continue;
    const spot = placed.get(b.id);
    const bound = spot ? bindOpening(openings, spot.wallIndex, spot.start, spot.end, opts?.rejectOpening) : undefined;
    const found = clamps.get(b.id)!;
    if (bound) {
      hints.get(b.id)!.opening = { wallIndex: bound.wallIndex, openingId: bound.id, from: bound.offset, to: bound.offset + bound.width };
      found.clear();
      continue;
    }
    if (b.y > DETECTED_FRAGMENT_BOTTOM_M && b.h < DETECTED_FRAGMENT_HEIGHT_RATIO * ceiling) add(b.id, 'FRAGMENT');
    add(b.id, 'NO_OPENING');
  }
  for (const b of eligible) for (const reason of clamps.get(b.id)!) add(b.id, reason);
  // S2: a box the detector saw rarely or with a low best score is LOW whatever its size.
  for (const b of eligible) {
    if (!b.quality) continue;
    if (b.quality.score < DETECTED_LOW_SCORE - 1e-9) add(b.id, 'LOW_SCORE');
    if (b.quality.n < DETECTED_FEW_OBSERVATIONS) add(b.id, 'FEW_OBS');
  }

  // Rule 1: the level a FLOOR item stands on (the normaliser saves y = 0 for every floor item).
  const index = opts?.index;
  for (const b of eligible) {
    if (b.anchor !== 'FLOOR') continue;
    const fit = levelFromShares(levelSharesOfFootprint({ raisedAreas: room.raisedAreas ?? EMPTY_AREAS }, { cx: b.x, cz: b.z, width: b.w, depth: b.d, rotationY: b.r }, index));
    if (fit.fit === 'straddle') add(b.id, 'STRADDLES_LEVEL');
    else if (fit.fit === 'one' && fit.levelId !== null) {
      hints.get(b.id)!.level = { levelId: fit.levelId, y: fit.y };
      // The saved centre of an item on a podium lies behind it (the native ray hits the floor plane, H / (H - e) too far), so it stays a box.
      add(b.id, 'LIFTED_TO_LEVEL');
    }
  }

  // Rule 5: the centre lies inside a RoomPlan box of another category without the whole box being inside (that is R4).
  const hosts = objects.filter((o) => o.source === 'ROOMPLAN' && o.visible).map(boxOf).filter((h) => !isStructureKey(h.key)).sort(byId);
  for (const b of eligible) {
    // A flat floor box (rug) lies under everything that stands on the floor, and a ceiling item hangs above a tall cabinet: neither is "inside" it.
    if (b.anchor === 'CEILING' || (b.anchor === 'FLOOR' && FLAT_DETECTED_KEYS.includes(b.key))) continue;
    let centreInside = false;
    let fullyInside = false;
    for (const host of hosts) {
      if (host.key === b.key) continue;
      // A range hood in a run of wall cabinets is the normal case (orchestrator decision), not a box inside another object.
      if (b.key === 'appliances.range_hood' && host.key === 'kitchen.wall_cabinet') continue;
      const poly = corners(host, DETECTED_NESTED_GROW_M);
      const g = DETECTED_NESTED_GROW_M;
      const centreY = b.y + b.h / 2;
      if (pointInPolygon([b.x, b.z], poly) && centreY >= host.y - g && centreY <= host.y + host.h + g) {
        const whole = corners(b).every((p) => pointInPolygon(p, poly)) && b.y >= host.y - g && b.y + b.h <= host.y + host.h + g;
        if (whole) fullyInside = true;
        else centreInside = true;
      }
    }
    if (centreInside && !fullyInside) add(b.id, 'INSIDE_ROOMPLAN');
  }

  // Rule 4 (R5): the second box of one floor or ceiling item.
  const r2 = r2Members(objects);
  for (const [twin, kept] of duplicateTwins(eligible)) {
    if (r2.has(twin)) continue;
    add(twin, 'DUPLICATE');
    hints.get(twin)!.duplicateOf = kept;
  }

  for (const b of eligible) {
    const hint = hints.get(b.id)!;
    hint.reasons = DETECTED_REASON_ORDER.filter((reason) => reasons.get(b.id)!.has(reason));
    hint.hintQuality = hint.reasons.length > 0 ? 'LOW' : 'OK';
  }
  return hints;
}

/** Walls, doors, windows, columns and the like: a wall item hangs on them or in them, which is not "inside another object". */
function isStructureKey(key: string): boolean {
  const role = getCaptureKeyDef(key)?.role;
  return role === 'structure' || role === 'opening' || key === 'structure' || key.startsWith('structure.') || key.startsWith('openings');
}

/** The share rule of `DETECTED_LEVEL_SHARE_*`, on the output of `levelSharesOfFootprint`. */
export function levelFromShares(input: {
  shares: readonly { levelId: string | null; y: number; share: number }[];
  centre: { levelId: string | null; y: number };
}): { fit: 'one' | 'straddle'; levelId: string | null; y: number } {
  const eps = 1e-9;
  const full = input.shares.find((s) => s.share >= DETECTED_LEVEL_SHARE_FULL - eps);
  if (full) return { fit: 'one', levelId: full.levelId, y: full.y };
  const under = input.shares.find((s) => s.levelId === input.centre.levelId);
  if (under && under.share >= DETECTED_LEVEL_SHARE_CENTRE - eps) return { fit: 'one', levelId: under.levelId, y: under.y };
  if (input.shares.every((s) => s.levelId === null || s.share < DETECTED_LEVEL_SHARE_FLOOR_MAX - eps)) return { fit: 'one', levelId: null, y: 0 };
  return { fit: 'straddle', levelId: input.centre.levelId, y: input.centre.y };
}

const round6 = (value: number) => Math.round(value * 1e6) / 1e6;

/** The opening a curtain span `[start, end]` (metres along the wall) binds to: the larger overlap wins, then window before door before opening, then id. */
function bindOpening(openings: readonly RoomOpening[], wallIndex: number, start: number, end: number, reject?: DetectedHintOptions['rejectOpening']): RoomOpening | undefined {
  let best: { opening: RoomOpening; overlap: number } | undefined;
  for (const opening of openings) {
    if (opening.wallIndex !== wallIndex) continue;
    const overlap = Math.min(end, opening.offset + opening.width) - Math.max(start, opening.offset);
    if (overlap < -DETECTED_CURTAIN_OPENING_REACH - 1e-9) continue;
    if (reject?.(opening, { start, end })) continue;
    if (
      !best || overlap > best.overlap + 1e-9
      || (Math.abs(overlap - best.overlap) <= 1e-9 && (TYPE_RANK[opening.type] < TYPE_RANK[best.opening.type]
        || (TYPE_RANK[opening.type] === TYPE_RANK[best.opening.type] && opening.id < best.opening.id)))
    ) best = { opening, overlap };
  }
  return best?.opening;
}

// ------------------------------------------------------------------------------------------------------------------ R5

/** The native footprint of a ground cluster (`detectorFootprint`): width x width for an upright key, width x depth for a flat one. */
const nativeFootprint = (b: Box): [number, number] => (FLAT_DETECTED_KEYS.includes(b.key) ? [b.w, b.d] : [b.w, b.w]);
/** The height the native cluster is anchored at: the box bottom for FLOOR, the box top for CEILING. */
const anchorY = (b: Box) => (b.anchor === 'CEILING' ? b.y + b.h : b.y);

function insideBox(point: { x: number; y: number; z: number }, box: Box): boolean {
  return pointInPolygon([point.x, point.z], corners(box)) && point.y >= box.y - 1e-9 && point.y <= box.y + box.h + 1e-9;
}
function overlapVolume(a: Box, b: Box): number {
  const dy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return dy <= 0 ? 0 : polygonsOverlapArea(corners(a), corners(b)) * dy;
}

/**
 * Rule 4, rev 3. Replays the native ground merge for rooms captured before it existed (or after a reseat moved the medians): two FLOOR or CEILING
 * boxes of one key and anchor are one item when they are related by the native rule (centre distance within max(fuse radius, half the larger
 * footprint diagonal), at most 0.5 m apart in height), their union stays within the key's cap, the smaller box's centre lies inside the larger in
 * 3D and the overlap is at least half of the smaller volume. Union-find over the pairs; the largest volume is kept (ties: lower id).
 * Returns twin id -> kept id. Never WALL, never a curtain: a gallery wall and a run of curtains are not duplicates.
 */
function duplicateTwins(eligible: readonly Box[]): Map<string, string> {
  const out = new Map<string, string>();
  const groups = new Map<string, Box[]>();
  for (const b of eligible) {
    if (b.anchor !== 'FLOOR' && b.anchor !== 'CEILING') continue;
    const id = `${b.key}|${b.anchor}`;
    groups.set(id, [...(groups.get(id) ?? []), b]);
  }
  for (const items of groups.values()) {
    if (items.length < 2) continue;
    const cap = DETECTOR_GROUND_CAPS[items[0]!.key] ?? DETECTOR_GROUND_CAP_DEFAULT;
    const parent = items.map((_, i) => i);
    const root = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]!]!; i = parent[i]!; } return i; };
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        if (twinPair(items[i]!, items[j]!, cap)) parent[root(j)] = root(i);
      }
    }
    const components = new Map<number, Box[]>();
    items.forEach((b, i) => components.set(root(i), [...(components.get(root(i)) ?? []), b]));
    for (const members of components.values()) {
      if (members.length < 2) continue;
      const kept = members.reduce((best, b) => (b.volume > best.volume + 1e-12 || (Math.abs(b.volume - best.volume) <= 1e-12 && b.id < best.id) ? b : best));
      for (const b of members) if (b !== kept) out.set(b.id, kept.id);
    }
  }
  return out;
}

function twinPair(a: Box, b: Box, cap: number): boolean {
  if (Math.abs(anchorY(a) - anchorY(b)) > DETECTED_DUPLICATE_DY_M) return false;
  const fa = nativeFootprint(a);
  const fb = nativeFootprint(b);
  const diagonal = Math.max(Math.hypot(fa[0], fa[1]), Math.hypot(fb[0], fb[1]));
  if (Math.hypot(a.x - b.x, a.z - b.z) > Math.max(detectorClusterRadius(a.anchor), diagonal / 2)) return false;
  const extentX = Math.max(a.x + fa[0] / 2, b.x + fb[0] / 2) - Math.min(a.x - fa[0] / 2, b.x - fb[0] / 2);
  const extentZ = Math.max(a.z + fa[1] / 2, b.z + fb[1] / 2) - Math.min(a.z - fa[1] / 2, b.z - fb[1] / 2);
  if (Math.max(extentX, extentZ) > cap + 1e-4) return false;
  const [larger, smaller] = a.volume > b.volume + 1e-12 || (Math.abs(a.volume - b.volume) <= 1e-12 && a.id < b.id) ? [a, b] : [b, a];
  if (!insideBox({ x: smaller.x, y: smaller.y + smaller.h / 2, z: smaller.z }, larger)) return false;
  return overlapVolume(a, b) >= DETECTED_DUPLICATE_OVERLAP * smaller.volume - 1e-12;
}

/**
 * The members of an R2 pair (the worker's `plausibilityRules`: a ceiling fan and a chandelier whose centres are within 0.4 m, or whose square
 * footprints overlap by IoU >= 0.5, are one object read twice). R2 is a question to the user, so a twin that belongs to one is not demoted by R5:
 * the question wins. Kept in step with `apps/worker/src/room-match/core/objects.ts` (`iou`).
 */
function r2Members(objects: readonly CapturedObject[]): Set<string> {
  const boxes = objects.filter((o) => o.visible).map(boxOf);
  const fans = boxes.filter((b) => b.key.startsWith('climate.ceiling_fan'));
  const chandeliers = boxes.filter((b) => b.key.startsWith('lighting.chandelier'));
  const members = new Set<string>();
  for (const fan of fans) {
    for (const chandelier of chandeliers) {
      if (Math.hypot(fan.x - chandelier.x, fan.z - chandelier.z) <= 0.4 || squareIou(fan, chandelier) >= 0.5) {
        members.add(fan.id);
        members.add(chandelier.id);
      }
    }
  }
  return members;
}
function squareIou(a: Box, b: Box): number {
  const ra = Math.max(a.w, a.d) / 2;
  const rb = Math.max(b.w, b.d) / 2;
  const ox = Math.max(0, Math.min(a.x + ra, b.x + rb) - Math.max(a.x - ra, b.x - rb));
  const oz = Math.max(0, Math.min(a.z + ra, b.z + rb) - Math.max(a.z - ra, b.z - rb));
  const inter = ox * oz;
  const union = 4 * ra * ra + 4 * rb * rb - inter;
  return union > 0 ? inter / union : 0;
}

// -------------------------------------------------------------------------------------------------------- opening runs

/**
 * The curtains bound to one opening as ONE run (rule 3, rev 3 [H4]), for the worker to build before grouping: the leader is the widest member
 * (ties: lower id), `memberIds` are all members from the wall start, `width = max(member span, opening width + 2 x overhang)` and the run is
 * centred on the opening, even when the members lie off-centre. `x`/`z` follow the run convention of `runPlace` (a box centre: the point on the
 * wall at the opening centre moved half the leader's depth `d` into the room); `rotationY` is the wall's inward-normal yaw. A single bound curtain is a
 * run of one. The 2.8 m run cap of unbound runs does not apply here: the opening fixes the width.
 */
export interface DetectedOpeningRun {
  openingId: string;
  wallIndex: number;
  /** The opening's span along the wall. */
  from: number;
  to: number;
  leaderId: string;
  memberIds: string[];
  width: number;
  /** The opening's centre along the wall. */
  centreAlong: number;
  x: number;
  z: number;
  rotationY: number;
  /** The tallest member and the leader's depth (also the depth `x`/`z` use): the run's `[width, h, d]` for the matcher. */
  h: number;
  d: number;
}

/**
 * `exclude` is for objects the worker demotes first (R3: a curtain over a narrow interior door, R4, R5): they join no run. Hints that carry no
 * `opening` (or whose object is gone) are ignored. Sorted by opening id.
 */
export function detectedOpeningRuns(room: DetectedHintRoom, hints: ReadonlyMap<string, DetectedHint>, opts?: { exclude?: ReadonlySet<string> }): DetectedOpeningRun[] {
  const walls = wallsOf(room.floorPolygon);
  const byObject = new Map(room.capturedObjects.map((o) => [o.id, o]));
  const groups = new Map<string, { opening: NonNullable<DetectedHint['opening']>; members: { object: CapturedObject; centre: number }[] }>();
  for (const [id, hint] of hints) {
    const object = byObject.get(id);
    if (!hint.opening || !hint.along || !object || opts?.exclude?.has(id)) continue;
    const entry = groups.get(hint.opening.openingId) ?? { opening: hint.opening, members: [] };
    entry.members.push({ object, centre: hint.along.clamped });
    groups.set(hint.opening.openingId, entry);
  }
  const runs: DetectedOpeningRun[] = [];
  for (const [openingId, { opening, members }] of [...groups].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const wall = walls[opening.wallIndex];
    if (!wall) continue;
    members.sort((a, b) => a.centre - b.centre || byId(a.object, b.object));
    const leader = members.reduce((best, m) => (m.object.width > best.object.width + 1e-12 || (Math.abs(m.object.width - best.object.width) <= 1e-12 && m.object.id < best.object.id) ? m : best));
    const lo = Math.min(...members.map((m) => m.centre - m.object.width / 2));
    const hi = Math.max(...members.map((m) => m.centre + m.object.width / 2));
    const width = Math.max(hi - lo, opening.to - opening.from + 2 * DETECTED_CURTAIN_OVERHANG);
    const centreAlong = (opening.from + opening.to) / 2;
    const d = leader.object.depth;
    runs.push({
      openingId, wallIndex: opening.wallIndex, from: opening.from, to: opening.to, leaderId: leader.object.id,
      memberIds: members.map((m) => m.object.id), width: round4(width), centreAlong: round4(centreAlong),
      x: round4(wall.start[0] + wall.dir[0] * centreAlong + (wall.inwardNormal[0] * leader.object.depth) / 2),
      z: round4(wall.start[1] + wall.dir[1] * centreAlong + (wall.inwardNormal[1] * leader.object.depth) / 2),
      rotationY: Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]),
      h: Math.max(...members.map((m) => m.object.height)), d,
    });
  }
  return runs;
}
const round4 = (value: number) => Math.round(value * 1e4) / 1e4;


// -------------------------------------------------------------------------------------------------------- curtain question runs

/**
 * M9-7b S1c (owner Q1 (c), spec 3.2b): the curtain boxes that bind to no room opening are ASKED about, one question per wall: "is there a window or a balcony door behind it?".
 * `ids` are the curtains to ask about (the worker picks them: unbound, still in the plan, not demoted for another reason). The leader is the widest box of the wall (ties: lower
 * id), `memberIds` are all of them from the wall start, `width` is the span from the first box's start to the last box's end (never more than the wall), centred between them;
 * `x`/`z` follow the run convention (a box centre: the point on the wall at the span centre moved half the leader's depth into the room). No opening is created or implied.
 * Curtains with no `along` (no wall within reach) are never asked about. Sorted by wall index.
 */
export interface DetectedCurtainQuestion {
  wallIndex: number;
  leaderId: string;
  memberIds: string[];
  width: number;
  centreAlong: number;
  x: number;
  z: number;
  rotationY: number;
  h: number;
  d: number;
}

export function detectedCurtainQuestions(room: DetectedHintRoom, hints: ReadonlyMap<string, DetectedHint>, ids: ReadonlySet<string>): DetectedCurtainQuestion[] {
  const walls = wallsOf(room.floorPolygon);
  const byObject = new Map(room.capturedObjects.map((o) => [o.id, o]));
  const byWall = new Map<number, { object: CapturedObject; centre: number }[]>();
  for (const id of ids) {
    const object = byObject.get(id);
    const along = hints.get(id)?.along;
    if (!object || !along) continue;
    byWall.set(along.wallIndex, [...(byWall.get(along.wallIndex) ?? []), { object, centre: along.clamped }]);
  }
  const out: DetectedCurtainQuestion[] = [];
  for (const [wallIndex, members] of [...byWall].sort(([a], [b]) => a - b)) {
    const wall = walls.find((w) => w.index === wallIndex);
    if (!wall) continue;
    members.sort((a, b) => a.centre - b.centre || byId(a.object, b.object));
    const leader = members.reduce((best, m) => (m.object.width > best.object.width + 1e-12 || (Math.abs(m.object.width - best.object.width) <= 1e-12 && m.object.id < best.object.id) ? m : best));
    const lo = Math.min(...members.map((m) => m.centre - m.object.width / 2));
    const hi = Math.max(...members.map((m) => m.centre + m.object.width / 2));
    const width = Math.min(hi - lo, wall.length);
    const centreAlong = Math.max(width / 2, Math.min(wall.length - width / 2, (lo + hi) / 2));
    const d = leader.object.depth;
    out.push({
      wallIndex, leaderId: leader.object.id, memberIds: members.map((m) => m.object.id), width: round4(width), centreAlong: round4(centreAlong),
      x: round4(wall.start[0] + wall.dir[0] * centreAlong + (wall.inwardNormal[0] * d) / 2),
      z: round4(wall.start[1] + wall.dir[1] * centreAlong + (wall.inwardNormal[1] * d) / 2),
      rotationY: Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]) + 0, h: Math.max(...members.map((m) => m.object.height)), d,
    });
  }
  return out;
}
