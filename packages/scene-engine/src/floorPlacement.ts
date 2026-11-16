/**
 * LV-8h: the raised edge as a placement boundary. A pure engine function that decides which floor level a FLOOR item stands on
 * and, for an input that straddles two levels, whether (and where) it can be moved so that it does not.
 *
 * Spec: docs/tasks/mobile/LV-8h-floor-placement.md (§3 contract, §4 magnet, §5 index). Nothing here reads a store or a clock;
 * the only module state is the WeakMap of level indexes, keyed on the `raisedAreas` array identity.
 *
 * "Fits a level" is built from the validator's own halves (`notWhollyOn` / `reachesInto`, `raisedAreas.ts`), so the verdict
 * "straddles" is exactly `footprintTouchesBothLevels`.
 */
import { type RaisedArea, type RoomDocument, type RoomStructure, type Vec2 } from '@keyif/scene-schema';
import {
  convexPolygonsOverlap,
  distanceToBoundary,
  footprintCorners,
  footprintInsidePolygon,
  polygonsOverlapArea,
  type Footprint,
} from './geometry';
import { obstacleHit } from './designObstacles';
import { regionBox, type AreaRegion } from './areaRegion';
import { wallsOf, type WallSegment } from './polygon';
import { EDGE_TOL, notWhollyOn, raisedAreaAt, raisedRegion, reachesInto } from './raisedAreas';
import { SNAP_INSET, wallProjection } from './snap';
import { isHangingWall, structureCorners, structureFaces } from './structures';

/** The constants of the placement rule (each is tested). */
export const FLOOR_PLACEMENT = {
  /** The validator's straddle tolerance (2 mm). */
  EDGE_TOL,
  /** Clear gap (m) within which an item dropped near a riser is pulled flush to it. A riser is not a wall: 3 cm, not 12. */
  MAGNET_RANGE: 0.03,
  /** Clearance left on the item's own level when it is made flush (= `SNAP_INSET`, 0.5 mm). */
  FLUSH_INSET: SNAP_INSET,
  /** An observed base height within 5 cm of a level prefers that level (M9). */
  HINT_BAND: 0.05,
} as const;

export interface FloorPlacementBase {
  /** Walls = `wallsOf(floorPolygon)`; structures = columns and interior walls (may be undefined). */
  room: Pick<RoomDocument, 'floorPolygon' | 'raisedAreas'> & { structures?: readonly RoomStructure[] };
  /** The item as asked for (centre = input position). With `parts` this is their bounding rectangle. */
  footprint: Footprint;
  /** A modular set: every member's footprint; all must share one level. */
  parts?: readonly Footprint[];
  /** The position before this move; decides which side of an edge the item came from. */
  from?: Vec2;
  /** The level the item stood on before this call (area id, null = room floor). */
  previous?: { levelId: string | null };
  /** Metres above the room floor where a scan saw the item (a tie-break between levels that fit; never moves anything). */
  observedBaseY?: number;
  /** Edge attraction within `MAGNET_RANGE` (a drop or an explicit request). Default false. The edge hold is always on. */
  attract?: boolean;
  /** Metres a straddling input may be moved to fit. Default: `Infinity` with `previous` or `from`, else 0. */
  slideBudget?: number;
  /** Rugs: only the room outline blocks a moved position. */
  ignoreStructures?: boolean;
  /** A prebuilt `createLevelIndex(room)` for batch callers; must come from the same `raisedAreas`. */
  index?: LevelIndex;
}

/**
 * LV-8f §3.4: the design's joinery boxes and partial linings (`designOf(room).obstacles`). With `obstacles` the item's height is REQUIRED: a
 * final position that overlaps one in footprint AND height range is refused as `BLOCKED_JOINERY`, input position unchanged. `itemHeight: 'unknown'`
 * is the explicit opt-in for a caller that cannot know the height (conservative: the item is treated as unbounded upwards, so any box above its
 * base blocks). Without `obstacles` nothing changes (every existing output identical). Ignored with `ignoreStructures` (a rug lies flat).
 * Callers (editor store, `buildPlacedItem`, AI layout, M9 auto-apply) read it from `designOf`; none passes it yet.
 */
export type FloorPlacementInput = FloorPlacementBase &
  (
    | { obstacles?: undefined; itemHeight?: undefined }
    | { obstacles: readonly PlacementObstacle[]; itemHeight: number | 'unknown' }
  );

/** What placement needs of a `DesignObstacle`: its footprint and the height range it occupies above the room floor. */
export interface PlacementObstacle {
  footprint: readonly Vec2[];
  baseY: number;
  topY: number;
}

