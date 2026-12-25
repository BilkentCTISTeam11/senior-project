import { homeToSpace, type Vec2 } from '@keyif/scene-schema';
import type { MeshData } from './extrude';
import { isDollhouseDrawable, stairMeshes, type DollhouseInput } from './homeDollhouse';
import { homeStairs, planStairsFor, type HomeStair, type PlanStair } from './homeStairs';
import type { LightStair } from './lightLines';
import { pointInPolygon } from './polygon';
import pc from './polygonClip';
import { stairwellRingsFor } from './roomStairwell';

/**
 * P3-6i: the home's stairs as seen from one room, in the room's own frame (pure; memoise on `home.updatedAt` + space id).
 *
 * Everything is derived from the home (nothing stored). Meshes stay in the HOME frame: the caller puts them in a group
 * with `frame`, which maps home-frame geometry into the room frame (position `[lx, -floorY, lz]` with
 * `[lx, lz] = homeToSpace(space, [0, 0])`, rotation `-rotationY` about +Y; y = 0 is the room's floor). The rings are
 * already in the room frame.
 */
export interface RoomStairEntry {
  connectionId: string;
  /** `lower`: the room is the stair's lower space, `mesh` only. `upper`: the room (or a neighbour the stair meets) is on the upper level, `mesh` and `meshUpper` (the stairwell guard). */
  role: 'lower' | 'upper';
  /** Home frame. The stair, its well and every railing except the stairwell guard. */
  mesh: MeshData;
  /** Home frame. The stairwell guard; only on `upper` entries that have one. */
  meshUpper?: MeshData;
  /** CV3-11: what a step light needs of the stair (home frame). */
  light?: LightStair;
}

export interface RoomStairFrame {
  /** [lx, -floorY, lz]. */
  position: [number, number, number];
  /** Radians about +Y; the negative of the space's rotation. */
  rotationY: number;
}

export interface RoomStairView {
  stairs: RoomStairEntry[];
  frame: RoomStairFrame;
  /** Stairwell openings that cut this room's floor, room frame (rings, counter-clockwise). Includes neighbours' stairs. */
  floorRings: Vec2[][];
  /** Openings of stairs whose lower space is this room, room frame: they cut this room's ceiling. */
  ceilingRings: Vec2[][];
  /** The room's polygon as the HOME stores it (a copy), room frame. Empty for the empty view. */
  homePolygon: Vec2[];
  /** `roomPolygonKey(homePolygon)`: compare with `roomPolygonKey(liveRoom.floorPolygon)`; draw only while equal (stale-frame rule). '' for the empty view. */
  homePolygonKey: string;
  /** The stairs on this room's level for the 2D plan (lower level: `up`, upper level: `down`), every point in the ROOM frame. */
  planStairs: PlanStair[];
}

const deepFreeze = <T extends object>(o: T): T => {
  for (const v of Object.values(o)) if (v && typeof v === 'object' && !Object.isFrozen(v)) deepFreeze(v);
  return Object.freeze(o);
};

/** The one view returned for an unplaced or invalid space, a room with no stairs, or a home without stairs. Frozen; compare by identity. */
export const EMPTY_ROOM_STAIR_VIEW: RoomStairView = deepFreeze({
  stairs: [],
  frame: { position: [0, 0, 0], rotationY: 0 },
  floorRings: [],
  ceilingRings: [],
  homePolygon: [],
  homePolygonKey: '',
  planStairs: [],
});

/** The polygon rounded to 1e-4 m, as the editor's camera rig keys it (`x,z;x,z;...`). */
export const roomPolygonKey = (polygon: readonly (readonly number[])[]): string =>
  polygon.map((p) => `${Math.round(p[0]! * 1e4)},${Math.round(p[1]! * 1e4)}`).join(';');

const nz = (n: number): number => (n === 0 ? 0 : n);

/** Overlap of two polygons (any winding) above `min` m²; when the overlap cannot be computed, whether one has a corner inside the other. */
function polygonsMeet(a: readonly Vec2[], b: readonly Vec2[], min = 1e-3): boolean {
  if (a.length < 3 || b.length < 3) return false;
  const ring = (r: readonly Vec2[]): [number, number][] => r.map((p) => [p[0], p[1]] as [number, number]);
  let hit: ReturnType<typeof pc.intersection>;
  try {
    hit = pc.intersection([ring(a)], [ring(b)]);
  } catch {
    return a.some((p) => pointInPolygon(p, b)) || b.some((p) => pointInPolygon(p, a));
  }
  let area = 0;
  for (const poly of hit)
    poly.forEach((r, i) => {
      let s = 0;
      for (let k = 0; k < r.length; k++) {
        const p = r[k]!;
        const q = r[(k + 1) % r.length]!;
        s += p[0] * q[1] - q[0] * p[1];
      }
      area += (i === 0 ? 1 : -1) * Math.abs(s / 2);
    });
  return area > min;
}

