import { deriveSplitRegion, minAreaRect, pointInPolygon, polygonArea, validateRaisedAreas } from '@keyif/scene-engine';
import type { AreaSplit, RaisedArea, Vec2 } from '@keyif/scene-schema';
import { hintThresholds } from './hintThresholds';
import { isLevelObject, levelArea, levelFromFootprint, type LevelState } from './levels';
import { rebasedCeiling } from './rebase';
import { boundaryDistance, buildStepPolygon, roundRoom, segmentDistance, validatedPolygonArea, type StepBuild } from './polygonStep';
import type { CaptureArchitecture, CaptureFloorEdge, CaptureFloorLevels, CaptureFloorRegion, CaptureMeta, CaptureResult, CaptureRoomInput } from './types';

/**
 * LV-3 part 1: measured floor candidates from `architecture.floor` (pure TypeScript, memory only). Values marked † come from
 * LV-1 / LV-2a and may move after the owner's device acceptance.
 */
export const floorThresholds = {
  /** Section families this code reads (`analysis` of the floor section). */
  analysisFamily: /^lv2-\d+$/,
  /** A step line end within this distance of the wall chord end still reaches the wall †. */
  splitEndTolerance: 0.10,
  /** The split polygon must overlap the measured region at least this much (IoU) †. */
  splitIou: 0.85,
  /** A wall-attached rectangle: axis-aligned within this angle, filling at least this share of its bounding box †. */
  rectAxisDegrees: 5,
  rectFill: 0.85,
  /** Provisional: a candidate smaller than this (depth from its wall or chord, area) is measured only. */
  drawableMinDepth: 0.30,
  drawableMinArea: 0.25,
  /** An edge observed below this share asks for a rescan †. */
  edgeObserved: 0.5,
  /** A stairs box whose footprint was observed at least this much and lies flat within `boxFlat` of the base is vetoed †. */
  boxObserved: 0.6,
  boxFlat: 0.03,
  boxMatchDistance: 0.3,
  /** Share of a box footprint under a depth region that counts as overlapping †. */
  boxOverlap: 0.15,
  /**
   * The base lies this far below RoomPlan's floor before the floor is re-based †. L1 -3.5 cm, L2 -5.0 cm (one room), flat bedroom L5 +1.6 cm, noise 8-9 mm: the offset
   * scatters about 2 cm between scans, so 3.5 cm cannot be told from a grid-zero bias.
   */
  rebaseMin: 0.05,
  /** From here down to `rebaseMin` nothing is re-based, and a candidate whose height is that offset over more than half the room is LOW †. */
  lowBandMin: 0.03,
  /** A base more than this ABOVE RoomPlan's floor ignores the block whole (no re-base exists for it) †. */
  ignoreAbove: 0.03,
  /** Polygon candidate (Rev 3): an end this close to the room outline or to its obstacle face reached it †. */
  endReach: 0.10,
  faceMin: 0.5,
  faceAxisDegrees: 3,
  /** Observed base floor inside a candidate: an unexplained patch of at least this area that survives an erosion by this band †. */
  baseFloorMin: 0.5,
  baseFloorBand: 0.15,
  /** The share of the measured region that may lie outside a polygon candidate (outline slack of about 1 cm). */
  regionOutside: 0.03,
  /** A snapped edge (LV-2 Rev 8) may have moved up to this far (`SNAP_SHIFT_MAX_M`): measured cells in that band beside the snapped line are not held against the candidate †. */
  snapBand: 0.5,
  /** A long thin unexplained patch (no 35 cm core) is observed base floor too: diagonal of its box at least this long and area at least this large †. */
  stripLength: 1.0,
  stripArea: 0.15,
  /** Only leftover further than this from the candidate's outline counts for the strip rule (margins along walls and risers are outline slack) (provisional). */
  stripClearance: 0.30,
  /** Acceptance grid cost: above `gridCoarseArea` the grid is sampled at 10 cm, above `gridMaxArea` it is skipped and the candidate stays measured only (provisional). */
  gridCoarseArea: 60,
  gridMaxArea: 200,
  /** A stairs box a region overlaps whose top is this close to the region's elevation is a tread of the measured step, never an obstacle (§14). */
  treadTopTolerance: 0.10,
  /** Validator range of a raised area. */
  elevationMin: 0.02,
  elevationMax: 1.0,
} as const;

export type FloorCandidateReason = 'shape' | 'range' | 'size' | 'size' | 'outside' | 'headroom' | 'height' | 'homeRebase';