export type FloorPlacementReason =
  | 'FLAT'
  | 'ON_LEVEL'
  | 'SNAPPED_TO_EDGE'
  | 'STEPPED_UP'
  | 'STEPPED_DOWN'
  | 'BLOCKED_STRADDLE'
  | 'BLOCKED_WALL'
  | 'BLOCKED_COLUMN'
  /** LV-8f: the position runs into a design joinery box or a partial lining (`obstacles`). */
  | 'BLOCKED_JOINERY';

export interface FloorPlacement {
  y: number;
  /** The centre [cx, cz]; the input numbers verbatim unless the item was moved. */
  position: Vec2;
  levelId: string | null;
  reason: FloorPlacementReason;
  /** The area-ring edge held or magneted to (ring 0 = outline, 1+ = holes). */
  edge?: { areaId: string; ring: number; index: number };
}

export interface LevelEdge {
  areaId: string;
  ring: number;
  index: number;
  a: Vec2;
  b: Vec2;
  dir: Vec2;
  length: number;
  /** Unit normal pointing out of the area (its region lies on the left of a to b; for a hole it points into the hole). */
  normal: Vec2;
  /** Whether a different height lies just outside (equal-height seams carry no riser and attract nothing). */
  riser: boolean;
}

export interface LevelEntry {
  id: string;
  elevation: number;
  area: RaisedArea;
  region: AreaRegion;
  box: { minX: number; minZ: number; maxX: number; maxZ: number };
  edges: readonly LevelEdge[];
}

export interface LevelIndex {
  readonly levels: readonly LevelEntry[];
}

const EMPTY_AREAS: RoomDocument['raisedAreas'] = [];
/** Memo keyed on the array identity: callers must treat a `raisedAreas` array as immutable (a changed room is a new array). */
const indexMemo = new WeakMap<object, LevelIndex>();

/** How far outside an edge the riser probe looks (matches the 6 mm of the riser builder). */
const PROBE = 0.006;

/** Builds (and memoises on the `raisedAreas` array identity) the level index of a room. Pure in the areas. */
export function createLevelIndex(room: Pick<RoomDocument, 'raisedAreas'>): LevelIndex {
  const areas = room.raisedAreas ?? EMPTY_AREAS;
  const hit = indexMemo.get(areas);
  if (hit) return hit;
  // Like `floorElevationAt`, an area that is not above the floor is no level.
  const kept = areas.filter((a) => a.elevation > 0);
  const levels: LevelEntry[] = kept.map((area) => {
    const region = raisedRegion(area);
    const edges: LevelEdge[] = [];
    [region.outline, ...region.holes].forEach((ring, r) => {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i]!;
        const b = ring[(i + 1) % ring.length]!;
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (length < 1e-9) continue;
        const dir: Vec2 = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
        const normal: Vec2 = [dir[1], -dir[0]];
        const mx = (a[0] + b[0]) / 2 + normal[0] * PROBE;
        const mz = (a[1] + b[1]) / 2 + normal[1] * PROBE;
        const beyond = raisedAreaAt(kept, mx, mz)?.elevation ?? 0;
        edges.push({
          areaId: area.id,
          ring: r,
          index: i,
          a,
          b,
          dir,
          length,
          normal,
          riser: Math.abs(beyond - area.elevation) > 1e-9,
        });
      }
    });
    return { id: area.id, elevation: area.elevation, area, region, box: regionBox(region), edges };
  });
  const index: LevelIndex = { levels };
  indexMemo.set(areas, index);
  return index;
}

// ---------------------------------------------------------------------------------------------------------------------
// Walls and structures (cheap, cached on the identity of the arrays when they are defined)

interface Obstacles {
  outlines: Vec2[][];
  faces: WallSegment[];
}
const wallsMemo = new WeakMap<object, WallSegment[]>();
const obstaclesMemo = new WeakMap<object, Obstacles>();
const NO_OBSTACLES: Obstacles = { outlines: [], faces: [] };

function wallsFor(polygon: readonly Vec2[]): WallSegment[] {
  let walls = wallsMemo.get(polygon);
  if (!walls) {
    walls = wallsOf(polygon);
    wallsMemo.set(polygon, walls);
  }
  return walls;
}

/** Outlines a moved item must clear: columns and interior walls; a hanging wall is no floor obstacle (as `structureFaces`). */
function obstaclesFor(structures: readonly RoomStructure[] | undefined): Obstacles {
  if (!structures || structures.length === 0) return NO_OBSTACLES;
  let hit = obstaclesMemo.get(structures);
  if (!hit) {
    hit = {
      outlines: structures.filter((s) => !isHangingWall(s)).map((s) => structureCorners(s)),
      faces: structureFaces(structures),
    };
    obstaclesMemo.set(structures, hit);
  }
  return hit;
}

