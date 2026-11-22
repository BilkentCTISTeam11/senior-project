import { spaceToHome, type Vec2 } from '@keyif/scene-schema';
import {
  extrudeRoom,
  WALL_THICKNESS,
  type CornerMesh,
  type FloorBand,
  type FrameTopMesh,
  type MeshData,
  type StructureMesh,
  type WallMesh,
} from './extrude';
import { stairMesh } from './stairs';
import { mergeMeshes } from './stairWellGeometry';
import { railingsMesh, type RailingPath } from './stairRailings';
import { cutRoomFloor, stairwellWarn } from './stairwell';
import { homeStairs, type HomeStair } from './homeStairs';
import { spaceCutRingsFor, spaceVoids, voidRingsFor, type SpaceVoid } from './homeVoids';
import { voidGuards, type VoidGuard, type VoidGuardRoom } from './voidGuard';
import type { HomePlanInput, HomePlanRoom, HomePlanSpace } from './homePlan';
import { ensureCounterClockwise, wallsOf, type WallSegment } from './polygon';
import type { RoomSharedWalls, SharedWalls } from './sharedWalls';
import { sharedRoomOpenings, sharedWallSkips } from './sharedWallsView';

/**
 * P3-3c dollhouse geometry (pure; no cache here, the render layer memoises per room id + home.updatedAt).
 * Same structural input as `homePlan`, with the room's `ceilingHeight` required.
 */
export type DollhouseRoom = HomePlanRoom & { ceilingHeight: number };
export type DollhouseSpace = Omit<HomePlanSpace, 'room'> & { room: DollhouseRoom };
export interface DollhouseInput extends Omit<HomePlanInput, 'spaces'> {
  spaces: readonly DollhouseSpace[];
}

/** A convex-corner block without its roof pieces. */
export type DollhouseCorner = Omit<CornerMesh, 'roof' | 'roofPrevSide' | 'roofNextSide'>;

/**
 * The kept `extrudeRoom` meshes: no ceiling, ceilingTop, roofBands or corner roofs. The dropped-ceiling and frame parts are
 * present only with `DollhouseOptions.ceilingDetail`; `raisedWallCaps` only when a raised area meets a wall.
 */
export interface DollhouseParts {
  floor: MeshData;
  floorEdge: MeshData;
  floorBottom: MeshData;
  floorBands: FloorBand[];
  /** Each wall keeps `wallIndex`, `outer`, `cap`, `startCap`, `endCap`, `reveals`. */
  walls: WallMesh[];
  corners: DollhouseCorner[];
  structures: StructureMesh[];
  raisedTops: MeshData[];
  raisedRisers: MeshData[];
  /**
   * LV-8c: the platform's caps against the walls (on the wall's inner face; draw with a polygon offset, never pick). Absent, not
   * empty, when no raised area meets a wall, so a home without raised floors is what it was.
   */
  raisedWallCaps?: MeshData[];
  /** `ceilingDetail` only (each key absent when empty): the dropped-ceiling and frame faces, see `extrudeRoom`. */
  droppedCeilingTops?: MeshData[];
  droppedCeilingRisers?: MeshData[];
  droppedCeilingWallCaps?: MeshData[];
  ceilingFrameTops?: FrameTopMesh[];
  ceilingFrameRisers?: MeshData[];
  slabTops?: MeshData[];
  /** P3-6d: the cut edges of a stairwell opening inside the room (y 0 to -WALL_THICKNESS, normals into the hole); only on rooms with an opening. */
  floorHoleSides?: MeshData;
}

export interface DollhouseRoomGeometry {
  spaceId: string;
  roomId: string;
  levelId: string;
  kind: string;
  roomType: string | null;
  /** Position in the home frame (y = level elevation + space elevation) and rotation about +Y. */
  transform: { x: number; y: number; z: number; rotationY: number };
  /** Metres; the walls' full height. */
  height: number;
  /** Wall segments of the counter-clockwise polygon, index-aligned with `parts.walls[i].wallIndex`. */
  walls: WallSegment[];
  parts: DollhouseParts;
  /** P3-3f: the shared walls applied to this room (its replaced wall intervals and inferred openings); absent when none were asked for or none apply. */
  shared?: RoomSharedWalls;
}

