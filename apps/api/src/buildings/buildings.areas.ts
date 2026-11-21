import { RoomStructureSchema, Vec2Schema } from '@keyif/scene-schema';
import { homeAreaTable, roomSummary, type AreaGroupKey, type HomePlanInput, type HomePlanSpace, type RoomSummary } from '@keyif/scene-engine';
import { z } from 'zod';
import { Prisma } from '../generated/prisma/client';
import { SizeCappedCache } from './buildings.cache';

/**
 * P3-8a Rev 3 R3-4: the unit schedule's areas come from the engine's own `homeAreaTable` on a SLIM per-home input, so a unit's net
 * area is the home's own table total (overlapping rooms counted once, stair and gallery voids off the upper room).
 *
 * The slim input is what `GET /homes/:id` hands the web, minus what an area never needs: openings, structure openings, zones,
 * raised areas and the captured stair objects. It keeps the pose, `floor_polygon`, `ceiling_height`, the `structures` slice of the
 * document (read once per room) and the `STAIR` connection rows. Neither the home detail nor this input carries `ceilingAreas` or
 * `ceilingFrame`, so the gallery voids agree with the home's own table.
 */

export interface AreaLevelRow {
  id: string;
  homeId: string;
  name: string;
  sortOrder: number;
  elevation: number;
}
/** One live room of a home with its space: columns plus the `structures` slice. */
export interface AreaSpaceRow {
  id: string;
  homeId: string;
  levelId: string;
  kind: string;
  roomType: string | null;
  x: number;
  z: number;
  rotationY: number;
  elevation: number;
  placed: boolean;
  roomId: string;
  name: string;
  floorPolygon: unknown;
  ceilingHeight: number;
  /** `document -> 'structures'`; null when the room has none. */
  structures: unknown;
}
export interface AreaConnectionRow {
  id: string;
  homeId: string;
  spaceAId: string;
  spaceBId: string | null;
  params: unknown;
}

const PolygonSchema = z.array(Vec2Schema).min(3);
/** As `roomGeometries` reads it: a malformed array degrades to none, never makes the room invalid. */
const StructuresSchema = RoomStructureSchema.array().nullish().transform((v) => v ?? []).catch([]);

/** Rows to the engine's input. A room with an unusable polygon is `invalid` (as in the home detail: it has no area, and a note says so). */
export function slimHomePlanInput(levels: readonly AreaLevelRow[], spaces: readonly AreaSpaceRow[], connections: readonly AreaConnectionRow[]): HomePlanInput {
  return {
    levels: levels.map((l) => ({ id: l.id, sortOrder: l.sortOrder, elevation: l.elevation, name: l.name })),
    spaces: spaces.map((s): HomePlanSpace => {
      const polygon = PolygonSchema.safeParse(s.floorPolygon);
      return {
        id: s.id, levelId: s.levelId, kind: s.kind, roomType: s.roomType, x: s.x, z: s.z, rotationY: s.rotationY, elevation: s.elevation, placed: s.placed,
        room: {
          id: s.roomId,
          name: s.name,
          floorPolygon: polygon.success ? polygon.data : [],
          openings: [],
          structureOpenings: [],
          structures: StructuresSchema.parse(s.structures),
          ceilingHeight: s.ceilingHeight,
          invalid: !polygon.success,
        },
      };
    }),
    connections: connections.map((c) => ({ id: c.id, spaceAId: c.spaceAId, spaceBId: c.spaceBId, openingAId: null, openingBId: null, stale: false, kind: 'STAIR', params: c.params })),
  };
}

/** What the schedule needs of one room row of the home's area table. */
export interface HomeAreaRow {
  spaceId: string;
  levelId: string;
  group: AreaGroupKey;
  placed: boolean;
  invalid: boolean;
  nested: boolean;
  /** `netAreaScan` minus the stair and gallery voids. */
  netArea: number;
  /** What the row adds to its subtotal (`netArea` minus the overlap; 0 for a nested or unplaced room). */
  countedArea: number;
  overlapArea: number;
  stairVoid: number;
  galleryVoid: number;
}
/** The cached result per `(homeId, home.updatedAt)`: independent of any building, so the mapping is applied at read time. */
export interface HomeAreaEntry {
  rows: HomeAreaRow[];
  /** The home table's `total` (indoor + circulation), m²: the unit's net area. */
  net: number;
  /** The OUTDOOR subtotal, m²: the unit's open area. */
  open: number;
  /** "3+1" from the room types of every live room of the home, placed or not; null when there is neither a room nor a salon. */
  roomSummary: RoomSummary | null;
  /** Live rooms of the home. */
  roomCount: number;
}

