import { deriveSplitRegion, minAreaRect, pointInPolygon, polygonArea, validateRaisedAreas } from '@keyif/scene-engine';
import type { AreaSplit, RaisedArea, Vec2 } from '@keyif/scene-schema';
import { hintThresholds } from './hintThresholds';
import { isLevelObject, levelArea, levelFromFootprint, type LevelState } from './levels';
import { rebasedCeiling } from './rebase';
import type { CaptureArchitecture, CaptureFloorLevels, CaptureFloorRegion, CaptureMeta, CaptureResult, CaptureRoomInput } from './types';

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
  /** The base lies this far below RoomPlan's floor before the floor is re-based †. */
  rebaseMin: 0.03,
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
  shape?: 'split' | 'wall';
  /** `wall`: today's wall-attached rectangle (`enabled` is always false: nothing is added without a tap). */
  level?: LevelState;
  /** `split`: the step line, ends on the walls, to the centimetre. */
  split?: AreaSplit;
  /** The raised area as it would be sent (a split area carries no polygon; the server derives it). */
  raised?: RaisedArea;
  /** `split`: the region the engine derives from the line (room frame). */
  splitPolygon?: Vec2[];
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

function validRegion(region: unknown): region is CaptureFloorRegion {
  const r = region as CaptureFloorRegion;
  return !!r && typeof r === 'object' && finite(r.elevation) && finite(r.area) && isRing(r.polygon)
    && Array.isArray(r.holes) && r.holes.length <= 4 && r.holes.every((h) => isRing(h, 3, 32))
    && Array.isArray(r.edges) && r.edges.length <= 8 && r.edges.every((e) => e && isPoint(e.a) && isPoint(e.b) && finite(e.observed) && finite(e.toElevation))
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
  if (floor.unplaced || !finite(floor.baseOffset) || floor.baseOffset > floorThresholds.rebaseMin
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
      edges: region.edges.map((edge) => ({ ...edge, a: toRoom(edge.a), b: toRoom(edge.b) })),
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

function candidateOf(region: CaptureFloorRegion, regionIndex: number, input: CaptureRoomInput, rebase: number, ceilingHeight: number): FloorCandidate {
  const elevation = cm(region.elevation);
  const base: FloorCandidate = {
    regionIndex, elevation, confidence: region.confidence, area: region.area, polygon: region.polygon, holes: region.holes,
    edgeUnobserved: region.edges.some((edge) => edge.observed < floorThresholds.edgeObserved), drawable: false, rebase: 0, proposed: false,
    ...(region.reachable ? {} : { unreachable: true as const }),
  };
  if (!(elevation >= floorThresholds.elevationMin - 1e-9 && elevation <= floorThresholds.elevationMax + 1e-9)) return { ...base, reason: 'range' };
  const split = fitSplit(region, input);
  let raised: RaisedArea | undefined, shape: 'split' | 'wall' | undefined, level: LevelState | undefined, polygon: Vec2[] | undefined;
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
  if (!shape || !raised) return { ...base, reason: 'shape' };
  // Too small to be a step the person can confirm (depth from the wall or chord, area): measured only.
  const areaOf = polygon ? polygonArea(polygon) : raised.width * raised.depth;
  const chord = split ? Math.hypot(split.split.b[0] - split.split.a[0], split.split.b[1] - split.split.a[1]) : level!.length;
  if (areaOf < floorThresholds.drawableMinArea - 1e-9 || !(chord > 0) || areaOf / chord < floorThresholds.drawableMinDepth - 1e-9) return { ...base, shape, reason: 'size' };
  const issues = validateRaisedAreas({
    floorPolygon: input.floorPolygon, ceilingHeight,
    raisedAreas: [polygon ? { ...raised, polygon } : raised],
  });
  if (issues.length) {
    const code = issues[0]!.code;
    return { ...base, shape, reason: code === 'RAISED_AREA_OUTSIDE' ? 'outside' : code === 'RAISED_HEADROOM' ? 'headroom' : 'height' };
  }
  return { ...base, drawable: true, shape, raised, rebase,
    ...(level ? { level: { ...level, enabled: false, ...(rebase ? { rebase } : {}) } } : {}), ...(split ? { split: split.split, splitPolygon: split.polygon } : {}) };
}

const sorted = (candidates: FloorCandidate[]): FloorCandidate[] => {
  const ordered = [...candidates].sort((a, b) => Number(b.drawable) - Number(a.drawable)
    || (a.drawable ? Number(!!a.unreachable) - Number(!!b.unreachable) || rank[a.confidence] - rank[b.confidence] || b.area - a.area : 0) || a.regionIndex - b.regionIndex);
  return ordered.map((candidate, index) => ({ ...candidate, proposed: index === 0 && candidate.drawable }));
};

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
  const usable = floor.regions.map((region, index) => ({ region: region.reachable ? region : { ...region, confidence: 'LOW' as const }, index }));
  const ceilingHeight = rebase ? rebasedCeiling(input.ceilingHeight, ceilingMedian, rebase) : input.ceilingHeight;
  const candidates = sorted(usable.map(({ region, index }) => candidateOf(region, index, input, rebase, ceilingHeight)));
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
  return {
    analysis: floor.analysis, baseOffset: floor.baseOffset, candidates, ...(candidates[0]?.proposed ? { proposal: candidates[0] } : {}),
    vetoed, converted, unobserved, ramps: floor.ramps.length,
  };
}

const toMeasured = (candidate: FloorCandidate): FloorCandidate => {
  const { level: _level, split: _split, raised: _raised, splitPolygon: _polygon, shape: _shape, ...rest } = candidate;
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