export interface DollhouseBounds {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}
/** P3-6b: a stair mesh in the home frame (no extra transform). Shown when its lower level is shown. */
export interface DollhouseStair {
  connectionId: string;
  lowerLevelId: string;
  upperLevelId: string;
  lowerY: number;
  upperY: number;
  /** The stair, its well and every railing except the stairwell guard. */
  mesh: MeshData;
  /**
   * P3-6h h1.9: the stairwell guard (its rails and balusters; the guard has no newels), the only part that stands on the upper
   * floor. Split from `mesh` by construction, so the two together hold exactly what one merged mesh held. Absent without a guard.
   */
  meshUpper?: MeshData;
  /** Transient wall-mounted handrails when explicitly separated; host attribution is unresolved. */
  wallHandrails?: MeshData;
  /**
   * The same wall handrails (rails and their brackets) split by the wall each one is mounted on, so the host can fade a rail with its wall.
   * A rail that spans several walls belongs to the wall it follows longest; `bodyId` is set when a shared body replaces that stretch of the
   * wall (the rail then fades with the body). A part without `spaceId` has no wall to follow and stays as it is. Only with `supportedWallHandrailsOnly`.
   */
  wallHandrailParts?: DollhouseWallHandrailPart[];
}
export interface DollhouseWallHandrailPart {
  spaceId?: string;
  wallIndex?: number;
  bodyId?: string;
  mesh: MeshData;
}
/** A room whose floor stayed uncut because the cut failed (`Dollhouse.floorCutFailures`). */
export interface DollhouseFloorCutFailure {
  spaceId: string;
  reason: string;
}

export interface Dollhouse {
  rooms: DollhouseRoomGeometry[];
  /** P3-3f: the shared walls the rooms were built with (bodies, notes, inferred openings); absent when not asked for. */
  sharedWalls?: SharedWalls;
  stairs: DollhouseStair[];
  /** P3-6m: the walls a wall handrail stands against; the classic 3B leaves them uncut. Absent without a supported wall rail. */
  wallLifts?: DollhouseWallLift[];
  /**
   * P3-6q S3: the guard rails along the cut edges of the gallery voids inside the upper rooms (see `voidGuards`), one entry per upper room of a
   * void, in the home frame. Shown when the guard's level is shown. Absent without a guard (like `wallLifts`: the output of a home without a
   * gallery void is what it was).
   */
  voidGuards?: VoidGuard[];
  /**
   * Review 2 E1: the rooms whose floor could not be cut although a stairwell or a gallery void reaches them (the cut failed on every grid
   * of `CUT_FLOOR_GRIDS`): their floor is drawn whole. Absent when every cut worked (the normal case).
   */
  floorCutFailures?: DollhouseFloorCutFailure[];
  /** Home-frame bounds of the drawn rooms (floor polygons and heights) and stair meshes; null when none are drawn. */
  bounds: DollhouseBounds | null;
}

/**
 * P3-6m: a stretch `u0..u1` (metres from the mesh wall's start, already widened by `WALL_LIFT_MARGIN`) of wall `wallIndex` of room `spaceId`
 * that stays full height behind a wall handrail. `bodyId` is set when a shared body replaces that stretch of the room's wall: the body is lifted.
 */
export interface DollhouseWallLift {
  spaceId: string;
  wallIndex: number;
  bodyId?: string;
  u0: number;
  u1: number;
}
/** The lift reaches this far beyond the rail along the wall, metres. */
export const WALL_LIFT_MARGIN = 0.2;

const finite = (n: number) => Number.isFinite(n);

function drawable(s: DollhouseSpace): boolean {
  const r = s.room;
  return (
    s.placed &&
    !r.invalid &&
    r.floorPolygon.length >= 3 &&
    r.floorPolygon.every((p) => finite(p[0]) && finite(p[1])) &&
    finite(s.x) && finite(s.z) && finite(s.rotationY) && finite(s.elevation) &&
    finite(r.ceilingHeight) && r.ceilingHeight > 0 &&
    // Consecutive vertices (including the closing pair) must not coincide.
    r.floorPolygon.every((p, i) => {
      const q = r.floorPolygon[(i + 1) % r.floorPolygon.length]!;
      return Math.hypot(q[0] - p[0], q[1] - p[1]) >= 1e-6;
    })
  );
}

