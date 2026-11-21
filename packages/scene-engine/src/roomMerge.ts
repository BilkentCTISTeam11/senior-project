import pc from 'polygon-clipping';
import {
  homeToSpace,
  spaceToHome,
  type CapturedObject,
  type RoomDocument,
  type RoomOpening,
  type RoomStructure,
  type RoomType,
  type RoomWall,
  type RoomZone,
  type SpaceKind,
  type StructureOpening,
  type Vec2,
} from '@keyif/scene-schema';
import { capturedPairOverlaps } from './capturedPairs';
import { distanceToBoundary } from './geometry';
import { NESTED_OVERLAP_SHARE } from './nestedPairs';
import { differenceMulti, offsetMulti, type MultiPoly2 } from './offsetRing';
import { ensureCounterClockwise, minAreaRect, pointInPolygon, polygonArea } from './polygon';
import { reconcileWallIds } from './wallIds';
import { isGardenSpace } from './outdoorSpaces';
import { SHARED_D_MAX, SHARED_OPENING_MERGE_RATIO, SHARED_PARALLEL_DEG } from './sharedWalls';
import { polygonIntersectionArea } from './stairOverlap';
import { hasCapturedStairs } from './stairRoom';
import { MAX_STRUCTURES } from './structures';
import { ZONE_LIMITS, cleanRing, clipZonesToFloor, opened, validateZones, zoneAreas } from './zones';

/**
 * P3-4d S1: merging a room that was scanned inside another one (pure; docs/tasks/mobile/P3-4d-nested-rooms-to-zones.md §6).
 *
 * `classifyNesting` says how two floors relate; `mergeRoomIntoZone` turns the nested room B into one zone of the larger room A
 * in CLIP mode: A's floor, walls, openings and colours stay exactly as they are, B's footprint (clipped to A's floor) becomes the
 * zone `zm_<B spaceId>`, and B's objects, structures and wall openings move into A's frame. Refusals are values, never throws.
 * The result is an INPUT for the API's `buildDocument`; connections are not touched here (the service derives them).
 */

/** Provisional thresholds (spec §2, §4); calibrate on owner scans. */
export const MERGE_THRESHOLDS = {
  /** Share of the smaller room inside the larger one, at least, for NESTED and DUPLICATE. */
  nestedShare: 0.85,
  /** Smaller / larger area above this makes a contained room a DUPLICATE of the larger one. */
  duplicateRatio: 0.8,
  /** m²: the part of the smaller room outside the larger one that CLIP may cut off. */
  maxOutside: 0.5,
  /** m: the two floors may be this far apart in height. */
  maxFloorDelta: 0.3,
  /** m: ceilings that differ by more than this carry a warning. */
  heightWarn: 0.3,
} as const;

/** Captured-object cap of a room (the capture DTO's cap, applied to the merged room too). */
export const MERGE_MAX_OBJECTS = 150;
/**
 * Wall-opening cap of a room (the API's `ArrayMaxSize(20)` on a room's `openings`, applied to the merged room too): past it the kept room's
 * openings cannot be edited any more and the merge is not undoable. Review 2 A4.
 */
export const MERGE_MAX_OPENINGS = 20;
/** Cap of a room's structure openings (the same API limit as `MERGE_MAX_OPENINGS`). */
export const MERGE_MAX_STRUCTURE_OPENINGS = 20;

/** Vertex cap of the merged floor (a room's polygon); a UNION past it is refused `MERGE_TOO_LARGE` with `vertices` / `maxVertices`. */
export const MERGE_MAX_FLOOR_VERTICES = 40;

export type NestingKind = 'NESTED' | 'DUPLICATE' | 'PARTIAL' | 'APART';

export interface MergeSide {
  spaceId: string;
  roomId: string;
  name: string;
  kind: SpaceKind;
  roomType: RoomType | null;
  /** The space's placement in the home frame (`spaceToHome`). */
  pose: { x: number; z: number; rotationY: number; elevation: number };
  levelElevation: number;
  document: RoomDocument;
  /** The room has a live design with at least one item (an empty design never blocks). */
  hasLiveItemsDesign: boolean;
}

export type MergeRefusal =
  | 'MERGE_NOT_NESTED'
  | 'MERGE_FLOOR_MISMATCH'
  | 'MERGE_KIND_MISMATCH'
  | 'MERGE_HAS_AREAS'
  | 'MERGE_TOO_LARGE'
  | 'ROOM_HAS_DESIGN'
  /** S4 (UNION) only: the union of the two floors is several pieces or has a hole. CLIP never returns it (a zone in several pieces is `zoneSkipped: 'NOT_ONE_PIECE'`). */
  | 'MERGE_NOT_ONE_PIECE';

export type ZoneSkipReason = 'TOO_SMALL' | 'TOO_NARROW' | 'NOT_ONE_PIECE' | 'ZONE_LIMIT' | 'INVALID';