export interface FloorCandidate {
  /** Index in `architecture.floor.regions`. */
  regionIndex: number;
  /** The measured elevation above the base, to the centimetre (m); may be outside the offered range. */
  elevation: number;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  area: number;
  /** The measured outline (room frame). */
  polygon: Vec2[];
  holes: Vec2[][];
  /** An edge of the region was observed under 50 %: the card asks for a rescan. */
  edgeUnobserved: boolean;
  /** Representable by the room editor; only the first drawable candidate is `proposed`, the rest are listed as measured heights. */
  drawable: boolean;
  reason?: FloorCandidateReason;
  shape?: 'split' | 'wall' | 'polygon';
  /** `wall`: today's wall-attached rectangle (`enabled` is always false: nothing is added without a tap). */
  level?: LevelState;
  /** `split`: the step line, ends on the walls, to the centimetre. */
  split?: AreaSplit;
  /** The raised area as it would be sent (a split area carries no polygon; the server derives it). */
  raised?: RaisedArea;
  /** `split`: the region the engine derives from the line (room frame). */
  splitPolygon?: Vec2[];
  /** `polygon`: the step line and obstacle ends the free polygon was built from (the card's swap-side rebuilds from it). */
  build?: StepBuild;
  /** Metres the room's floor moves down when the person confirms this candidate (0: none). */
  rebase: number;
  /** The region is not joined to the base by a riser of at most 45 cm (LV-2 `reachable`): kept, listed last, never proposed first. */
  unreachable?: true;
  proposed: boolean;
}

/** What `rebaseInput` needs to redo the normalizer's clamps; recorded only when a re-base is possible. */
export interface RebaseBasis {
  /** The unclamped median wall height, and the ceiling height the normalizer built from it. */
  ceilingMedian: number;
  ceilingHeight: number;
}