/** The exact rule `homeDollhouse` uses to draw a space: known level with a finite elevation, placed, valid, sane polygon. */
export function isDollhouseDrawable(space: DollhouseSpace, levels: readonly { id: string; elevation: number }[]): boolean {
  const level = levels.find((l) => l.id === space.levelId);
  return level !== undefined && finite(level.elevation) && drawable(space);
}

/**
 * The dollhouse of a home: every placed, valid room extruded once in its own frame (walls full height, no ceilings),
 * with the transform that places it in the home frame. A room whose extrusion throws is skipped.
 */
export function homeDollhouse(input: DollhouseInput, options: DollhouseOptions = {}): Dollhouse {
  return homeDollhouseStairs(input, homeDollhouseRooms(input, options), options.voids ? { voids: options.voids } : {});
}

/**
 * P3-3f: `sharedWalls` (from `sharedWalls(input)`, cached by the caller) makes the home views draw the wall between two scanned
 * rooms once: each room's own wall pieces skip the replaced intervals (`extrudeRoom`'s `skipWallIntervals`), its openings become
 * the union openings of the pair, and the stair hall gets its inferred opening. Absent: the legacy rooms, byte for byte.
 */
export interface DollhouseOptions {
  sharedWalls?: SharedWalls;
  /** P3-6q S2: see `DollhouseStairOptions.voids` (only read by `homeDollhouse`, which passes it on to the stair half). */
  voids?: readonly SpaceVoid[];
  /**
   * LV-8c follow-up: also build the room's dropped ceiling areas, ceiling frame (profile, thin slabs) and their wall caps into `parts`
   * (`droppedCeiling*`, `ceilingFrame*`, `slabTops`). Default false: the top-down dollhouse has no ceiling, and these would hide the room
   * from above. For first-person views inside the rooms (the villa walk). The room's flat ceiling is not built either way.
   */
  ceilingDetail?: boolean;
}

/** The options of the stair-dependent half (`homeDollhouseStairs`). */
export interface DollhouseStairOptions {
  separateWallHandrails?: boolean;
  supportedWallHandrailsOnly?: boolean;
  /**
   * P3-6q S2: the gallery voids whose cuts are taken out of the upper rooms' floors together with the stairwells. Absent: derived with
   * `spaceVoids(input)` (costly: memoise it on `home.updatedAt` and pass it); `[]` switches the space cuts off.
   */
  voids?: readonly SpaceVoid[];
}

/** P3-6g R3: the stair-independent half of the dollhouse: uncut rooms (memoise on home.updatedAt), their spaces and bounds. */
export interface DollhouseRooms {
  rooms: DollhouseRoomGeometry[];
  /** P3-3f: the shared walls the rooms were built with; absent when not asked for. */
  sharedWalls?: SharedWalls;
  /** The space of each room, index-aligned with `rooms`. */
  spaces: DollhouseSpace[];
  /** Bounds of the rooms alone; null when none are drawn. */
  bounds: DollhouseBounds | null;
}

const unionBounds = (b: DollhouseBounds | null, n: DollhouseBounds): DollhouseBounds =>
  b
    ? { minX: Math.min(b.minX, n.minX), maxX: Math.max(b.maxX, n.maxX), minZ: Math.min(b.minZ, n.minZ), maxZ: Math.max(b.maxZ, n.maxZ), minY: Math.min(b.minY, n.minY), maxY: Math.max(b.maxY, n.maxY) }
    : n;

const ceilingMeshes = (g: ReturnType<typeof extrudeRoom>): MeshData[] => [
  ...g.droppedCeilingTops, ...g.droppedCeilingRisers, ...g.droppedCeilingWallCaps, ...g.ceilingFrameTops, ...g.ceilingFrameRisers, ...g.slabTops,
];