/** What the engine knows of a merge; the service adds `connections` (removed / repointed / stale). */
export interface MergeSummary {
  intoSpaceId: string;
  removedSpaceId: string;
  /** The zone B became (net area, m², as `zoneAreas` counts it); null when it did not validate (`zoneSkipped` says why). */
  zone: { id: string; name: string; area: number } | null;
  zoneSkipped?: ZoneSkipReason;
  /** The validator's message when `zoneSkipped` is 'INVALID'. */
  zoneSkippedReason?: string;
  /** m²: the part of B outside A's floor, cut off. */
  clippedArea: number;
  /** m, B's floor height minus A's: the shift of B's objects (spec §3.2: `elevB - elevA`). */
  floorDelta: number;
  ceilingChange?: { from: number; to: number };
  /** The ceilings differ by more than `MERGE_THRESHOLDS.heightWarn`; the merged room takes A's. */
  ceilingWarning: boolean;
  moved: { objects: number; structures: number; structureOpenings: number; openings: number };
  dropped: { openings: number; structures: number; structureOpenings: number };
  /** B wall openings that are the same opening as one of A's (not moved; mapped in `openingIdMap`). */
  matchedOpenings: number;
  /** Pairs of boxes (one from each room) that `capturedPairOverlaps` calls duplicates. */
  duplicates: number;
  /** B's own zones: appended to A when they still validate, otherwise dropped. */
  bZones: { kept: number; dropped: number };
  /** A visible captured stair is in the merged objects (the service's `STAIR_ROOM_NOT_ELIGIBLE` rule). */
  mergedHasCapturedStair: boolean;
  /** S4: CLIP (B nested in A, A's floor unchanged) or UNION (partial overlap: A's floor becomes the union of both). */
  mode: 'CLIP' | 'UNION';
  /** m²: A's floor area after the merge (CLIP: unchanged). */
  newArea: number;
  /** A's walls that no longer exist as they were (an end moved, cut or swallowed); their ids are retired. 0 for CLIP. */
  edgesChanged: number;
  /** A's own wall openings that follow a cut wall onto the new edge that still carries their span. 0 for CLIP. */
  openingsReattached: number;
  /** A's own wall openings that lost their wall (their span is no longer on the boundary): removed. 0 for CLIP. */
  openingsDropped: number;
  /** A's wall colours that were on a changed wall and are gone. 0 for CLIP. */
  coloursLost: number;
}

export type MergeResult =
  | {
      ok: true;
      /** A's new document in A's frame: INPUT for `buildDocument`, never stored as is. */
      document: RoomDocument;
      /** B opening id to A opening id (a matched A opening, or the new id of a moved one). Dropped openings are absent. */
      openingIdMap: Map<string, string>;
      summary: MergeSummary;
    }
  | { ok: false; code: MergeRefusal; details: Record<string, unknown> };

const EPS = 1e-9;
const OPENING_EDGE_TOLERANCE = 0.01;
const OPENING_COLLISION = 1e-3;
const SIN_PARALLEL = Math.sin((SHARED_PARALLEL_DEG * Math.PI) / 180);
const ON_BOUNDARY = 1e-3;
const finite = (n: number) => Number.isFinite(n);
const validRing = (r: readonly Vec2[]) => r.length >= 3 && r.every((p) => finite(p[0]) && finite(p[1]));
const roundMm = (v: number) => Math.round(v * 1000) / 1000;
const roundRing = (ring: readonly Vec2[]): Vec2[] => ring.map(([x, z]) => [roundMm(x), roundMm(z)] as Vec2);

/** A part of B outside A narrower than this (m) everywhere is a scan overshoot, not a real extension (the owner: CLIP cuts it). */
const SLIVER_WIDTH = 0.3;
/** True when every piece of `small` outside `big` is thinner than `SLIVER_WIDTH` (an inward offset of half of it leaves nothing). */
function outsideIsSliver(small: readonly Vec2[], big: readonly Vec2[]): boolean {
  try {
    const out = differenceMulti([[roundRing(small)]], [[roundRing(big)]]);
    if (out.length === 0) return true;
    return offsetMulti(out, -SLIVER_WIDTH / 2).length === 0;
  } catch {
    return false;
  }
}

/**
 * How two floors (one frame) relate. The smaller one is B whichever way round the arguments are (a tie keeps `b`), so the
 * answer does not depend on the order of `nestedPairs`' ids. `share` = area(B inside A) / area(B), `ratio` = area(B) / area(A),
 * `outside` = area of B not in A (m²). Rules (spec §2): share <= `NESTED_OVERLAP_SHARE` is APART; share >= 0.85 and ratio >
 * 0.80 is DUPLICATE; share >= 0.85, ratio <= 0.80 and outside <= 0.5 m² is NESTED; the rest is PARTIAL. Degenerate input is APART.
 */