export interface FloorCandidates {
  analysis: string;
  /** The base minus RoomPlan's floor, m (negative: the base lies lower). */
  baseOffset: number;
  /** Proposal first, then the other drawable candidates, then the measured-only ones. */
  candidates: FloorCandidate[];
  proposal?: FloorCandidate;
  /** Indices into `input.capturedObjects`: flat stairs boxes (no candidate, no LEVEL_CHANGE hint). */
  vetoed: number[];
  /** Stairs boxes a depth region overlaps: the depth candidate replaces them and, once confirmed, they leave the raised area as objects. */
  converted: number[];
  /** Stairs boxes the depth scan did not observe: today's box candidate, LOW. */
  unobserved: number[];
  /** Ramps seen: one information line, never a candidate. */
  ramps: number;
  rebaseBasis?: RebaseBasis;
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const isPoint = (p: unknown): p is Vec2 => Array.isArray(p) && p.length === 2 && finite(p[0]) && finite(p[1]);
const isRing = (r: unknown, min = 3, max = 64): r is Vec2[] => Array.isArray(r) && r.length >= min && r.length <= max && r.every(isPoint);
const cm = (value: number) => Math.round(value * 100) / 100;

const END_KINDS = ['observed', 'wall', 'obstacle', 'stopped'];
const isFace = (f: unknown) => Array.isArray(f) && f.length === 2 && isPoint(f[0]) && isPoint(f[1]);
/** Rev 6/8 edge fields are optional; when present they must be well formed (else the block is ignored whole, like any malformed number). */
function validEdgeExtras(e: CaptureFloorEdge) {
  return (e.endKinds === undefined || (Array.isArray(e.endKinds) && e.endKinds.length === 2 && e.endKinds.every((k) => END_KINDS.includes(k))))
    && (e.obstacleFace === undefined || isFace(e.obstacleFace))
    && (e.obstacleFaces === undefined || (Array.isArray(e.obstacleFaces) && e.obstacleFaces.length === 2 && e.obstacleFaces.every((f) => f === null || isFace(f))))
    && (e.obstacleType === undefined || e.obstacleType === 'wall' || e.obstacleType === 'stairs');
}

function validRegion(region: unknown): region is CaptureFloorRegion {
  const r = region as CaptureFloorRegion;
  return !!r && typeof r === 'object' && finite(r.elevation) && finite(r.area) && isRing(r.polygon)
    && Array.isArray(r.holes) && r.holes.length <= 4 && r.holes.every((h) => isRing(h, 3, 32))
    && Array.isArray(r.edges) && r.edges.length <= 8 && r.edges.every((e) => e && isPoint(e.a) && isPoint(e.b) && finite(e.observed) && finite(e.toElevation) && validEdgeExtras(e))
    && typeof r.reachable === 'boolean' && ['HIGH', 'MEDIUM', 'LOW'].includes(r.confidence);
}

/**
 * The `architecture.floor` section when the normalizer may use it: block version 1, the processed frame, a known section
 * family, a placed floor (the wall fit applied) and well-formed numbers. Anything else is ignored whole, never an error.
 */
export function usableFloor(raw: CaptureResult): { architecture: CaptureArchitecture; floor: CaptureFloorLevels } | null {
  if (raw.version !== 2) return null;
  const architecture = raw.architecture;
  if (!architecture || architecture.version !== 1 || architecture.frame !== 'processed') return null;
  const applied = architecture.alignment?.applied;
  // The extractors emit `live` | `processed` | `none`; `none` and anything else is unaligned and ignores the block whole.
  if (applied !== 'live' && applied !== 'processed') return null;
  const floor = architecture.floor;
  if (!floor || typeof floor.analysis !== 'string' || !floorThresholds.analysisFamily.test(floor.analysis)) return null;
  // A base more than 3 cm ABOVE RoomPlan's floor would put every elevation off by that much and has no re-base: the block is ignored whole.
  if (floor.unplaced || !finite(floor.baseOffset) || floor.baseOffset > floorThresholds.ignoreAbove
    || !Array.isArray(floor.ramps) || floor.ramps.length > 4 || !floor.ramps.every((r) => r && isRing(r.polygon, 3, 32) && finite(r.low) && finite(r.high))
    || !Array.isArray(floor.unknown) || floor.unknown.length > 8 || !floor.unknown.every((u) => isRing(u, 3, 32))
    || !Array.isArray(floor.regions) || floor.regions.length > 8
    || !floor.regions.every(validRegion) || !Array.isArray(floor.boxChecks) || floor.boxChecks.length > 12
    || !floor.boxChecks.every((b) => b && isPoint(b.centre) && finite(b.observed) && (b.elevation === null || finite(b.elevation)))) return null;
  return { architecture, floor };
}

/** Region polygons, edges and box centres through the normalizer's rotation and shift, exactly as objects go (heights stay). */
export function transformFloor(floor: CaptureFloorLevels, toRoom: (p: Vec2) => Vec2): CaptureFloorLevels {
  const ring = (r: Vec2[]) => r.map(toRoom);
  return {
    ...floor,
    regions: floor.regions.map((region) => ({
      ...region, polygon: ring(region.polygon), holes: region.holes.map(ring),
      edges: region.edges.map((edge) => ({
        ...edge, a: toRoom(edge.a), b: toRoom(edge.b),
        ...(edge.obstacleFace ? { obstacleFace: [toRoom(edge.obstacleFace[0]), toRoom(edge.obstacleFace[1])] as [Vec2, Vec2] } : {}),
        ...(edge.obstacleFaces ? { obstacleFaces: edge.obstacleFaces.map((f) => f && [toRoom(f[0]), toRoom(f[1])]) as CaptureFloorEdge['obstacleFaces'] } : {}),
      })),
    })),
    ramps: floor.ramps.map((ramp) => ({ ...ramp, polygon: ring(ramp.polygon) })),
    unknown: floor.unknown.map(ring),
    boxChecks: floor.boxChecks.map((check) => ({ ...check, centre: toRoom(check.centre) })),
  };
}

const inRegion = (p: Vec2, polygon: readonly Vec2[], holes: readonly Vec2[][]) =>
  pointInPolygon(p, polygon) && !holes.some((hole) => pointInPolygon(p, hole));

/** IoU of two regions with holes by sampling cells over the union box (robust for any simple outline; about 1 cm of accuracy). */
export function regionIou(a: { polygon: readonly Vec2[]; holes?: readonly Vec2[][] }, b: { polygon: readonly Vec2[]; holes?: readonly Vec2[][] }): number {
  const xs = [...a.polygon, ...b.polygon].map((p) => p[0]);
  const zs = [...a.polygon, ...b.polygon].map((p) => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs);
  const step = Math.max(0.02, Math.sqrt(((maxX - minX) * (maxZ - minZ)) / 40000));
  let both = 0, either = 0;
  for (let x = minX + step / 2; x < maxX; x += step) {
    for (let z = minZ + step / 2; z < maxZ; z += step) {
      const inA = inRegion([x, z], a.polygon, a.holes ?? []);
      const inB = inRegion([x, z], b.polygon, b.holes ?? []);
      if (inA && inB) both++;
      if (inA || inB) either++;
    }
  }
  return either ? both / either : 0;
}

const centroid = (polygon: readonly Vec2[]): Vec2 => {
  let a = 0, cx = 0, cz = 0;
  polygon.forEach((p, i) => {
    const q = polygon[(i + 1) % polygon.length]!;
    const cross = p[0] * q[1] - q[0] * p[1];
    a += cross; cx += (p[0] + q[0]) * cross; cz += (p[1] + q[1]) * cross;
  });
  return Math.abs(a) < 1e-12 ? polygon[0]! : [cx / (3 * a), cz / (3 * a)];
};

/** Split: the longest edge against the base whose line reaches two walls and whose derived region overlaps the measurement. */
function fitSplit(region: CaptureFloorRegion, input: CaptureRoomInput) {
  const edges = region.edges.filter((edge) => Math.abs(edge.toElevation) <= 0.015)
    .sort((x, y) => Math.hypot(y.b[0] - y.a[0], y.b[1] - y.a[1]) - Math.hypot(x.b[0] - x.a[0], x.b[1] - x.a[1]));
  const edge = edges[0];
  if (!edge) return null;
  const c = centroid(region.polygon);
  const cross = (edge.b[0] - edge.a[0]) * (c[1] - edge.a[1]) - (edge.b[1] - edge.a[1]) * (c[0] - edge.a[0]);
  const side: 1 | -1 = cross >= 0 ? 1 : -1;
  const first = deriveSplitRegion(input.floorPolygon, { a: edge.a, b: edge.b, side });
  if (!first.ok) return null;
  const [p, q] = first.cut;
  const d = (u: Vec2, v: Vec2) => Math.hypot(u[0] - v[0], u[1] - v[1]);
  const straight = d(edge.a, p) + d(edge.b, q) <= d(edge.a, q) + d(edge.b, p);
  const [pa, pb] = straight ? [p, q] : [q, p];
  if (d(edge.a, pa) > floorThresholds.splitEndTolerance + 1e-9 || d(edge.b, pb) > floorThresholds.splitEndTolerance + 1e-9) return null;
  // Ends snapped to the walls they hit (the chord), kept to the centimetre; the side is the measured region's.
  const a: Vec2 = [cm(pa[0]), cm(pa[1])];
  const b: Vec2 = [cm(pb[0]), cm(pb[1])];
  const split: AreaSplit = { a, b, side: (((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) >= 0 ? 1 : -1) };
  const derived = deriveSplitRegion(input.floorPolygon, split);
  if (!derived.ok || regionIou({ polygon: derived.polygon }, { polygon: region.polygon, holes: region.holes }) < floorThresholds.splitIou) return null;
  return { split, polygon: derived.polygon };
}

/** Wall-attached rectangle: axis-aligned to the room, filling its bounding box, touching a wall. */
function fitRectangle(region: CaptureFloorRegion, input: CaptureRoomInput, elevation: number): LevelState | null {
  const rect = minAreaRect(region.polygon);
  const angle = Math.abs(rect.angle * 180 / Math.PI);
  if (Math.min(angle, Math.abs(angle - 90)) > floorThresholds.rectAxisDegrees + 1e-9) return null;
  const xs = region.polygon.map((p) => p[0]), zs = region.polygon.map((p) => p[1]);
  const minX = Math.min(...xs), minZ = Math.min(...zs);
  const width = Math.max(...xs) - minX, depth = Math.max(...zs) - minZ;
  const filled = polygonArea(region.polygon) - region.holes.reduce((sum, hole) => sum + polygonArea(hole), 0);
  if (!(width > 0 && depth > 0) || filled / (width * depth) < floorThresholds.rectFill) return null;
  return levelFromFootprint(input, { x: minX, z: minZ, width, depth }, elevation, 0.01);
}

const rank = { HIGH: 0, MEDIUM: 1, LOW: 2 } as const;

/** What the polygon candidate checks against beyond its own region (all in the room frame). */
interface PolygonContext {
  floor: CaptureFloorLevels;
  /** Indices of stairs boxes the veto removed; `suggested` objects never count as obstacles. */
  vetoed: readonly number[];
  objectMeta: CaptureMeta['objects'];
  roomMm: Vec2[];
}

const lineSide = (line: { a: Vec2; b: Vec2 }, p: Vec2) => (((line.b[0] - line.a[0]) * (p[1] - line.a[1]) - (line.b[1] - line.a[1]) * (p[0] - line.a[0])) >= 0 ? 1 : -1);
const unit = (a: Vec2, b: Vec2): Vec2 => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
const angleBetween = (u: Vec2, v: Vec2) => Math.acos(Math.min(1, Math.abs(u[0] * v[0] + u[1] * v[1]))) * 180 / Math.PI;

/** The corners of an object's footprint (`insideBox` convention). */
function footprintOf(object: CaptureRoomInput['capturedObjects'][number]): Vec2[] {
  const cos = Math.cos(object.rotationY), sin = Math.sin(object.rotationY);
  return ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([sx, sz]) => {
    const u = sx * object.width / 2, v = sz * object.depth / 2;
    return [object.position.x + u * cos + v * sin, object.position.z - u * sin + v * cos] as Vec2;
  });
}

/** A stairs box whose footprint edge carries the face (both ends within 5 cm); its index, or -1. */
function boxOfFace(face: readonly [Vec2, Vec2], input: CaptureRoomInput): number {
  return input.capturedObjects.findIndex((object) => {
    if (!isLevelObject(object)) return false;
    const rect = footprintOf(object);
    return rect.some((p, i) => { const q = rect[(i + 1) % 4]!; return segmentDistance(face[0], p, q) <= 0.05 && segmentDistance(face[1], p, q) <= 0.05; });
  });
}

/**
 * Rev 3 acceptance: the measured region lies inside the candidate (to about 1 cm) and the rest of the candidate holds no OBSERVED BASE FLOOR. The block lists no
 * base cells, so that is what no other class explains: not the region, not an unknown patch, a RoomPlan object footprint, another level, or a ramp; an
 * unexplained patch counts when it is at least `baseFloorMin` m2 and survives an erosion by `baseFloorBand` (slivers along walls and risers do not).
 */
export function acceptPolygon(candidate: readonly Vec2[], region: CaptureFloorRegion, input: CaptureRoomInput, ctx: PolygonContext, otherRegions: readonly CaptureFloorRegion[], snapped?: { a: Vec2; b: Vec2; side: 1 | -1 }): boolean {
  // Large candidates are sampled at 10 cm (the 5 cm grid grows with the area); beyond `gridMaxArea` the grid is skipped: measured only.
  const candidateArea = polygonArea(candidate);
  if (candidateArea > floorThresholds.gridMaxArea) return false;
  const step = candidateArea > floorThresholds.gridCoarseArea ? 0.10 : 0.05;
  // `side` is the keep side already computed from the measured region (the vertex mean can lie on the wrong side of a non-convex room).
  const keepSide = snapped?.side ?? 0;
  const xs = [...candidate, ...region.polygon].map((p) => p[0]), zs = [...candidate, ...region.polygon].map((p) => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs);
  const footprints = input.capturedObjects.map((o, i) => ({ o, i })).filter(({ o, i }) => o.visible && !ctx.objectMeta[i]?.suggested).map(({ o }) => footprintOf(o));
  const explained = (p: Vec2) =>
    ctx.floor.unknown.some((ring) => pointInPolygon(p, ring)) || ctx.floor.ramps.some((ramp) => pointInPolygon(p, ramp.polygon))
    || otherRegions.some((r) => pointInPolygon(p, r.polygon)) || footprints.some((rect) => pointInPolygon(p, rect));
  const key = (i: number, j: number) => i * 100000 + j;
  const left = new Set<number>();
  let regionPoints = 0, regionOutside = 0;
  for (let i = 0; minX + (i + 0.5) * step < maxX; i++) {
    for (let j = 0; minZ + (j + 0.5) * step < maxZ; j++) {
      const p: Vec2 = [minX + (i + 0.5) * step, minZ + (j + 0.5) * step];
      const inRegion = pointInPolygon(p, region.polygon) && !region.holes.some((h) => pointInPolygon(p, h));
      const inCandidate = pointInPolygon(p, candidate);
      // The snapped line may sit up to the snap shift from the true edge, on either side of it.
      const nearSnap = snapped && segmentDistance(p, snapped.a, snapped.b) <= floorThresholds.snapBand;
      if (inRegion) {
        regionPoints++;
        if (!inCandidate && !(nearSnap && lineSide(snapped!, p) !== keepSide)) regionOutside++;
      }
      else if (inCandidate && !explained(p) && !(nearSnap && lineSide(snapped!, p) === keepSide)) left.add(key(i, j));
    }
  }
  if (regionPoints === 0 || regionOutside / regionPoints > floorThresholds.regionOutside) return false;
  const band = Math.round(floorThresholds.baseFloorBand / step);
  const solid = (i: number, j: number) => { for (let a = -band; a <= band; a++) for (let b = -band; b <= band; b++) if (!left.has(key(i + a, j + b))) return false; return true; };
  const seen = new Set<number>();
  for (const start of left) {
    if (seen.has(start)) continue;
    const stack = [start]; seen.add(start);
    let cells = 0, thick = false, inner = 0, loI = Infinity, hiI = -Infinity, loJ = Infinity, hiJ = -Infinity;
    while (stack.length) {
      const k = stack.pop()!;
      cells++;
      const i = Math.round(k / 100000), j = k - i * 100000;
      // Only leftover well inside the outline counts for the strip rule: margins along the walls and risers are outline slack, not a strip.
      if (boundaryDistance([minX + (i + 0.5) * step, minZ + (j + 0.5) * step], candidate) > floorThresholds.stripClearance) {
        inner++; loI = Math.min(loI, i); hiI = Math.max(hiI, i); loJ = Math.min(loJ, j); hiJ = Math.max(hiJ, j);
      }
      if (!thick && solid(i, j)) thick = true;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const n = key(i + di, j + dj);
        if (left.has(n) && !seen.has(n)) { seen.add(n); stack.push(n); }
      }
    }
    const patchArea = cells * step * step;
    if (thick && patchArea >= floorThresholds.baseFloorMin) return false;
    // A long thin leftover (a stair hall strip) has no 35 cm core, yet it is observed base floor: refused whatever the erosion says.
    const length = inner ? Math.hypot((hiI - loI + 1) * step, (hiJ - loJ + 1) * step) : 0;
    if (length >= floorThresholds.stripLength && inner * step * step >= floorThresholds.stripArea) return false;
  }
  return true;
}

