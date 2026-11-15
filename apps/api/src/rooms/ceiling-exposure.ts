/**
 * LV-8g (spec §4.1): is a room's ceiling open to the sky? "Top storey" is an API-side fact (`RoomDocument` has no storey field): the room's
 * `HomeSpace` sits on a `HomeLevel` of its home (`HomeSpace.levelId` -> `HomeLevel.sortOrder`, `HomeSpace.roomId` is unique), and no live
 * space on a level with a HIGHER `sortOrder` overlaps its footprint in the home frame.
 *
 * Spec decision: the spec says "highest sortOrder AND no higher space overlaps", but the first clause makes the second vacuous. The overlap
 * reading is used: a lower wing under its own roof next to a taller block is exposed too, while a room on the top level under a terrace room is
 * covered only if one really lies above it. Pure; the loader at the bottom only gathers rows.
 */
import { spaceToHome, type Vec2 } from '@keyif/scene-schema';
import { polygonsOverlapArea, roomStairView, type CeilingExposure, type DollhouseInput } from '@keyif/scene-engine';
import type { HomesService } from '../homes/homes.service';
import { roomGeometries } from '../homes/homes.service';
import type { PrismaService } from '../prisma/prisma.service';

/** Overlaps below this (m2) are slivers (the same 0.05 m2 as every other zone rule), not a room above. */
export const EXPOSURE_MIN_OVERLAP = 0.05;

export interface ExposureSpace {
  x: number;
  z: number;
  rotationY: number;
  /** False while the space sits at the home origin only because it was never placed (its position means nothing). */
  placed: boolean;
  levelSortOrder: number;
  /** The room's floor polygon (room frame); null = unreadable document. */
  polygon: readonly Vec2[] | null;
}

const inHomeFrame = (space: ExposureSpace): Vec2[] =>
  space.polygon!.map((p) => {
    const h = spaceToHome({ ...space, elevation: 0 }, 0, [p[0], p[1]]);
    return [h.x, h.z] as Vec2;
  });

/** Facts about the home's levels the spaces alone cannot give. */
export interface ExposureLevels {
  /** The room's level lies below the datum (elevation < 0): a basement is never a roof host. */
  basement?: boolean;
  /** A level above the room's has no live placed space: the upper floor is not scanned yet, so "top" cannot be told. */
  emptyHigherLevel?: boolean;
}

/**
 * `self` null (no space for the room: a room without a home) or unplaced -> UNKNOWN. A live higher-level space that overlaps the footprint ->
 * COVERED (wins over UNKNOWN). Not judgeable -> UNKNOWN: a higher space that is unplaced or unreadable, a higher level with no placed space yet,
 * a basement room with nothing above it (never TOP; deviation from the spec text, which only said "highest level"). Else TOP.
 */
export function ceilingExposureOf(self: ExposureSpace | null, others: readonly ExposureSpace[], levels: ExposureLevels = {}): CeilingExposure {
  if (!self || !self.placed) return 'UNKNOWN';
  const higher = others.filter((o) => o.levelSortOrder > self.levelSortOrder);
  let unknown = !!levels.basement || !!levels.emptyHigherLevel;
  if (higher.length) {
    if (!self.polygon || self.polygon.length < 3) return 'UNKNOWN';
    const mine = inHomeFrame(self);
    for (const other of higher) {
      if (!other.placed || !other.polygon || other.polygon.length < 3) {
        unknown = true;
        continue;
      }
      if (polygonsOverlapArea(mine, inHomeFrame(other)) >= EXPOSURE_MIN_OVERLAP) return 'COVERED';
    }
  }
  return unknown ? 'UNKNOWN' : 'TOP';
}

type Db = Pick<PrismaService, 'homeSpace' | 'homeLevel' | '$queryRaw'>;

/** What the loader found: the exposure and the handle `loadStairCeilingRings` needs. */
export interface LoadedExposure {
  exposure: CeilingExposure;
  /** The room's space and home, absent for a room without a home. */
  space?: { spaceId: string; homeId: string; userId: string };
}

/** Gathers the rows `ceilingExposureOf` needs: two small queries plus the polygons of the rooms on higher levels only (none for a top room). */
export async function loadCeilingExposure(db: Db, roomId: string): Promise<LoadedExposure> {
  const row = await db.homeSpace.findFirst({
    where: { roomId, room: { deletedAt: null }, home: { deletedAt: null } },
    select: { id: true, homeId: true, x: true, z: true, rotationY: true, placed: true, level: { select: { sortOrder: true, elevation: true } }, home: { select: { userId: true } } },
  });
  if (!row) return { exposure: 'UNKNOWN' };
  const handle = { spaceId: row.id, homeId: row.homeId, userId: row.home.userId };
  const [higher, levels] = await Promise.all([
    db.homeSpace.findMany({
      where: { homeId: row.homeId, level: { sortOrder: { gt: row.level.sortOrder } }, room: { deletedAt: null } },
      select: { roomId: true, levelId: true, x: true, z: true, rotationY: true, placed: true, level: { select: { sortOrder: true } } },
    }),
    db.homeLevel.findMany({ where: { homeId: row.homeId, sortOrder: { gt: row.level.sortOrder } }, select: { id: true } }),
  ]);
  const flags: ExposureLevels = {
    basement: row.level.elevation < 0,
    emptyHigherLevel: levels.some((l) => !higher.some((h) => h.levelId === l.id && h.placed)),
  };
  // The polygons are read only when a higher space exists to compare with (the common top room costs no geometry query).
  const geometries = higher.length ? await roomGeometries(db as never, [roomId, ...higher.map((h) => h.roomId)]) : new Map();
  const view = (s: { x: number; z: number; rotationY: number; placed: boolean; level: { sortOrder: number } }, id: string): ExposureSpace => ({
    x: s.x, z: s.z, rotationY: s.rotationY, placed: s.placed, levelSortOrder: s.level.sortOrder, polygon: geometries.get(id)?.floorPolygon ?? null,
  });
  return { exposure: ceilingExposureOf(view(row, roomId), higher.map((h) => view(h, h.roomId)), flags), space: handle };
}

/**
 * The stairwell openings that cut this room's CEILING (stairs whose lower space is this room), room frame, from the home's stairs (the same
 * `roomStairView` the editor draws, so the guard and the shell cannot disagree). Loaded only when the layer holds a skylight.
 */
export async function loadStairCeilingRings(homes: Pick<HomesService, 'get'>, space: NonNullable<LoadedExposure['space']>, strict = true): Promise<Vec2[][]> {
  try {
    // Cost: `homes.get` loads the whole home (levels, spaces, geometry, connections); only a design holding a skylight pays it.
    const home = await homes.get(space.userId, space.homeId);
    return roomStairView(home as unknown as DollhouseInput, space.spaceId).ceilingRings;
  } catch (e) {
    if ((e as { getStatus?: () => number }).getStatus?.() === 404) return []; // a home without live spaces
    // A read (GET, check) must never fail because of a hint-grade fact; only a save stays strict.
    if (!strict) return [];
    throw e;
  }
}
