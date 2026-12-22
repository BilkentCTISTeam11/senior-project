import { BadRequestException, ConflictException, Logger, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service';
import { Prisma } from '../generated/prisma/client';
import { HomesService, homeSpaceView, roomGeometries, sessionPoseOf } from './homes.service';
import { buildingUnitOf, isVilla } from './homes.villa';

// E22d: the solid-conflict guards read the whole home; they are covered in homes.solids.spec.ts and the e2e suite.
vi.mock('./homes.solids', () => ({ readHomeSolidInput: vi.fn(async () => null), assertPlacementSolids: vi.fn(async () => undefined), assertStairSolids: vi.fn(async () => undefined) }));

const sqlOf = (call: unknown[]) => (call[0] as TemplateStringsArray).join('?');

function setup() {
  const tx = {
    $queryRaw: vi.fn(async () => []),
    home: { updateMany: vi.fn(async () => ({ count: 0 })), count: vi.fn(async () => 0) },
  };
  const prisma = {
    room: { findFirst: vi.fn(async () => ({ id: 'room' })) },
    home: { findFirst: vi.fn(async () => ({ id: 'target' })) },
    $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
  };
  const service = new HomesService(prisma as unknown as PrismaService);
  vi.spyOn(service, 'ensureHomeNow').mockResolvedValue({ homeId: 'source', spaceId: 'space' });
  return { service, prisma, tx };
}

describe('HomesService.moveSpace locking (review fix 1/2)', () => {
  it('locks both homes FOR NO KEY UPDATE, only rows of the caller, in id order', async () => {
    const { service, tx } = setup();
    // The §5.1 lock then finds nothing (404): enough to stop right after the row locks.
    await expect(service.moveSpace('user', 'target', { roomId: 'room', levelId: 'level' })).rejects.toBeInstanceOf(NotFoundException);
    const lock = tx.$queryRaw.mock.calls.map((c) => ({ sql: sqlOf(c as unknown[]), values: (c as unknown[]).slice(1) }))
      .find((c) => c.sql.includes('FROM homes'));
    expect(lock).toBeDefined();
    expect(lock!.sql).toMatch(/FOR NO KEY UPDATE\s*$/);
    expect(lock!.sql).not.toMatch(/FOR UPDATE/);
    expect(lock!.sql).toContain('user_id = ?');
    expect(lock!.values).toEqual(['source', 'target', 'user']);
  });

  it('checks the target home is the caller’s before taking any lock', async () => {
    const { service, prisma, tx } = setup();
    prisma.home.findFirst.mockResolvedValue(null as never);
    await expect(service.moveSpace('user', 'foreign', { roomId: 'room', levelId: 'level' })).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.home.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: 'foreign', userId: 'user', deletedAt: null, spaces: { some: expect.anything() } }) }));
    expect(service.ensureHomeNow).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });
});

describe('homeSpaceView captureManaged', () => {
  const space = (captureManaged: boolean) => ({
    id: 's', levelId: 'l', kind: 'ROOM' as const, roomType: null, x: 1, z: 2, rotationY: 0, elevation: 0, placed: true, captureManaged, scanPose: null, sessionPose: null,
    room: { id: 'r', name: 'Salon', ceilingHeight: 2.6 },
  });
  it('exposes the stored flag: true while scans place the space, false once the user placed it by hand', () => {
    expect(homeSpaceView(space(true), null).captureManaged).toBe(true);
    expect(homeSpaceView(space(false), null).captureManaged).toBe(false);
  });
});

describe('roomGeometries (P3-2g §5.1)', () => {
  const floorPolygon = [[0, 0], [4, 0], [4, 3], [0, 3]];
  const wall = { id: 'w', kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 2, depth: 0.1, rotationY: 0 };
  const read = async (row: Record<string, unknown>) => {
    const db = { $queryRaw: vi.fn(async () => [{ id: 'r', floor_polygon: floorPolygon, openings: [], structure_openings: null, structures: null, ...row }]) };
    const map = await roomGeometries(db as never, ['r']);
    return { geometry: map.get('r'), sql: sqlOf(db.$queryRaw.mock.calls[0] as unknown[]) };
  };

  it('reads the structures slice with the other geometry', async () => {
    const { geometry, sql } = await read({ structures: [wall] });
    expect(sql).toContain("document->'structures' AS structures");
    expect(geometry?.structures).toEqual([wall]);
  });

  it('gives [] for absent structures', async () => {
    expect((await read({ structures: null })).geometry?.structures).toEqual([]);
  });

  it('degrades malformed structures to [] without making the space invalid', async () => {
    for (const structures of [[{ id: 'w', kind: 'ROOF' }], 'oops', [{ ...wall, width: -1 }]]) {
      const { geometry } = await read({ structures });
      expect(geometry).not.toBeNull();
      expect(geometry?.structures).toEqual([]);
      expect(geometry?.floorPolygon).toEqual(floorPolygon);
    }
  });

  it('reads the stairs boxes slim (P3-6l): geometry and the resolved category only, hidden and broken ones skipped', async () => {
    const box = { category: 'structure.stairs', rawCategory: 'stairs', visible: true, width: 1.1, depth: 1.6, height: 1.3, position: { x: 0.5, y: 0, z: 0.8 }, rotationY: 3.14 };
    const { geometry, sql } = await read({ stair_objects: [box, { ...box, visible: false }, { ...box, width: 'x' }, { ...box, category: 'seating.sofa', rawCategory: 'sofa' }] });
    expect(sql).toContain("'position', o->'position'");
    expect(geometry?.hasCapturedStairs).toBe(true);
    expect(geometry?.stairObjects).toEqual([{ category: 'structure.stairs', width: 1.1, depth: 1.6, height: 1.3, position: { x: 0.5, y: 0, z: 0.8 }, rotationY: 3.14 }]);
    expect((await read({ stair_objects: null })).geometry?.stairObjects).toEqual([]);
  });

  it('LV-8a: one unknown preset kind or extra preset parameter does not drop the whole raised list (the schema is permissive)', async () => {
    const plain = { id: 'a', x: 0, z: 0, width: 1, depth: 1, elevation: 0.1 };
    const grouped = { ...plain, id: 'b', x: 2, groupId: 'g', preset: { kind: 'lower-case-or-newer-kind', params: { n: 3, shape: 'ring', origin: [1, 2], extra: { nested: true } } } };
    const ring = { id: 'r', x: 1, z: 1, width: 2, depth: 2, elevation: 0.2, polygon: [[1, 1], [3, 1], [3, 3], [1, 3]], holes: [[[1.5, 1.5], [1.5, 2.5], [2.5, 2.5]]] };
    const { geometry } = await read({ raised_areas: [plain, grouped, ring] });
    expect(geometry?.raisedAreas.map((a) => a.id)).toEqual(['a', 'b', 'r']);
    expect(geometry?.raisedAreas[1]?.preset?.kind).toBe('lower-case-or-newer-kind');
  });

  it('LV-8a: one malformed raised area drops only itself, the good ones are kept', async () => {
    const good = { id: 'a', x: 0, z: 0, width: 1, depth: 1, elevation: 0.1 };
    const { geometry } = await read({ raised_areas: [good, { id: 'bad', x: 'x' }, { ...good, id: 'c', x: 2 }] });
    expect(geometry?.raisedAreas.map((a) => a.id)).toEqual(['a', 'c']);
    expect((await read({ raised_areas: 'oops' })).geometry?.raisedAreas).toEqual([]);
  });

  it('reads raisedAreas leniently (P3-3c C0)', async () => {
    const area = { id: 'ra', x: 0.5, z: 0.5, width: 1, depth: 1, elevation: 0.15 };
    const ok = await read({ raised_areas: [area] });
    expect(ok.sql).toContain("document->'raisedAreas' AS raised_areas");
    expect(ok.geometry?.raisedAreas).toEqual([area]);
    expect((await read({ raised_areas: null })).geometry?.raisedAreas).toEqual([]);
    const bad = await read({ raised_areas: [{ id: 'x', width: -1 }] });
    expect(bad.geometry).not.toBeNull();
    expect(bad.geometry?.raisedAreas).toEqual([]);
  });
});

