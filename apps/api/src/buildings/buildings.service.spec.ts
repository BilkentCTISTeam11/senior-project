import { BadRequestException, ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { EntitlementsService } from '../entitlements/entitlements.service';
import { QuotaExceededException } from '../entitlements/entitlements.service';
import type { PrismaService } from '../prisma/prisma.service';
import { BuildingsService } from './buildings.service';

const U = 'user-1';
const B = 'building-1';
const H = 'home-1';
const sqlOf = (call: unknown[]) => (call[0] as TemplateStringsArray).join('?');
const date = (n: number) => new Date(n);
const code = async (p: Promise<unknown>) => (await p.catch((e: unknown) => e) as { getResponse(): { code?: string } }).getResponse().code;

interface Over {
  lock?: { updated_at: Date }[];
  home?: { id: string }[];
  unitCount?: number;
  existingUnit?: { buildingId: string } | null;
  unitNoClash?: { homeId: string } | null;
  unitRow?: { updatedAt: Date } | null;
  homeLevels?: { id: string; sortOrder: number }[];
  buildingLevels?: { id: string; sortOrder: number; elevation?: number }[];
  mapped?: { homeId: string }[];
  createError?: unknown;
  /** `buildingUnit.findMany` inside a transaction (the placements batch reads the units it is about to write). */
  batchUnits?: { homeId: string; updatedAt: Date }[];
}

function setup(over: Over = {}) {
  const log: string[] = [];
  const raw = vi.fn(async (strings: TemplateStringsArray) => {
    const q = strings.join('?');
    if (q.includes('FROM buildings')) { log.push('lock-building'); return over.lock ?? [{ updated_at: date(1000) }]; }
    if (q.includes('FROM homes WHERE id') && q.includes('FOR SHARE')) { log.push('lock-home'); return over.home ?? [{ id: H }]; }
    if (q.includes('FROM homes h WHERE h.id = ANY')) return [{ id: H, name: 'Daire A', deletedAt: null }];
    return [];
  });
  const tx = {
    $queryRaw: raw,
    $executeRaw: vi.fn(async () => { log.push('cleanup'); return 0; }),
    building: { create: vi.fn(async ({ data }: { data: { levels: { create: unknown[] } } }) => { void data; return { id: B }; }), update: vi.fn(async ({ data }: { data: object }) => ({ id: B, userId: U, name: 'n', blockName: null, kind: 'RESIDENTIAL', northAngle: null, createdAt: date(1), updatedAt: date(2), ...data })), delete: vi.fn(async () => ({})) },
    buildingLevel: {
      findMany: vi.fn(async () => over.buildingLevels ?? []),
      findFirst: vi.fn(async () => ({ id: 'L1' })),
      create: vi.fn(async ({ data }: { data: { elevation: number; sortOrder: number } }) => ({ id: 'new', ...data })),
      findUniqueOrThrow: vi.fn(async () => ({ id: 'new', name: 'x', kind: 'NORMAL', sortOrder: 0, elevation: 0 })),
      update: vi.fn(async () => ({})),
      updateMany: vi.fn(async () => ({ count: 1 })),
      delete: vi.fn(async () => ({})),
    },
    homeLevel: { findMany: vi.fn(async () => over.homeLevels ?? []) },
    buildingUnit: {
      count: vi.fn(async () => over.unitCount ?? 0),
      findUnique: vi.fn(async () => over.existingUnit ?? null),
      findFirst: vi.fn(async ({ where }: { where: { unitNo?: string; homeId?: string } }) => (where.unitNo !== undefined ? over.unitNoClash ?? null : over.unitRow === undefined ? { updatedAt: date(5000) } : over.unitRow)),
      create: vi.fn(async () => { if (over.createError) throw over.createError; return {}; }),
      update: vi.fn(async () => { if (over.createError) throw over.createError; return {}; }),
      deleteMany: vi.fn(async () => ({ count: 1 })),
      findUniqueOrThrow: vi.fn(async () => ({ homeId: H, kind: 'FLAT', unitNo: '1', bbNo: null, deedGrossArea: null, bx: null, bz: null, bRotationY: null, by: 0, createdAt: date(1), updatedAt: date(2), levels: [] })),
      findMany: vi.fn(async () => over.batchUnits ?? []),
    },
    buildingUnitLevel: { findMany: vi.fn(async () => over.mapped ?? []), deleteMany: vi.fn(async () => ({ count: 0 })), createMany: vi.fn(async () => ({ count: 1 })) },
  };
  const prisma = { ...tx, $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)), building: { ...tx.building, findFirst: vi.fn(async () => null), count: vi.fn(async () => 1) } };
  const entitlements = { assertBuildingCreate: vi.fn(async () => undefined) };
  const service = new BuildingsService(prisma as unknown as PrismaService, entitlements as unknown as EntitlementsService);
  return { service, tx, prisma, entitlements, log, raw };
}