/**
 * Rev 3 §14.2: a free polygon for a straight step edge whose ends each reached a wall or an obstacle face (stairs box or wall of at least 0.5 m, in the room's
 * axes, not a vetoed or suggested box). Null when anything fails: the candidate stays measured only.
 */
function fitPolygon(region: CaptureFloorRegion, input: CaptureRoomInput, ctx: PolygonContext, otherRegions: readonly CaptureFloorRegion[], elevation: number, ceilingHeight: number) {
  const edge = [...region.edges].filter((e) => Math.abs(e.toElevation) <= 0.015)
    .sort((x, y) => Math.hypot(y.b[0] - y.a[0], y.b[1] - y.a[1]) - Math.hypot(x.b[0] - x.a[0], x.b[1] - x.a[1]))[0];
  if (!edge || !edge.endKinds) return null;
  const d = unit(edge.a, edge.b);
  const wallDirs: Vec2[] = ctx.roomMm.map((p, i) => [p, ctx.roomMm[(i + 1) % ctx.roomMm.length]!] as const)
    .filter(([p, q]) => Math.hypot(q[0] - p[0], q[1] - p[1]) >= 1).map(([p, q]) => unit(p, q));
  const faces = [edge.obstacleFaces?.[0] ?? null, edge.obstacleFaces?.[1] ?? null];
  const ends: Vec2[] = [], usedFaces: [Vec2, Vec2][] = [];
  for (const [i, p] of ([edge.a, edge.b] as Vec2[]).entries()) {
    const kind = edge.endKinds[i];
    if (kind === 'wall') {
      if (boundaryDistance(p, ctx.roomMm) > floorThresholds.endReach) return null;
      continue;
    }
    if (kind !== 'obstacle') return null;
    const face = faces[i] ?? (edge.obstacleFace && segmentDistance(p, edge.obstacleFace[0], edge.obstacleFace[1]) <= floorThresholds.endReach ? edge.obstacleFace : null);
    if (!face || segmentDistance(p, face[0], face[1]) > floorThresholds.endReach) return null;
    if (Math.hypot(face[1][0] - face[0][0], face[1][1] - face[0][1]) < floorThresholds.faceMin - 1e-9) return null;
    const f = unit(face[0], face[1]);
    // Orthogonal faces only: along a room axis, and collinear with or perpendicular to the edge.
    const alongEdge = angleBetween(d, f);
    if (!wallDirs.some((w) => angleBetween(w, f) <= floorThresholds.faceAxisDegrees + 1e-9)) return null;
    if (!(alongEdge <= floorThresholds.faceAxisDegrees + 1e-9 || alongEdge >= 90 - floorThresholds.faceAxisDegrees - 1e-9)) return null;
    if (edge.obstacleType === 'stairs' || !edge.obstacleType) {
      const box = boxOfFace(face, input);
      if (box >= 0 ? ctx.vetoed.includes(box) || ctx.objectMeta[box]?.suggested || isTreadOf(input.capturedObjects[box]!, region) : edge.obstacleType === 'stairs') return null;
    }
    ends.push(p);
    usedFaces.push([face[0], face[1]]);
  }
  // The keep side: where the measured region's area lies (majority of a coarse sample, so an irregular outline cannot flip it).
  let votes = 0;
  const bx = region.polygon.map((p) => p[0]), bz = region.polygon.map((p) => p[1]);
  for (let x = Math.min(...bx) + 0.05; x < Math.max(...bx); x += 0.1) for (let z = Math.min(...bz) + 0.05; z < Math.max(...bz); z += 0.1) {
    const p: Vec2 = [x, z];
    if (pointInPolygon(p, region.polygon) && !region.holes.some((h) => pointInPolygon(p, h))) votes += ((edge.b[0] - edge.a[0]) * (p[1] - edge.a[1]) - (edge.b[1] - edge.a[1]) * (p[0] - edge.a[0])) >= 0 ? 1 : -1;
  }
  const build: StepBuild = { a: edge.a, b: edge.b, side: votes >= 0 ? 1 : -1, ends, faces: usedFaces };
  const raw = buildStepPolygon(ctx.roomMm, build);
  if (!raw) return null;
  const checked = validatedPolygonArea(ctx.roomMm, ceilingHeight, raw, elevation);
  if (!checked) return null;
  if (!acceptPolygon(checked.polygon, region, input, ctx, otherRegions, edge.snapped ? { a: edge.a, b: edge.b, side: build.side } : undefined)) return null;
  return { polygon: checked.polygon, raised: checked.area, build, chord: Math.hypot(edge.b[0] - edge.a[0], edge.b[1] - edge.a[1]) };
}