describe('zones in the home read (P3-4 S2)', () => {
  const floorPolygon = [[0, 0], [4, 0], [4, 4], [0, 4]];
  const zone = { id: 'kitchen', name: 'Mutfak', roomType: 'KITCHEN', polygon: [[2, 0], [4, 0], [4, 4], [2, 4]], source: 'USER' };
  const read = async (row: Record<string, unknown>) => {
    const db = { $queryRaw: vi.fn(async () => [{ id: 'r', floor_polygon: floorPolygon, openings: [], structure_openings: null, structures: null, ...row }]) };
    const map = await roomGeometries(db as never, ['r']);
    return { geometry: map.get('r') ?? null, sql: sqlOf(db.$queryRaw.mock.calls[0] as unknown[]) };
  };
  const space = {
    id: 's', levelId: 'l', kind: 'ROOM' as const, roomType: null, x: 1, z: 2, rotationY: 0, elevation: 0, placed: true, captureManaged: true, scanPose: null, sessionPose: null,
    room: { id: 'r', name: 'Salon', ceilingHeight: 2.6 },
  };

  it('reads only the zones slice of the document, leniently', async () => {
    const ok = await read({ zones: [zone] });
    expect(ok.sql).toContain("document->'zones' AS zones");
    expect(ok.geometry?.zones).toEqual([zone]);
    expect((await read({ zones: null })).geometry?.zones).toEqual([]);
    for (const zones of [[{ ...zone, roomType: 'GARAGE' }], 'oops', [{ ...zone, name: '' }]]) {
      const { geometry } = await read({ zones });
      expect(geometry).not.toBeNull();
      expect(geometry?.zones).toEqual([]);
      expect(geometry?.floorPolygon).toEqual(floorPolygon);
    }
  });

  it('the space view carries zones when the room has some and has no zones key when it has none', async () => {
    const withZones = homeSpaceView(space, (await read({ zones: [zone] })).geometry);
    expect(withZones.room.zones).toEqual([zone]);
    const without = homeSpaceView(space, (await read({ zones: null })).geometry);
    expect(without.room).not.toHaveProperty('zones');
    expect(homeSpaceView(space, null).room).not.toHaveProperty('zones');
  });
});