export function homeAreaEntry(input: HomePlanInput): HomeAreaEntry {
  const table = homeAreaTable(input);
  return {
    rows: table.rows.map((r) => ({
      spaceId: r.spaceId, levelId: r.levelId, group: r.group, placed: r.placed, invalid: r.invalid, nested: r.nested,
      netArea: r.netArea, countedArea: r.countedArea, overlapArea: r.overlapArea, stairVoid: r.stairVoid, galleryVoid: r.galleryVoid,
    })),
    net: table.total,
    open: table.groups.find((g) => g.key === 'OUTDOOR')?.subtotal ?? 0,
    roomSummary: roomSummary(input.spaces.map((s) => s.roomType)),
    roomCount: input.spaces.length,
  };
}

/** Per-process cache size; one small entry per home version. */
export const HOME_AREA_CACHE_MAX = 2000;

/**
 * Keyed by `(homeId, home.updatedAt)`. Every writer of what an area reads (a room's polygon, structures or ceiling height, a space's
 * pose, level or elevation, a level, a STAIR connection, the capture layout) takes the home lock, which bumps `home.updatedAt`.
 */
export class HomeAreaCache extends SizeCappedCache<HomeAreaEntry> {
  constructor(max = HOME_AREA_CACHE_MAX) {
    super(max);
  }

  static key(homeId: string, homeUpdatedAt: Date): string {
    return `${homeId}|${homeUpdatedAt.getTime()}`;
  }
}

// ───────────────────────────── the slim queries ─────────────────────────────

/**
 * The live rooms (with their space) of the given homes. Columns, plus `document -> 'structures'` ONCE per room: Postgres cannot read a
 * slice of a jsonb value, so this detoasts that room's document once (the old schedule query did it three times); nothing else of the
 * document is selected or returned.
 */
export const areaSpacesSql = (homeIds: readonly string[]): Prisma.Sql => Prisma.sql`
  SELECT s.id, s.home_id AS "homeId", s.level_id AS "levelId", s.kind::text AS kind, s.room_type::text AS "roomType",
         s.x, s.z, s.rotation_y AS "rotationY", s.elevation, s.placed,
         r.id AS "roomId", r.name, r.floor_polygon AS "floorPolygon", r.ceiling_height AS "ceilingHeight",
         r.document -> 'structures' AS structures
    FROM home_spaces s
    JOIN rooms r ON r.id = s.room_id AND r.deleted_at IS NULL
   WHERE s.home_id = ANY(${[...homeIds]}::text[])
   ORDER BY s.home_id, s.id`;

export interface AreaRows {
  levels: AreaLevelRow[];
  spaces: AreaSpaceRow[];
  connections: AreaConnectionRow[];
}
type RawDb = { $queryRaw: <T = unknown>(query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => Prisma.PrismaPromise<T> };

/** Three queries for any number of homes (levels, spaces, STAIR connections), grouped by home. */
export async function readAreaRows(db: RawDb, homeIds: readonly string[]): Promise<Map<string, AreaRows>> {
  const out = new Map<string, AreaRows>(homeIds.map((id) => [id, { levels: [], spaces: [], connections: [] }]));
  if (homeIds.length === 0) return out;
  const ids = [...homeIds];
  const [levels, spaces, connections] = await Promise.all([
    db.$queryRaw<AreaLevelRow[]>`
      SELECT id, home_id AS "homeId", name, sort_order AS "sortOrder", elevation FROM home_levels WHERE home_id = ANY(${ids}::text[])`,
    db.$queryRaw<AreaSpaceRow[]>(areaSpacesSql(ids)),
    db.$queryRaw<AreaConnectionRow[]>`
      SELECT id, home_id AS "homeId", space_a_id AS "spaceAId", space_b_id AS "spaceBId", params
        FROM home_connections WHERE home_id = ANY(${ids}::text[]) AND kind::text = 'STAIR'`,
  ]);
  for (const l of levels) out.get(l.homeId)?.levels.push(l);
  for (const s of spaces) out.get(s.homeId)?.spaces.push(s);
  for (const c of connections) out.get(c.homeId)?.connections.push(c);
  return out;
}