// ---------------------------------------------------------------------------------------------------------------------
// Geometry helpers

type Box = { minX: number; minZ: number; maxX: number; maxZ: number };

const boxOfCorners = (parts: readonly (readonly Vec2[])[]): Box => {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const c of parts) {
    for (const [x, z] of c) {
      if (x < minX) minX = x;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (z > maxZ) maxZ = z;
    }
  }
  return { minX, minZ, maxX, maxZ };
};

const boxesTouch = (a: Box, b: Box, grow: number) =>
  a.minX - grow <= b.maxX && b.minX <= a.maxX + grow && a.minZ - grow <= b.maxZ && b.minZ <= a.maxZ + grow;

const shiftParts = (parts: readonly (readonly Vec2[])[], dx: number, dz: number): Vec2[][] =>
  parts.map((c) => c.map(([x, z]) => [x + dx, z + dz] as Vec2));

const round6 = (v: number) => Math.round(v * 1e6) / 1e6;

type Level = LevelEntry | null; // null = the room floor

const levelId = (l: Level): string | null => (l ? l.id : null);
const levelY = (l: Level): number => (l ? l.elevation : 0);

/**
 * The level the corner sets fit, or `'straddle'`. Per part: the validator's verdict (`notWhollyOn && reachesInto` for some area
 * is a straddle, exactly `footprintTouchesBothLevels`), else the area it is wholly on (several only by the 5 mm area overlap
 * tolerance: the hint, then the highest, then the lowest id), else the floor. A set fits when every part fits the same level.
 */
function fitOf(
  index: LevelIndex,
  parts: readonly (readonly Vec2[])[],
  box: Box,
  hint: number | undefined,
): Level | 'straddle' {
  let common: Level | undefined;
  for (const corners of parts) {
    let on: LevelEntry | null = null;
    for (const level of index.levels) {
      if (!boxesTouch(level.box, box, EDGE_TOL)) continue;
      if (notWhollyOn(corners, level.area)) {
        if (reachesInto(corners, level.area)) return 'straddle';
        continue;
      }
      if (!on || better(level, on, hint)) on = level;
    }
    if (common === undefined) common = on;
    else if (levelId(common) !== levelId(on)) return 'straddle';
  }
  return common ?? null;
}

function better(a: LevelEntry, b: LevelEntry, hint: number | undefined): boolean {
  if (hint !== undefined) {
    const ha = Math.abs(a.elevation - hint) <= FLOOR_PLACEMENT.HINT_BAND;
    const hb = Math.abs(b.elevation - hint) <= FLOOR_PLACEMENT.HINT_BAND;
    if (ha !== hb) return ha;
  }
  if (a.elevation !== b.elevation) return a.elevation > b.elevation;
  return a.id < b.id;
}

/** Levels a straddling input touches: every area it reaches into, plus the floor when part of it is not covered by any area. */
function touchedLevels(index: LevelIndex, parts: readonly (readonly Vec2[])[], box: Box): Level[] {
  const out: Level[] = [];
  for (const level of index.levels) {
    if (!boxesTouch(level.box, box, EDGE_TOL)) continue;
    if (parts.some((c) => reachesInto(c, level.area))) out.push(level);
  }
  // The floor is touched when part of a footprint is on no area: a corner clear of every area beyond the 2 mm tolerance (the
  // validator's own "outside" test), or an uncovered remainder (a hole, a notch, a gap between areas).
  let floorTouched = false;
  for (const c of parts) {
    if (floorTouched) break;
    const onFloor = (p: Vec2) =>
      !index.levels.some((l) => raisedAreaAt([l.area], p[0], p[1])) &&
      index.levels.every((l) => [l.region.outline, ...l.region.holes].every((ring) => distanceToBoundary(p, ring) > EDGE_TOL));
    if (c.some(onFloor)) {
      floorTouched = true;
      break;
    }
    let covered = 0;
    for (const level of index.levels) {
      if (!boxesTouch(level.box, box, EDGE_TOL)) continue;
      covered += polygonsOverlapArea(c, level.region.outline);
      for (const h of level.region.holes) covered -= polygonsOverlapArea(c, h);
    }
    const area = polygonAreaAbs(c);
    if (covered < area - 1e-7 * area - 1e-9) floorTouched = true;
  }
  if (floorTouched) out.push(null);
  return out;
}