describe('HomesService.updatePlacements (P3-3d)', () => {
  const stairParams = { version: 1, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 0.9, riserCount: 14, treadDepth: 0.2 };
  function setupPlacements(rows: Record<string, unknown>[], stairs: Record<string, unknown>[] = []) {
    const tx = {
      home: { updateMany: vi.fn(async () => ({ count: 1 })), count: vi.fn(async () => 1) },
      homeSpace: { findMany: vi.fn(async () => rows), update: vi.fn() },
      homeConnection: { findMany: vi.fn(async () => stairs), update: vi.fn() },
      homeLevel: { findMany: vi.fn(async () => []) },
    };
    const prisma = { $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)) };
    const service = new HomesService(prisma as unknown as PrismaService);
    const get = vi.spyOn(service, 'get').mockResolvedValue({ id: 'home' } as never);
    return { service, tx, get };
  }
  const row = (id: string, extra: Record<string, unknown> = {}) => ({ id, x: 1, z: 2, rotationY: 0, placed: true, captureManaged: true, scanPose: null, sessionPose: null, ...extra });
  const BASE = '2026-11-10T10:00:00.000Z';
  const pose = (id: string, x: number, z: number, rotationY = 0) => ({ id, x, z, rotationY });

  it('rejects a space listed twice and a base that is not a date before touching the database', async () => {
    const { service, tx } = setupPlacements([row('a')]);
    await expect(service.updatePlacements('u', 'home', { baseUpdatedAt: BASE, spaces: [pose('a', 0, 0), pose('a', 1, 1)] })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.updatePlacements('u', 'home', { baseUpdatedAt: 'x', spaces: [pose('a', 0, 0)] })).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.home.updateMany).not.toHaveBeenCalled();
    expect(tx.home.count).not.toHaveBeenCalled();
  });

  it('answers 404 for a home that is not the caller’s and for a space that is not a live space of the home, taking no lock', async () => {
    const { service, tx } = setupPlacements([row('a')]);
    await expect(service.updatePlacements('u', 'home', { baseUpdatedAt: BASE, spaces: [pose('nope', 0, 0)] })).rejects.toBeInstanceOf(NotFoundException);
    tx.home.count.mockResolvedValue(0);
    await expect(service.updatePlacements('u', 'home', { baseUpdatedAt: BASE, spaces: [pose('a', 5, 5)] })).rejects.toBeInstanceOf(NotFoundException);
    expect(tx.home.count).toHaveBeenCalledWith({ where: { id: 'home', userId: 'u', deletedAt: null } });
    expect(tx.home.updateMany).not.toHaveBeenCalled();
    expect(tx.homeSpace.update).not.toHaveBeenCalled();
  });

  it('a real move takes the home lock with the base; a stale base is HOME_CHANGED (409) and nothing is written', async () => {
    const { service, tx } = setupPlacements([row('a')]);
    tx.home.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.updatePlacements('u', 'home', { baseUpdatedAt: BASE, spaces: [pose('a', 5, 5)] })).rejects.toBeInstanceOf(ConflictException);
    expect(tx.home.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: 'home', userId: 'u', updatedAt: new Date(BASE) }) }));
    expect(tx.homeSpace.update).not.toHaveBeenCalled();
  });

  it('a write that moves nothing takes no lock and writes nothing, with a current or a stale base alike (a retry after a lost response succeeds)', async () => {
    const { service, tx, get } = setupPlacements([row('a'), row('b', { rotationY: Math.PI })]);
    tx.home.updateMany.mockResolvedValue({ count: 0 }); // would be 409 if the lock were taken
    await service.updatePlacements('u', 'home', { baseUpdatedAt: BASE, spaces: [pose('a', 1, 2), pose('b', 1 + 5e-7, 2, -Math.PI)] });
    expect(tx.home.updateMany).not.toHaveBeenCalled();
    expect(tx.homeSpace.update).not.toHaveBeenCalled();
    expect(tx.homeConnection.findMany).not.toHaveBeenCalled();
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('writes only real moves: placed, captureManaged false and the scan pose the first time; no-ops are dropped', async () => {
    const { service, tx } = setupPlacements([row('a'), row('b', { x: 4, scanPose: { x: 9, z: 9, rotationY: 0 } }), row('c')]);
    await service.updatePlacements('u', 'home', { baseUpdatedAt: BASE, spaces: [pose('a', 1.2, 2, 0.1), pose('b', 4.5, 2), pose('c', 1 + 5e-7, 2)] });
    expect(tx.homeSpace.update).toHaveBeenCalledTimes(2);
    expect(tx.homeSpace.update).toHaveBeenCalledWith({
      where: { id: 'a' },
      data: { x: 1.2, z: 2, rotationY: 0.1, placed: true, captureManaged: false, scanPose: { x: 1, z: 2, rotationY: 0 } },
    });
    // b already has a scan pose: it is kept, not overwritten
    expect(tx.homeSpace.update).toHaveBeenCalledWith({ where: { id: 'b' }, data: { x: 4.5, z: 2, rotationY: 0, placed: true, captureManaged: false } });
  });

  it('a space put back on its scan pose gets exactly that pose, no scan pose and captureManaged true again', async () => {
    const scan = { x: 1, z: 2, rotationY: 0.5 };
    const { service, tx } = setupPlacements([
      row('moved', { x: 3, z: 3, rotationY: 0.9, captureManaged: false, scanPose: scan }),
      row('turns', { x: 3, z: 3, rotationY: 0.9, captureManaged: false, scanPose: scan }),
      row('here', { x: 1, z: 2, rotationY: 0.5, captureManaged: false, scanPose: scan }),
      row('elsewhere', { x: 3, z: 3, captureManaged: false, scanPose: scan }),
    ]);
    await service.updatePlacements('u', 'home', {
      baseUpdatedAt: BASE,
      spaces: [pose('moved', 1 + 5e-7, 2, 0.5), pose('turns', 1, 2, 0.5 + 2 * Math.PI), pose('here', 1, 2, 0.5), pose('elsewhere', 1, 2, 0.6)],
    });
    const back = { x: 1, z: 2, rotationY: 0.5, placed: true, captureManaged: true, scanPose: Prisma.DbNull };
    for (const id of ['moved', 'turns', 'here']) expect(tx.homeSpace.update).toHaveBeenCalledWith({ where: { id }, data: back });
    // 0.1 rad off the scan pose: an ordinary move, the scan pose stays
    expect(tx.homeSpace.update).toHaveBeenCalledWith({ where: { id: 'elsewhere' }, data: { x: 1, z: 2, rotationY: 0.6, placed: true, captureManaged: false } });
    expect(tx.homeSpace.update).toHaveBeenCalledTimes(4);
  });

  it('an unplaced space or one the user already placed records no scan pose; an unplaced one at its stored coordinates is placed', async () => {
    const { service, tx } = setupPlacements([row('u1', { placed: false, x: 0, z: 0 }), row('u2', { captureManaged: false })]);
    await service.updatePlacements('u', 'home', { baseUpdatedAt: BASE, spaces: [pose('u1', 0, 0), pose('u2', 3, 3)] });
    expect(tx.homeSpace.update).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { x: 0, z: 0, rotationY: 0, placed: true, captureManaged: false } });
    expect(tx.homeSpace.update).toHaveBeenCalledWith({ where: { id: 'u2' }, data: { x: 3, z: 3, rotationY: 0, placed: true, captureManaged: false } });
  });

  it('re-bases the stairs of a moved lower space (only origin and direction), none for the upper space', async () => {
    const stairs = [{ id: 's1', kind: 'STAIR', spaceAId: 'hall', spaceBId: 'up', params: stairParams }];
    const { service, tx } = setupPlacements([row('hall', { x: 0, z: 0 }), row('up', { x: 0, z: 0 })], stairs);
    await service.updatePlacements('u', 'home', { baseUpdatedAt: BASE, spaces: [pose('hall', 0.5, -0.25)] });
    expect(tx.homeConnection.update).toHaveBeenCalledWith({ where: { id: 's1' }, data: { params: { ...stairParams, origin: [1.5, 0.75], direction: 0 } } });
    tx.homeConnection.update.mockClear();
    await service.updatePlacements('u', 'home', { baseUpdatedAt: BASE, spaces: [pose('up', 2, 2)] });
    expect(tx.homeConnection.update).not.toHaveBeenCalled();
  });

  it('an unplaced lower space re-bases its stair from the stored pose too', async () => {
    const stairs = [{ id: 's1', kind: 'STAIR', spaceAId: 'hall', spaceBId: 'up', params: stairParams }];
    const { service, tx } = setupPlacements([row('hall', { x: 0, z: 0, placed: false }), row('up', { x: 0, z: 0 })], stairs);
    await service.updatePlacements('u', 'home', { baseUpdatedAt: BASE, spaces: [pose('hall', 0.5, -0.25)] });
    expect(tx.homeConnection.update).toHaveBeenCalledWith({ where: { id: 's1' }, data: { params: { ...stairParams, origin: [1.5, 0.75], direction: 0 } } });
    tx.homeConnection.update.mockClear();
    await service.updatePlacements('u', 'home', { baseUpdatedAt: BASE, spaces: [pose('hall', 0, 0)] }); // placed at its stored pose: nothing to follow
    expect(tx.homeConnection.update).not.toHaveBeenCalled();
  });

  it('a re-based stair that would leave the valid range is 422 STAIR_PARAMS (the transaction rolls back)', async () => {
    const stairs = [{ id: 's1', kind: 'STAIR', spaceAId: 'hall', spaceBId: 'up', params: { ...stairParams, origin: [9999.5, 0] } }];
    const { service } = setupPlacements([row('hall', { x: 0, z: 0 }), row('up')], stairs);
    await expect(service.updatePlacements('u', 'home', { baseUpdatedAt: BASE, spaces: [pose('hall', 5, 0)] })).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('logs (ids only) the stairs of a moved lower space whose params do not parse, and still writes', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const stairs = [{ id: 'bad', kind: 'STAIR', spaceAId: 'hall', spaceBId: 'up', params: { junk: 1 } }, { id: 'ok', kind: 'STAIR', spaceAId: 'hall', spaceBId: 'up', params: stairParams }];
      const { service, tx } = setupPlacements([row('hall', { x: 0, z: 0 }), row('up')], stairs);
      await service.updatePlacements('u', 'home', { baseUpdatedAt: BASE, spaces: [pose('hall', 0.5, 0)] });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]![0])).toContain('bad');
      expect(String(warn.mock.calls[0]![0])).not.toContain('junk');
      expect(tx.homeConnection.update).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('HomesService.afterRoomDocument: the scan pose follows an origin shift (P3-3d)', () => {
  function run(space: Record<string, unknown>, shift: [number, number]) {
    const tx = { homeSpace: { update: vi.fn() }, homeConnection: { findMany: vi.fn(async () => []), update: vi.fn() } };
    const service = new HomesService({} as unknown as PrismaService);
    return { tx, done: service.afterRoomDocument(tx as never, { id: 's', homeId: 'h', x: 1, z: 2, rotationY: 0, ...space } as never, shift, { openings: [], structureOpenings: [] } as never) };
  }

  it('adds R(scan rotation)(shift), not the live pose’s rotation, to the scan pose', async () => {
    const { tx, done } = run({ rotationY: Math.PI / 2, scanPose: { x: 10, z: 20, rotationY: 0 } }, [-1, 0]);
    await done;
    const data = (tx.homeSpace.update.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
    // live: rotation 90 deg turns (-1, 0) into (0, 1); scan: rotation 0 keeps (-1, 0)
    expect(data).toMatchObject({ x: expect.closeTo(1, 9), z: expect.closeTo(3, 9) });
    expect(data.scanPose).toEqual({ x: 9, z: 20, rotationY: 0 });
  });

  it('leaves a space without a scan pose, and a shift of zero, alone', async () => {
    const none = run({ scanPose: null }, [-1, 0]);
    await none.done;
    expect(Object.keys((none.tx.homeSpace.update.mock.calls[0]![0] as { data: object }).data)).not.toContain('scanPose');
    const zero = run({ scanPose: { x: 1, z: 1, rotationY: 0 } }, [0, 0]);
    await zero.done;
    expect(zero.tx.homeSpace.update).not.toHaveBeenCalled();
  });
});

describe('HomesService.updateHome (P3-8c)', () => {
  it('refuses an empty body and an out-of-range thickness before any lock', async () => {
    const { service, prisma } = setup();
    await expect(service.updateHome('user', 'home', {})).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.updateHome('user', 'home', { outerWallThickness: 2 })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.updateHome('user', 'home', { outerWallThickness: 0.01 })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('takes the §5.1 lock with baseUpdatedAt (409 on a stale value) and writes only the given fields', async () => {
    const { service, tx } = setup();
    // The lock finds nothing and no home exists: 404 (the lock statement itself is covered by the moveSpace tests).
    await expect(service.updateHome('user', 'home', { outerWallThickness: 0.3, baseUpdatedAt: '2026-11-14T10:00:00.000Z' })).rejects.toBeInstanceOf(NotFoundException);
    expect(tx.home.updateMany.mock.calls.length + tx.$queryRaw.mock.calls.length).toBeGreaterThan(0);

    const update = vi.fn(async () => ({}));
    const lock = vi.spyOn(service, 'lock').mockResolvedValue(undefined);
    vi.spyOn(service, 'get').mockResolvedValue({} as never);
    const prisma2 = (service as unknown as { prisma: { $transaction: (fn: (t: unknown) => unknown) => unknown } }).prisma;
    prisma2.$transaction = async (fn) => fn({ home: { update } });
    await service.updateHome('user', 'home', { outerWallThickness: 0.3, baseUpdatedAt: '2026-11-14T10:00:00.000Z' });
    expect(lock).toHaveBeenCalledWith(expect.anything(), 'user', 'home', '2026-11-14T10:00:00.000Z');
    expect(update).toHaveBeenLastCalledWith({ where: { id: 'home' }, data: { outerWallThickness: 0.3 } });
    await service.updateHome('user', 'home', { name: null, northAngle: null, outerWallThickness: null });
    expect(update).toHaveBeenLastCalledWith({ where: { id: 'home' }, data: { name: null, outerWallThickness: null, northAngle: null } });
  });
});


describe('HomesService.updateHome exterior (P3-9 S5)', () => {
  const EXTERIOR = { v: 1, roof: { type: 'GABLE', pitchDeg: 30 }, plot: { style: 'SUBURB', seed: 9 } };
  const BASE = '2026-11-15T10:00:00.000Z';

  /** `updateHome` with the lock stubbed and `tx.home.update` recorded. */
  function writer() {
    const { service } = setup();
    const update = vi.fn(async () => ({}));
    const lock = vi.spyOn(service, 'lock').mockResolvedValue(undefined);
    vi.spyOn(service, 'get').mockResolvedValue({} as never);
    const transaction = vi.fn(async (fn: (t: unknown) => unknown) => fn({ home: { update } }));
    (service as unknown as { prisma: { $transaction: unknown } }).prisma.$transaction = transaction;
    return { service, update, lock, transaction };
  }
  const refusal = async (promise: Promise<unknown>) => {
    const error = (await promise.then(
      () => null,
      (e: unknown) => e,
    )) as BadRequestException | null;
    expect(error).toBeInstanceOf(BadRequestException);
    return error!.getResponse() as { code: string; details: { path: string; reason: string } };
  };

  it('absent leaves the column alone (a name-only write has no exterior key)', async () => {
    const { service, update } = writer();
    await service.updateHome('user', 'home', { name: 'Ev' });
    expect(update).toHaveBeenLastCalledWith({ where: { id: 'home' }, data: { name: 'Ev' } });
    expect(Object.keys((update.mock.calls[0] as unknown as [{ data: object }])[0].data)).not.toContain('exterior');
  });

  it('an object replaces the whole column with the schema’s parse (defaults filled in), under the lock with baseUpdatedAt', async () => {
    const { service, update, lock } = writer();
    await service.updateHome('user', 'home', { exterior: EXTERIOR, baseUpdatedAt: BASE });
    expect(lock).toHaveBeenCalledWith(expect.anything(), 'user', 'home', BASE);
    expect(update).toHaveBeenLastCalledWith({ where: { id: 'home' }, data: { exterior: { ...EXTERIOR, roof: { ...EXTERIOR.roof, scope: 'TOP' } } } });
  });

  it('null clears the column (SQL NULL, not the JSON null)', async () => {
    const { service, update } = writer();
    await service.updateHome('user', 'home', { exterior: null });
    expect(update).toHaveBeenLastCalledWith({ where: { id: 'home' }, data: { exterior: Prisma.DbNull } });
  });

  it('is enough on its own (the "nothing to update" rule counts it) and mixes with the other fields in one write', async () => {
    const { service, update } = writer();
    await service.updateHome('user', 'home', { exterior: null });
    await service.updateHome('user', 'home', { northAngle: 0.5, exterior: EXTERIOR });
    expect(update).toHaveBeenLastCalledWith({ where: { id: 'home' }, data: expect.objectContaining({ northAngle: 0.5, exterior: expect.objectContaining({ v: 1 }) }) });
    await expect(service.updateHome('user', 'home', {})).rejects.toBeInstanceOf(BadRequestException);
  });

  it('an invalid object is a 400 EXTERIOR_INVALID before any lock or write', async () => {
    const { service, transaction, update } = writer();
    const r = await refusal(service.updateHome('user', 'home', { exterior: { v: 1, roof: { type: 'GABLE', pitchDeg: 99 } } }));
    expect(r.code).toBe('EXTERIOR_INVALID');
    expect(r.details.path).toBe('roof.pitchDeg');
    expect((await refusal(service.updateHome('user', 'home', { exterior: { v: 1, extra: true } }))).details.path).toBe('extra');
    expect((await refusal(service.updateHome('user', 'home', { exterior: 'x' }))).code).toBe('EXTERIOR_INVALID');
    expect(transaction).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('refuses an object over the byte cap with EXTERIOR_INVALID / EXTERIOR_TOO_LARGE', async () => {
    const { service, transaction } = writer();
    const r = await refusal(service.updateHome('user', 'home', { exterior: { v: 1, facade: { wall: { key: 'ş'.repeat(1700) } } } }));
    expect(r.details.reason).toBe('EXTERIOR_TOO_LARGE');
    expect(transaction).not.toHaveBeenCalled();
  });

  it('a stale baseUpdatedAt is 409 HOME_CHANGED and nothing is written (the real lock)', async () => {
    const { service } = setup();
    const update = vi.fn(async () => ({}));
    const tx = { home: { updateMany: vi.fn(async () => ({ count: 0 })), count: vi.fn(async () => 1), update } };
    (service as unknown as { prisma: { $transaction: unknown } }).prisma.$transaction = async (fn: (t: unknown) => unknown) => fn(tx);
    const error = await service.updateHome('user', 'home', { exterior: EXTERIOR, baseUpdatedAt: BASE }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({ code: 'HOME_CHANGED' });
    expect(tx.home.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: 'home', userId: 'user', updatedAt: new Date(BASE) }) }));
    expect(update).not.toHaveBeenCalled();
  });

  it('the lock bumps updatedAt on every exterior write (the footprint cache and the 409 rule key on it)', async () => {
    const { service } = setup();
    const update = vi.fn(async () => ({}));
    const tx = { home: { updateMany: vi.fn(async () => ({ count: 1 })), count: vi.fn(), update } };
    (service as unknown as { prisma: { $transaction: unknown } }).prisma.$transaction = async (fn: (t: unknown) => unknown) => fn(tx);
    vi.spyOn(service, 'get').mockResolvedValue({} as never);
    await service.updateHome('user', 'home', { exterior: null, baseUpdatedAt: BASE });
    const lockCall = tx.home.updateMany.mock.calls[0] as unknown as [{ data: { updatedAt: Date } }];
    expect(lockCall[0].data.updatedAt).toBeInstanceOf(Date);
    expect(update).toHaveBeenCalledTimes(1);
  });
});

describe('HomesService home view and list carry the exterior only on the detail (P3-9 S5)', () => {
  const EXTERIOR = { v: 1, roof: { type: 'FLAT', scope: 'TOP' }, plot: { style: 'CITY', seed: 3 } };
  const at = new Date('2026-11-15T10:00:00.000Z');
  const row = (exterior: unknown) => ({
    id: 'home', userId: 'user', name: 'Ev', outerWallThickness: null, northAngle: null, exterior, createdAt: at, updatedAt: at,
    levels: [], spaces: [], connections: [],
  });
  const unitDb = { findFirst: vi.fn(async () => null as { buildingId: string } | null), count: vi.fn(async () => 0) };
  const projectHomeDb = { findUnique: vi.fn(async () => null) }; // B7: mock projectHome
  const detail = async (exterior: unknown) => {
    const { service } = setup();
    const db = { home: { findFirst: vi.fn(async () => row(exterior)) }, buildingUnit: unitDb, projectHome: projectHomeDb, $queryRaw: vi.fn(async () => []) };
    return service.get('user', 'home', db as never);
  };

  it('GET returns the stored object, null when unset, null when unreadable', async () => {
    expect((await detail(EXTERIOR)).exterior).toEqual(EXTERIOR);
    expect((await detail(null)).exterior).toBeNull();
    expect((await detail({ v: 9 })).exterior).toBeNull();
  });

  it('the homes list does not read or return it', async () => {
    const { service, prisma } = setup();
    vi.spyOn(service as unknown as { sweepUser: () => Promise<void> }, 'sweepUser').mockResolvedValue(undefined);
    const findMany = vi.fn(async () => [{
      ...row(EXTERIOR),
      _count: { levels: 1, spaces: 1 },
      spaces: [{ createdAt: at, level: { sortOrder: 0 }, room: { id: 'room', name: 'Salon' } }],
    }]);
    (prisma as unknown as { home: { findMany: unknown } }).home.findMany = findMany;
    const list = await service.list('user');
    expect(list).toHaveLength(1);
    expect(list[0]).not.toHaveProperty('exterior');
    expect(JSON.stringify(list)).not.toContain('CITY');
  });
});


/** P3-5 5b S2 (docs/tasks/mobile/P3-5-resume-later.md Rev 2 D1-D6): the session pose of an unplaced capture room. */
describe('session pose (P3-5 5b S2)', () => {
  const KEY = '00000000-0000-4000-8000-0000000000aa';
  const SESSION = { key: KEY, x: 1.5, z: -2, rotationY: 0.25 };

  it('sessionPoseOf reads a well-formed pose and treats anything else as none', () => {
    expect(sessionPoseOf(SESSION)).toEqual(SESSION);
    expect(sessionPoseOf({ ...SESSION, extra: 1 })).toEqual(SESSION);
    for (const bad of [null, undefined, 'x', {}, { x: 1, z: 2, rotationY: 0 }, { ...SESSION, key: 5 }, { ...SESSION, x: 'a' }]) expect(sessionPoseOf(bad)).toBeNull();
  });

  it('homeSpaceView exposes sessionPose (null when none or malformed)', () => {
    const base = { id: 's', levelId: 'l', kind: 'ROOM' as const, roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: false, captureManaged: true, scanPose: null, sessionPose: null, room: { id: 'r', name: 'R', ceilingHeight: 2.6 } };
    expect(homeSpaceView({ ...base, sessionPose: SESSION }, null).sessionPose).toEqual(SESSION);
    expect(homeSpaceView({ ...base, sessionPose: null }, null).sessionPose).toBeNull();
    expect(homeSpaceView({ ...base, sessionPose: { key: 1 } }, null).sessionPose).toBeNull();
  });

  describe('updatePlacements and updatePlacementsInTx', () => {
    function build(rows: Record<string, unknown>[]) {
      const tx = {
        home: { updateMany: vi.fn(async () => ({ count: 1 })), count: vi.fn(async () => 1) },
        homeSpace: { findMany: vi.fn(async () => rows), update: vi.fn() },
        homeConnection: { findMany: vi.fn(async () => []), update: vi.fn() },
        homeLevel: { findMany: vi.fn(async () => []) },
      };
      const prisma = { $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)) };
      const service = new HomesService(prisma as unknown as PrismaService);
      vi.spyOn(service, 'get').mockResolvedValue({ id: 'home' } as never);
      return { service, tx, prisma };
    }
    const row = (id: string, extra: Record<string, unknown> = {}) => ({ id, x: 0, z: 0, rotationY: 0, placed: false, captureManaged: true, scanPose: null, sessionPose: SESSION, ...extra });
    const BASE = '2026-11-10T10:00:00.000Z';

    it('clears the session pose of every space it places, and leaves a space without one alone', async () => {
      const { service, tx } = build([row('a'), row('b', { sessionPose: null, placed: true, x: 1 })]);
      await service.updatePlacements('u', 'home', { baseUpdatedAt: BASE, spaces: [{ id: 'a', x: 3, z: 4, rotationY: 0.5 }, { id: 'b', x: 2, z: 0, rotationY: 0 }] });
      expect(tx.homeSpace.update).toHaveBeenCalledWith({ where: { id: 'a' }, data: { x: 3, z: 4, rotationY: 0.5, placed: true, captureManaged: false, sessionPose: Prisma.DbNull } });
      expect(tx.homeSpace.update).toHaveBeenCalledWith({ where: { id: 'b' }, data: { x: 2, z: 0, rotationY: 0, placed: true, captureManaged: false, scanPose: { x: 1, z: 0, rotationY: 0 } } });
    });

    it('a restore of a scan pose clears a stale session pose too', async () => {
      const { service, tx } = build([row('a', { placed: true, x: 5, captureManaged: false, scanPose: { x: 1, z: 1, rotationY: 0 } })]);
      await service.updatePlacements('u', 'home', { baseUpdatedAt: BASE, spaces: [{ id: 'a', x: 1, z: 1, rotationY: 0 }] });
      expect(tx.homeSpace.update).toHaveBeenCalledWith({ where: { id: 'a' }, data: { x: 1, z: 1, rotationY: 0, placed: true, captureManaged: true, scanPose: Prisma.DbNull, sessionPose: Prisma.DbNull } });
    });

    it('updatePlacementsInTx writes in the caller’s transaction without taking a lock or opening another transaction', async () => {
      const { service, tx, prisma } = build([row('a'), row('b')]);
      const done = await service.updatePlacementsInTx(tx as never, 'home', [{ id: 'a', x: 3, z: 4, rotationY: 0 }, { id: 'b', x: 5, z: 4, rotationY: 0 }]);
      expect(tx.home.updateMany).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(tx.homeSpace.update).toHaveBeenCalledTimes(2);
      expect(done).toEqual(['a', 'b']);
    });

    it('updatePlacementsInTx answers 404 for a space that is not a live space of the home', async () => {
      const { service, tx } = build([row('a')]);
      await expect(service.updatePlacementsInTx(tx as never, 'home', [{ id: 'nope', x: 0, z: 0, rotationY: 0 }])).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('updateSpace and moveSpace', () => {
    it('a pose edit clears the session pose; a level edit alone keeps it', async () => {
      const space = { id: 's', homeId: 'home', placed: false, captureManaged: true, x: 0, z: 0, rotationY: 0, scanPose: null, sessionPose: SESSION };
      const tx = {
        home: { updateMany: vi.fn(async () => ({ count: 1 })) },
        homeSpace: { findFirst: vi.fn(async () => space), update: vi.fn() },
        homeLevel: { count: vi.fn(async () => 1) },
      };
      const service = new HomesService({ $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)) } as unknown as PrismaService);
      vi.spyOn(service, 'get').mockResolvedValue({ id: 'home' } as never);
      await service.updateSpace('u', 'home', 's', { levelId: 'l2' });
      expect((tx.homeSpace.update.mock.calls[0]![0] as { data: Record<string, unknown> }).data).not.toHaveProperty('sessionPose');
      await service.updateSpace('u', 'home', 's', { x: 2 });
      expect((tx.homeSpace.update.mock.calls[1]![0] as { data: Record<string, unknown> }).data).toMatchObject({ x: 2, placed: true, sessionPose: Prisma.DbNull });
    });

    it('moveSpace clears the session pose (it is in the old home’s session frame)', async () => {
      const space = { id: 'space', homeId: 'source', placed: false, room: { deletedAt: null, userId: 'u' } };
      const tx = {
        $queryRaw: vi.fn(async () => []),
        home: { updateMany: vi.fn(async () => ({ count: 1 })), findFirst: vi.fn(async () => ({ id: 'source' })), update: vi.fn() },
        homeSpace: { findUnique: vi.fn(async () => space), count: vi.fn(async (a: { where: { homeId: string } }) => (a.where.homeId === 'source' ? 1 : 2)), update: vi.fn() },
        homeLevel: { count: vi.fn(async () => 1), deleteMany: vi.fn() },
        homeConnection: { deleteMany: vi.fn() },
        design: { updateMany: vi.fn() },
        homeDesign: { updateMany: vi.fn() },
      };
      const prisma = {
        room: { findFirst: vi.fn(async () => ({ id: 'room' })) },
        home: { findFirst: vi.fn(async () => ({ id: 'target' })) },
        $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
      };
      const service = new HomesService(prisma as unknown as PrismaService);
      vi.spyOn(service, 'ensureHomeNow').mockResolvedValue({ homeId: 'source', spaceId: 'space' });
      vi.spyOn(service, 'get').mockResolvedValue({ id: 'target' } as never);
      await service.moveSpace('u', 'target', { roomId: 'room', levelId: 'l', x: 1, z: 1, rotationY: 0 });
      expect((tx.homeSpace.update.mock.calls[0]![0] as { data: Record<string, unknown> }).data).toMatchObject({ placed: true, scanPose: Prisma.DbNull, sessionPose: Prisma.DbNull });
      // P3-7 Rev 4: the moved room's designs leave the source home's sets and the source home's sets die with it.
      expect(tx.design.updateMany).toHaveBeenCalledWith({ where: { roomId: 'room' }, data: { homeId: 'target', homeDesignId: null } });
      expect(tx.homeDesign.updateMany).toHaveBeenCalledWith({ where: { homeId: 'source', deletedAt: null }, data: { deletedAt: expect.any(Date) } });
      expect(tx.home.update.mock.invocationCallOrder[0]!).toBeLessThan(tx.homeDesign.updateMany.mock.invocationCallOrder[0]!); // home row first, then the set rows
    });
  });

  describe('P3-7 design sets and the room-delete / sweep hooks', () => {
    it('afterRoomDeleted soft-deletes the home AND its sets only when no other live space remains (home row first)', async () => {
      const mk = (others: number) => ({
        homeConnection: { deleteMany: vi.fn() },
        homeSpace: { count: vi.fn(async () => others) },
        home: { update: vi.fn() },
        homeDesign: { updateMany: vi.fn() },
      });
      const service = new HomesService({} as unknown as PrismaService);
      const now = new Date();
      const last = mk(0);
      await service.afterRoomDeleted(last as never, { id: 's', homeId: 'h' } as never, now);
      expect(last.homeDesign.updateMany).toHaveBeenCalledWith({ where: { homeId: 'h', deletedAt: null }, data: { deletedAt: now } });
      expect(last.home.update.mock.invocationCallOrder[0]!).toBeLessThan(last.homeDesign.updateMany.mock.invocationCallOrder[0]!);
      const notLast = mk(2);
      await service.afterRoomDeleted(notLast as never, { id: 's', homeId: 'h' } as never, now);
      expect(notLast.home.update).not.toHaveBeenCalled();
      expect(notLast.homeDesign.updateMany).not.toHaveBeenCalled();
    });

    it('sweepUser soft-deletes the sets of deleted homes of the user (idempotent heal), after the homes', async () => {
      const prisma = {
        room: { findMany: vi.fn(async () => []) },
        home: { updateMany: vi.fn() },
        homeDesign: { updateMany: vi.fn() },
      };
      const service = new HomesService(prisma as unknown as PrismaService);
      await service.sweepUser('u');
      expect(prisma.homeDesign.updateMany).toHaveBeenCalledWith({ where: { userId: 'u', deletedAt: null, home: { deletedAt: { not: null } } }, data: { deletedAt: expect.any(Date) } });
      expect(prisma.home.updateMany.mock.invocationCallOrder[0]!).toBeLessThan(prisma.homeDesign.updateMany.mock.invocationCallOrder[0]!);
    });
  });

  describe('afterRoomDocument', () => {
    it('adds R(session rotation)(shift) to the session pose, keeping its key, exactly as for the scan pose', async () => {
      const tx = { homeSpace: { update: vi.fn() }, homeConnection: { findMany: vi.fn(async () => []), update: vi.fn() } };
      const service = new HomesService({} as unknown as PrismaService);
      const locked = { id: 's', homeId: 'h', x: 0, z: 0, rotationY: 0, scanPose: null, sessionPose: { key: KEY, x: 10, z: 20, rotationY: Math.PI / 2 } };
      await service.afterRoomDocument(tx as never, locked as never, [-1, 0], { openings: [], structureOpenings: [] } as never);
      const data = (tx.homeSpace.update.mock.calls[0]![0] as { data: { sessionPose: { key: string; x: number; z: number; rotationY: number } } }).data;
      // rotation 90 degrees turns (-1, 0) into (0, 1)
      expect(data.sessionPose.key).toBe(KEY);
      expect(data.sessionPose.x).toBeCloseTo(10, 9);
      expect(data.sessionPose.z).toBeCloseTo(21, 9);
      expect(data.sessionPose.rotationY).toBeCloseTo(Math.PI / 2, 9);
    });

    it('leaves a space without a session pose alone', async () => {
      const tx = { homeSpace: { update: vi.fn() }, homeConnection: { findMany: vi.fn(async () => []), update: vi.fn() } };
      const service = new HomesService({} as unknown as PrismaService);
      await service.afterRoomDocument(tx as never, { id: 's', homeId: 'h', x: 1, z: 2, rotationY: 0, sessionPose: null } as never, [-1, 0], { openings: [], structureOpenings: [] } as never);
      expect(Object.keys((tx.homeSpace.update.mock.calls[0]![0] as { data: object }).data)).not.toContain('sessionPose');
    });
  });
});

describe('HomesService.get buildingUnit (P3-7 S11a)', () => {
  const at = new Date('2026-11-16T10:00:00.000Z');
  const read = async (unit: { buildingId: string } | null, count = 0) => {
    const { service } = setup();
    const buildingUnit = { findFirst: vi.fn(async () => unit), count: vi.fn(async () => count) };
    const db = {
      home: { findFirst: vi.fn(async () => ({ id: 'home', userId: 'user', name: 'Ev', outerWallThickness: null, northAngle: null, exterior: null, createdAt: at, updatedAt: at, levels: [], spaces: [], connections: [] })) },
      buildingUnit,
      projectHome: { findUnique: vi.fn(async () => null) }, // B7: mock projectHome
      $queryRaw: vi.fn(async () => []),
    };
    const view = await service.get('user', 'home', db as never);
    return { view, buildingUnit };
  };

  it('null when the home has no unit row of the caller; the count is not even queried', async () => {
    const { view, buildingUnit } = await read(null);
    expect(view.buildingUnit).toBeNull();
    expect(buildingUnit.count).not.toHaveBeenCalled();
    expect(buildingUnit.findFirst).toHaveBeenCalledWith({ where: { homeId: 'home', building: { userId: 'user' } }, select: { buildingId: true } });
  });

  it('carries the building and its live-unit count (live homes only)', async () => {
    const { view, buildingUnit } = await read({ buildingId: 'b1' }, 2);
    expect(view.buildingUnit).toEqual({ buildingId: 'b1', unitCount: 2 });
    expect(buildingUnit.count).toHaveBeenCalledWith({ where: { buildingId: 'b1', home: { deletedAt: null, spaces: { some: { room: { deletedAt: null } } } } } });
  });

  it('never reports fewer than one unit (the home itself is live)', () => {
    expect(buildingUnitOf({ buildingId: 'b', liveUnitCount: 0 })).toEqual({ buildingId: 'b', unitCount: 1 });
    expect(buildingUnitOf(null)).toBeNull();
  });
});

describe('HomesService.get project (B7)', () => {
  const at = new Date('2026-12-10T10:00:00.000Z');
  const baseHome = { id: 'home', userId: 'user', name: 'Ev', outerWallThickness: null, northAngle: null, exterior: null, createdAt: at, updatedAt: at, levels: [], spaces: [], connections: [] };

  const read = async (projectHome: { project: { id: string; name: string } } | null) => {
    const { service } = setup();
    const db = {
      home: { findFirst: vi.fn(async () => baseHome) },
      buildingUnit: { findFirst: vi.fn(async () => null), count: vi.fn(async () => 0) },
      projectHome: { findUnique: vi.fn(async () => projectHome) },
      $queryRaw: vi.fn(async () => []),
    };
    const view = await service.get('user', 'home', db as never);
    return { view, projectHomeDb: db.projectHome };
  };

  it('returns null when the home has no project link', async () => {
    const { view, projectHomeDb } = await read(null);
    expect(view.project).toBeNull();
    expect(projectHomeDb.findUnique).toHaveBeenCalledWith({
      where: { homeId: 'home' },
      select: { project: { select: { id: true, name: true } } },
    });
  });

  it('returns project id and name when the home is linked to a project', async () => {
    const { view } = await read({ project: { id: 'proj-1', name: 'Lüks Proje' } });
    expect(view.project).toEqual({ id: 'proj-1', name: 'Lüks Proje' });
  });
});

describe('isVilla (P3-7 S11a predicate)', () => {
  const levels = [{ id: 'l0' }, { id: 'l1' }];
  const spaces = [{ id: 'a', levelId: 'l0' }, { id: 'b', levelId: 'l1' }, { id: 'c', levelId: 'l0' }];
  const stair = { kind: 'STAIR', spaceAId: 'a', spaceBId: 'b' };
  const home = (over: Partial<Parameters<typeof isVilla>[0]> = {}) => ({ levels, spaces, connections: [stair], buildingUnit: null, ...over });

  it('two levels joined by a stair, ramp or lift; not by a door; not on one level; not with one level', () => {
    expect(isVilla(home())).toBe(true);
    expect(isVilla(home({ connections: [{ ...stair, kind: 'RAMP' }] }))).toBe(true);
    expect(isVilla(home({ connections: [{ ...stair, kind: 'LIFT' }] }))).toBe(true);
    expect(isVilla(home({ connections: [{ ...stair, kind: 'DOOR' }] }))).toBe(false);
    expect(isVilla(home({ connections: [{ kind: 'STAIR', spaceAId: 'a', spaceBId: 'c' }] }))).toBe(false);
    expect(isVilla(home({ connections: [{ kind: 'STAIR', spaceAId: 'a', spaceBId: null }] }))).toBe(false);
    expect(isVilla(home({ levels: [{ id: 'l0' }] }))).toBe(false);
  });

  it('a unit of a building with 2 or more units is not a villa; a one-unit building or no building is', () => {
    expect(isVilla(home({ buildingUnit: { buildingId: 'b', unitCount: 2 } }))).toBe(false);
    expect(isVilla(home({ buildingUnit: { buildingId: 'b', unitCount: 1 } }))).toBe(true);
    expect(isVilla(home({ buildingUnit: null }))).toBe(true);
  });
});

describe('HomesService.contextForRoom (AI-31)', () => {
  const make = (space: unknown) => {
    const prisma = { homeSpace: { findUnique: vi.fn(async () => space) } };
    return { service: new HomesService(prisma as unknown as PrismaService), prisma };
  };

  it('null when the room has no HomeSpace', async () => {
    const { service, prisma } = make(null);
    await expect(service.contextForRoom('r1')).resolves.toBeNull();
    expect(prisma.homeSpace.findUnique).toHaveBeenCalledTimes(1);
  });

  it('one query for the whole context; our opening id is openingAId on side A and openingBId on side B; spaceB null is outside', async () => {
    const { service, prisma } = make({
      id: 's1', roomType: 'DINING',
      connectionsA: [
        { kind: 'DOOR', stale: false, openingAId: 'a-kitchen', spaceBId: 'sk', spaceB: { roomType: 'KITCHEN' } },
        { kind: 'DOOR', stale: false, openingAId: 'a-balcony', spaceBId: null, spaceB: null },
        { kind: 'OPENING', stale: true, openingAId: null, spaceBId: 'sh', spaceB: { roomType: null } },
      ],
      connectionsB: [{ kind: 'STAIR', stale: false, openingBId: 'b-stair', spaceA: { roomType: 'HALLWAY' } }],
    });
    const out = await service.contextForRoom('r1');
    expect(prisma.homeSpace.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.homeSpace.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { roomId: 'r1' } }));
    expect(out).toEqual({
      roomType: 'DINING', spaceId: 's1',
      connections: [
        { kind: 'DOOR', ourOpeningId: 'a-kitchen', otherRoomType: 'KITCHEN', outside: false, stale: false },
        { kind: 'DOOR', ourOpeningId: 'a-balcony', otherRoomType: null, outside: true, stale: false },
        { kind: 'OPENING', ourOpeningId: null, otherRoomType: null, outside: false, stale: true },
        { kind: 'STAIR', ourOpeningId: 'b-stair', otherRoomType: 'HALLWAY', outside: false, stale: false },
      ],
    });
  });
});
