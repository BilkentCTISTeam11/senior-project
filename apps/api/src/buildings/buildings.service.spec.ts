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
      findMany: vi.fn(async () => []),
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

describe('footprints (§5.1)', () => {
  const unitRow = (homeUpdatedAt = date(100)) => ({
    homeId: H, updatedAt: date(200), bx: 1, bz: 2, bRotationY: 0, by: 0, home: { updatedAt: homeUpdatedAt }, levels: [{ homeLevelId: 'hl0', buildingLevelId: 'L1' }],
  });
  function footprintSetup(rows: ReturnType<typeof unitRow>[]) {
    const f = setup();
    const roomQueries: string[] = [];
    f.prisma.buildingLevel.findFirst.mockResolvedValue({ id: 'L1' });
    f.prisma.buildingUnit.findMany.mockResolvedValue(rows as never);
    f.prisma.$queryRaw = vi.fn(async (strings: TemplateStringsArray) => {
      roomQueries.push(strings.join('?'));
      return [{ floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], x: 0, z: 0, rotationY: 0 }, { floorPolygon: [[4.2, 0], [8, 0], [8, 3], [4.2, 3]], x: 0, z: 0, rotationY: 0 }];
    }) as never;
    return { ...f, roomQueries };
  }

  it('answers the closed outline of the unit’s rooms and never reads or returns a room document', async () => {
    const f = footprintSetup([unitRow()]);
    const res = await f.service.footprints(U, B, 'L1');
    expect(res.status).toBe(200);
    if (res.status !== 200) return;
    expect(res.body.units).toHaveLength(1);
    expect(res.body.units[0]!.outline).toHaveLength(1); // the 0.2 m gap is closed: one outline
    expect(JSON.stringify(res.body)).not.toContain('document');
    expect(f.roomQueries).toHaveLength(1);
    expect(f.roomQueries[0]).toContain('r.floor_polygon');
    expect(f.roomQueries[0]).not.toMatch(/document/i);
    expect(f.roomQueries[0]).toMatch(/s\.placed/);
    expect(f.roomQueries[0]).toMatch(/OUTDOOR/);
    expect(f.roomQueries[0]).toMatch(/deleted_at IS NULL/);
  });

  it('answers 304 without reading a room when If-None-Match matches, and the cache serves a repeated read', async () => {
    const f = footprintSetup([unitRow()]);
    const first = await f.service.footprints(U, B, 'L1');
    const again = await f.service.footprints(U, B, 'L1', first.etag);
    expect(again).toEqual({ status: 304, etag: first.etag });
    expect(f.roomQueries).toHaveLength(1);
    await f.service.footprints(U, B, 'L1'); // same versions, no If-None-Match: served from the cache
    expect(f.roomQueries).toHaveLength(1);
  });

  it('a room write (a new home.updatedAt) changes the ETag and recomputes; a mappings-only unit write changes the ETag', async () => {
    const f = footprintSetup([unitRow(date(100))]);
    const a = await f.service.footprints(U, B, 'L1');
    f.prisma.buildingUnit.findMany.mockResolvedValue([unitRow(date(101))] as never);
    const b = await f.service.footprints(U, B, 'L1', a.etag);
    expect(b.status).toBe(200);
    expect(b.etag).not.toBe(a.etag);
    expect(f.roomQueries).toHaveLength(2);
    f.prisma.buildingUnit.findMany.mockResolvedValue([{ ...unitRow(date(101)), updatedAt: date(300) }] as never);
    expect((await f.service.footprints(U, B, 'L1')).etag).not.toBe(b.etag);
  });

  it('404 for a level that is not of the caller’s building', async () => {
    const f = footprintSetup([]);
    f.prisma.buildingLevel.findFirst.mockResolvedValue(null as never);
    await expect(f.service.footprints(U, B, 'L9')).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('detail and schedule queries read slim data only', () => {
  it('the schedule query selects the floor polygon and the structures slice, never the whole document', async () => {
    const f = setup();
    f.prisma.building.findFirst.mockResolvedValue({ id: B, userId: U, name: 'n', blockName: null, kind: 'RESIDENTIAL', northAngle: null, createdAt: date(1), updatedAt: date(2) } as never);
    f.prisma.buildingUnit.findMany.mockResolvedValue([{ homeId: H, kind: 'FLAT', unitNo: '1', bbNo: null, deedGrossArea: null, bx: null, bz: null, bRotationY: null, by: 0, createdAt: date(1), updatedAt: date(2), levels: [] }] as never);
    const queries: string[] = [];
    f.prisma.$queryRaw = vi.fn(async (strings: TemplateStringsArray) => { const q = strings.join('?'); queries.push(q); return q.includes('ANY') ? [{ id: H, name: 'Daire A', deletedAt: null }] : []; }) as never;
    const view = await f.service.get(U, B);
    const q = queries.find((x) => x.includes('floor_polygon'))!;
    expect(q).toContain("r.document -> 'structures'");
    expect(q.replace(/r\.document -> 'structures'/g, '')).not.toMatch(/document/);
    expect(q).toMatch(/h\.deleted_at IS NULL/);
    expect(q).toMatch(/r\.deleted_at IS NULL/);
    expect(JSON.stringify(view)).not.toContain('"document"');
    expect(view.schedule.areaBasis).toBe('SCAN_NET_PER_ROOM');
  });
});