export function classifyNesting(
  a: readonly Vec2[],
  b: readonly Vec2[],
): { kind: NestingKind; share: number; ratio: number; outside: number; smaller: 'a' | 'b' } {
  const areaA = validRing(a) ? polygonArea(a as Vec2[]) : 0;
  const areaB = validRing(b) ? polygonArea(b as Vec2[]) : 0;
  const smaller: 'a' | 'b' = areaA < areaB ? 'a' : 'b';
  const [big, small, areaBig, areaSmall] = smaller === 'b' ? [a, b, areaA, areaB] : [b, a, areaB, areaA];
  if (!(areaSmall > 0) || !(areaBig > 0) || !finite(areaBig) || !finite(areaSmall)) return { kind: 'APART', share: 0, ratio: 0, outside: Math.max(0, areaSmall) || 0, smaller };
  const inter = Math.min(areaSmall, polygonIntersectionArea(big, small));
  const share = inter / areaSmall;
  const ratio = areaSmall / areaBig;
  const outside = Math.max(0, areaSmall - inter);
  const T = MERGE_THRESHOLDS;
  let kind: NestingKind;
  if (share <= NESTED_OVERLAP_SHARE + EPS) kind = 'APART';
  else if (share >= T.nestedShare - EPS) {
    if (ratio > T.duplicateRatio + EPS) kind = 'DUPLICATE';
    else kind = outside <= T.maxOutside + EPS || outsideIsSliver(small, big) ? 'NESTED' : 'PARTIAL';
  } else kind = 'PARTIAL';
  return { kind, share, ratio, outside, smaller };
}


// ───────────────────────────── UNION (spec §3.5) ─────────────────────────────
interface UnionPlan {
  ok: true;
  /** The merged floor in A's frame: one simple ring, counter-clockwise, mm-cleaned, at most `MERGE_MAX_FLOOR_VERTICES` vertices. */
  ring: Vec2[];
  /** One wall per edge (an unchanged edge keeps its id, the others get new ones); undefined when A has no wall ids yet. */
  walls: RoomWall[] | undefined;
  /** A's own openings on the new edges (re-attached) minus the dropped ones. */
  openings: RoomOpening[];
  surfaceColors: RoomDocument['surfaceColors'] | undefined;
  edgesChanged: number;
  reattached: number;
  droppedOpenings: number;
  coloursLost: number;
}
const SAME_POINT = 0.001 + 1e-9;
const samePoint = (p: Vec2, q: Vec2) => Math.abs(p[0] - q[0]) <= SAME_POINT && Math.abs(p[1] - q[1]) <= SAME_POINT;
/** Perpendicular distance and sine of the angle at which an edge may differ from the old wall's line and still be "the same wall" (cut walls). */
const CUT_LINE_TOLERANCE = 0.002;
const CUT_SIN_PARALLEL = 1e-3;

/**
 * `ring` with A's own corners put back where they lie on one of its edges (the union drops collinear points, so a corner of A in the
 * middle of a straight run would be lost, and with it the wall that ends there).
 */
function withOwnCorners(ring: readonly Vec2[], own: readonly Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!;
    const q = ring[(i + 1) % ring.length]!;
    out.push(p);
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (!(len > 0)) continue;
    const found: { t: number; v: Vec2 }[] = [];
    for (const v of own) {
      if (samePoint(v, p) || samePoint(v, q)) continue;
      const t = ((v[0] - p[0]) * (q[0] - p[0]) + (v[1] - p[1]) * (q[1] - p[1])) / (len * len);
      if (t <= 0 || t >= 1) continue;
      const dist = Math.abs((q[0] - p[0]) * (p[1] - v[1]) - (p[0] - v[0]) * (q[1] - p[1])) / len;
      if (dist <= 0.001 && !found.some((f) => samePoint(f.v, v))) found.push({ t, v: [v[0], v[1]] });
    }
    found.sort((x, y) => x.t - y.t);
    for (const f of found) out.push(f.v);
  }
  return out;
}

/** `ring` without vertices that lie on the line of their neighbours (within 1 mm), except the ones `keep` names (A's own corners). */
function dropCollinear(ring: readonly Vec2[], keep: readonly Vec2[]): Vec2[] {
  let pts = [...ring];
  for (let changed = true; changed && pts.length > 3; ) {
    changed = false;
    for (let i = 0; i < pts.length && pts.length > 3; i++) {
      const prev = pts[(i + pts.length - 1) % pts.length]!;
      const cur = pts[i]!;
      const next = pts[(i + 1) % pts.length]!;
      if (keep.some((k) => samePoint(k, cur))) continue;
      const len = Math.hypot(next[0] - prev[0], next[1] - prev[1]);
      if (!(len > 0)) continue;
      const dist = Math.abs((next[0] - prev[0]) * (prev[1] - cur[1]) - (prev[0] - cur[0]) * (next[1] - prev[1])) / len;
      if (dist <= 0.001) {
        pts = pts.filter((_, k) => k !== i);
        changed = true;
        i--;
      }
    }
  }
  return pts;
}

/**
 * The union of A's floor and B's footprint (both in A's frame) and what follows from it for A's walls, wall colours and own
 * openings. An edge keeps its wall id only when both ends are unchanged (±1 mm); wall colours are re-keyed with the ids; an opening
 * of A follows its wall, or, when its wall was cut, moves to the new edge that still carries its whole span (same line), else it is
 * dropped. Several pieces or a hole: `MERGE_NOT_ONE_PIECE`; more than 40 vertices: `MERGE_TOO_LARGE`.
 */