function polygonAreaAbs(c: readonly Vec2[]): number {
  let s = 0;
  for (let i = 0; i < c.length; i++) {
    const p = c[i]!;
    const q = c[(i + 1) % c.length]!;
    s += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(s) / 2;
}

/** The lowest level in the list (floor first), ties by lexical id. */
function lowestOf(levels: readonly Level[]): Level {
  let best: Level | undefined;
  for (const l of levels) {
    if (best === undefined || levelY(l) < levelY(best) || (levelY(l) === levelY(best) && (levelId(l) ?? '') < (levelId(best) ?? ''))) {
      best = l;
    }
  }
  return best ?? null;
}

function levelAtPoint(index: LevelIndex, x: number, z: number): Level {
  let best: LevelEntry | null = null;
  for (const level of index.levels) {
    if (best && (level.elevation < best.elevation || (level.elevation === best.elevation && level.id >= best.id))) continue;
    if (x < level.box.minX || x > level.box.maxX || z < level.box.minZ || z > level.box.maxZ) continue;
    // The same containment rule as `floorElevationAt`.
    if (raisedAreaAt([level.area], x, z)) best = level;
  }
  return best;
}

/** Interval (metres along a edge, from its start) where the convex footprint crosses the edge's line; null when it does not cross. */
function crossingInterval(corners: readonly Vec2[], edge: LevelEdge): [number, number] | null {
  const side = (p: Vec2) => (p[0] - edge.a[0]) * edge.normal[0] + (p[1] - edge.a[1]) * edge.normal[1];
  const along = (p: Vec2) => (p[0] - edge.a[0]) * edge.dir[0] + (p[1] - edge.a[1]) * edge.dir[1];
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < corners.length; i++) {
    const p = corners[i]!;
    const q = corners[(i + 1) % corners.length]!;
    const sp = side(p);
    const sq = side(q);
    if (sp === 0) {
      lo = Math.min(lo, along(p));
      hi = Math.max(hi, along(p));
    }
    if ((sp < 0 && sq > 0) || (sp > 0 && sq < 0)) {
      const k = sp / (sp - sq);
      const t = along([p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k]);
      lo = Math.min(lo, t);
      hi = Math.max(hi, t);
    }
  }
  return lo <= hi ? [lo, hi] : null;
}

/** 'ok', or which kind of obstacle a moved footprint set would run into (room outline first). */
function safetyOf(
  room: FloorPlacementInput['room'],
  parts: readonly (readonly Vec2[])[],
  ignoreStructures: boolean,
): 'ok' | 'WALL' | 'COLUMN' {
  for (const c of parts) if (!footprintInsidePolygon(c, room.floorPolygon)) return 'WALL';
  if (!ignoreStructures) {
    const { outlines } = obstaclesFor(room.structures);
    for (const o of outlines) for (const c of parts) if (convexPolygonsOverlap(c, o)) return 'COLUMN';
  }
  return 'ok';
}

// ---------------------------------------------------------------------------------------------------------------------
// The function

function straddleLevel(index: LevelIndex, parts: readonly (readonly Vec2[])[], box: Box): Level {
  return lowestOf(touchedLevels(index, parts, box));
}

/**
 * Which level a floor footprint stands on: the level it fits fully, else (a straddler) the LOWEST level it touches, so that
 * nothing is lifted or buried. Used by writers that must not move an item (load, room edit, relevel). Ties: lexical id.
 * (Spec §3 comment says "else the centre's level"; §7 row 12b and P9 say the lower straddled level: the latter is implemented.)
 */
export function levelOfFootprint(
  room: Pick<RoomDocument, 'raisedAreas'>,
  footprint: Footprint,
  parts?: readonly Footprint[],
  index?: LevelIndex,
): { levelId: string | null; y: number } {
  const idx = index ?? createLevelIndex(room);
  if (idx.levels.length === 0) return { levelId: null, y: 0 };
  const corners = (parts && parts.length > 0 ? parts : [footprint]).map((f) => footprintCorners(f));
  const box = boxOfCorners(corners);
  const fit = fitOf(idx, corners, box, undefined);
  const level = fit === 'straddle' ? straddleLevel(idx, corners, box) : fit;
  return { levelId: levelId(level), y: levelY(level) };
}

/**
 * M9-7b: like `levelOfFootprint`, but says HOW the footprint relates to the levels, so a caller can tell a straddler from an item that
 * fits one level. `flat`: the room has no raised level; `one`: the footprint fits one level (the room floor is `levelId: null, y: 0`);
 * `straddle`: it touches several (`levelId`/`y` are the lowest touched level, the one `levelOfFootprint` returns). Pure; shares `fitOf`.
 */
export function levelFitOfFootprint(
  room: Pick<RoomDocument, 'raisedAreas'>,
  footprint: Footprint,
  index?: LevelIndex,
): { fit: 'one' | 'straddle' | 'flat'; levelId: string | null; y: number } {
  const idx = index ?? createLevelIndex(room);
  if (idx.levels.length === 0) return { fit: 'flat', levelId: null, y: 0 };
  const corners = [footprintCorners(footprint)];
  const box = boxOfCorners(corners);
  const fit = fitOf(idx, corners, box, undefined);
  const level = fit === 'straddle' ? straddleLevel(idx, corners, box) : fit;
  return { fit: fit === 'straddle' ? 'straddle' : 'one', levelId: levelId(level), y: levelY(level) };
}