function candidateOf(region: CaptureFloorRegion, regionIndex: number, input: CaptureRoomInput, rebase: number, ceilingHeight: number, ctx: PolygonContext, otherRegions: readonly CaptureFloorRegion[]): FloorCandidate {
  const elevation = cm(region.elevation);
  const base: FloorCandidate = {
    regionIndex, elevation, confidence: region.confidence, area: region.area, polygon: region.polygon, holes: region.holes,
    edgeUnobserved: region.edges.some((edge) => edge.observed < floorThresholds.edgeObserved), drawable: false, rebase: 0, proposed: false,
    ...(region.reachable ? {} : { unreachable: true as const }),
  };
  if (!(elevation >= floorThresholds.elevationMin - 1e-9 && elevation <= floorThresholds.elevationMax + 1e-9)) return { ...base, reason: 'range' };
  const split = fitSplit(region, input);
  let raised: RaisedArea | undefined, shape: 'split' | 'wall' | 'polygon' | undefined, level: LevelState | undefined, polygon: Vec2[] | undefined;
  let build: StepBuild | undefined, chordLength: number | undefined;
  if (split) {
    shape = 'split';
    polygon = split.polygon.map(([x, z]) => [Math.round(x * 1e6) / 1e6, Math.round(z * 1e6) / 1e6] as Vec2);
    const xs = polygon.map((p) => p[0]), zs = polygon.map((p) => p[1]);
    const x = Math.min(...xs), z = Math.min(...zs);
    raised = { id: 'r-0', x, z, width: Math.max(...xs) - x, depth: Math.max(...zs) - z, elevation, split: split.split };
  } else {
    const wall = fitRectangle(region, input, elevation);
    if (wall) {
      shape = 'wall';
      level = wall;
      const area = levelArea(input, wall);
      raised = area ?? undefined;
    }
  }
  // Rev 3: neither a wall-to-wall split nor a wall rectangle: a free polygon from a straight edge that ends on walls and obstacles.
  if (!shape) {
    // The engine's polygon helpers may throw on odd input: any failure leaves the candidate measured only.
    const attempt = () => { try { return fitPolygon(region, input, ctx, otherRegions, elevation, ceilingHeight); } catch { return null; } };
    const fitted = attempt();
    if (fitted) { shape = 'polygon'; raised = fitted.raised; polygon = fitted.polygon; build = fitted.build; chordLength = fitted.chord; }
  }
  if (!shape || !raised) return { ...base, reason: 'shape' };
  // Too small to be a step the person can confirm (depth from the wall or chord, area): measured only.
  const areaOf = polygon ? polygonArea(polygon) : raised.width * raised.depth;
  const chord = chordLength ?? (split ? Math.hypot(split.split.b[0] - split.split.a[0], split.split.b[1] - split.split.a[1]) : level!.length);
  if (areaOf < floorThresholds.drawableMinArea - 1e-9 || !(chord > 0) || areaOf / chord < floorThresholds.drawableMinDepth - 1e-9) return { ...base, shape, reason: 'size' };
  const issues = validateRaisedAreas({
    floorPolygon: build ? ctx.roomMm : input.floorPolygon, ceilingHeight,
    raisedAreas: [polygon ? { ...raised, polygon } : raised],
  });
  if (issues.length) {
    const code = issues[0]!.code;
    return { ...base, shape, reason: code === 'RAISED_AREA_OUTSIDE' ? 'outside' : code === 'RAISED_HEADROOM' ? 'headroom' : 'height' };
  }
  return { ...base, drawable: true, shape, raised, rebase,
    ...(level ? { level: { ...level, enabled: false, ...(rebase ? { rebase } : {}) } } : {}), ...(split ? { split: split.split, splitPolygon: split.polygon } : {}), ...(build ? { build } : {}) };
}