function planUnion(
  aDoc: RoomDocument,
  aRing: readonly Vec2[],
  bRing: readonly Vec2[],
  mint: () => string,
): UnionPlan | { ok: false; code: MergeRefusal; details: Record<string, unknown> } {
  const notOne = (pieces: number, holes: number) => ({ ok: false as const, code: 'MERGE_NOT_ONE_PIECE' as const, details: { pieces, holes } });
  let raw: MultiPoly2;
  try {
    raw = pc.union([roundRing(aRing)], [roundRing(bRing)]).map((piece) => piece.map((r) => r.slice(0, -1) as Vec2[]));
  } catch {
    return { ok: false, code: 'MERGE_NOT_ONE_PIECE', details: { reason: 'UNION_FAILED' } };
  }
  if (raw.length !== 1) return notOne(raw.length, 0);
  if (raw[0]!.length !== 1) return notOne(1, raw[0]!.length - 1);
  const cleaned = cleanRing(raw[0]![0]!);
  if (!cleaned) return notOne(1, 0);
  const ring = dropCollinear(withOwnCorners(ensureCounterClockwise(cleaned), aRing), aRing);
  if (ring.length > MERGE_MAX_FLOOR_VERTICES) return { ok: false, code: 'MERGE_TOO_LARGE', details: { vertices: ring.length, maxVertices: MERGE_MAX_FLOOR_VERTICES } };

  // Edge matching by geometry: new edge j is old edge i when both ends are the same points.
  const n = ring.length;
  const m = aRing.length;
  const oldToNew = new Map<number, number>();
  const sentIds: string[] = [];
  const oldIds = aDoc.walls && aDoc.walls.length === m ? aDoc.walls.map((w) => w.id) : undefined;
  for (let j = 0; j < n; j++) {
    const s0 = ring[j]!;
    const s1 = ring[(j + 1) % n]!;
    let hit = -1;
    for (let i = 0; i < m && hit < 0; i++) if (!oldToNew.has(i) && samePoint(aRing[i]!, s0) && samePoint(aRing[(i + 1) % m]!, s1)) hit = i;
    if (hit >= 0) oldToNew.set(hit, j);
    sentIds.push(hit >= 0 && oldIds ? oldIds[hit]! : `\u0000new-${j}`);
  }
  // `reconcileWallIds` with sent ids applies exactly "an id is kept when it names an old wall": the unchanged edges, nothing by index.
  const walls = oldIds ? reconcileWallIds(aRing, aDoc.walls, ring, sentIds, mint).walls : undefined;
  const edgesChanged = m - oldToNew.size;

  // Wall colours follow their wall.
  let coloursLost = 0;
  let surfaceColors = aDoc.surfaceColors;
  if (surfaceColors?.walls) {
    const rekeyed: { wallIndex: number; colorHex: string }[] = [];
    for (const c of surfaceColors.walls) {
      const j = oldToNew.get(c.wallIndex);
      if (j === undefined) coloursLost++;
      else rekeyed.push({ wallIndex: j, colorHex: c.colorHex });
    }
    const { walls: _old, ...rest } = surfaceColors;
    surfaceColors = rekeyed.length > 0 ? { ...rest, walls: rekeyed.sort((x, y) => x.wallIndex - y.wallIndex) } : rest;
  }

  // A's openings follow their wall; on a cut wall they go to the new edge on the same line that still carries the whole span.
  const openings: RoomOpening[] = [];
  let reattached = 0;
  let droppedOpenings = 0;
  for (const o of aDoc.openings) {
    const same = oldToNew.get(o.wallIndex);
    if (same !== undefined) {
      openings.push({ ...o, wallIndex: same });
      continue;
    }
    const p0 = aRing[o.wallIndex];
    const p1 = aRing[(o.wallIndex + 1) % m];
    const len = p0 && p1 ? Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) : 0;
    let target: { j: number; offset: number } | null = null;
    if (p0 && p1 && len > 0) {
      const dx = (p1[0] - p0[0]) / len;
      const dz = (p1[1] - p0[1]) / len;
      for (let j = 0; j < n && !target; j++) {
        const taken = [...oldToNew.values()].includes(j);
        if (taken) continue;
        const q0 = ring[j]!;
        const q1 = ring[(j + 1) % n]!;
        const qlen = Math.hypot(q1[0] - q0[0], q1[1] - q0[1]);
        if (!(qlen > 0)) continue;
        const cross = (dx * (q1[1] - q0[1]) - dz * (q1[0] - q0[0])) / qlen;
        const dot = (dx * (q1[0] - q0[0]) + dz * (q1[1] - q0[1])) / qlen;
        if (Math.abs(cross) > CUT_SIN_PARALLEL || dot <= 0) continue;
        const perp = (p: Vec2) => Math.abs(dx * (p[1] - p0[1]) - dz * (p[0] - p0[0]));
        if (perp(q0) > CUT_LINE_TOLERANCE || perp(q1) > CUT_LINE_TOLERANCE) continue;
        const u0 = dx * (q0[0] - p0[0]) + dz * (q0[1] - p0[1]);
        const u1 = dx * (q1[0] - p0[0]) + dz * (q1[1] - p0[1]);
        if (o.offset >= u0 - CUT_LINE_TOLERANCE && o.offset + o.width <= u1 + CUT_LINE_TOLERANCE) target = { j, offset: Math.min(Math.max(o.offset - u0, 0), Math.max(0, qlen - o.width)) };
      }
    }
    if (target) {
      openings.push({ ...o, wallIndex: target.j, offset: target.offset });
      reattached++;
    } else droppedOpenings++;
  }
  return { ok: true, ring, walls, openings, surfaceColors, edgesChanged, reattached, droppedOpenings, coloursLost };
}