/** The `ceilingDetail` parts of a room geometry; a key is left out when its list is empty. */
function ceilingDetailParts(g: ReturnType<typeof extrudeRoom>): Partial<DollhouseParts> {
  const out: Partial<DollhouseParts> = {};
  if (g.droppedCeilingTops.length > 0) out.droppedCeilingTops = g.droppedCeilingTops;
  if (g.droppedCeilingRisers.length > 0) out.droppedCeilingRisers = g.droppedCeilingRisers;
  if (g.droppedCeilingWallCaps.length > 0) out.droppedCeilingWallCaps = g.droppedCeilingWallCaps;
  if (g.ceilingFrameTops.length > 0) out.ceilingFrameTops = g.ceilingFrameTops;
  if (g.ceilingFrameRisers.length > 0) out.ceilingFrameRisers = g.ceilingFrameRisers;
  if (g.slabTops.length > 0) out.slabTops = g.slabTops;
  return out;
}

/** Every placed, valid room extruded once (no stair, no floor cuts). Pure; the result is never mutated by `homeDollhouseStairs`. */
export function homeDollhouseRooms(input: DollhouseInput, options: DollhouseOptions = {}): DollhouseRooms {
  const elevationOf = new Map(input.levels.map((l) => [l.id, l.elevation]));
  const rooms: DollhouseRoomGeometry[] = [];
  const roomSpaces: DollhouseSpace[] = [];
  let b: DollhouseBounds | null = null;
  for (const s of input.spaces) {
    if (!isDollhouseDrawable(s, input.levels)) continue;
    const levelElevation = elevationOf.get(s.levelId)!;
    const r = s.room;
    const shared = options.sharedWalls?.byRoom.get(s.id);
    let geometry;
    let walls: WallSegment[];
    let detail = false;
    try {
      // The dollhouse has no ceiling: ceilingAreas / ceilingFrame are passed only with `ceilingDetail` (first-person views).
      const build = (withCeiling: boolean) =>
        extrudeRoom(
          {
            floorPolygon: r.floorPolygon.map((p) => [p[0], p[1]] as Vec2),
            ceilingHeight: r.ceilingHeight,
            openings: shared ? sharedRoomOpenings(r.openings, shared) : [...r.openings],
            structures: [...r.structures],
            structureOpenings: [...r.structureOpenings],
            raisedAreas: [...(r.raisedAreas ?? [])],
            ...(withCeiling ? { ceilingAreas: [...(r.ceilingAreas ?? [])], ...(r.ceilingFrame ? { ceilingFrame: r.ceilingFrame } : {}) } : {}),
          },
          undefined,
          shared ? { skipWallIntervals: sharedWallSkips(shared) } : {},
        );
      const wantsDetail = options.ceilingDetail === true && ((r.ceilingAreas?.length ?? 0) > 0 || r.ceilingFrame !== undefined);
      if (wantsDetail) {
        // A ceiling that cannot be built (throws, non-finite) never costs the room: it is built again without it.
        try {
          geometry = build(true);
          detail = ceilingMeshes(geometry).every((m) => m.positions.every(finite));
        } catch (e) {
          stairwellWarn(`ceiling detail failed for room ${r.id}; the room is drawn without it`, e);
          detail = false;
        }
        if (!detail && geometry) stairwellWarn(`ceiling detail not finite for room ${r.id}; the room is drawn without it`);
        if (!detail) geometry = undefined;
      }
      geometry ??= build(false);
      walls = wallsOf(ensureCounterClockwise(r.floorPolygon.map((p) => [p[0], p[1]] as Vec2)));
      if (walls.some((w) => !finite(w.length) || w.length <= 0)) continue;
      if (!geometry.floor.positions.every(finite)) continue;
    } catch {
      continue;
    }
    const origin = spaceToHome(s, levelElevation, [0, 0]);
    roomSpaces.push(s);
    rooms.push({
      spaceId: s.id,
      roomId: r.id,
      levelId: s.levelId,
      kind: s.kind,
      roomType: s.roomType,
      transform: { x: origin.x, y: origin.y, z: origin.z, rotationY: s.rotationY },
      height: r.ceilingHeight,
      walls,
      ...(shared ? { shared } : {}),
      parts: {
        floor: geometry.floor,
        floorEdge: geometry.floorEdge,
        floorBottom: geometry.floorBottom,
        floorBands: geometry.floorBands,
        walls: geometry.walls,
        corners: geometry.corners.map(({ roof: _roof, roofPrevSide: _rp, roofNextSide: _rn, ...rest }) => rest),
        structures: geometry.structures,
        raisedTops: geometry.raisedTops,
        raisedRisers: geometry.raisedRisers,
        ...(geometry.raisedWallCaps.length > 0 ? { raisedWallCaps: geometry.raisedWallCaps } : {}),
        ...(detail ? ceilingDetailParts(geometry) : {}),
      },
    });
    // Bounds: floor polygon corners (home frame) padded by the wall body thickness; y from the slab to the walls' top.
    const y0 = origin.y - WALL_THICKNESS;
    const y1 = origin.y + r.ceilingHeight;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of r.floorPolygon) {
      const h = spaceToHome(s, levelElevation, [p[0], p[1]]);
      if (h.x < minX) minX = h.x;
      if (h.x > maxX) maxX = h.x;
      if (h.z < minZ) minZ = h.z;
      if (h.z > maxZ) maxZ = h.z;
    }
    minX -= WALL_THICKNESS; maxX += WALL_THICKNESS; minZ -= WALL_THICKNESS; maxZ += WALL_THICKNESS;
    b = unionBounds(b, { minX, maxX, minZ, maxZ, minY: y0, maxY: y1 });
  }
  return { rooms, ...(options.sharedWalls ? { sharedWalls: options.sharedWalls } : {}), spaces: roomSpaces, bounds: b };
}