const sorted = (candidates: FloorCandidate[]): FloorCandidate[] => {
  const ordered = [...candidates].sort((a, b) => Number(b.drawable) - Number(a.drawable)
    || (a.drawable ? Number(!!a.unreachable) - Number(!!b.unreachable) || rank[a.confidence] - rank[b.confidence] || b.area - a.area : 0) || a.regionIndex - b.regionIndex);
  return ordered.map((candidate, index) => ({ ...candidate, proposed: index === 0 && candidate.drawable }));
};

/** A stairs box the measured step region overlaps (15 %) whose top is within 10 cm of the region's height: a tread of that step, not an obstacle (§14). */
export function isTreadOf(box: CaptureRoomInput['capturedObjects'][number], region: { polygon: Vec2[]; holes: Vec2[][]; elevation: number }): boolean {
  return isLevelObject(box) && Math.abs(box.position.y + box.height - region.elevation) <= floorThresholds.treadTopTolerance + 1e-9
    && boxOverlapsRegion(box, region as CaptureFloorRegion);
}

function boxOverlapsRegion(box: CaptureRoomInput['capturedObjects'][number], region: CaptureFloorRegion) {
  const cos = Math.cos(box.rotationY), sin = Math.sin(box.rotationY);
  const n = 7;
  let inside = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const u = ((i + 0.5) / n - 0.5) * box.width, v = ((j + 0.5) / n - 0.5) * box.depth;
      // Inverse of `insideBox`: local (u, v) back to the room frame.
      const p: Vec2 = [box.position.x + u * cos + v * sin, box.position.z - u * sin + v * cos];
      if (inRegion(p, region.polygon, region.holes)) inside++;
    }
  }
  return inside / (n * n) >= floorThresholds.boxOverlap;
}