/** A unique id from `mint`, skipping ids that `used` already holds; the winner joins `used`. */
function mintUnique(mint: () => string, used: Set<string>): string {
  for (let i = 0; i < 10_000; i++) {
    const id = mint();
    if (!used.has(id)) {
      used.add(id);
      return id;
    }
  }
  throw new Error('mergeRoomIntoZone: the mint function keeps returning used ids');
}

const intersectRings = (a: readonly Vec2[], b: readonly Vec2[]): MultiPoly2 =>
  pc.intersection([a as Vec2[]], [b as Vec2[]]).map((piece) => piece.map((r) => r.slice(0, -1) as Vec2[]));

const insideOrOn = (p: Vec2, polygon: readonly Vec2[]) => pointInPolygon(p, polygon) || distanceToBoundary(p, polygon) <= ON_BOUNDARY;

interface PlacedOpening {
  offset: number;
  width: number;
}

/**
 * Merges the nested room `b` into `a` as one zone (CLIP, spec §3). A's floor, walls, wall ids, openings, surface colours and
 * ceiling height are kept; the zone is `zm_<b.spaceId>`, named after B (or `options.zoneName`), `source` 'USER', B's footprint in
 * A's frame clipped to A's floor minus A's existing zones. When that does not validate the merge still happens without a zone
 * and `summary.zoneSkipped` says why. Refusals are returned (`ok: false`); nothing is thrown for a user case.
 *
 * Checks, in this order: input sanity and nesting kind (`MERGE_NOT_NESTED`, with `reason` 'INVALID_GEOMETRY' or 'B_LARGER' where
 * the kind alone does not say it), `MERGE_KIND_MISMATCH`, `MERGE_FLOOR_MISMATCH`, `MERGE_HAS_AREAS`, `MERGE_TOO_LARGE`, then
 * `ROOM_HAS_DESIGN` (B with items always; A with items only when a wall opening has to move onto A), so a pair that can never
 * merge is not first asked to clear its design. `options.mint` makes the ids (new opening ids, re-minted clashes); the default
 * is deterministic (`mg_<B spaceId>_<n>`).
 */