/**
 * P3-6i: the render meshes of one resolved stair, in the home frame (the code that was inline in `homeDollhouseStairs`).
 * The stair, its well (column / wall / solid) and every railing except the stairwell guard are merged into `mesh`
 * (one draw); the guard paths (rails and balusters, no newels) go to `meshUpper`, the only part that stands on the upper
 * floor. Each merge has its own try, so a failure there still renders the plain stair. Null when the stair has no
 * layout or params, the stair mesh throws, or it is empty or not finite; a non-finite `meshUpper` is dropped.
 */
export function stairMeshes(s: HomeStair, options: { separateWallHandrails?: boolean; supportedWallHandrailsOnly?: boolean } = {}): { mesh: MeshData; meshUpper?: MeshData; wallHandrails?: MeshData; wallHandrailParts?: DollhouseWallHandrailPart[] } | null {
  if (!s.layout || !s.params) return null;
  let mesh: MeshData;
  try {
    mesh = stairMesh(s.layout, s.params);
  } catch {
    return null;
  }
  // P3-6e: the well (column / wall / solid) and the railings (balusters, handrails, newels, guard) are merged into the stair
  // mesh (one draw, no UI change). Each has its own try, so a failure there still renders the plain stair.
  // P3-6h h1.9: the guard paths go to `meshUpper`; the side rails, newels, brackets and the well handrail stay in `mesh`.
  let meshUpper: MeshData | undefined;
  let wallHandrails: MeshData | undefined;
  let wallHandrailParts: DollhouseWallHandrailPart[] | undefined;
  const wellMesh = s.railings?.wellRaised?.mesh ?? s.well?.mesh;
  if (wellMesh) {
    try {
      mesh = mergeMeshes([mesh, wellMesh]);
    } catch (e) {
      stairwellWarn('well mesh merge failed; the stair is drawn without it', e);
    }
  }
  if (s.railings) {
    try {
      const guard = s.railings.paths.filter((q) => q.kind === 'guard');
      const rest = s.railings.paths.filter((q) => q.kind !== 'guard');
      // P3-6m: with `supportedWallHandrailsOnly` (classic 3B) a wall rail with no wall behind it is not drawn, brackets included.
      const supportedOnly = options.separateWallHandrails && options.supportedWallHandrailsOnly;
      const wall = options.separateWallHandrails ? rest.filter((q) => q.kind === 'wall' && !(supportedOnly && q.wallSupport?.supported === false)) : [];
      const remaining = options.separateWallHandrails ? rest.filter((q) => q.kind !== 'wall') : rest;
      const wallBrackets = supportedOnly ? wall.flatMap((q) => q.wallSupport?.brackets ?? []) : s.railings.brackets;
      if (wall.length) wallHandrails = railingsMesh(wall, [], wallBrackets) ?? undefined;
      if (wall.length && supportedOnly) wallHandrailParts = wallHandrailPartsOf(wall);
      const lowerRail = !options.separateWallHandrails && guard.length === 0 ? s.railings.mesh : railingsMesh(remaining, s.railings.newels, options.separateWallHandrails ? [] : s.railings.brackets);
      if (lowerRail) mesh = mergeMeshes([mesh, lowerRail]);
      if (guard.length > 0) meshUpper = railingsMesh(guard, [], []) ?? undefined;
    } catch (e) {
      stairwellWarn('railings mesh merge failed; the stair is drawn without them', e);
    }
  }
  if (meshUpper && !meshUpper.positions.every(finite)) meshUpper = undefined;
  if (wallHandrails && !wallHandrails.positions.every(finite)) wallHandrails = undefined;
  if (mesh.positions.length === 0 || !mesh.positions.every(finite)) return null;
  return { mesh, ...(meshUpper ? { meshUpper } : {}), ...(wallHandrails ? { wallHandrails } : {}), ...(wallHandrails && wallHandrailParts && wallHandrailParts.length > 0 ? { wallHandrailParts } : {}) };
}