describe('building writes: locks (§5.2) and cleanup (§4)', () => {
  it('unit add takes the building row first, cleans soft-deleted units, then the home FOR SHARE, in that order', async () => {
    const f = setup();
    await f.service.addUnit(U, B, { homeId: H, unitNo: '1' });
    expect(f.log).toEqual(['lock-building', 'cleanup', 'lock-home']);
    const lock = sqlOf(f.raw.mock.calls[0] as unknown[]);
    expect(lock).toMatch(/FROM buildings WHERE id = \? AND user_id = \? FOR NO KEY UPDATE/);
    expect(lock).not.toMatch(/FOR UPDATE/);
    expect(sqlOf(f.raw.mock.calls[1] as unknown[])).toMatch(/FOR SHARE/);
  });

  it('a foreign or unknown building answers 404 before anything else', async () => {
    const f = setup({ lock: [] });
    await expect(f.service.addUnit(U, B, { homeId: H })).rejects.toBeInstanceOf(NotFoundException);
    expect(f.tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('every unit write cleans up the unit rows of soft-deleted homes first (PATCH, DELETE) and so does a level delete', async () => {
    const patch = setup();
    await patch.service.updateUnit(U, B, H, { baseUpdatedAt: date(5000).toISOString(), kind: 'SHOP' });
    expect(patch.log.slice(0, 2)).toEqual(['lock-building', 'cleanup']);
    const del = setup();
    await del.service.removeUnit(U, B, H);
    expect(del.log).toEqual(['lock-building', 'cleanup']);
    const level = setup();
    await level.service.removeLevel(U, B, 'L1');
    expect(level.log).toEqual(['lock-building', 'cleanup']);
    const cleanup = sqlOf(level.tx.$executeRaw.mock.calls[0] as unknown[]);
    expect(cleanup).toMatch(/DELETE FROM building_units bu USING homes h/);
    expect(cleanup).toMatch(/h\.deleted_at IS NOT NULL/);
  });
});

describe('unit add rules', () => {
  it('422 UNIT_HOME_INVALID when the home is not the caller’s live home (nothing inserted)', async () => {
    const f = setup({ home: [] });
    expect(await code(f.service.addUnit(U, B, { homeId: H }))).toBe('UNIT_HOME_INVALID');
    await expect(setup({ home: [] }).service.addUnit(U, B, { homeId: H })).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(f.tx.buildingUnit.create).not.toHaveBeenCalled();
  });
  it('409 HOME_IN_OTHER_BUILDING / UNIT_EXISTS / UNIT_NO_TAKEN', async () => {
    expect(await code(setup({ existingUnit: { buildingId: 'other' } }).service.addUnit(U, B, { homeId: H }))).toBe('HOME_IN_OTHER_BUILDING');
    expect(await code(setup({ existingUnit: { buildingId: B } }).service.addUnit(U, B, { homeId: H }))).toBe('UNIT_EXISTS');
    const f = setup({ unitNoClash: { homeId: 'x' } });
    expect(await code(f.service.addUnit(U, B, { homeId: H, unitNo: '5' }))).toBe('UNIT_NO_TAKEN');
    expect(f.tx.buildingUnit.create).not.toHaveBeenCalled();
  });
  it('422 BUILDING_LIMIT at 50 units, counted after the cleanup', async () => {
    const f = setup({ unitCount: 50 });
    expect(await code(f.service.addUnit(U, B, { homeId: H }))).toBe('BUILDING_LIMIT');
    expect(f.log).toEqual(['lock-building', 'cleanup']);
  });
  it('a unique violation on the insert (another building won the race for the home) answers 409 HOME_IN_OTHER_BUILDING', async () => {
    const f = setup({ createError: { code: 'P2002' } });
    expect(await code(f.service.addUnit(U, B, { homeId: H }))).toBe('HOME_IN_OTHER_BUILDING');
  });
  it('writes the placement as a triple, the mapping rows, and answers the unit view', async () => {
    const f = setup({ homeLevels: [{ id: 'hl0', sortOrder: 0 }], buildingLevels: [{ id: 'b0', sortOrder: 0 }] });
    const view = await f.service.addUnit(U, B, { homeId: H, placement: { bx: 1, bz: 2, bRotationY: 0.5 }, mappings: [{ homeLevelId: 'hl0', buildingLevelId: 'b0' }] });
    expect(f.tx.buildingUnit.create).toHaveBeenCalledWith({ data: expect.objectContaining({ homeId: H, buildingId: B, bx: 1, bz: 2, bRotationY: 0.5, kind: 'FLAT' }) });
    expect(f.tx.buildingUnitLevel.createMany).toHaveBeenCalledWith({ data: [{ homeId: H, homeLevelId: 'hl0', buildingLevelId: 'b0' }] });
    expect(view.homeId).toBe(H);
    expect(view.name).toBe('Daire A');
  });
});

describe('unit PATCH', () => {
  it('409 UNIT_CHANGED on a stale baseUpdatedAt, 404 for a unit of another building', async () => {
    expect(await code(setup().service.updateUnit(U, B, H, { baseUpdatedAt: date(4000).toISOString(), kind: 'SHOP' }))).toBe('UNIT_CHANGED');
    await expect(setup({ unitRow: null }).service.updateUnit(U, B, H, { baseUpdatedAt: date(5000).toISOString(), kind: 'SHOP' })).rejects.toBeInstanceOf(NotFoundException);
  });
  it('an empty change is 400 and a bad date is 400', async () => {
    await expect(setup().service.updateUnit(U, B, H, { baseUpdatedAt: date(5000).toISOString() })).rejects.toBeInstanceOf(BadRequestException);
    await expect(setup().service.updateUnit(U, B, H, { baseUpdatedAt: 'nope', kind: 'SHOP' })).rejects.toBeInstanceOf(BadRequestException);
  });
  it('mappings are replace-all, and the unit row’s updatedAt is set even for a mappings-only write (ETag input)', async () => {
    const f = setup({ homeLevels: [{ id: 'hl0', sortOrder: 0 }], buildingLevels: [{ id: 'b0', sortOrder: 0 }] });
    await f.service.updateUnit(U, B, H, { baseUpdatedAt: date(5000).toISOString(), mappings: [{ homeLevelId: 'hl0', buildingLevelId: 'b0' }] });
    expect(f.tx.buildingUnitLevel.deleteMany).toHaveBeenCalledWith({ where: { homeId: H } });
    expect(f.tx.buildingUnitLevel.createMany).toHaveBeenCalled();
    const data = (f.tx.buildingUnit.update.mock.calls[0] as unknown as [{ data: { updatedAt: Date } }])[0].data;
    expect(data.updatedAt).toBeInstanceOf(Date);
  });
  it('placement null clears the whole triple; absent leaves it alone', async () => {
    const clear = setup();
    await clear.service.updateUnit(U, B, H, { baseUpdatedAt: date(5000).toISOString(), placement: null });
    expect((clear.tx.buildingUnit.update.mock.calls[0] as unknown as [{ data: object }])[0].data).toMatchObject({ bx: null, bz: null, bRotationY: null });
    const keep = setup();
    await keep.service.updateUnit(U, B, H, { baseUpdatedAt: date(5000).toISOString(), by: 3 });
    expect((keep.tx.buildingUnit.update.mock.calls[0] as unknown as [{ data: object }])[0].data).not.toHaveProperty('bx');
  });
  it('422 MAPPING_INVALID for a home level of another home or a building level of another building, nothing written', async () => {
    const f = setup({ homeLevels: [{ id: 'hl0', sortOrder: 0 }], buildingLevels: [{ id: 'b0', sortOrder: 0 }] });
    expect(await code(f.service.updateUnit(U, B, H, { baseUpdatedAt: date(5000).toISOString(), mappings: [{ homeLevelId: 'foreign', buildingLevelId: 'b0' }] }))).toBe('MAPPING_INVALID');
    expect(await code(f.service.updateUnit(U, B, H, { baseUpdatedAt: date(5000).toISOString(), mappings: [{ homeLevelId: 'hl0', buildingLevelId: 'foreign' }] }))).toBe('MAPPING_INVALID');
    expect(f.tx.buildingUnitLevel.createMany).not.toHaveBeenCalled();
  });
  it('a foreign-key error on the mapping insert (a home level removed concurrently) answers 409 MAPPING_CONFLICT; a unique error 409 UNIT_NO_TAKEN', async () => {
    const fk = setup({ createError: { cause: { originalCode: '23503' } } });
    expect(await code(fk.service.updateUnit(U, B, H, { baseUpdatedAt: date(5000).toISOString(), kind: 'SHOP' }))).toBe('MAPPING_CONFLICT');
    const unique = setup({ createError: { code: 'P2002' } });
    expect(await code(unique.service.updateUnit(U, B, H, { baseUpdatedAt: date(5000).toISOString(), unitNo: '9' }))).toBe('UNIT_NO_TAKEN');
  });
  it('a unit number is checked against the OTHER units only', async () => {
    const f = setup({ unitNoClash: { homeId: 'x' } });
    expect(await code(f.service.updateUnit(U, B, H, { baseUpdatedAt: date(5000).toISOString(), unitNo: '7' }))).toBe('UNIT_NO_TAKEN');
    expect(f.tx.buildingUnit.findFirst).toHaveBeenCalledWith({ where: { buildingId: B, unitNo: '7', homeId: { not: H } }, select: { homeId: true } });
  });
});

describe('levels', () => {
  it('delete with mappings is 409 LEVEL_HAS_UNITS listing the units; without, it deletes and renumbers', async () => {
    const f = setup({ mapped: [{ homeId: H }, { homeId: H }] });
    const error = await f.service.removeLevel(U, B, 'L1').catch((e: unknown) => e) as ConflictException;
    expect(error).toBeInstanceOf(ConflictException);
    expect(error.getResponse()).toMatchObject({ code: 'LEVEL_HAS_UNITS', details: { units: [{ homeId: H, name: 'Daire A' }] } });
    expect(f.tx.buildingLevel.delete).not.toHaveBeenCalled();
    const ok = setup({ buildingLevels: [{ id: 'L2', sortOrder: 5 }] });
    await ok.service.removeLevel(U, B, 'L1');
    expect(ok.tx.buildingLevel.delete).toHaveBeenCalledWith({ where: { id: 'L1' } });
    expect(ok.tx.buildingLevel.update).toHaveBeenCalledWith({ where: { id: 'L2' }, data: { sortOrder: 0 } });
  });
  it('PUT order must be a permutation (422), and a new order that breaks a mapping is 409', async () => {
    const levels = [{ id: 'a', sortOrder: 0 }, { id: 'b', sortOrder: 1 }];
    expect(await code(setup({ buildingLevels: levels }).service.reorderLevels(U, B, ['a']))).toBe('LEVEL_ORDER_INVALID');
    expect(await code(setup({ buildingLevels: levels }).service.reorderLevels(U, B, ['a', 'a']))).toBe('LEVEL_ORDER_INVALID');
    const broken = setup({
      buildingLevels: levels,
      mapped: [{ homeId: H, homeLevelId: 'h0', buildingLevelId: 'a', homeLevel: { sortOrder: 0 } }, { homeId: H, homeLevelId: 'h1', buildingLevelId: 'b', homeLevel: { sortOrder: 1 } }] as never,
    });
    expect(await code(broken.service.reorderLevels(U, B, ['b', 'a']))).toBe('LEVEL_ORDER_BREAKS_MAPPING');
    expect(broken.tx.buildingLevel.update).not.toHaveBeenCalled();
  });
  it('whole-order rewrite in one transaction: only changed rows are written', async () => {
    const f = setup({ buildingLevels: [{ id: 'a', sortOrder: 0 }, { id: 'b', sortOrder: 1 }, { id: 'c', sortOrder: 2 }] });
    await f.service.reorderLevels(U, B, ['a', 'c', 'b']);
    expect(f.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(f.tx.buildingLevel.update.mock.calls.map((c) => (c as unknown as [{ where: { id: string }; data: { sortOrder: number } }])[0])).toEqual([
      { where: { id: 'c' }, data: { sortOrder: 1 } }, { where: { id: 'b' }, data: { sortOrder: 2 } },
    ]);
  });
  it('a level insert at the 40-level limit is 422', async () => {
    const levels = Array.from({ length: 40 }, (_, i) => ({ id: `l${i}`, sortOrder: i, elevation: i }));
    expect(await code(setup({ buildingLevels: levels }).service.addLevel(U, B, { name: 'x', elevation: 1 }))).toBe('BUILDING_LIMIT');
  });
});

describe('building create, update, delete', () => {
  it('create runs the quota check inside the transaction before inserting, sorts levels by elevation', async () => {
    const f = setup();
    vi.spyOn(f.service, 'get').mockResolvedValue({} as never);
    await f.service.create(U, { name: 'Blok', levels: [{ name: '1', elevation: 3 }, { name: 'B1', elevation: -3 }, { name: 'Z', elevation: 0 }] });
    expect(f.entitlements.assertBuildingCreate).toHaveBeenCalledWith(U, expect.anything());
    const data = (f.tx.building.create.mock.calls[0] as unknown as [{ data: { levels: { create: { name: string; sortOrder: number }[] } } }])[0].data;
    expect(data.levels.create.map((l) => [l.name, l.sortOrder])).toEqual([['B1', 0], ['Z', 1], ['1', 2]]);
  });
  it('a refused quota inserts nothing', async () => {
    const f = setup();
    f.entitlements.assertBuildingCreate.mockRejectedValue(new QuotaExceededException('building.create', { used: 1, limit: 0 }));
    await expect(f.service.create(U, { name: 'Blok' })).rejects.toBeInstanceOf(QuotaExceededException);
    expect(f.tx.building.create).not.toHaveBeenCalled();
  });
  it('PATCH 409 BUILDING_CHANGED on a stale baseUpdatedAt; an empty change is 400', async () => {
    expect(await code(setup().service.update(U, B, { baseUpdatedAt: date(999).toISOString(), name: 'x' }))).toBe('BUILDING_CHANGED');
    await expect(setup().service.update(U, B, { baseUpdatedAt: date(1000).toISOString() })).rejects.toBeInstanceOf(BadRequestException);
    const ok = setup();
    await ok.service.update(U, B, { baseUpdatedAt: date(1000).toISOString(), name: 'Yeni', blockName: null });
    expect(ok.tx.building.update).toHaveBeenCalledWith({ where: { id: B }, data: expect.objectContaining({ name: 'Yeni', blockName: null, updatedAt: expect.any(Date) }) });
  });
  it('hard delete locks the owner’s row and deletes only the building (the homes are never touched)', async () => {
    const f = setup();
    await f.service.remove(U, B);
    expect(f.log).toEqual(['lock-building']);
    expect(f.tx.building.delete).toHaveBeenCalledWith({ where: { id: B } });
    await expect(setup({ lock: [] }).service.remove(U, B)).rejects.toBeInstanceOf(NotFoundException);
  });
});


// ───────────────────────── read side: footprints, massing, detail ─────────────────────────

const rectPoly = (x0: number, z0: number, x1: number, z1: number): [number, number][] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
const BUILDING_ROW = { id: B, userId: U, name: 'n', blockName: null, kind: 'RESIDENTIAL', northAngle: null, createdAt: date(1), updatedAt: date(2) };
const LEVEL_ROWS = [
  { id: 'L0', buildingId: B, name: 'Zemin', kind: 'GROUND', sortOrder: 0, elevation: 0 },
  { id: 'L1', buildingId: B, name: '1. Kat', kind: 'NORMAL', sortOrder: 1, elevation: 3 },
];
const levelRoom = (over: Record<string, unknown> = {}) => ({ levelId: 'hl0', floorPolygon: rectPoly(0, 0, 4, 3), x: 0, z: 0, rotationY: 0, floor: 0.05, ceilingHeight: 2.7, kind: 'ROOM', ...over });

/** A service whose reads are routed by the SQL text; every raw query is logged. */
function readSetup(opts: {
  units?: unknown[];
  levelRooms?: Record<string, unknown>[];
  placedLevels?: { homeId: string; levelId: string }[];
  infos?: { id: string; name: string | null; deletedAt: Date | null; updatedAt: Date }[];
  areaLevels?: Record<string, unknown>[];
  areaSpaces?: Record<string, unknown>[];
  areaConnections?: Record<string, unknown>[];
} = {}) {
  const f = setup();
  const queries: string[] = [];
  const state = { infos: opts.infos };
  f.prisma.building.findFirst.mockResolvedValue(BUILDING_ROW as never);
  f.prisma.buildingLevel.findMany.mockResolvedValue(LEVEL_ROWS as never);
  f.prisma.buildingLevel.findFirst.mockResolvedValue({ id: 'L1' } as never);
  f.prisma.buildingUnit.findMany.mockResolvedValue((opts.units ?? []) as never);
  f.prisma.$queryRaw = vi.fn(async (arg: TemplateStringsArray | { sql: string }) => {
    const q = Array.isArray(arg) ? (arg as TemplateStringsArray).join('?') : (arg as { sql: string }).sql;
    queries.push(q);
    if (q.includes('FROM homes h WHERE h.id = ANY')) return state.infos ?? [{ id: H, name: 'Daire A', deletedAt: null, updatedAt: date(100) }];
    if (q.includes('SELECT DISTINCT s.home_id')) return opts.placedLevels ?? [{ homeId: H, levelId: 'hl0' }];
    if (q.includes('FROM home_levels') && !q.includes('home_spaces')) return opts.areaLevels ?? [];
    if (q.includes('FROM home_connections')) return opts.areaConnections ?? [];
    if (q.includes('document -> ')) return opts.areaSpaces ?? [];
    if (q.includes('r.floor_polygon')) return opts.levelRooms ?? [levelRoom(), levelRoom({ floorPolygon: rectPoly(4.2, 0, 8, 3) })];
    return [];
  }) as never;
  const has = (needle: string) => queries.filter((q) => q.includes(needle)).length;
  return { ...f, queries, state, has, levelQueries: () => queries.filter((q) => q.includes('r.floor_polygon') && !q.includes('document ->')) };
}
const placedUnitRow = (over: Record<string, unknown> = {}) => ({
  homeId: H, kind: 'FLAT', unitNo: '1', bbNo: '12', deedGrossArea: 90, updatedAt: date(200), bx: 1, bz: 2, bRotationY: 0, by: 0,
  createdAt: date(1), home: { updatedAt: date(100) }, levels: [{ homeLevelId: 'hl0', buildingLevelId: 'L0' }], ...over,
});

describe('footprints (§5.1)', () => {
  const unitRow = (homeUpdatedAt = date(100)) => placedUnitRow({ home: { updatedAt: homeUpdatedAt }, levels: [{ homeLevelId: 'hl0', buildingLevelId: 'L1' }] });
  const GOLDEN_ETAG = '"8e564aeb4787f4432616dfa2d87ad5b3"';
  // Captured from the code before R3-3 (two units on one home level, one rotated room, one L-shape): /footprints must stay byte-identical.
  const GOLDEN_BODY = '{"levelId":"L1","units":[{"homeId":"h1","placement":{"bx":1.5,"bz":-2,"bRotationY":0.7},"by":3,"fallback":false,"outline":[[[[0,0],[4.132185803721536,0],[4,0.3728343317994863],[4,3],[3.1,3],[3.1,6],[1.1,6],[1.1,5],[0.1,5],[0.1,3],[0,3]]],[[[4.012413254327545,-1.241184867977626],[7.642691913004848,-2.3641616532907164],[8.529252532988867,0.5018478140861018],[4.898973874311563,1.624824599399192],[4.488834122281402,0.2989542801341513],[4.2659165371661505,0],[4.396356726459959,0]]]]},{"homeId":"h2","placement":{"bx":1.5,"bz":-2,"bRotationY":0.7},"by":3,"fallback":false,"outline":[[[[0,0],[4.132185803721536,0],[4,0.3728343317994863],[4,3],[3.1,3],[3.1,6],[1.1,6],[1.1,5],[0.1,5],[0.1,3],[0,3]]],[[[4.012413254327545,-1.241184867977626],[7.642691913004848,-2.3641616532907164],[8.529252532988867,0.5018478140861018],[4.898973874311563,1.624824599399192],[4.488834122281402,0.2989542801341513],[4.2659165371661505,0],[4.396356726459959,0]]]]}]}';

  it('the response is byte-identical to the one before the heights were added (golden body and tag)', async () => {
    const rooms = [
      levelRoom({ levelId: 'hl0', floorPolygon: rectPoly(0, 0, 4, 3) }),
      levelRoom({ levelId: 'hl0', floorPolygon: rectPoly(4.2, 0, 8, 3), rotationY: 0.3 }),
      levelRoom({ levelId: 'hl0', floorPolygon: [[0, 3.2], [3, 3.2], [3, 6], [1, 6], [1, 5], [0, 5]], x: 0.1 }),
    ];
    const mk = (h: string, t: number) => ({ homeId: h, updatedAt: date(200), bx: 1.5, bz: -2, bRotationY: 0.7, by: 3, home: { updatedAt: date(t) }, levels: [{ homeLevelId: 'hl0', buildingLevelId: 'L1' }] });
    const f = readSetup({ units: [mk('h1', 100), mk('h2', 101)], levelRooms: rooms });
    const res = await f.service.footprints(U, B, 'L1');
    expect(res.etag).toBe(GOLDEN_ETAG);
    expect(res.status === 200 && JSON.stringify(res.body)).toBe(GOLDEN_BODY);
  });

  it('answers the closed outline of the unit’s rooms and never reads or returns a room document', async () => {
    const f = readSetup({ units: [unitRow()] });
    const res = await f.service.footprints(U, B, 'L1');
    expect(res.status).toBe(200);
    if (res.status !== 200) return;
    expect(res.body.units).toHaveLength(1);
    expect(res.body.units[0]!.outline).toHaveLength(1); // the 0.2 m gap is closed: one outline
    expect(Object.keys(res.body.units[0]!).sort()).toEqual(['by', 'fallback', 'homeId', 'outline', 'placement']); // no heights here
    expect(JSON.stringify(res.body)).not.toContain('document');
    const q = f.levelQueries();
    expect(q).toHaveLength(1);
    expect(q[0]).toContain('r.floor_polygon');
    expect(q[0]).not.toMatch(/document/i);
    expect(q[0]).toMatch(/s\.placed/);
    expect(q[0]).toMatch(/OUTDOOR/);
    expect(q[0]).toMatch(/deleted_at IS NULL/);
  });

  it('the level query also reads the heights from plain columns: level and space elevation, the room ceiling height and the space kind', async () => {
    const f = readSetup({ units: [unitRow()] });
    await f.service.footprints(U, B, 'L1');
    const q = f.levelQueries()[0]!;
    expect(q).toMatch(/hl\.elevation \+ s\.elevation/);
    expect(q).toContain('r.ceiling_height');
    expect(q).toMatch(/s\.kind::text AS kind/);
    expect(q).toMatch(/JOIN home_levels hl ON hl\.id = s\.level_id/);
  });

  it('answers 304 without reading a room when If-None-Match matches, and the cache serves a repeated read', async () => {
    const f = readSetup({ units: [unitRow()] });
    const first = await f.service.footprints(U, B, 'L1');
    const again = await f.service.footprints(U, B, 'L1', first.etag);
    expect(again).toEqual({ status: 304, etag: first.etag });
    expect(f.levelQueries()).toHaveLength(1);
    await f.service.footprints(U, B, 'L1'); // same versions, no If-None-Match: served from the cache
    expect(f.levelQueries()).toHaveLength(1);
  });

  it('a room write (a new home.updatedAt) changes the ETag and recomputes; a mappings-only unit write changes the ETag', async () => {
    const f = readSetup({ units: [unitRow(date(100))] });
    const a = await f.service.footprints(U, B, 'L1');
    f.prisma.buildingUnit.findMany.mockResolvedValue([unitRow(date(101))] as never);
    const b = await f.service.footprints(U, B, 'L1', a.etag);
    expect(b.status).toBe(200);
    expect(b.etag).not.toBe(a.etag);
    expect(f.levelQueries()).toHaveLength(2);
    f.prisma.buildingUnit.findMany.mockResolvedValue([{ ...unitRow(date(101)), updatedAt: date(300) }] as never);
    expect((await f.service.footprints(U, B, 'L1')).etag).not.toBe(b.etag);
  });

  it('404 for a level that is not of the caller’s building', async () => {
    const f = readSetup();
    f.prisma.buildingLevel.findFirst.mockResolvedValue(null as never);
    await expect(f.service.footprints(U, B, 'L9')).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('massing (GET /buildings/:id/massing, R3.4)', () => {
  it('answers every level and the placed units with heights from plain columns, never reading a document', async () => {
    const f = readSetup({ units: [placedUnitRow()] });
    const res = await f.service.massing(U, B);
    expect(res.status).toBe(200);
    if (res.status !== 200) return;
    expect(res.body.levels.map((l) => l.id)).toEqual(['L0', 'L1']);
    const unit = res.body.units[0]!;
    expect(unit).toMatchObject({ homeId: H, kind: 'FLAT', unitNo: '1', name: 'Daire A', placement: { bx: 1, bz: 2, bRotationY: 0 }, by: 0 });
    expect(unit.levels).toHaveLength(1);
    expect(unit.levels[0]).toMatchObject({ levelId: 'L0' });
    expect(unit.levels[0]!.floorY).toBeCloseTo(0.05, 9);
    expect(unit.levels[0]!.topY).toBeCloseTo(2.75, 9);
    const json = JSON.stringify(res.body);
    for (const key of ['document', 'bbNo', 'deedGrossArea']) expect(json).not.toContain(`"${key}"`);
    expect(f.queries.some((q) => /document/i.test(q))).toBe(false);
  });

  it('reads only the placed units of live homes', async () => {
    const f = readSetup({ units: [placedUnitRow()] });
    await f.service.massing(U, B);
    const where = (f.prisma.buildingUnit.findMany.mock.calls[0] as unknown as [{ where: Record<string, unknown> }])[0].where;
    expect(where).toMatchObject({ buildingId: B, bx: { not: null }, home: { deletedAt: null } });
  });

  it('answers 304 from the light read alone (no room, no home-name query) when If-None-Match matches', async () => {
    const f = readSetup({ units: [placedUnitRow()] });
    const first = await f.service.massing(U, B);
    const queriesAfterFirst = f.queries.length;
    const again = await f.service.massing(U, B, first.etag);
    expect(again).toEqual({ status: 304, etag: first.etag });
    expect(f.queries.length).toBe(queriesAfterFirst);
    const cold = readSetup({ units: [placedUnitRow()] });
    expect(await cold.service.massing(U, B, first.etag)).toEqual({ status: 304, etag: first.etag });
    expect(cold.queries).toHaveLength(0);
  });

  it('the ETag changes with a home write, a unit write, a mapping and a building level edit', async () => {
    const tag = async (units: unknown[], levels = LEVEL_ROWS) => {
      const f = readSetup({ units });
      f.prisma.buildingLevel.findMany.mockResolvedValue(levels as never);
      return (await f.service.massing(U, B)).etag;
    };
    const base = await tag([placedUnitRow()]);
    expect(await tag([placedUnitRow({ home: { updatedAt: date(101) } })])).not.toBe(base);
    expect(await tag([placedUnitRow({ updatedAt: date(201) })])).not.toBe(base);
    expect(await tag([placedUnitRow({ levels: [{ homeLevelId: 'hl0', buildingLevelId: 'L1' }] })])).not.toBe(base);
    expect(await tag([placedUnitRow()], [{ ...LEVEL_ROWS[0]!, elevation: 0.2 }, LEVEL_ROWS[1]!])).not.toBe(base);
  });

  it('a repeated read is served from the cache; a new home.updatedAt reads the rooms again', async () => {
    const f = readSetup({ units: [placedUnitRow()] });
    await f.service.massing(U, B);
    const first = f.levelQueries().length;
    await f.service.massing(U, B);
    expect(f.levelQueries().length).toBe(first);
    f.prisma.buildingUnit.findMany.mockResolvedValue([placedUnitRow({ home: { updatedAt: date(101) } })] as never);
    await f.service.massing(U, B);
    expect(f.levelQueries().length).toBe(first + 1);
  });

  it('404 for a building that is not the caller’s', async () => {
    const f = readSetup();
    f.prisma.building.findFirst.mockResolvedValue(null as never);
    await expect(f.service.massing(U, B)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('warns an unmapped home level: a placed room on a level with no mapping', async () => {
    const f = readSetup({ units: [placedUnitRow()], placedLevels: [{ homeId: H, levelId: 'hl0' }, { homeId: H, levelId: 'hl9' }] });
    const res = await f.service.massing(U, B);
    if (res.status !== 200) throw new Error('200 expected');
    expect(res.body.units[0]!.warnings).toEqual([{ code: 'UNMAPPED_LEVEL', homeLevelId: 'hl9' }]);
  });
});

describe('placements batch (PATCH /buildings/:id/placements, R3.2 decision 13)', () => {
  const triple = { bx: 1, bz: 2, bRotationY: 0.5 };
  const item = (homeId: string, base = date(5000), over: Record<string, unknown> = {}) => ({ homeId, baseUpdatedAt: base.toISOString(), placement: triple, ...over });
  const two = [{ homeId: 'h1', updatedAt: date(5000) }, { homeId: 'h2', updatedAt: date(6000) }];
  const updatedRows = () => [placedUnitRow({ homeId: 'h1' }), placedUnitRow({ homeId: 'h2' })];

  it('one transaction: the building row first, then the cleanup, and no home is ever locked or read', async () => {
    const f = setup({ batchUnits: two });
    f.tx.buildingUnit.findMany.mockResolvedValueOnce(two as never).mockResolvedValue(updatedRows() as never);
    await f.service.updatePlacements(U, B, { units: [item('h1'), item('h2', date(6000))] });
    expect(f.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(f.log.slice(0, 2)).toEqual(['lock-building', 'cleanup']);
    expect(f.log).not.toContain('lock-home');
    expect(sqlOf(f.raw.mock.calls[0] as unknown[])).toMatch(/FROM buildings WHERE id = \? AND user_id = \? FOR NO KEY UPDATE/);
    expect(f.raw.mock.calls.every((c) => !/FROM homes WHERE/.test(sqlOf(c as unknown[])))).toBe(true);
  });

  it('writes every unit with updatedAt set; null clears the whole triple; by is written with it, and left alone when absent', async () => {
    const f = setup({ batchUnits: two });
    f.tx.buildingUnit.findMany.mockResolvedValueOnce(two as never).mockResolvedValue(updatedRows() as never);
    await f.service.updatePlacements(U, B, { units: [item('h1'), item('h2', date(6000), { placement: null }), ] });
    const calls = f.tx.buildingUnit.update.mock.calls.map((c) => (c as unknown as [{ where: { homeId: string }; data: Record<string, unknown> }])[0]);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ where: { homeId: 'h1' }, data: { bx: 1, bz: 2, bRotationY: 0.5, updatedAt: expect.any(Date) } });
    expect(calls[1]).toMatchObject({ where: { homeId: 'h2' }, data: { bx: null, bz: null, bRotationY: null, updatedAt: expect.any(Date) } });
    expect(calls[0]!.data).not.toHaveProperty('by');
    const withBy = setup({ batchUnits: [two[0]!] });
    withBy.tx.buildingUnit.findMany.mockResolvedValueOnce([two[0]!] as never).mockResolvedValue([updatedRows()[0]] as never);
    await withBy.service.updatePlacements(U, B, { units: [item('h1', date(5000), { by: 3 })] });
    expect((withBy.tx.buildingUnit.update.mock.calls[0] as unknown as [{ data: object }])[0].data).toMatchObject({ bx: 1, by: 3 });
  });

  it('one stale item rejects the whole batch with 409 UNIT_CHANGED naming the unit, and writes nothing', async () => {
    const f = setup({ batchUnits: two });
    const error = await f.service.updatePlacements(U, B, { units: [item('h1'), item('h2', date(1))] }).catch((e: unknown) => e) as ConflictException;
    expect(error).toBeInstanceOf(ConflictException);
    expect(error.getResponse()).toMatchObject({ code: 'UNIT_CHANGED', details: { homeId: 'h2', homeIds: ['h2'] } });
    expect(f.tx.buildingUnit.update).not.toHaveBeenCalled();
  });

  it('404 naming the homes that are not units of this building (also a removed unit, cleaned first); nothing written', async () => {
    const f = setup({ batchUnits: [two[0]!] });
    const error = await f.service.updatePlacements(U, B, { units: [item('h1'), item('zz')] }).catch((e: unknown) => e) as NotFoundException;
    expect(error).toBeInstanceOf(NotFoundException);
    expect(error.getResponse()).toMatchObject({ code: 'NOT_FOUND', details: { homeIds: ['zz'] } });
    expect(f.tx.buildingUnit.update).not.toHaveBeenCalled();
    expect(f.log.slice(0, 2)).toEqual(['lock-building', 'cleanup']);
  });

  it('400 for a duplicate home, an empty list, more than 50 units, a bad date or an item without a placement, before any lock', async () => {
    const f = setup({ batchUnits: two });
    await expect(f.service.updatePlacements(U, B, { units: [item('h1'), item('h1')] })).rejects.toBeInstanceOf(BadRequestException);
    await expect(f.service.updatePlacements(U, B, { units: [] })).rejects.toBeInstanceOf(BadRequestException);
    await expect(f.service.updatePlacements(U, B, { units: Array.from({ length: 51 }, (_, i) => item(`h${i}`)) })).rejects.toBeInstanceOf(BadRequestException);
    await expect(f.service.updatePlacements(U, B, { units: [item('h1', date(5000), {}), { homeId: 'h2', baseUpdatedAt: 'nope', placement: triple }] })).rejects.toBeInstanceOf(BadRequestException);
    await expect(f.service.updatePlacements(U, B, { units: [{ homeId: 'h1', baseUpdatedAt: date(5000).toISOString() } as never] })).rejects.toBeInstanceOf(BadRequestException);
    expect(f.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('a foreign or unknown building answers 404 before anything else', async () => {
    const f = setup({ lock: [] });
    await expect(f.service.updatePlacements(U, B, { units: [item('h1')] })).rejects.toBeInstanceOf(NotFoundException);
    expect(f.tx.$executeRaw).not.toHaveBeenCalled();
  });
});

describe('detail and schedule read slim data only (R3-4)', () => {
  const spaceRow = (over: Record<string, unknown> = {}) => ({
    id: 'sp1', homeId: H, levelId: 'hl0', kind: 'ROOM', roomType: 'LIVING', x: 0, z: 0, rotationY: 0, elevation: 0, placed: true, roomId: 'r1', name: 'Salon',
    floorPolygon: rectPoly(0, 0, 4, 3), ceilingHeight: 2.6, structures: null, ...over,
  });
  const areaOpts = () => ({
    units: [placedUnitRow({ levels: [{ homeLevelId: 'hl0', buildingLevelId: 'L0' }] })],
    areaLevels: [{ id: 'hl0', homeId: H, name: 'Zemin', sortOrder: 0, elevation: 0 }],
    areaSpaces: [spaceRow(), spaceRow({ id: 'sp2', roomId: 'r2', roomType: 'BEDROOM', floorPolygon: rectPoly(5, 0, 8, 3), x: 0 })],
  });

  it('the area queries select columns and the structures slice of the document once, never a whole document', async () => {
    const f = readSetup(areaOpts());
    const view = await f.service.get(U, B);
    const q = f.queries.find((x) => x.includes('document -> '))!;
    expect(q.match(/r\.document/g)).toHaveLength(1);
    expect(q).toContain("r.document -> 'structures'");
    expect(q.replace(/r\.document -> 'structures'/g, '')).not.toMatch(/document/);
    expect(q).toContain('r.floor_polygon');
    expect(q).toContain('r.ceiling_height');
    expect(q).toMatch(/r\.deleted_at IS NULL/);
    expect(q).toMatch(/ANY\(/);
    expect(f.queries.find((x) => x.includes('FROM home_connections'))).toMatch(/kind::text = 'STAIR'/);
    expect(JSON.stringify(view)).not.toContain('"document"');
  });

  it('the schedule is computed through the home area table: basis HOME_AREA_TABLE, the unit net is the rooms’ total and carries the "3+1" hint', async () => {
    const f = readSetup(areaOpts());
    const view = await f.service.get(U, B);
    expect(view.schedule.areaBasis).toBe('HOME_AREA_TABLE');
    expect(view.schedule.rows[0]).toMatchObject({ netArea: 21, openArea: 0, roomSummary: { rooms: 1, salons: 1, label: '1+1' } });
    expect(view.units[0]).toMatchObject({ homeId: H, roomSummary: { rooms: 1, salons: 1, label: '1+1' } });
    expect(Array.isArray(view.units[0]!.warnings)).toBe(true);
  });

  it('the area entry is cached per (home, home.updatedAt): a second read and the CSV run no area query, a home write runs it again', async () => {
    const f = readSetup(areaOpts());
    await f.service.get(U, B);
    expect(f.has("document -> 'structures'")).toBe(1);
    await f.service.get(U, B);
    await f.service.scheduleCsv(U, B);
    expect(f.has("document -> 'structures'")).toBe(1);
    f.state.infos = [{ id: H, name: 'Daire A', deletedAt: null, updatedAt: date(101) }];
    await f.service.get(U, B);
    expect(f.has("document -> 'structures'")).toBe(2); // the entry of the old version does not serve the new one
  });

  it('a gallery home turned by 135 degrees gets its area, and the unit beside it keeps its own', async () => {
    const G = 'home-2';
    const levels = [{ id: 'gl0', homeId: G, name: 'Zemin', sortOrder: 0, elevation: 0 }, { id: 'gl1', homeId: G, name: 'Birinci kat', sortOrder: 1, elevation: 2.8 }];
    const gallery = [
      spaceRow({ id: 'R', homeId: G, levelId: 'gl0', roomId: 'g-R', name: 'R', roomType: 'LIVING', x: 0, z: 0, rotationY: 2.5061944901923447, ceilingHeight: 5.6,
        floorPolygon: [[0, 0], [5.932626467616253, 0.8966287948415954], [5.334873937721857, 4.851713106585764], [-0.597752529894397, 3.955084311744169]] }),
      spaceRow({ id: 'S', homeId: G, levelId: 'gl0', roomId: 'g-S', name: 'S', roomType: 'KITCHEN', x: 3.6204, z: 3.6204, rotationY: 2.206194490192345, ceilingHeight: 2.6,
        floorPolygon: [[0, 0], [4.943855389680211, -0.7471906623679963], [5.5416079195746075, 3.2078936493761727], [0.597752529894397, 3.955084311744169]] }),
      spaceRow({ id: 'U1', homeId: G, levelId: 'gl1', roomId: 'g-U1', name: 'U1', roomType: 'BEDROOM', x: 1.4142, z: 1.4142, rotationY: 2.2561944901923447, ceilingHeight: 2.6,
        floorPolygon: [[0, 0], [4.9750208263901285, -0.4991670832341408], [5.374354492977441, 3.480849577877962], [0.3993336665873126, 3.980016661112103]] }),
      spaceRow({ id: 'U2', homeId: G, levelId: 'gl1', roomId: 'g-U2', name: 'U2', roomType: 'BEDROOM', x: -0.7071, z: -0.7071, rotationY: 2.306194490192345, ceilingHeight: 2.6,
        floorPolygon: [[0, 0], [3.995001041579865, -0.19991667708271332], [4.344855226474613, 6.7913351456820505], [0.3498541848947483, 6.991251822764764]] }),
    ];
    const own = areaOpts();
    const f = readSetup({
      ...own,
      units: [...own.units, placedUnitRow({ homeId: G, unitNo: '2', bx: 40, levels: [{ homeLevelId: 'gl0', buildingLevelId: 'L0' }, { homeLevelId: 'gl1', buildingLevelId: 'L1' }] })],
      infos: [{ id: H, name: 'Daire A', deletedAt: null, updatedAt: date(100) }, { id: G, name: 'Daire B', deletedAt: null, updatedAt: date(100) }],
      areaLevels: [...own.areaLevels, ...levels],
      areaSpaces: [...own.areaSpaces, ...gallery],
    });
    const view = await f.service.get(U, B);
    const net = Object.fromEntries(view.schedule.rows.map((r) => [r.homeId, r.netArea]));
    expect(net[H]).toBe(21);
    // 24 + 20 m2 below; above, 20 and 28 m2 less the 12 and 16 m2 the tall room opens in them.
    expect(net[G]).toBeCloseTo(64, 1);
    expect(await f.service.scheduleCsv(U, B)).toContain('Daire B');
  });

  it('a home whose area table throws costs that unit its area (a note), never the building detail, and is not cached', async () => {
    const f = readSetup(areaOpts());
    const real = f.service.areaCache.getOrCompute.bind(f.service.areaCache);
    f.service.areaCache.getOrCompute = vi.fn().mockRejectedValueOnce(new Error('boom')) as never;
    const view = await f.service.get(U, B);
    expect(view.schedule.rows[0]).toMatchObject({ netArea: 0, openArea: 0, notes: expect.arrayContaining(['alan hesaplanamadı']) });
    f.service.areaCache.getOrCompute = real;
    expect((await f.service.get(U, B)).schedule.rows[0]!.netArea).toBe(21);
  });

  it('a removed unit reads no rooms and no area; its warnings are empty', async () => {
    const f = readSetup({ ...areaOpts(), infos: [{ id: H, name: null, deletedAt: date(9), updatedAt: date(100) }] });
    const view = await f.service.get(U, B);
    expect(view.units[0]).toMatchObject({ removed: true, warnings: [], roomSummary: null });
    expect(f.has("document -> 'structures'")).toBe(0);
  });

  it('the unit’s warnings are the building checks: an elevation mismatch shows in the detail as in the massing', async () => {
    const f = readSetup({ ...areaOpts(), units: [placedUnitRow({ by: 1 })] });
    const view = await f.service.get(U, B);
    expect(view.units[0]!.warnings.map((w) => w.code)).toContain('ELEVATION_MISMATCH');
    const m = await f.service.massing(U, B);
    if (m.status !== 200) throw new Error('200 expected');
    expect(m.body.units[0]!.warnings).toEqual(view.units[0]!.warnings);
  });
});