export function mergeRoomIntoZone(a: MergeSide, b: MergeSide, options: { zoneName?: string; mint?: () => string; forceUnion?: boolean } = {}): MergeResult {
  const fail = (code: MergeRefusal, details: Record<string, unknown>): MergeResult => ({ ok: false, code, details });
  const aDoc = a.document;
  const bDoc = b.document;
  const aFloor = aDoc.floorPolygon;
  const bFloor = bDoc.floorPolygon;
  const poseOk = (s: MergeSide) => [s.pose.x, s.pose.z, s.pose.rotationY, s.pose.elevation, s.levelElevation].every(finite);
  if (!validRing(aFloor) || !validRing(bFloor) || !poseOk(a) || !poseOk(b)) return fail('MERGE_NOT_NESTED', { reason: 'INVALID_GEOMETRY' });

  // B's frame to A's frame: position through the home frame, rotation and height by the difference of the two poses.
  const toA = (p: readonly [number, number]): Vec2 => {
    const h = spaceToHome(b.pose, b.levelElevation, p);
    return homeToSpace(a.pose, [h.x, h.z]);
  };
  const rotDelta = b.pose.rotationY - a.pose.rotationY;
  const floorDelta = b.levelElevation + b.pose.elevation - (a.levelElevation + a.pose.elevation);

  if ((a.kind === 'OUTDOOR') !== (b.kind === 'OUTDOOR')) return fail('MERGE_KIND_MISMATCH', { aKind: a.kind, bKind: b.kind });
  // P3-2m: a garden is a yard piece of its own: it is never merged with anything (not even another garden), whatever the kind says.
  if (isGardenSpace(a) || isGardenSpace(b)) return fail('MERGE_KIND_MISMATCH', { aKind: a.kind, bKind: b.kind, garden: true });
  if (Math.abs(floorDelta) > MERGE_THRESHOLDS.maxFloorDelta + EPS) return fail('MERGE_FLOOR_MISMATCH', { floorDelta, max: MERGE_THRESHOLDS.maxFloorDelta });

  const bRing = bFloor.map((p) => toA(p));
  // Wall indexes refer to the counter-clockwise ring (`extrudeRoom` and every reader normalise first): a room stored the other way round
  // keeps its openings under the same indexes, so the walls the openings are matched on are those of the normalised rings.
  const bWalls = ensureCounterClockwise(bFloor).map((p) => toA(p));
  const aWalls = ensureCounterClockwise(aFloor);
  const cls = classifyNesting(aFloor, bRing);
  const nestingDetails = { kind: cls.kind, share: cls.share, ratio: cls.ratio, outside: cls.outside };
  if (cls.smaller === 'a') return fail('MERGE_NOT_NESTED', { ...nestingDetails, reason: 'B_LARGER' });
  if (cls.kind !== 'NESTED' && cls.kind !== 'PARTIAL') return fail('MERGE_NOT_NESTED', nestingDetails);
  // `forceUnion` is a test hook (stress test on a NESTED pair): the API never passes it.
  const mode: 'CLIP' | 'UNION' = cls.kind === 'PARTIAL' || options.forceUnion === true ? 'UNION' : 'CLIP';

  const raised = bDoc.raisedAreas?.length ?? 0;
  const ceil = bDoc.ceilingAreas?.length ?? 0;
  if (raised > 0 || ceil > 0 || bDoc.ceilingFrame) return fail('MERGE_HAS_AREAS', { raisedAreas: raised, ceilingAreas: ceil, ceilingFrame: !!bDoc.ceilingFrame });

  let n = 0;
  const mint = options.mint ?? (() => `mg_${b.spaceId}_${++n}`);

  // ── UNION (spec §3.5): A's floor becomes union(A, B); A's walls, colours and openings follow ──
  let union: UnionPlan | null = null;
  if (mode === 'UNION') {
    const planned = planUnion(aDoc, aWalls, bRing, mint);
    if (!planned.ok) return fail(planned.code, planned.details);
    union = planned;
  }
  /** The floor the merged room has: A's own (CLIP) or the union (UNION); in A's frame, counter-clockwise. */
  const floor: readonly Vec2[] = union ? union.ring : aFloor;
  const targetWalls: readonly Vec2[] = union ? union.ring : aWalls;
  const keptOpenings: readonly RoomOpening[] = union ? union.openings : aDoc.openings;

  // ── B's wall openings, onto the merged room's walls ──
  const aWallCount = targetWalls.length;
  const onWall: PlacedOpening[][] = Array.from({ length: aWallCount }, () => []);
  for (const o of keptOpenings) if (o.wallIndex < aWallCount) onWall[o.wallIndex]!.push({ offset: o.offset, width: o.width });
  const openingIds = new Set<string>([...aDoc.openings.map((o) => o.id), ...(aDoc.structureOpenings ?? []).map((o) => o.id)]);
  const openingIdMap = new Map<string, string>();
  const movedOpenings: RoomOpening[] = [];
  let matched = 0;
  let droppedOpenings = 0;
  for (const o of bDoc.openings) {
    const start = bWalls[o.wallIndex];
    const end = bWalls[(o.wallIndex + 1) % bWalls.length];
    const edge = start && end ? Math.hypot(end[0] - start[0], end[1] - start[1]) : 0;
    if (!start || !end || !(edge > 0)) {
      droppedOpenings++;
      continue;
    }
    const dirB: Vec2 = [(end[0] - start[0]) / edge, (end[1] - start[1]) / edge];
    const q = (u: number): Vec2 => [start[0] + dirB[0] * u, start[1] + dirB[1] * u];
    const left = q(o.offset);
    const right = q(o.offset + o.width);
    const mid: Vec2 = [(left[0] + right[0]) / 2, (left[1] + right[1]) / 2];
    let best: { j: number; d: number; lo: number; hi: number; len: number } | null = null;
    for (let j = 0; j < aWallCount; j++) {
      const p0 = targetWalls[j]!;
      const p1 = targetWalls[(j + 1) % aWallCount]!;
      const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
      if (!(len > 0)) continue;
      const dirA: Vec2 = [(p1[0] - p0[0]) / len, (p1[1] - p0[1]) / len];
      if (Math.abs(dirB[0] * dirA[1] - dirB[1] * dirA[0]) > SIN_PARALLEL || dirB[0] * dirA[0] + dirB[1] * dirA[1] <= 0) continue;
      const d = Math.abs(dirA[0] * (mid[1] - p0[1]) - dirA[1] * (mid[0] - p0[0]));
      if (d > SHARED_D_MAX + EPS) continue;
      const u0 = dirA[0] * (left[0] - p0[0]) + dirA[1] * (left[1] - p0[1]);
      const u1 = dirA[0] * (right[0] - p0[0]) + dirA[1] * (right[1] - p0[1]);
      const lo = Math.min(u0, u1);
      const hi = Math.max(u0, u1);
      if (Math.min(hi, len) - Math.max(lo, 0) <= 1e-6) continue;
      if (!best || d < best.d - EPS) best = { j, d, lo, hi, len };
    }
    if (!best) {
      droppedOpenings++;
      continue;
    }
    const width = best.hi - best.lo;
    const existing = onWall[best.j]!;
    const overlap = (e: PlacedOpening) => Math.min(best!.hi, e.offset + e.width) - Math.max(best!.lo, e.offset);
    // The same opening as one of A's: they overlap by at least half of the narrower one (SHARED_OPENING_MERGE_RATIO).
    let same: { id: string; overlap: number } | null = null;
    for (const e of keptOpenings) {
      if (e.wallIndex !== best.j) continue;
      const lap = overlap(e);
      if (lap >= SHARED_OPENING_MERGE_RATIO * Math.min(width, e.width) - EPS && lap > 0 && (!same || lap > same.overlap)) same = { id: e.id, overlap: lap };
    }
    if (same) {
      openingIdMap.set(o.id, same.id);
      matched++;
      continue;
    }
    const fits = best.lo >= -OPENING_EDGE_TOLERANCE && best.hi <= best.len + OPENING_EDGE_TOLERANCE;
    if (!fits || existing.some((e) => overlap(e) > OPENING_COLLISION)) {
      droppedOpenings++;
      continue;
    }
    const offset = Math.min(Math.max(best.lo, 0), Math.max(0, best.len - width));
    const id = mintUnique(mint, openingIds);
    existing.push({ offset, width });
    movedOpenings.push({ ...o, id, wallIndex: best.j, offset });
    openingIdMap.set(o.id, id);
  }

  // ── B's structures and their openings ──
  const structureIds = new Set((aDoc.structures ?? []).map((s) => s.id));
  const structureIdMap = new Map<string, string>();
  const movedStructures: RoomStructure[] = [];
  let droppedStructures = 0;
  for (const s of bDoc.structures ?? []) {
    const c = toA([s.x, s.z]);
    if (!insideOrOn(c, floor)) {
      droppedStructures++;
      continue;
    }
    const id = structureIds.has(s.id) ? mintUnique(mint, structureIds) : (structureIds.add(s.id), s.id);
    structureIdMap.set(s.id, id);
    movedStructures.push({ ...s, id, x: c[0], z: c[1], rotationY: s.rotationY + rotDelta });
  }
  const movedStructureOpenings: StructureOpening[] = [];
  let droppedStructureOpenings = 0;
  for (const so of bDoc.structureOpenings ?? []) {
    const structureId = structureIdMap.get(so.structureId);
    if (structureId === undefined) {
      droppedStructureOpenings++;
      continue;
    }
    const id = openingIds.has(so.id) ? mintUnique(mint, openingIds) : (openingIds.add(so.id), so.id);
    movedStructureOpenings.push({ ...so, id, structureId });
  }

  // ── B's captured objects ──
  const objectIds = new Set(aDoc.capturedObjects.map((o) => o.id));
  const movedObjects: CapturedObject[] = bDoc.capturedObjects.map((o) => {
    const c = toA([o.position.x, o.position.z]);
    const id = objectIds.has(o.id) ? mintUnique(mint, objectIds) : (objectIds.add(o.id), o.id);
    return { ...o, id, position: { x: c[0], y: o.position.y + floorDelta, z: c[1] }, rotationY: o.rotationY + rotDelta };
  });

  // ── caps (only when something moves; a room that was over a cap already is not refused for it) ──
  const objectTotal = aDoc.capturedObjects.length + movedObjects.length;
  const structureTotal = (aDoc.structures?.length ?? 0) + movedStructures.length;
  const openingTotal = keptOpenings.length + movedOpenings.length;
  const structureOpeningTotal = (aDoc.structureOpenings?.length ?? 0) + movedStructureOpenings.length;
  if (
    (movedObjects.length > 0 && objectTotal > MERGE_MAX_OBJECTS) ||
    (movedStructures.length > 0 && structureTotal > MAX_STRUCTURES) ||
    (movedOpenings.length > 0 && openingTotal > MERGE_MAX_OPENINGS) ||
    (movedStructureOpenings.length > 0 && structureOpeningTotal > MERGE_MAX_STRUCTURE_OPENINGS)
  ) {
    return fail('MERGE_TOO_LARGE', {
      objects: objectTotal,
      maxObjects: MERGE_MAX_OBJECTS,
      structures: structureTotal,
      maxStructures: MAX_STRUCTURES,
      openings: openingTotal,
      maxOpenings: MERGE_MAX_OPENINGS,
      structureOpenings: structureOpeningTotal,
      maxStructureOpenings: MERGE_MAX_STRUCTURE_OPENINGS,
    });
  }

  // ── designs: an empty design never blocks (owner answer 1) ──
  if (b.hasLiveItemsDesign) return fail('ROOM_HAS_DESIGN', { roomId: b.roomId, name: b.name });
  // CLIP leaves A's floor alone, so A's design only blocks when an opening is put on its wall; UNION changes the floor, so it always blocks.
  if (a.hasLiveItemsDesign && (movedOpenings.length > 0 || mode === 'UNION')) return fail('ROOM_HAS_DESIGN', { roomId: a.roomId, name: a.name });

  // ── zones ──
  const aZones: readonly RoomZone[] = aDoc.zones ?? [];
  // UNION: A's zones keep their stored outline (a `split` would be derived again on the new floor and grow into B, as B's own zones are cut loose below).
  let zones: RoomZone[] = aZones.map((z): RoomZone => {
    if (!union || !z.split) return z;
    const { split: _split, ...rest } = z;
    return rest;
  });
  const zoneId = `zm_${b.spaceId}`;
  const zoneName = (options.zoneName?.trim() || b.name.trim() || 'Zone').slice(0, 40).trim();
  let zoneSkipped: ZoneSkipReason | undefined;
  let zoneSkippedReason: string | undefined;
  const skip = (reason: ZoneSkipReason, text?: string) => {
    zoneSkipped = reason;
    zoneSkippedReason = text;
  };
  if (aZones.length >= ZONE_LIMITS.maxZones) skip('ZONE_LIMIT');
  else {
    let ring: Vec2[] | null = null;
    let pieces = 0;
    try {
      const before = intersectRings(roundRing(floor), roundRing(bRing));
      const rest = opened(differenceMulti(before, ...aZones.map((z): MultiPoly2 => [[roundRing(z.polygon)]])));
      pieces = rest.length;
      if (rest.length === 1 && rest[0]!.length === 1) ring = cleanRing(rest[0]![0]!);
      else if (rest.length === 1) pieces = 2; // a hole
    } catch {
      skip('INVALID', 'The zone could not be computed.');
    }
    if (!zoneSkipped) {
      if (pieces === 0) skip('TOO_SMALL');
      else if (!ring) skip('NOT_ONE_PIECE');
      else if (polygonArea(ring) < ZONE_LIMITS.minArea - 1e-6) skip('TOO_SMALL');
      else if (minAreaRect(ring).width < ZONE_LIMITS.minWidth - 1e-6) skip('TOO_NARROW');
      else {
        const checked = validateZones(floor, [...zones, { id: zoneId, name: zoneName, roomType: b.roomType === 'TERRACE' || b.roomType === 'GARDEN' ? null : b.roomType, polygon: ring, source: 'USER' }]);
        if (checked.ok) zones = checked.zones;
        else skip('INVALID', checked.reason);
      }
    }
  }

  // B's own zones: free polygons in A's frame, clipped to A's floor, appended while they still validate (the new zone covers
  // B, so they survive only when it was skipped).
  const bOwn = (bDoc.zones ?? []).map((z): RoomZone => {
    const { split: _split, ...rest } = z;
    return { ...rest, polygon: z.polygon.map((p) => toA(p)) };
  });
  let keptFromB = 0;
  if (bOwn.length > 0 && zones.length < ZONE_LIMITS.maxZones) {
    const clipped = clipZonesToFloor(floor, bOwn).zones;
    const zoneIds = new Set(zones.map((z) => z.id));
    for (const z of clipped) {
      const id = zoneIds.has(z.id) ? mintUnique(mint, zoneIds) : (zoneIds.add(z.id), z.id);
      const next = validateZones(floor, [...zones, { ...z, id }]);
      if (next.ok) {
        zones = next.zones;
        keptFromB++;
      }
    }
  }

  // ── the document ──
  const document: RoomDocument = {
    ...aDoc,
    openings: [...keptOpenings, ...movedOpenings],
    capturedObjects: [...aDoc.capturedObjects, ...movedObjects],
  };
  if (union) {
    document.floorPolygon = union.ring.map((p) => [p[0], p[1]] as Vec2);
    if (union.walls) document.walls = union.walls;
    if (union.surfaceColors) document.surfaceColors = union.surfaceColors;
    else delete document.surfaceColors;
    // A's step areas keep their old outline: re-deriving a `split`/`bandSplit` on the union would grow them into B.
    const freeze = <T extends { split?: unknown; bandSplit?: unknown }>(a: T): T => {
      if (!a.split && !a.bandSplit) return a;
      const { split: _s, bandSplit: _b, ...rest } = a;
      return rest as unknown as T;
    };
    document.raisedAreas = aDoc.raisedAreas.map(freeze);
    document.ceilingAreas = aDoc.ceilingAreas.map(freeze);
  }
  if (aDoc.structures !== undefined || movedStructures.length > 0) document.structures = [...(aDoc.structures ?? []), ...movedStructures];
  if (aDoc.structureOpenings !== undefined || movedStructureOpenings.length > 0) document.structureOpenings = [...(aDoc.structureOpenings ?? []), ...movedStructureOpenings];
  if (aDoc.zones !== undefined || zones.length > 0) document.zones = zones;

  const zoneRow = zones.some((z) => z.id === zoneId) ? zoneAreas(document).zones.find((z) => z.id === zoneId) : undefined;
  const mergedObjects = document.capturedObjects;
  const nA = aDoc.capturedObjects.length;
  const duplicates = capturedPairOverlaps(mergedObjects).filter((p) => p.duplicate && p.small < nA !== p.other < nA).length;
  const ceilingWarning = Math.abs(aDoc.ceilingHeight - bDoc.ceilingHeight) > MERGE_THRESHOLDS.heightWarn + EPS;

  const summary: MergeSummary = {
    intoSpaceId: a.spaceId,
    removedSpaceId: b.spaceId,
    zone: zoneRow ? { id: zoneId, name: zoneName, area: zoneRow.area } : null,
    ...(zoneSkipped ? { zoneSkipped } : {}),
    ...(zoneSkippedReason ? { zoneSkippedReason } : {}),
    clippedArea: union ? 0 : cls.outside,
    floorDelta,
    ...(ceilingWarning ? { ceilingChange: { from: bDoc.ceilingHeight, to: aDoc.ceilingHeight } } : {}),
    ceilingWarning,
    moved: { objects: movedObjects.length, structures: movedStructures.length, structureOpenings: movedStructureOpenings.length, openings: movedOpenings.length },
    dropped: { openings: droppedOpenings, structures: droppedStructures, structureOpenings: droppedStructureOpenings },
    matchedOpenings: matched,
    duplicates,
    bZones: { kept: keptFromB, dropped: bOwn.length - keptFromB },
    mergedHasCapturedStair: hasCapturedStairs(mergedObjects),
    mode,
    newArea: polygonArea(floor as Vec2[]),
    edgesChanged: union?.edgesChanged ?? 0,
    openingsReattached: union?.reattached ?? 0,
    openingsDropped: union?.droppedOpenings ?? 0,
    coloursLost: union?.coloursLost ?? 0,
  };
  return { ok: true, document, openingIdMap, summary };
}
