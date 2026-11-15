import {
  BadRequestException,
  ConflictException,
  type HttpException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { type BuildingKind, type BuildingLevelKind, Prisma, type UnitKind } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { CreateBuildingDto, CreateBuildingUnitDto, BuildingLevelInputDto, UpdateBuildingDto, UpdateBuildingLevelDto, UpdateBuildingUnitDto } from './dto/building.dto';
import { closeFootprint, FootprintCache, homeFramePolygons, unionOutlines, type FootprintSpaceRow } from './buildings.footprints';
import {
  BUILDING_LIMITS,
  contiguousOrder,
  dbErrorKind,
  etagMatches,
  footprintEtag,
  insertIndexByElevation,
  isPermutation,
  mappingProblem,
  placementColumns,
  type DbErrorKind,
  type Problem,
  unitsBrokenByOrder,
} from './buildings.rules';
import { buildSchedule, type Schedule, type ScheduleRoomIn, scheduleToCsv } from './buildings.schedule';

type Tx = Prisma.TransactionClient;

export interface BuildingView {
  id: string;
  name: string;
  blockName: string | null;
  kind: BuildingKind;
  northAngle: number | null;
  createdAt: string;
  updatedAt: string;
}
export interface BuildingSummaryView extends BuildingView {
  levelCount: number;
  unitCount: number;
}
export interface BuildingLevelView {
  id: string;
  name: string;
  kind: BuildingLevelKind;
  sortOrder: number;
  elevation: number;
}
export interface UnitMappingView {
  homeLevelId: string;
  buildingLevelId: string;
}
export interface BuildingUnitView {
  homeId: string;
  /** The home's name (or its primary room's); empty for a removed home. */
  name: string;
  kind: UnitKind;
  unitNo: string | null;
  bbNo: string | null;
  deedGrossArea: number | null;
  placement: { bx: number; bz: number; bRotationY: number } | null;
  by: number;
  mappings: UnitMappingView[];
  /** The home was deleted (soft): the row stays until the next unit write removes it. */
  removed: boolean;
  createdAt: string;
  updatedAt: string;
}
export interface BuildingDetailView {
  building: BuildingView;
  levels: BuildingLevelView[];
  units: BuildingUnitView[];
  schedule: Schedule;
}
export interface FootprintsView {
  levelId: string;
  units: {
    homeId: string;
    placement: { bx: number; bz: number; bRotationY: number };
    by: number;
    /** A clipping step threw and the un-closed outline (or the raw rooms) is shown. */
    fallback: boolean;
    /** Multi-polygon in the unit's HOME frame: polygons of rings (outer first, holes after); `document` is never read. */
    outline: number[][][][];
  }[];
}
export type FootprintsResult = { status: 304; etag: string } | { status: 200; etag: string; body: FootprintsView };

export const notFound = (what = 'Building') => new NotFoundException({ code: 'NOT_FOUND', message: `${what} not found.` });
const conflict = (code: string, message: string, details?: Record<string, unknown>) => new ConflictException({ code, message, ...(details ? { details } : {}) });
const unprocessable = (p: Problem) => new UnprocessableEntityException(p);
const limit = (what: string, max: number) =>
  new UnprocessableEntityException({ code: 'BUILDING_LIMIT', message: `A building holds at most ${max} ${what}.`, details: { what, limit: max } });
const emptyBody = () => new BadRequestException({ code: 'VALIDATION_FAILED', message: 'Nothing to change.' });
const invalidDate = () => new BadRequestException({ code: 'VALIDATION_FAILED', message: 'baseUpdatedAt is not a date.' });

type BuildingRow = { id: string; userId: string; name: string; blockName: string | null; kind: BuildingKind; northAngle: number | null; createdAt: Date; updatedAt: Date };
const buildingView = (b: BuildingRow): BuildingView => ({
  id: b.id, name: b.name, blockName: b.blockName, kind: b.kind, northAngle: b.northAngle,
  createdAt: b.createdAt.toISOString(), updatedAt: b.updatedAt.toISOString(),
});
const levelView = (l: { id: string; name: string; kind: BuildingLevelKind; sortOrder: number; elevation: number }): BuildingLevelView => ({
  id: l.id, name: l.name, kind: l.kind, sortOrder: l.sortOrder, elevation: l.elevation,
});

type UnitRow = {
  homeId: string; kind: UnitKind; unitNo: string | null; bbNo: string | null; deedGrossArea: number | null;
  bx: number | null; bz: number | null; bRotationY: number | null; by: number; createdAt: Date; updatedAt: Date;
  levels: { homeLevelId: string; buildingLevelId: string }[];
};
export function unitView(u: UnitRow, home: { name: string | null; removed: boolean }): BuildingUnitView {
  const placed = u.bx !== null && u.bz !== null && u.bRotationY !== null;
  return {
    homeId: u.homeId,
    name: home.name ?? '',
    kind: u.kind,
    unitNo: u.unitNo,
    bbNo: u.bbNo,
    deedGrossArea: u.deedGrossArea,
    placement: placed ? { bx: u.bx!, bz: u.bz!, bRotationY: u.bRotationY! } : null,
    by: u.by,
    mappings: u.levels.map((m) => ({ homeLevelId: m.homeLevelId, buildingLevelId: m.buildingLevelId })).sort((a, b) => (a.homeLevelId < b.homeLevelId ? -1 : 1)),
    removed: home.removed,
    createdAt: u.createdAt.toISOString(),
    updatedAt: u.updatedAt.toISOString(),
  };
}

/** P3-8a building model (docs/tasks/mobile/P3-8a-building-model.md). Foreign or unknown ids answer 404. */
@Injectable()
export class BuildingsService {
  /** Closed footprint outlines per (homeId, home.updatedAt, homeLevelId); per process, size-capped (§5.1). */
  readonly footprintCache = new FootprintCache();

  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementsService,
  ) {}

  // ───────────────────────── plumbing ─────────────────────────

  /**
   * One transaction; a database error that the caller can name (`map`) becomes its HTTP error after the rollback. An error the
   * caller does not map is rethrown as it is.
   */
  private async tx<T>(fn: (tx: Tx) => Promise<T>, map?: Partial<Record<DbErrorKind, () => HttpException>>): Promise<T> {
    try {
      return await this.prisma.$transaction(fn);
    } catch (error) {
      const kind = dbErrorKind(error);
      const mapped = kind ? map?.[kind] : undefined;
      if (mapped) throw mapped();
      throw error;
    }
  }

  /**
   * The first statement of every building write (§5.2): the building row `FOR NO KEY UPDATE`, owner only; 404 otherwise.
   * Returns the row's updatedAt. Building writes never lock homes except unit add (home `FOR SHARE`).
   */
  private async lockBuilding(tx: Tx, userId: string, id: string): Promise<Date> {
    const rows = await tx.$queryRaw<{ updated_at: Date }[]>`
      SELECT updated_at FROM buildings WHERE id = ${id} AND user_id = ${userId} FOR NO KEY UPDATE`;
    if (!rows[0]) throw notFound();
    return rows[0].updated_at;
  }

  /**
   * Deletes the unit rows whose home is soft-deleted (cascading their level mappings), so they neither count toward the
   * 50-unit cap nor hold a unit number nor block a level delete. Runs on every unit write and on level delete (§4).
   */
  private async cleanupRemovedUnits(tx: Tx, buildingId: string): Promise<void> {
    await tx.$executeRaw`
      DELETE FROM building_units bu USING homes h
       WHERE bu.building_id = ${buildingId} AND h.id = bu.home_id AND h.deleted_at IS NOT NULL`;
  }

  /** Home names (the home's own, else its primary room's) and the removed flag, one slim query. */
  private async homeInfo(db: Tx | PrismaService, ids: readonly string[]): Promise<Map<string, { name: string | null; removed: boolean }>> {
    if (ids.length === 0) return new Map();
    const rows = await db.$queryRaw<{ id: string; name: string | null; deletedAt: Date | null }[]>`
      SELECT h.id, h.deleted_at AS "deletedAt",
             COALESCE(h.name, (SELECT r.name FROM home_spaces s
                                 JOIN rooms r ON r.id = s.room_id AND r.deleted_at IS NULL
                                 JOIN home_levels l ON l.id = s.level_id
                                WHERE s.home_id = h.id ORDER BY l.sort_order, s.created_at LIMIT 1)) AS name
        FROM homes h WHERE h.id = ANY(${[...ids]}::text[])`;
    return new Map(rows.map((r) => [r.id, { name: r.name, removed: r.deletedAt !== null }]));
  }

  private async rewriteOrder(tx: Tx, ordered: readonly string[], current: ReadonlyMap<string, number>): Promise<void> {
    for (const { id, sortOrder } of contiguousOrder(ordered)) {
      if (current.get(id) !== sortOrder) await tx.buildingLevel.update({ where: { id }, data: { sortOrder } });
    }
  }

  private async unitViewOf(db: Tx | PrismaService, homeId: string): Promise<BuildingUnitView> {
    const row = await db.buildingUnit.findUniqueOrThrow({ where: { homeId }, include: { levels: true } });
    const info = (await this.homeInfo(db, [homeId])).get(homeId) ?? { name: null, removed: false };
    return unitView(row, info);
  }

  // ───────────────────────── buildings ─────────────────────────

  async list(userId: string): Promise<BuildingSummaryView[]> {
    const rows = await this.prisma.building.findMany({
      where: { userId },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      include: { _count: { select: { levels: true, units: { where: { home: { deletedAt: null } } } } } },
    });
    return rows.map((b) => ({ ...buildingView(b), levelCount: b._count.levels, unitCount: b._count.units }));
  }

  async create(userId: string, dto: CreateBuildingDto): Promise<BuildingDetailView> {
    const levels = [...(dto.levels ?? [])].sort((a, b) => a.elevation - b.elevation);
    const id = await this.tx(async (tx) => {
      // The quota check takes the user lock; a create has no building row to lock first (§5.2).
      await this.entitlements.assertBuildingCreate(userId, tx);
      const row = await tx.building.create({
        data: {
          userId, name: dto.name, blockName: dto.blockName ?? null, kind: dto.kind ?? 'RESIDENTIAL', northAngle: dto.northAngle ?? null,
          levels: { create: levels.map((l, i) => ({ name: l.name, kind: l.kind ?? 'NORMAL', elevation: l.elevation, sortOrder: i })) },
        },
        select: { id: true },
      });
      return row.id;
    });
    return this.get(userId, id);
  }

  async get(userId: string, id: string): Promise<BuildingDetailView> {
    const { building, levels, units } = await this.load(userId, id);
    return { building: buildingView(building), levels: levels.map(levelView), units: units.view, schedule: await this.schedule(building, levels, units.rows, units.info) };
  }

  /** The schedule as CSV (Excel, Turkish locale), owner only. */
  async scheduleCsv(userId: string, id: string): Promise<string> {
    const { building, levels, units } = await this.load(userId, id);
    return scheduleToCsv(await this.schedule(building, levels, units.rows, units.info));
  }

  private async load(userId: string, id: string) {
    const building = await this.prisma.building.findFirst({ where: { id, userId } });
    if (!building) throw notFound();
    const [levels, rows] = await Promise.all([
      this.prisma.buildingLevel.findMany({ where: { buildingId: id }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] }),
      this.prisma.buildingUnit.findMany({ where: { buildingId: id }, include: { levels: true }, orderBy: { homeId: 'asc' } }),
    ]);
    const info = await this.homeInfo(this.prisma, rows.map((r) => r.homeId));
    const view = rows.map((r) => unitView(r, info.get(r.homeId) ?? { name: null, removed: true }));
    return { building, levels, units: { rows, info, view } };
  }

  /**
   * §6: computed from slim data only. One query returns, per live room of a live unit home, the `floor_polygon` column and the
   * `structures` slice of the document (null when the room has none): never a whole document. At most 50 homes x 30 rooms.
   */
  private async schedule(
    building: BuildingRow,
    levels: readonly { id: string; name: string; sortOrder: number }[],
    units: readonly UnitRow[],
    info: ReadonlyMap<string, { name: string | null; removed: boolean }>,
  ): Promise<Schedule> {
    const rooms = units.length === 0 ? [] : await this.prisma.$queryRaw<ScheduleRoomIn[]>`
      SELECT s.home_id AS "homeId", s.level_id AS "levelId", s.kind::text AS "spaceKind", s.room_type::text AS "roomType", s.placed,
             r.floor_polygon AS "floorPolygon",
             CASE WHEN jsonb_typeof(r.document -> 'structures') = 'array' AND jsonb_array_length(r.document -> 'structures') > 0
                  THEN r.document -> 'structures' END AS structures
        FROM building_units bu
        JOIN homes h ON h.id = bu.home_id AND h.deleted_at IS NULL
        JOIN home_spaces s ON s.home_id = h.id
        JOIN rooms r ON r.id = s.room_id AND r.deleted_at IS NULL
       WHERE bu.building_id = ${building.id}
       LIMIT 5000`;
    return buildSchedule({
      blockName: building.blockName,
      levels,
      units: units.map((u) => ({
        homeId: u.homeId, name: info.get(u.homeId)?.name ?? '', kind: u.kind, unitNo: u.unitNo, bbNo: u.bbNo, deedGrossArea: u.deedGrossArea,
        removed: info.get(u.homeId)?.removed ?? true, mappings: u.levels,
      })),
      rooms,
    });
  }

  async update(userId: string, id: string, dto: UpdateBuildingDto): Promise<BuildingView> {
    const base = new Date(dto.baseUpdatedAt);
    if (Number.isNaN(base.getTime())) throw invalidDate();
    const data: Prisma.BuildingUpdateInput = {
      ...(dto.name !== undefined ? { name: dto.name } : {}),
      ...(dto.blockName !== undefined ? { blockName: dto.blockName } : {}),
      ...(dto.kind !== undefined ? { kind: dto.kind } : {}),
      ...(dto.northAngle !== undefined ? { northAngle: dto.northAngle } : {}),
    };
    if (Object.keys(data).length === 0) throw emptyBody();
    return this.tx(async (tx) => {
      const updatedAt = await this.lockBuilding(tx, userId, id);
      if (updatedAt.getTime() !== base.getTime()) throw conflict('BUILDING_CHANGED', 'The building changed. Reload and try again.');
      return buildingView(await tx.building.update({ where: { id }, data: { ...data, updatedAt: new Date() } }));
    });
  }

  async remove(userId: string, id: string): Promise<void> {
    await this.tx(async (tx) => {
      await this.lockBuilding(tx, userId, id);
      // Hard delete: units and mappings go first in their own statement, then the building (its levels cascade). A single
      // cascading statement can delete the levels before the mappings, and the NO ACTION foreign key from the mapping to the
      // level is checked when that nested delete ends (Postgres), so it would fail with 23503. The homes stay.
      await tx.buildingUnit.deleteMany({ where: { buildingId: id } });
      await tx.building.delete({ where: { id } });
    });
  }

  // ───────────────────────── levels ─────────────────────────

  async addLevel(userId: string, id: string, dto: BuildingLevelInputDto): Promise<BuildingLevelView> {
    return this.tx(async (tx) => {
      await this.lockBuilding(tx, userId, id);
      const levels = await tx.buildingLevel.findMany({ where: { buildingId: id }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }], select: { id: true, sortOrder: true, elevation: true } });
      if (levels.length >= BUILDING_LIMITS.levels) throw limit('levels', BUILDING_LIMITS.levels);
      const at = insertIndexByElevation(levels, dto.elevation);
      const created = await tx.buildingLevel.create({ data: { buildingId: id, name: dto.name, kind: dto.kind ?? 'NORMAL', elevation: dto.elevation, sortOrder: at } });
      // Inserting keeps the order of the others, so no mapping stops being monotone.
      const ordered = levels.map((l) => l.id);
      ordered.splice(at, 0, created.id);
      await this.rewriteOrder(tx, ordered, new Map([...levels.map((l) => [l.id, l.sortOrder] as const), [created.id, created.sortOrder]]));
      return levelView(await tx.buildingLevel.findUniqueOrThrow({ where: { id: created.id } }));
    });
  }

  async updateLevel(userId: string, id: string, levelId: string, dto: UpdateBuildingLevelDto): Promise<BuildingLevelView> {
    const data: Prisma.BuildingLevelUpdateInput = {
      ...(dto.name !== undefined ? { name: dto.name } : {}),
      ...(dto.kind !== undefined ? { kind: dto.kind } : {}),
      ...(dto.elevation !== undefined ? { elevation: dto.elevation } : {}),
    };
    if (Object.keys(data).length === 0) throw emptyBody();
    return this.tx(async (tx) => {
      await this.lockBuilding(tx, userId, id);
      const found = await tx.buildingLevel.updateMany({ where: { id: levelId, buildingId: id }, data });
      if (found.count !== 1) throw notFound('Level');
      return levelView(await tx.buildingLevel.findUniqueOrThrow({ where: { id: levelId } }));
    });
  }

  async removeLevel(userId: string, id: string, levelId: string): Promise<void> {
    await this.tx(async (tx) => {
      await this.lockBuilding(tx, userId, id);
      // A level mapped only by a removed unit must stay deletable (the NoAction foreign key would otherwise block it for good).
      await this.cleanupRemovedUnits(tx, id);
      const level = await tx.buildingLevel.findFirst({ where: { id: levelId, buildingId: id }, select: { id: true } });
      if (!level) throw notFound('Level');
      const mapped = await tx.buildingUnitLevel.findMany({ where: { buildingLevelId: levelId }, select: { homeId: true } });
      if (mapped.length > 0) {
        const homeIds = [...new Set(mapped.map((m) => m.homeId))];
        const info = await this.homeInfo(tx, homeIds);
        throw conflict('LEVEL_HAS_UNITS', 'The level has units mapped to it.', {
          units: homeIds.map((homeId) => ({ homeId, name: info.get(homeId)?.name ?? '' })),
        });
      }
      await tx.buildingLevel.delete({ where: { id: levelId } });
      const rest = await tx.buildingLevel.findMany({ where: { buildingId: id }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }], select: { id: true, sortOrder: true } });
      await this.rewriteOrder(tx, rest.map((l) => l.id), new Map(rest.map((l) => [l.id, l.sortOrder])));
    });
  }

  /** The whole order of the building in one transaction (`sortOrder` is not unique in the database); a permutation, lowest first. */
  async reorderLevels(userId: string, id: string, levelIds: readonly string[]): Promise<BuildingLevelView[]> {
    return this.tx(async (tx) => {
      await this.lockBuilding(tx, userId, id);
      const levels = await tx.buildingLevel.findMany({ where: { buildingId: id }, select: { id: true, sortOrder: true } });
      if (!isPermutation(levels.map((l) => l.id), levelIds))
        throw unprocessable({ code: 'LEVEL_ORDER_INVALID', message: 'levelIds must list every level of the building exactly once.' });
      const maps = await tx.buildingUnitLevel.findMany({
        where: { buildingLevel: { buildingId: id } },
        select: { homeId: true, homeLevelId: true, buildingLevelId: true, homeLevel: { select: { sortOrder: true } } },
      });
      const byHome = new Map<string, { homeId: string; mappings: { homeLevelId: string; buildingLevelId: string; homeSortOrder: number }[] }>();
      for (const m of maps) {
        const u = byHome.get(m.homeId) ?? { homeId: m.homeId, mappings: [] };
        u.mappings.push({ homeLevelId: m.homeLevelId, buildingLevelId: m.buildingLevelId, homeSortOrder: m.homeLevel.sortOrder });
        byHome.set(m.homeId, u);
      }
      const broken = unitsBrokenByOrder(levelIds, [...byHome.values()]);
      if (broken.length > 0) throw conflict('LEVEL_ORDER_BREAKS_MAPPING', 'The new order would break the level mapping of some units.', { homeIds: broken });
      await this.rewriteOrder(tx, levelIds, new Map(levels.map((l) => [l.id, l.sortOrder])));
      return (await tx.buildingLevel.findMany({ where: { buildingId: id }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] })).map(levelView);
    });
  }

  // ───────────────────────── units ─────────────────────────

  async addUnit(userId: string, id: string, dto: CreateBuildingUnitDto): Promise<BuildingUnitView> {
    await this.tx(async (tx) => {
      await this.lockBuilding(tx, userId, id);
      await this.cleanupRemovedUnits(tx, id);
      if ((await tx.buildingUnit.count({ where: { buildingId: id } })) >= BUILDING_LIMITS.units) throw limit('units', BUILDING_LIMITS.units);
      // Ownership and liveness; FOR SHARE keeps the home from being soft-deleted under the insert (lock order: building, then home).
      const home = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM homes WHERE id = ${dto.homeId} AND user_id = ${userId} AND deleted_at IS NULL FOR SHARE`;
      if (!home[0]) throw unprocessable({ code: 'UNIT_HOME_INVALID', message: 'The home is not one of your live homes.' });
      const existing = await tx.buildingUnit.findUnique({ where: { homeId: dto.homeId }, select: { buildingId: true } });
      if (existing) {
        throw existing.buildingId === id
          ? conflict('UNIT_EXISTS', 'The home is already a unit of this building.')
          : conflict('HOME_IN_OTHER_BUILDING', 'The home is a unit of another building.');
      }
      await this.assertUnitNoFree(tx, id, dto.unitNo ?? null, null);
      const mappings = dto.mappings ?? [];
      if (mappings.length > 0) await this.assertMappings(tx, id, dto.homeId, mappings);
      await tx.buildingUnit.create({
        data: {
          homeId: dto.homeId, buildingId: id, kind: dto.kind ?? 'FLAT', unitNo: dto.unitNo ?? null, bbNo: dto.bbNo ?? null,
          deedGrossArea: dto.deedGrossArea ?? null, by: dto.by ?? 0, ...placementColumns(dto.placement ?? null),
        },
      });
      if (mappings.length > 0) await tx.buildingUnitLevel.createMany({ data: mappings.map((m) => ({ homeId: dto.homeId, homeLevelId: m.homeLevelId, buildingLevelId: m.buildingLevelId })) });
    }, {
      // The unit number is pre-checked under the building lock, so a unique violation here is the primary key: another building took the home.
      UNIQUE: () => conflict('HOME_IN_OTHER_BUILDING', 'The home is a unit of another building.'),
      FOREIGN_KEY: () => conflict('MAPPING_CONFLICT', 'A level or the home was removed meanwhile. Reload and try again.'),
    });
    return this.unitViewOf(this.prisma, dto.homeId);
  }

  async updateUnit(userId: string, id: string, homeId: string, dto: UpdateBuildingUnitDto): Promise<BuildingUnitView> {
    const base = new Date(dto.baseUpdatedAt);
    if (Number.isNaN(base.getTime())) throw invalidDate();
    const fields: Prisma.BuildingUnitUpdateInput = {
      ...(dto.kind !== undefined ? { kind: dto.kind } : {}),
      ...(dto.unitNo !== undefined ? { unitNo: dto.unitNo } : {}),
      ...(dto.bbNo !== undefined ? { bbNo: dto.bbNo } : {}),
      ...(dto.deedGrossArea !== undefined ? { deedGrossArea: dto.deedGrossArea } : {}),
      ...(dto.by !== undefined ? { by: dto.by } : {}),
      ...(dto.placement !== undefined ? placementColumns(dto.placement) : {}),
    };
    if (Object.keys(fields).length === 0 && dto.mappings === undefined) throw emptyBody();
    await this.tx(async (tx) => {
      await this.lockBuilding(tx, userId, id);
      await this.cleanupRemovedUnits(tx, id);
      const unit = await tx.buildingUnit.findFirst({ where: { homeId, buildingId: id }, select: { updatedAt: true } });
      if (!unit) throw notFound('Unit');
      if (unit.updatedAt.getTime() !== base.getTime()) throw conflict('UNIT_CHANGED', 'The unit changed. Reload and try again.');
      if (dto.unitNo !== undefined) await this.assertUnitNoFree(tx, id, dto.unitNo, homeId);
      if (dto.mappings !== undefined) {
        await this.assertMappings(tx, id, homeId, dto.mappings);
        await tx.buildingUnitLevel.deleteMany({ where: { homeId } });
        if (dto.mappings.length > 0) await tx.buildingUnitLevel.createMany({ data: dto.mappings.map((m) => ({ homeId, homeLevelId: m.homeLevelId, buildingLevelId: m.buildingLevelId })) });
      }
      // updatedAt is set explicitly: a mappings-only write must still change the footprint ETag (§5.1).
      await tx.buildingUnit.update({ where: { homeId }, data: { ...fields, updatedAt: new Date() } });
    }, {
      UNIQUE: () => conflict('UNIT_NO_TAKEN', 'Another unit of this building has this number.'),
      FOREIGN_KEY: () => conflict('MAPPING_CONFLICT', 'A level was removed meanwhile. Reload and try again.'),
    });
    return this.unitViewOf(this.prisma, homeId);
  }

  async removeUnit(userId: string, id: string, homeId: string): Promise<void> {
    await this.tx(async (tx) => {
      await this.lockBuilding(tx, userId, id);
      await this.cleanupRemovedUnits(tx, id);
      // The home stays; its unit row goes and the mappings cascade.
      const gone = await tx.buildingUnit.deleteMany({ where: { homeId, buildingId: id } });
      if (gone.count !== 1) throw notFound('Unit');
    });
  }

  /** A unit number is unique per building when set. Race-free under the building lock; the partial unique index is the backstop. */
  private async assertUnitNoFree(tx: Tx, buildingId: string, unitNo: string | null, exceptHomeId: string | null): Promise<void> {
    if (unitNo === null) return;
    const clash = await tx.buildingUnit.findFirst({
      where: { buildingId, unitNo, ...(exceptHomeId ? { homeId: { not: exceptHomeId } } : {}) },
      select: { homeId: true },
    });
    if (clash) throw conflict('UNIT_NO_TAKEN', 'Another unit of this building has this number.', { unitNo });
  }

  /** The replace-all mapping must be of this unit's home and this building, once per home level, and monotone. */
  private async assertMappings(tx: Tx, buildingId: string, homeId: string, mappings: readonly { homeLevelId: string; buildingLevelId: string }[]): Promise<void> {
    const [homeLevels, buildingLevels] = await Promise.all([
      tx.homeLevel.findMany({ where: { homeId }, select: { id: true, sortOrder: true } }),
      tx.buildingLevel.findMany({ where: { buildingId }, select: { id: true, sortOrder: true } }),
    ]);
    const problem = mappingProblem(mappings, homeLevels, buildingLevels);
    if (problem) throw unprocessable(problem);
  }

  // ───────────────────────── footprints ─────────────────────────

  /**
   * §5.1: the footprints of every placed unit on one building level, in each unit's home frame (the client applies the
   * placement). Reads `rooms.floor_polygon` only. The ETag is computed first from the light unit read, so an unchanged level
   * answers 304 without touching a room.
   */
  async footprints(userId: string, id: string, levelId: string, ifNoneMatch?: string): Promise<FootprintsResult> {
    const level = await this.prisma.buildingLevel.findFirst({ where: { id: levelId, building: { id, userId } }, select: { id: true } });
    if (!level) throw notFound(await this.prisma.building.count({ where: { id, userId } }) ? 'Level' : 'Building');
    const units = await this.prisma.buildingUnit.findMany({
      where: { buildingId: id, bx: { not: null }, home: { deletedAt: null }, levels: { some: { buildingLevelId: levelId } } },
      select: {
        homeId: true, updatedAt: true, bx: true, bz: true, bRotationY: true, by: true,
        home: { select: { updatedAt: true } },
        levels: { select: { homeLevelId: true, buildingLevelId: true } },
      },
      orderBy: { homeId: 'asc' },
    });
    const etag = footprintEtag(levelId, units.map((u) => ({ homeId: u.homeId, homeUpdatedAt: u.home.updatedAt, unitUpdatedAt: u.updatedAt, mappings: u.levels })));
    if (etagMatches(ifNoneMatch, etag)) return { status: 304, etag };
    const out: FootprintsView['units'] = [];
    for (const u of units) {
      const parts = [];
      for (const m of u.levels.filter((x) => x.buildingLevelId === levelId)) {
        parts.push(await this.footprintCache.getOrCompute(FootprintCache.key(u.homeId, u.home.updatedAt, m.homeLevelId), () => this.readLevelFootprint(m.homeLevelId)));
      }
      const merged = unionOutlines(parts);
      out.push({
        homeId: u.homeId, placement: { bx: u.bx!, bz: u.bz!, bRotationY: u.bRotationY! }, by: u.by, fallback: merged.fallback, outline: merged.outline,
      });
    }
    return { status: 200, etag, body: { levelId, units: out } };
  }

  /** Placed, indoor, live rooms of one home level: the `floor_polygon` column and the space pose (no `document`). */
  private async readLevelFootprint(homeLevelId: string) {
    const rows = await this.prisma.$queryRaw<{ floorPolygon: unknown; x: number; z: number; rotationY: number }[]>`
      SELECT r.floor_polygon AS "floorPolygon", s.x, s.z, s.rotation_y AS "rotationY"
        FROM home_spaces s JOIN rooms r ON r.id = s.room_id AND r.deleted_at IS NULL
       WHERE s.level_id = ${homeLevelId} AND s.placed
         AND s.kind::text <> 'OUTDOOR' AND (s.room_type IS NULL OR s.room_type::text <> 'OUTDOOR')`;
    return closeFootprint(homeFramePolygons(rows as FootprintSpaceRow[]));
  }
}