/**
 * M9-7b: how much of a footprint lies on each level, as shares of its area (0..1), and the level its centre is on. The room floor is
 * `levelId: null, y: 0` and always listed first; it takes what no raised area covers. A tolerance-free alternative to `levelFitOfFootprint`
 * for boxes whose extent is a guess (a detector box: a default depth, a ray-biased centre). Pure; `[]` shares do not occur (the floor is always there).
 */
export function levelSharesOfFootprint(
  room: Pick<RoomDocument, 'raisedAreas'>,
  footprint: Footprint,
  index?: LevelIndex,
): { shares: { levelId: string | null; y: number; share: number }[]; centre: { levelId: string | null; y: number } } {
  const idx = index ?? createLevelIndex(room);
  const corners = footprintCorners(footprint);
  const area = polygonAreaAbs(corners);
  const box = boxOfCorners([corners]);
  const raised: { levelId: string | null; y: number; share: number }[] = [];
  for (const level of idx.levels) {
    if (!boxesTouch(level.box, box, EDGE_TOL)) continue;
    let covered = polygonsOverlapArea(corners, level.region.outline);
    for (const hole of level.region.holes) covered -= polygonsOverlapArea(corners, hole);
    const share = area > 0 ? Math.max(0, Math.min(1, covered / area)) : 0;
    if (share > 0) raised.push({ levelId: level.id, y: level.elevation, share });
  }
  raised.sort((a, b) => b.y - a.y || (a.levelId! < b.levelId! ? -1 : 1));
  const floor = Math.max(0, 1 - raised.reduce((sum, r) => sum + r.share, 0));
  const at = levelAtPoint(idx, footprint.cx, footprint.cz);
  return { shares: [{ levelId: null, y: 0, share: floor }, ...raised], centre: { levelId: levelId(at), y: levelY(at) } };
}

/**
 * Resolves where and at which height a FLOOR footprint stands (spec §3.3). Pure; returns the input numbers verbatim whenever it
 * does not move the item; a changed position is rounded to 1e-6 and never lies outside the room or inside a column or interior wall.
 */
export function resolveFloorPlacement(input: FloorPlacementInput): FloorPlacement {
  const result = resolveLevelPlacement(input);
  const obstacles = input.obstacles;
  if (obstacles !== undefined && input.itemHeight === undefined) throw new TypeError('resolveFloorPlacement: `itemHeight` is required with `obstacles` (a number, or \'unknown\').');
  if (!obstacles || obstacles.length === 0 || input.ignoreStructures === true) return result;
  // LV-8f: judged on the FINAL position (a slide or magnet that would end inside a box blocks too), at the level the item ends on.
  const final = footprintCorners({ ...input.footprint, cx: result.position[0], cz: result.position[1] });
  const parts = input.parts && input.parts.length > 0 ? input.parts.map((f) => footprintCorners({ ...f, cx: f.cx + result.position[0] - input.footprint.cx, cz: f.cz + result.position[1] - input.footprint.cz })) : [final];
  const bottom = result.y;
  const top = bottom + (typeof input.itemHeight === 'number' ? input.itemHeight : Infinity);
  const hit = obstacleHit(obstacles, parts, bottom, top) !== undefined;
  return hit ? { y: result.y, position: [input.footprint.cx, input.footprint.cz], levelId: result.levelId, reason: 'BLOCKED_JOINERY' } : result;
}