/** The wall a rail is mounted on: the room wall its supported spans cover longest (spans of one wall add up). */
function railHost(path: RailingPath): { spaceId: string; wallIndex: number; u0: number; u1: number } | null {
  const per = new Map<string, { spaceId: string; wallIndex: number; len: number; u0: number; u1: number }>();
  for (const sp of path.wallSupport?.spans ?? []) {
    const key = `${sp.spaceId}:${sp.wallIndex}`;
    const e = per.get(key) ?? { spaceId: sp.spaceId, wallIndex: sp.wallIndex, len: 0, u0: Infinity, u1: -Infinity };
    e.len += Math.max(0, sp.u1 - sp.u0);
    e.u0 = Math.min(e.u0, sp.u0);
    e.u1 = Math.max(e.u1, sp.u1);
    per.set(key, e);
  }
  let best: { spaceId: string; wallIndex: number; len: number; u0: number; u1: number } | null = null;
  for (const e of per.values()) if (!best || e.len > best.len) best = e;
  return best;
}

/** One mesh per host wall (rails with their own brackets); rails with no span stay together in a part with no host. Hosts are kept in first-seen order. */
function wallHandrailPartsOf(wall: readonly RailingPath[]): DollhouseWallHandrailPart[] {
  const groups = new Map<string, { host: ReturnType<typeof railHost>; paths: RailingPath[] }>();
  for (const p of wall) {
    const host = railHost(p);
    const key = host ? `${host.spaceId}:${host.wallIndex}` : '';
    const g = groups.get(key) ?? { host, paths: [] };
    g.paths.push(p);
    groups.set(key, g);
  }
  const out: DollhouseWallHandrailPart[] = [];
  for (const g of groups.values()) {
    const mesh = railingsMesh(g.paths, [], g.paths.flatMap((q) => q.wallSupport?.brackets ?? []));
    if (!mesh || !mesh.positions.every(finite)) continue;
    out.push({ ...(g.host ? { spaceId: g.host.spaceId, wallIndex: g.host.wallIndex } : {}), mesh });
  }
  return out;
}

/**
 * P3-6g R3: the stair-dependent half: the stair meshes and the floor cuts they make. Rooms not touched by a stairwell keep
 * the same object as in `roomsCtx`; a cut room is a copy (the input rooms are never mutated). `homeDollhouse` is
 * `homeDollhouseStairs(input, homeDollhouseRooms(input))`.
 */