function mapPlanStair(p: PlanStair, f: (v: Vec2) => Vec2): PlanStair {
  const line = (l: readonly Vec2[]) => l.map(f);
  const lines = (ls: readonly (readonly Vec2[])[]) => ls.map(line);
  const well = p.well ? { mode: p.well.mode, outline: lines(p.well.outline) } : undefined;
  if (p.role === 'up') {
    return {
      connectionId: p.connectionId,
      role: 'up',
      footprint: line(p.footprint),
      treadLines: p.treadLines.map((t) => ({ a: f(t.a), b: f(t.b), dashed: t.dashed })),
      breakLine: p.breakLine ? [f(p.breakLine[0]), f(p.breakLine[1])] : null,
      arrow: line(p.arrow),
      labelPoint: f(p.labelPoint),
      railings: lines(p.railings),
      ...(p.wallRails ? { wallRails: lines(p.wallRails) } : {}),
      ...(well ? { well } : {}),
    };
  }
  return {
    connectionId: p.connectionId,
    role: 'down',
    footprint: line(p.footprint),
    stairwell: lines(p.stairwell),
    topEdge: p.topEdge ? [f(p.topEdge[0]), f(p.topEdge[1])] : null,
    arrow: line(p.arrow),
    labelPoint: f(p.labelPoint),
    railings: lines(p.railings),
    ...(p.wallRails ? { wallRails: lines(p.wallRails) } : {}),
    ...(well ? { well } : {}),
  };
}

/**
 * The stairs of `home` that start or end in the space, plus the openings they cut in its floor and ceiling.
 *
 * - Same drawable rule as the dollhouse (`isDollhouseDrawable`); an unplaced, invalid or unknown space, a home without
 *   STAIR connections and a room no stair touches all give `EMPTY_ROOM_STAIR_VIEW` (the same frozen object).
 * - Roles come from `HomeStair.lowerSpaceId` / `upperSpaceId`, which only exist for stairs that resolve to a layout
 *   (heights decide: a reversed, same-level or invalid pair has none). A stair spanning more than one level pair gives
 *   nothing to the levels in between.
 * - A room on the stair's upper level that is neither end gets the hole (`floorRings`), and an `upper` entry only when
 *   the stair's footprint meets its polygon.
 */
export function roomStairView(home: DollhouseInput, spaceId: string): RoomStairView {
  const space = home.spaces.find((s) => s.id === spaceId);
  if (!space || !isDollhouseDrawable(space, home.levels)) return EMPTY_ROOM_STAIR_VIEW;
  if (!home.connections.some((c) => c.kind === 'STAIR')) return EMPTY_ROOM_STAIR_VIEW;
  const level = home.levels.find((l) => l.id === space.levelId)!;
  const floorY = level.elevation + space.elevation;
  const all = homeStairs(home, (sp) => isDollhouseDrawable(sp, home.levels)).filter((s) => s.layout && s.params);
  if (all.length === 0) return EMPTY_ROOM_STAIR_VIEW;

  const toRoom = (v: Vec2): Vec2 => homeToSpace(space, v) as Vec2;
  const entries: RoomStairEntry[] = [];
  const planSource: HomeStair[] = [];
  let polygon: Vec2[] | null = null;
  const roomPolygonHome = (): Vec2[] => {
    if (polygon) return polygon;
    // Room polygon in the home frame (for the neighbour test only).
    const c = Math.cos(space.rotationY);
    const sn = Math.sin(space.rotationY);
    polygon = space.room.floorPolygon.map((p): Vec2 => [space.x + p[0] * c + p[1] * sn, space.z - p[0] * sn + p[1] * c]);
    return polygon;
  };
  for (const s of all) {
    let role: 'lower' | 'upper' | null = null;
    if (s.lowerSpaceId === space.id) role = 'lower';
    else if (s.upperSpaceId === space.id) role = 'upper';
    else if (s.upperLevelId === space.levelId && stairwellRingsFor(space, floorY, [s]).length > 0 && polygonsMeet(s.layout!.footprint, roomPolygonHome())) role = 'upper';
    if (!role) continue;
    const meshes = stairMeshes(s);
    if (!meshes) continue; // the dollhouse skips such a stair too; its opening still cuts the floor
    entries.push({
      connectionId: s.connectionId,
      role,
      mesh: meshes.mesh,
      light: {
        connectionId: s.connectionId,
        layout: s.layout!,
        params: s.params!,
        ...(s.railings ? { autoWall: { left: s.railings.autoWall.left, right: s.railings.autoWall.right } } : {}),
      },
      ...(role === 'upper' && meshes.meshUpper ? { meshUpper: meshes.meshUpper } : {}),
    });
    planSource.push(s);
  }

  const floorRings = stairwellRingsFor(space, floorY, all);
  const ceilingRings: Vec2[][] = [];
  for (const s of all) {
    if (s.lowerSpaceId !== space.id) continue;
    for (const ring of s.stairwell) ceilingRings.push(ring.map(toRoom));
  }
  if (entries.length === 0 && floorRings.length === 0 && ceilingRings.length === 0) return EMPTY_ROOM_STAIR_VIEW;

  const [lx, lz] = homeToSpace(space, [0, 0]);
  const homePolygon = space.room.floorPolygon.map((p): Vec2 => [p[0], p[1]]);
  return {
    stairs: entries,
    frame: { position: [nz(lx), nz(-floorY), nz(lz)], rotationY: nz(-space.rotationY) },
    floorRings,
    ceilingRings,
    homePolygon,
    homePolygonKey: roomPolygonKey(homePolygon),
    planStairs: planStairsFor(planSource, space.levelId).map((p) => mapPlanStair(p, toRoom)),
  };
}
