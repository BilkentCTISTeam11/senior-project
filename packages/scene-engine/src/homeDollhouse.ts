import { spaceToHome, type Vec2 } from '@keyif/scene-schema';
import {
  extrudeRoom,
  WALL_THICKNESS,
  type CornerMesh,
  type FloorBand,
  type MeshData,
  type StructureMesh,
  type WallMesh,
} from './extrude';
import { stairMesh } from './stairs';
import { homeStairs } from './homeStairs';
import type { HomePlanInput, HomePlanRoom, HomePlanSpace } from './homePlan';
import { ensureCounterClockwise, wallsOf, type WallSegment } from './polygon';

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

/** The kept `extrudeRoom` meshes: no ceiling, ceilingTop, roofBands, corner roofs, dropped-ceiling or frame parts. */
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
  mesh: MeshData;
}
export interface Dollhouse {
  rooms: DollhouseRoomGeometry[];
  stairs: DollhouseStair[];
  /** Home-frame bounds of the drawn rooms (floor polygons and heights) and stair meshes; null when none are drawn. */
  bounds: DollhouseBounds | null;
}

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
export function homeDollhouse(input: DollhouseInput): Dollhouse {
  const elevationOf = new Map(input.levels.map((l) => [l.id, l.elevation]));
  const rooms: DollhouseRoomGeometry[] = [];
  let b: DollhouseBounds | null = null;
  for (const s of input.spaces) {
    if (!isDollhouseDrawable(s, input.levels)) continue;
    const levelElevation = elevationOf.get(s.levelId)!;
    const r = s.room;
    let geometry;
    let walls: WallSegment[];
    try {
      // Never pass ceilingAreas / ceilingFrame: the dollhouse has no ceiling.
      geometry = extrudeRoom({
        floorPolygon: r.floorPolygon.map((p) => [p[0], p[1]] as Vec2),
        ceilingHeight: r.ceilingHeight,
        openings: [...r.openings],
        structures: [...r.structures],
        structureOpenings: [...r.structureOpenings],
        raisedAreas: [...(r.raisedAreas ?? [])],
      });
      walls = wallsOf(ensureCounterClockwise(r.floorPolygon.map((p) => [p[0], p[1]] as Vec2)));
      if (walls.some((w) => !finite(w.length) || w.length <= 0)) continue;
      if (!geometry.floor.positions.every(finite)) continue;
    } catch {
      continue;
    }
    const origin = spaceToHome(s, levelElevation, [0, 0]);
    rooms.push({
      spaceId: s.id,
      roomId: r.id,
      levelId: s.levelId,
      kind: s.kind,
      roomType: s.roomType,
      transform: { x: origin.x, y: origin.y, z: origin.z, rotationY: s.rotationY },
      height: r.ceilingHeight,
      walls,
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
    b = b
      ? { minX: Math.min(b.minX, minX), maxX: Math.max(b.maxX, maxX), minZ: Math.min(b.minZ, minZ), maxZ: Math.max(b.maxZ, maxZ), minY: Math.min(b.minY, y0), maxY: Math.max(b.maxY, y1) }
      : { minX, maxX, minZ, maxZ, minY: y0, maxY: y1 };
  }
  const stairs: DollhouseStair[] = [];
  for (const s of homeStairs(input, (sp) => isDollhouseDrawable(sp, input.levels))) {
    if (!s.layout || !s.params) continue;
    let mesh: MeshData;
    try {
      mesh = stairMesh(s.layout, s.params);
    } catch {
      continue;
    }
    if (mesh.positions.length === 0 || !mesh.positions.every(finite)) continue;
    stairs.push({ connectionId: s.connectionId, lowerLevelId: s.lowerLevelId!, upperLevelId: s.upperLevelId!, lowerY: s.lowerY!, upperY: s.upperY!, mesh });
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    const pos = mesh.positions;
    for (let i = 0; i < pos.length; i += 3) {
      minX = Math.min(minX, pos[i]!); maxX = Math.max(maxX, pos[i]!);
      minY = Math.min(minY, pos[i + 1]!); maxY = Math.max(maxY, pos[i + 1]!);
      minZ = Math.min(minZ, pos[i + 2]!); maxZ = Math.max(maxZ, pos[i + 2]!);
    }
    b = b
      ? { minX: Math.min(b.minX, minX), maxX: Math.max(b.maxX, maxX), minZ: Math.min(b.minZ, minZ), maxZ: Math.max(b.maxZ, maxZ), minY: Math.min(b.minY, minY), maxY: Math.max(b.maxY, maxY) }
      : { minX, maxX, minZ, maxZ, minY, maxY };
  }
  return { rooms, stairs, bounds: b };
}