export function homeDollhouseStairs(input: DollhouseInput, roomsCtx: DollhouseRooms, options: DollhouseStairOptions = {}): Dollhouse {
  let b = roomsCtx.bounds;
  const stairs: DollhouseStair[] = [];
  const wallLifts: DollhouseWallLift[] = [];
  const homeStairList = homeStairs(input, (sp) => isDollhouseDrawable(sp, input.levels));
  for (const s of homeStairList) {
    if (!s.layout || !s.params) continue;
    const meshes = stairMeshes(s, options);
    if (!meshes) continue;
    const { mesh, meshUpper, wallHandrails, wallHandrailParts } = meshes;
    if (wallHandrails) wallLifts.push(...wallLiftsOf(s, roomsCtx));
    stairs.push({ connectionId: s.connectionId, lowerLevelId: s.lowerLevelId!, upperLevelId: s.upperLevelId!, lowerY: s.lowerY!, upperY: s.upperY!, mesh, ...(meshUpper ? { meshUpper } : {}), ...(wallHandrails ? { wallHandrails } : {}), ...(wallHandrailParts ? { wallHandrailParts: wallHandrailParts.map((p) => withBody(p, s, roomsCtx)) } : {}) });
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const pos of [mesh.positions, ...(meshUpper ? [meshUpper.positions] : []), ...(wallHandrails ? [wallHandrails.positions] : [])]) {
      for (let i = 0; i < pos.length; i += 3) {
        minX = Math.min(minX, pos[i]!); maxX = Math.max(maxX, pos[i]!);
        minY = Math.min(minY, pos[i + 1]!); maxY = Math.max(maxY, pos[i + 1]!);
        minZ = Math.min(minZ, pos[i + 2]!); maxZ = Math.max(maxZ, pos[i + 2]!);
      }
    }
    b = unionBounds(b, { minX, maxX, minZ, maxZ, minY, maxY });
  }
  const voids = options.voids ?? spaceVoids(input).voids;
  const floorCutFailures: DollhouseFloorCutFailure[] = [];
  const rooms = cutStairwells(roomsCtx.rooms, roomsCtx.spaces, homeStairList, voids, floorCutFailures);
  const guards = voidGuardsOf(input, roomsCtx, voids);
  return { rooms, ...(floorCutFailures.length > 0 ? { floorCutFailures } : {}), ...(roomsCtx.sharedWalls ? { sharedWalls: roomsCtx.sharedWalls } : {}), stairs, ...(wallLifts.length > 0 ? { wallLifts } : {}), ...(guards.length > 0 ? { voidGuards: guards } : {}), bounds: b };
}

/** P3-6q S3: the guards of the voids' cuts, for the upper rooms they cut (home-frame polygon, floor y as the room's own transform). */
function voidGuardsOf(input: DollhouseInput, roomsCtx: DollhouseRooms, voids: readonly SpaceVoid[]): VoidGuard[] {
  if (voids.length === 0) return [];
  const cutRooms = new Set(voids.flatMap((v) => v.cuts.map((c) => c.spaceId)));
  const elevationOf = new Map(input.levels.map((l) => [l.id, l.elevation]));
  const guardRooms: VoidGuardRoom[] = [];
  roomsCtx.rooms.forEach((room, i) => {
    const space = roomsCtx.spaces[i]!;
    if (!cutRooms.has(space.id)) return;
    const polygon = space.room.floorPolygon.map((p) => {
      const h = spaceToHome(space, elevationOf.get(space.levelId)!, [p[0], p[1]]);
      return [h.x, h.z] as Vec2;
    });
    guardRooms.push({ id: space.id, levelId: space.levelId, polygon, floorY: room.transform.y });
  });
  try {
    return voidGuards(voids, guardRooms);
  } catch (e) {
    stairwellWarn('void guard failed; no gallery guard is drawn', e);
    return [];
  }
}

/** Sets `bodyId` on a part whose host stretch of the wall is replaced by a shared body (the rail then fades with that body). */
function withBody(part: DollhouseWallHandrailPart, s: HomeStair, roomsCtx: DollhouseRooms): DollhouseWallHandrailPart {
  if (part.spaceId === undefined || part.wallIndex === undefined) return part;
  const room = roomsCtx.rooms.find((r) => r.spaceId === part.spaceId);
  let best: { bodyId: string; len: number } | null = null;
  for (const path of s.railings?.paths ?? []) {
    if (path.kind !== 'wall' || !path.wallSupport?.supported) continue;
    const host = railHost(path);
    if (!host || host.spaceId !== part.spaceId || host.wallIndex !== part.wallIndex) continue;
    for (const iv of room?.shared?.intervals ?? []) {
      if (iv.wallIndex !== part.wallIndex) continue;
      const len = Math.min(host.u1, iv.u1) - Math.max(host.u0, iv.u0);
      if (len > 1e-6 && (!best || len > best.len)) best = { bodyId: iv.bodyId, len };
    }
  }
  return best ? { ...part, bodyId: best.bodyId } : part;
}

