import { spaceToHome, type Vec2 } from '@keyif/scene-schema';
import type { DollhouseSpace } from './homeDollhouse';
import { homeStairs } from './homeStairs';
import type { HomePlanInput, HomePlanSpace } from './homePlan';
import { sharedWalls, type SharedWalls } from './sharedWalls';
import { stairSharedBodyObstacle, stairOuterWallObstacles, stairStructureObstacles, type SolidWallAperture } from './stairSolidObstacles';
import { stairSolidConflicts, type StairSolidConflict, type StairSolidObstacle, type StairSolidStatus } from './stairSolidConflicts';
import { WALL_THICKNESS } from './extrude';

/** One confirmed conflict with the names a client needs; `witness` is a home-frame point inside the shared volume or area. */
export type StairSolidIssue = StairSolidConflict;
export interface StairSolidCheck {
  status: StairSolidStatus;
  conflicts: StairSolidIssue[];
  /** Space ids whose geometry was needed but unreadable (only when `status` is UNRESOLVED_EVIDENCE). */
  unresolvedSpaceIds: string[];
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const ceilingOf = (s: HomePlanSpace): number | null => { const c = (s.room as { ceilingHeight?: unknown }).ceilingHeight; return finite(c) && c > 0 ? c : null; };
/** A margin around the stair footprint inside which a room can matter (wall thickness + rails + tolerance), metres. */
const NEAR = WALL_THICKNESS + 0.6;

export interface StairSolidConnection { id: string; spaceAId: string; spaceBId: string | null; params: unknown }

/**
 * Canonical stair-versus-solids check of a STAIR connection of a home (pure): the single entry point of the editors, the API
 * save paths and (as a predicate) Fit. Obstacles are the walls (outer, interior, shared bodies) and columns of every placed room
 * on the levels from the stair's lower level to its upper one, at their actual elevations; the stair's own well and railing solids
 * belong to the stair. Rooms whose plan bounds are far from the stair are not even built. Shared wall bodies replace the rooms' own
 * walls where two rooms face each other (the same `sharedWalls` the home views draw), so a neighbour's wall never intrudes into
 * a hall. The factory caches shared walls and each room's solids, so many candidate stairs (Fit) stay cheap.
 *
 * The returned function gives `null` when there is nothing to evaluate: the stair has no layout (missing/unplaced spaces, invalid
 * params, reversed pair: other rules report these), or the endpoint rooms carry no `ceilingHeight` (a plan-only context). The
 * server always has it. A room whose geometry is needed but unreadable gives UNRESOLVED_EVIDENCE, never CLEAR.
 */
export function createStairSolidChecker(input: HomePlanInput, options: { sharedWalls?: SharedWalls } = {}): (connection: StairSolidConnection) => StairSolidCheck | null {
  const levelOf = (id: string) => input.levels.find((l) => l.id === id);
  let shared: SharedWalls | undefined | null = options.sharedWalls ?? null;
  let sharedFailed = false;
  const sharedOf = () => {
    if (shared === null) {
      try {
        const spaces = input.spaces.filter((s) => ceilingOf(s) !== null) as DollhouseSpace[];
        shared = sharedWalls({ levels: input.levels, spaces, connections: input.connections });
      } catch { sharedFailed = true; shared = undefined; }
    }
    return shared;
  };
  type Built = { obstacles: StairSolidObstacle[] } | null;
  const built = new Map<string, Built>();
  const buildSpace = (s: DollhouseSpace): Built => {
    if (built.has(s.id)) return built.get(s.id)!;
    const levelY = levelOf(s.levelId)!.elevation;
    const voids: SolidWallAperture[] = (sharedOf()?.byRoom.get(s.id)?.intervals ?? []).map((i) => ({ wallIndex: i.wallIndex, u0: i.u0, u1: i.u1, y0: i.y0, y1: i.y1 }));
    const structures = stairStructureObstacles(s, levelY);
    const walls = stairOuterWallObstacles(s, levelY, voids);
    const out: Built = structures && walls ? { obstacles: [...structures, ...walls] } : null;
    built.set(s.id, out);
    return out;
  };
  return (connection) => {
    const stair = homeStairs({ levels: input.levels, spaces: input.spaces, connections: [{ id: connection.id, kind: 'STAIR', spaceAId: connection.spaceAId, spaceBId: connection.spaceBId, openingAId: null, openingBId: null, stale: false, params: connection.params }] })[0];
    if (!stair || !stair.layout || !stair.params || stair.lowerLevelId === null || stair.upperLevelId === null) return null;
    const lower = input.spaces.find((s) => s.id === stair.lowerSpaceId), upper = input.spaces.find((s) => s.id === stair.upperSpaceId);
    if (!lower || !upper || ceilingOf(lower) === null || ceilingOf(upper) === null) return null;
    const la = levelOf(stair.lowerLevelId), lb = levelOf(stair.upperLevelId);
    if (!la || !lb) return null;
    const fp = [...stair.layout.footprint, ...stair.layout.arrow];
    const box = { minX: Math.min(...fp.map((p) => p[0])) - NEAR, maxX: Math.max(...fp.map((p) => p[0])) + NEAR, minZ: Math.min(...fp.map((p) => p[1])) - NEAR, maxZ: Math.max(...fp.map((p) => p[1])) + NEAR };
    const unresolvedSpaceIds: string[] = [];
    const obstacles: StairSolidObstacle[] = [];
    const ids = new Set<string>();
    for (const s of input.spaces) {
      const sl = levelOf(s.levelId);
      if (!sl || sl.sortOrder < la.sortOrder || sl.sortOrder > lb.sortOrder || !s.placed) continue;
      // A placed room on the stair's levels whose geometry cannot be read (invalid document, no polygon, non-finite pose) may stand
      // anywhere, so it makes the verdict UNRESOLVED instead of being skipped.
      const polygon = Array.isArray(s.room.floorPolygon) ? s.room.floorPolygon : [];
      if (s.room.invalid || !finite(s.x) || !finite(s.z) || !finite(s.rotationY) || !finite(s.elevation) || !finite(sl.elevation) || polygon.length < 3) { unresolvedSpaceIds.push(s.id); continue; }
      const ring = polygon.map((p): Vec2 => { const h = spaceToHome(s, sl.elevation, [p[0], p[1]]); return [h.x, h.z]; });
      if (ring.some((p) => !finite(p[0]) || !finite(p[1]))) { unresolvedSpaceIds.push(s.id); continue; }
      if (Math.max(...ring.map((p) => p[0])) + WALL_THICKNESS < box.minX || Math.min(...ring.map((p) => p[0])) - WALL_THICKNESS > box.maxX || Math.max(...ring.map((p) => p[1])) + WALL_THICKNESS < box.minZ || Math.min(...ring.map((p) => p[1])) - WALL_THICKNESS > box.maxZ) continue;
      if (ceilingOf(s) === null) { unresolvedSpaceIds.push(s.id); continue; }
      ids.add(s.id);
      const b = buildSpace(s as DollhouseSpace);
      if (!b) unresolvedSpaceIds.push(s.id); else obstacles.push(...b.obstacles);
    }
    if (sharedFailed) unresolvedSpaceIds.push(...ids);
    for (const body of sharedOf()?.bodies ?? []) {
      if (!ids.has(body.a.spaceId) && !ids.has(body.b.spaceId)) continue;
      const o = stairSharedBodyObstacle(body);
      if (!o) unresolvedSpaceIds.push(body.a.spaceId); else obstacles.push(o);
    }
    const result = stairSolidConflicts(stair, obstacles);
    const unresolved = [...new Set([...unresolvedSpaceIds, ...result.unresolvedSpaceIds])].sort();
    if (result.status === 'CONFIRMED_MODEL_INTERSECTION') return { status: result.status, conflicts: result.conflicts, unresolvedSpaceIds: unresolved };
    return { status: unresolved.length > 0 ? 'UNRESOLVED_EVIDENCE' : result.status, conflicts: result.conflicts, unresolvedSpaceIds: unresolved };
  };
}

/** One-shot form of `createStairSolidChecker` for a connection already in `input.connections`. */
export function stairSolidCheck(input: HomePlanInput, connectionId: string, options: { sharedWalls?: SharedWalls } = {}): StairSolidCheck | null {
  const c = input.connections.find((x) => x.id === connectionId && x.kind === 'STAIR');
  return c ? createStairSolidChecker(input, options)({ id: c.id, spaceAId: c.spaceAId, spaceBId: c.spaceBId, params: c.params }) : null;
}