function resolveLevelPlacement(input: FloorPlacementInput): FloorPlacement {
  const fp = input.footprint;
  const inPos = (): Vec2 => [fp.cx, fp.cz];
  const index = input.index ?? createLevelIndex(input.room);
  // Step 0
  if (index.levels.length === 0) return { y: 0, position: inPos(), levelId: null, reason: 'FLAT' };

  const ignore = input.ignoreStructures === true;
  const parts = (input.parts && input.parts.length > 0 ? input.parts : [fp]).map((f) => footprintCorners(f));
  const box = boxOfCorners(parts);
  const hint = input.observedBaseY;

  // A previous level that no longer exists is treated as absent.
  const byId = (id: string | null): Level | undefined =>
    id === null ? null : index.levels.find((l) => l.id === id);
  const prevLevel = input.previous ? byId(input.previous.levelId) : undefined;
  const previous = prevLevel === undefined ? undefined : { level: prevLevel };

  const fit = fitOf(index, parts, box, hint);

  // Step 1 and 2: a level fits.
  if (fit !== 'straddle') {
    let reason: FloorPlacementReason = 'ON_LEVEL';
    if (previous && levelId(previous.level) !== levelId(fit)) {
      // Equal heights (two areas at one height) are no step: the new level id is kept, the reason stays ON_LEVEL.
      if (levelY(fit) > levelY(previous.level)) reason = 'STEPPED_UP';
      else if (levelY(fit) < levelY(previous.level)) reason = 'STEPPED_DOWN';
    }
    let position: Vec2 = inPos();
    let edge: FloorPlacement['edge'];
    if (input.attract === true) {
      const m = magnet(input, index, fit, parts, ignore);
      if (m) {
        position = [round6(fp.cx + m.dx), round6(fp.cz + m.dz)];
        edge = m.edge;
        reason = 'SNAPPED_TO_EDGE';
      }
    }
    return { y: levelY(fit), position, levelId: levelId(fit), reason, ...(edge ? { edge } : {}) };
  }

  // Step 3: straddle. The preferred level is chosen ONLY among the levels the footprint touches (a level it does not touch
  // would float or bury the item): the previous level, else the level at `from`. Without either, the lowest touched level.
  const touched = touchedLevels(index, parts, box);
  const isTouched = (l: Level) => touched.some((t) => levelId(t) === levelId(l));
  let preferred: Level | undefined;
  if (previous && isTouched(previous.level)) preferred = previous.level;
  else if (input.from) {
    const atFrom = levelAtPoint(index, input.from[0], input.from[1]);
    if (isTouched(atFrom)) preferred = atFrom;
  }
  const lowest = lowestOf(touched);
  // One level for both the slide and a blocked result (so that a second call with `previous` = the result is stable).
  const hold: Level = preferred !== undefined ? preferred : lowest;
  const blockedLevel: Level = hold;
  // Default budget: an interactive drag (`from` given) lets the edge hold the item at any distance; with `previous` alone, or
  // neither, the small automatic slide only (previous alone cannot say which side the item came from). Callers may pass more.
  const budget = input.slideBudget ?? (input.from ? Infinity : previous ? FLOOR_PLACEMENT.MAGNET_RANGE : 0);

  const room = input.room;
  interface Candidate {
    length: number;
    dx: number;
    dz: number;
    edge: LevelEdge;
    safety: 'ok' | 'WALL' | 'COLUMN';
  }
  const found: Candidate[] = [];
  for (const level of index.levels) {
    if (!boxesTouch(level.box, box, EDGE_TOL)) continue;
    for (const edge of level.edges) {
      // One candidate per crossed edge. Hold level = this area: push inward; otherwise outward (into whatever lies beyond).
      const inward = hold !== null && hold.id === level.id;
      let maxD = -Infinity;
      let minD = Infinity;
      let crossesPart = false;
      let lo = Infinity;
      let hi = -Infinity;
      for (const c of parts) {
        let partMax = -Infinity;
        let partMin = Infinity;
        for (const [x, z] of c) {
          const d = (x - edge.a[0]) * edge.normal[0] + (z - edge.a[1]) * edge.normal[1];
          if (d > partMax) partMax = d;
          if (d < partMin) partMin = d;
          const t = (x - edge.a[0]) * edge.dir[0] + (z - edge.a[1]) * edge.dir[1];
          if (t < lo) lo = t;
          if (t > hi) hi = t;
        }
        if (partMax > maxD) maxD = partMax;
        if (partMin < minD) minD = partMin;
        if (!crossesPart && partMax > EDGE_TOL && partMin < -EDGE_TOL) {
          const iv = crossingInterval(c, edge);
          if (iv && Math.min(iv[1], edge.length) - Math.max(iv[0], 0) > 1e-9) crossesPart = true;
        }
      }
      const sign = inward ? -1 : 1;
      const needed = inward ? maxD : -minD; // how far the footprint reaches beyond this edge, away from the hold side
      if (needed <= EDGE_TOL) continue;
      const projectionOverlaps = Math.min(hi, edge.length) - Math.max(lo, 0) > 1e-9;
      // The edge is crossed (a part cuts its line; for a set, the parts together do), or, with `from`, the footprint lies wholly
      // beyond it on the far side: the item is then held at the edge it came from (no tunnelling, no jump to the far face).
      const crossed = (maxD > EDGE_TOL && minD < -EDGE_TOL) && (crossesPart || (parts.length > 1 && projectionOverlaps));
      const beyond = input.from !== undefined && !(maxD > EDGE_TOL && minD < -EDGE_TOL) && projectionOverlaps;
      if (!crossed && !beyond) continue;
      const t = needed + FLOOR_PLACEMENT.FLUSH_INSET;
      const dx = round6(fp.cx + sign * edge.normal[0] * t) - fp.cx;
      const dz = round6(fp.cz + sign * edge.normal[1] * t) - fp.cz;
      const length = Math.hypot(sign * edge.normal[0] * t, sign * edge.normal[1] * t);
      if (length > budget) continue;
      // The item stays on the side it came from: the destination side of this edge must be the side `from` is on. A strip
      // narrower than the footprint therefore never teleports the item across it (only a free position beyond does).
      if (input.from) {
        const side = (input.from[0] - edge.a[0]) * edge.normal[0] + (input.from[1] - edge.a[1]) * edge.normal[1];
        if (side * sign < 0) continue;
      }
      const moved = shiftParts(parts, dx, dz);
      const mbox = boxOfCorners(moved);
      const f = fitOf(index, moved, mbox, hint);
      if (f === 'straddle' || levelId(f) !== levelId(hold)) continue;
      found.push({ length, dx, dz, edge, safety: safetyOf(room, moved, ignore) });
    }
  }
  const order = (a: Candidate, b: Candidate) =>
    a.length - b.length ||
    (a.edge.areaId < b.edge.areaId ? -1 : a.edge.areaId > b.edge.areaId ? 1 : 0) ||
    a.edge.ring - b.edge.ring ||
    a.edge.index - b.edge.index;
  found.sort(order);
  const ok = found.find((c) => c.safety === 'ok');
  if (ok) {
    let dx = ok.dx;
    let dz = ok.dz;
    // The magnet also applies after a slide (so that a second call with the same input is a no-op).
    if (input.attract === true) {
      const slid = { ...fp, cx: round6(fp.cx + dx), cz: round6(fp.cz + dz) };
      const m = magnet({ ...input, footprint: slid }, index, hold, shiftParts(parts, dx, dz), ignore);
      if (m) {
        dx = round6(slid.cx + m.dx) - fp.cx;
        dz = round6(slid.cz + m.dz) - fp.cz;
      }
    }
    return {
      y: levelY(hold),
      position: [round6(fp.cx + dx), round6(fp.cz + dz)],
      levelId: levelId(hold),
      reason: 'SNAPPED_TO_EDGE',
      edge: { areaId: ok.edge.areaId, ring: ok.edge.ring, index: ok.edge.index },
    };
  }
  // Step 5: blocked. The input position, unchanged; the level of the preferred (else the lowest touched) level.
  const reason: FloorPlacementReason = !found.length
    ? 'BLOCKED_STRADDLE'
    : found[0]!.safety === 'WALL'
      ? 'BLOCKED_WALL'
      : 'BLOCKED_COLUMN';
  return { y: levelY(blockedLevel), position: inPos(), levelId: levelId(blockedLevel), reason };
}