/** P3-6m: the wall stretches behind the supported wall handrails of one stair, widened by the margin; plus the shared bodies that replace parts of them. */
function wallLiftsOf(s: HomeStair, roomsCtx: DollhouseRooms): DollhouseWallLift[] {
  const out: DollhouseWallLift[] = [];
  for (const path of s.railings?.paths ?? []) {
    if (path.kind !== 'wall' || !path.wallSupport?.supported) continue;
    for (const sp of path.wallSupport.spans) {
      const room = roomsCtx.rooms.find((r) => r.spaceId === sp.spaceId);
      const wall = room?.walls[sp.wallIndex];
      if (!room || !wall) continue;
      const u0 = Math.max(0, sp.u0 - WALL_LIFT_MARGIN);
      const u1 = Math.min(wall.length, sp.u1 + WALL_LIFT_MARGIN);
      out.push({ spaceId: sp.spaceId, wallIndex: sp.wallIndex, u0, u1 });
      for (const iv of room.shared?.intervals ?? []) {
        if (iv.wallIndex === sp.wallIndex && iv.u0 < u1 && iv.u1 > u0) out.push({ spaceId: sp.spaceId, wallIndex: sp.wallIndex, bodyId: iv.bodyId, u0: Math.max(u0, iv.u0), u1: Math.min(u1, iv.u1) });
      }
    }
  }
  return out;
}

/**
 * P3-6d post-step: every upper room under a stair's opening gets its floor cut (floor, floorBottom, raised tops and
 * risers) and a `floorHoleSides` strip. The opening is measured at each room's own floor height and clipped to the room
 * polygon, so wall bodies and `floorBands` stay as they are; rooms not touched keep their meshes untouched.
 * P3-6q S2: the cut of a room is the stairwell rings plus the room's gallery-void cuts (`voidRingsFor`), taken out in one call.
 */
function cutStairwells(
  rooms: DollhouseRoomGeometry[],
  spaces: readonly DollhouseSpace[],
  stairs: readonly ReturnType<typeof homeStairs>[number][],
  voids: readonly SpaceVoid[],
  failures: DollhouseFloorCutFailure[],
): DollhouseRoomGeometry[] {
  const usable = stairs.filter((s) => s.layout && s.params && s.upperLevelId !== null);
  if (usable.length === 0 && voids.length === 0) return rooms.slice();
  return rooms.map((room, i) => {
    const space = spaces[i]!;
    const rings = voidRingsFor(space, room.transform.y, usable, voids);
    if (rings.length === 0) return room;
    const r = space.room;
    let cut;
    try {
      cut = cutRoomFloor({
        floorPolygon: r.floorPolygon.map((p) => [p[0], p[1]] as Vec2),
        opening: rings,
        raisedAreas: [...(r.raisedAreas ?? [])] as never,
        raisedTops: room.parts.raisedTops,
        raisedRisers: room.parts.raisedRisers,
        ...(room.parts.raisedWallCaps ? { raisedWallCaps: room.parts.raisedWallCaps } : {}),
      });
    } catch (e) {
      stairwellWarn(`floor cut failed for room ${room.roomId}; its floor stays uncut`, e);
      failures.push({ spaceId: space.id, reason: e instanceof Error ? e.message : String(e) });
      return room;
    }
    if (cut?.failed) {
      failures.push({ spaceId: space.id, reason: cut.reason });
      return room;
    }
    if (!cut || !cut.floor.positions.every(finite)) return room;
    // A space cut that leaves no floor at all is not a gallery (the derivation caps it at 90 %): the room keeps its floor.
    if (cut.floor.positions.length === 0 && spaceCutRingsFor(space, voids).length > 0) return room;
    return {
      ...room,
      parts: { ...room.parts, floor: cut.floor, floorBottom: cut.floorBottom, raisedTops: cut.raisedTops, raisedRisers: cut.raisedRisers, ...(cut.raisedWallCaps ? { raisedWallCaps: cut.raisedWallCaps } : {}), floorHoleSides: cut.floorHoleSides },
    };
  });
}