/**
 * Candidates and stairs-box verdicts from the floor section in the room frame (`transformFloor` already applied).
 * `objectMeta` is the normalizer's, so suggested boxes are skipped as in the box path.
 */
export function deriveFloorCandidates(
  floor: CaptureFloorLevels,
  input: CaptureRoomInput,
  objectMeta: CaptureMeta['objects'],
  ceilingMedian?: number,
): FloorCandidates {
  const rebase = floor.baseOffset <= -floorThresholds.rebaseMin ? -floor.baseOffset : 0;
  // No rule deletes a region (LV-2 §5.11): an unreachable one stays, as a LOW candidate listed last.
  // A base 3-5 cm below is not re-based; a region as high as that offset over more than half the room may be the whole floor against a biased zero: LOW.
  const inBand = floor.baseOffset <= -floorThresholds.lowBandMin && floor.baseOffset > -floorThresholds.rebaseMin;
  const roomArea = polygonArea(input.floorPolygon);
  const biased = (region: CaptureFloorRegion) => inBand && Math.abs(region.elevation + floor.baseOffset) <= 0.01 + 1e-9 && region.area > roomArea / 2;
  const usable = floor.regions.map((region, index) => ({ region: region.reachable && !biased(region) ? region : { ...region, confidence: 'LOW' as const }, index }));
  const ceilingHeight = rebase ? rebasedCeiling(input.ceilingHeight, ceilingMedian, rebase) : input.ceilingHeight;
  const vetoed: number[] = [], converted: number[] = [], unobserved: number[] = [];
  const taken = new Set<number>();
  input.capturedObjects.forEach((object, index) => {
    if (!object.visible || objectMeta[index]?.suggested || !isLevelObject(object) || object.height >= hintThresholds.stairsLevelChangeMaxHeight
      || object.position.y + object.height <= hintThresholds.stairsBelowFloorMaxTop) return;
    const check = floor.boxChecks
      .map((entry, at) => ({ entry, at, distance: Math.hypot(entry.centre[0] - object.position.x, entry.centre[1] - object.position.z) }))
      .filter(({ at, distance }) => !taken.has(at) && distance <= floorThresholds.boxMatchDistance)
      .sort((a, b) => a.distance - b.distance)[0];
    if (check) taken.add(check.at);
    const entry = check?.entry;
    if (entry && entry.observed >= floorThresholds.boxObserved && entry.elevation !== null && Math.abs(entry.elevation) <= floorThresholds.boxFlat + 1e-9) {
      vetoed.push(index);
      return;
    }
    if (usable.some(({ region }) => region.elevation >= floorThresholds.elevationMin && boxOverlapsRegion(object, region))) {
      converted.push(index);
      return;
    }
    if (!entry || entry.observed < floorThresholds.boxObserved || entry.elevation === null) unobserved.push(index);
  });
  // The box verdicts come first: a vetoed box is never an obstacle of a polygon candidate.
  const ctx: PolygonContext = { floor, vetoed, objectMeta, roomMm: roundRoom(input.floorPolygon) };
  const candidates = sorted(usable.map(({ region, index }) => candidateOf(region, index, input, rebase, ceilingHeight, ctx,
    usable.filter((other) => other.index !== index).map((other) => other.region))));
  return {
    analysis: floor.analysis, baseOffset: floor.baseOffset, candidates, ...(candidates[0]?.proposed ? { proposal: candidates[0] } : {}),
    vetoed, converted, unobserved, ramps: floor.ramps.length,
  };
}

const toMeasured = (candidate: FloorCandidate): FloorCandidate => {
  const { level: _level, split: _split, raised: _raised, splitPolygon: _polygon, shape: _shape, build: _build, ...rest } = candidate;
  return { ...rest, drawable: false, reason: 'homeRebase', rebase: 0 };
};

/**
 * Home capture keeps RoomPlan's floor (LV-7 defines the hand-off): a candidate that needs the floor lowered is shown as
 * measured only. Returns the same object when nothing changes.
 */
export function withoutRebase(floor: FloorCandidates): FloorCandidates {
  if (!floor.candidates.some((candidate) => candidate.rebase > 0)) return floor;
  const candidates = sorted(floor.candidates.map((candidate) => candidate.rebase > 0
    ? toMeasured(candidate)
    : candidate));
  const { proposal: _previous, ...rest } = floor;
  return { ...rest, candidates, ...(candidates[0]?.proposed ? { proposal: candidates[0] } : {}) };
}