// ---------------------------------------------------------------------------------------------------------------------
// Magnet (spec §3.3 step 2, §4)

interface Pull {
  dx: number;
  dz: number;
  edge: { areaId: string; ring: number; index: number };
}

/**
 * Pulls an item that fits level `X` flush to riser edges within `MAGNET_RANGE`, nearest first, re-checking after each (as
 * `snapFootprintToWalls`). The magnet never beats a wall: an edge is skipped when the item already sits flush to a wall or
 * structure face that opposes the shift. A shift that would leave the level, or a final position that fails the safety check
 * (outside the room, in a column), is dropped: the item then simply stays where it is on its level (an optional pull never
 * turns a valid placement into BLOCKED_*).
 */
function magnet(
  input: FloorPlacementInput,
  index: LevelIndex,
  x: Level,
  parts: readonly (readonly Vec2[])[],
  ignoreStructures: boolean,
): Pull | null {
  const fp = input.footprint;
  const range = FLOOR_PLACEMENT.MAGNET_RANGE;
  const flush = FLOOR_PLACEMENT.FLUSH_INSET;
  const near = boxOfCorners([footprintCorners(fp)]);
  const walls: WallSegment[] = [...wallsFor(input.room.floorPolygon), ...(ignoreStructures ? [] : obstaclesFor(input.room.structures).faces)];
  const polygon = input.room.floorPolygon;

  interface Cand {
    edge: LevelEdge;
    gap: number;
  }
  const side = (edge: LevelEdge, cx: number, cz: number): 1 | -1 =>
    (cx - edge.a[0]) * edge.normal[0] + (cz - edge.a[1]) * edge.normal[1] >= 0 ? 1 : -1;
  const faceOf = (edge: LevelEdge, s: 1 | -1, i: number): WallSegment => ({
    index: i,
    start: edge.a,
    end: edge.b,
    length: edge.length,
    dir: edge.dir,
    inwardNormal: [edge.normal[0] * s, edge.normal[1] * s],
  });

  const cands: Cand[] = [];
  // Risers the item already sits flush to hold it like a wall: a pull away from one toward another would only re-open a gap
  // (and a second call would pull back). Collected here, tested with the walls below.
  const flushRisers: WallSegment[] = [];
  for (const level of index.levels) {
    if (!boxesTouch(level.box, near, range + Math.max(fp.width, fp.depth))) continue;
    for (const edge of level.edges) {
      if (!edge.riser) continue;
      const s = side(edge, fp.cx, fp.cz);
      const { gap, overlaps } = wallProjection(fp.cx, fp.cz, fp, faceOf(edge, s, 0));
      if (overlaps && gap <= flush + EDGE_TOL && gap >= -EDGE_TOL) flushRisers.push(faceOf(edge, s, 0));
      if (!overlaps || gap <= flush + 1e-9 || gap > range) continue;
      // (Riser-ness is decided at the edge midpoint, 6 mm outside; an edge whose far side changes height along it is classified by that probe only.)
      // An edge lying on a room wall is not a free riser (`stepEdges` removes wall-covered stretches); the wall holds there.
      const mid: Vec2 = [(edge.a[0] + edge.b[0]) / 2, (edge.a[1] + edge.b[1]) / 2];
      if (
        distanceToBoundary(mid, polygon) < 0.005 &&
        distanceToBoundary(edge.a, polygon) < 0.005 &&
        distanceToBoundary(edge.b, polygon) < 0.005
      ) {
        continue;
      }
      cands.push({ edge, gap });
    }
  }
  if (cands.length === 0) return null;
  cands.sort(
    (a, b) =>
      a.gap - b.gap ||
      (a.edge.areaId < b.edge.areaId ? -1 : a.edge.areaId > b.edge.areaId ? 1 : 0) ||
      a.edge.ring - b.edge.ring ||
      a.edge.index - b.edge.index,
  );

  let cx = fp.cx;
  let cz = fp.cz;
  let first: Pull['edge'] | undefined;
  for (const { edge } of cands) {
    const s = side(edge, cx, cz);
    const { gap, overlaps } = wallProjection(cx, cz, fp, faceOf(edge, s, 0));
    if (!overlaps || gap <= flush + 1e-9 || gap > range) continue;
    const shift = gap - flush;
    const sx = -edge.normal[0] * s * shift;
    const sz = -edge.normal[1] * s * shift;
    // The wall wins: flush to a wall, structure face or riser the shift has a component along, the corner stays a corner.
    const blocked = [...walls, ...flushRisers].some((w) => {
      // A face the shift moves toward would be run into; one it moves away from would re-open a gap (a corner must stay one).
      if (Math.abs(w.inwardNormal[0] * sx + w.inwardNormal[1] * sz) < 1e-12) return false;
      const p = wallProjection(cx, cz, fp, w);
      return p.overlaps && p.gap <= flush + EDGE_TOL && p.gap >= -EDGE_TOL;
    });
    if (blocked) continue;
    const moved = shiftParts(parts, cx + sx - fp.cx, cz + sz - fp.cz);
    const f = fitOf(index, moved, boxOfCorners(moved), input.observedBaseY);
    if (f === 'straddle' || levelId(f) !== levelId(x)) continue;
    cx += sx;
    cz += sz;
    first ??= { areaId: edge.areaId, ring: edge.ring, index: edge.index };
  }
  if (!first) return null;
  const dx = round6(cx) - fp.cx;
  const dz = round6(cz) - fp.cz;
  if (safetyOf(input.room, shiftParts(parts, dx, dz), ignoreStructures) !== 'ok') return null;
  return { dx, dz, edge: first };
}

/**
 * LV-8h step 3 (budget-0 solver callers: AI layout candidates): the height a FLOOR footprint stands at, resolved by level
 * (`resolveFloorPlacement` with no `previous`, no `from`, no attraction, so no position ever changes). A room without raised
 * areas returns exactly what `floorElevationAt` returns (0), without building an index, so those rooms stay byte-identical.
 */
export function floorYForFootprint(
  room: FloorPlacementInput['room'],
  footprint: Footprint | (() => Footprint),
  options?: { ignoreStructures?: boolean; index?: LevelIndex },
): number {
  // A flat room returns before the footprint is built (a thunk is never called) and before any index exists.
  if (room.raisedAreas.length === 0) return 0;
  return resolveFloorPlacement({
    room,
    footprint: typeof footprint === 'function' ? footprint() : footprint,
    ...(options?.ignoreStructures ? { ignoreStructures: true } : {}),
    // One index per room revision: `createLevelIndex` is memoised on the `raisedAreas` array identity.
    index: options?.index ?? createLevelIndex(room),
  }).y;
}
